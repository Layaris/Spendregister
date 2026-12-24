import { countryInfo } from '../../shared/countries';
import { Suspense, useCallback, useEffect, useRef, useState, type ComponentType, type MouseEvent } from 'react';
import { displayValue, parseTypedAmount } from '../../shared/money';
import { api, type Tx } from '../api';
import { BulkBar, pickable } from '../BulkBar';
import { Icon } from '../icons';
import { onLocalChange } from '../localcopy';
import { useApi, useStore } from '../store';
import { isReturning } from '../router';
import { CategorySelect, ErrorBox, Loading, SheetDialog, TxRow, useWide } from '../ui';
import type { TxDetail } from './TxDetail';
import { subscriptionTest, useRecurring } from '../subscriptions';
import { addDays, displayCurrency, draftUnit, eur, formatDayShort, formatMoney, formatWhen, localDay, monthPeriod, MONTH_NAMES, pad, readStored, countOf, yearOf } from '../util';

const PAGE = 60;

/** Filtri dei movimenti: tutti facoltativi. Importi scritti nella valuta di visualizzazione. */
export interface Filters { exact?: string; counted?: string;
  /** Conti esclusi, separati da spazi (dalla Ripartizione del reddito: le spese fatte dentro un conto di destinazione). */
  notacc?: string; type?: string; from?: string; to?: string; category?: string; account?: string; card?: string; label?: string; min?: string; max?: string; trip?: string; currency?: string;
  /** Paese dove eri (da Statistiche › Paesi): vale solo con un periodo, per non ricalcolare tutto lo storico. */
  country?: string }
interface Summary { count: number; spent: number; income: number; missing_fx?: number }
/** `currency`: valuta di totali e netti (quella di visualizzazione, o euro se il suo cambio manca). */
interface MovementPage { items: Tx[]; summary?: Summary; day_net: Record<string, number>; currency?: string }
interface Trip { id: string; name: string; start_date: string; end_date: string }

const TYPES: Array<[string, string]> = [['', 'Tutti'], ['expense', 'Spese'], ['income', 'Entrate'], ['transfer', 'Tra conti']];

/** Periodo passato nell'indirizzo (#/movimenti/<categoria>?from=…&to=…), dalle Statistiche (caso 26). */
function hashFilters(): Filters {
  const q = new URLSearchParams(location.hash.split('?')[1] ?? '');
  const day = (k: string) => (/^\d{4}-\d{2}-\d{2}$/.test(q.get(k) ?? '') ? q.get(k)! : undefined);
  // Dalle Statistiche: tipo della vista (caso 257) e categoria esatta, senza figlie (caso 256).
  // Dalla Ripartizione del reddito anche i giroconti del periodo (#/movimenti?type=transfer&from=…&to=…).
  const type = ['expense', 'income', 'transfer'].includes(q.get('type') ?? '') ? q.get('type')! : undefined;
  const exact = q.get('exact') === '1' ? '1' : undefined;
  const notacc = q.get('notacc')?.trim() || undefined;
  return Object.fromEntries(Object.entries({ from: day('from'), to: day('to'), type, exact, notacc,
    counted: type === 'expense' && q.get('counted') === '1' ? '1' : undefined,
    card: q.get('card') || undefined, account: q.get('account') || undefined }).filter(([, v]) => v)) as Filters;
}

function readSaved(): Filters {
  return readStored<Filters>('session', 'ledgy-filters', {});
}

/** Importo scritto nel filtro: numero valido o errore da mostrare (caso 29: «dieci» diventava un filtro che non filtrava). */
export function amountFilter(text: string | undefined, currency: string): { milli: number | null; error: string | null } {
  if (!text?.trim()) return { milli: null, error: null };
  const v = parseTypedAmount(text, currency);
  return v != null ? { milli: Math.round(v * 1000), error: null } : { milli: null, error: `«${text}» non è un importo` };
}

/** Etichetta del periodo filtrato, uguale all'intervallo chiesto (caso 20). */
export function periodChip(from?: string, to?: string): string {
  const [a, b] = [from ? yearOf(from) : '', to ? yearOf(to) : ''];
  if (from && to) return `${formatDayShort(from)}${from.slice(0, 4) === to.slice(0, 4) ? '' : a} – ${formatDayShort(to)}${b}`;
  return from ? `dal ${formatDayShort(from)}${a}` : `fino al ${formatDayShort(to!)}${b}`;
}

function movementQuery(search: string, filters: Filters) {
  const params = new URLSearchParams({ day_net: '1' });
  // Netto, totali e filtro per importo nella valuta in cui si vedono le righe (caso 35).
  if (displayCurrency() !== 'EUR') { params.set('dcur', displayCurrency()); params.set('today', localDay()); }
  if (search) params.set('q', search);
  if (filters.type === 'expense' && filters.counted) params.set('counted','1');
  for (const key of ['type', 'from', 'category', 'exact', 'account', 'notacc', 'card', 'label', 'trip', 'currency'] as const) {
    if (filters[key]) params.set(key, filters[key]!);
  }
  if (filters.country && filters.from) params.set('country', filters.country);
  // «Fino al» include tutto il giorno locale, l’API usa un estremo escluso.
  if (filters.to) params.set('to', addDays(filters.to, 1));
  for (const key of ['min', 'max'] as const) {
    const { milli } = amountFilter(filters[key], displayCurrency());
    if (milli != null) params.set(key, String(milli));
  }
  if ([...params.keys()].some((k) => !['day_net', 'dcur', 'today'].includes(k))) params.set('sum', '1');
  return params.toString();
}

const SIDE = 'ledgySide';
const sideOf = (state: unknown): string | null => {
  const v = (state as Record<string, unknown> | null)?.[SIDE];
  return typeof v === 'string' ? v : null;
};
/**
 * Il movimento aperto accanto all'elenco, solo su uno schermo largo. Sta nella cronologia con lo stesso indirizzo: il
 * tasto Indietro chiude il pannello e, tornando da un'altra pagina, il pannello si ritrova. `key` resta la stessa quando
 * una spesa in attesa diventa quella vera: è lo stesso movimento e ciò che si sta scrivendo non si perde.
 */
function useSidePanel() {
  const roomy = useWide('(min-width: 1280px)');
  const [side, setSide] = useState<{ id: string; key: string } | null>(() => { const id = sideOf(history.state); return id ? { id, key: id } : null; });
  useEffect(() => {
    const on = () => { const id = sideOf(history.state); setSide((s) => (s?.id === id ? s : id ? { id, key: id } : null)); };
    window.addEventListener('popstate', on);
    return () => window.removeEventListener('popstate', on);
  }, []);
  const move = (id: string, key = id) => {
    history[sideOf(history.state) ? 'replaceState' : 'pushState']({ ...(history.state ?? {}), [SIDE]: id }, '');
    setSide({ id, key });
  };
  return {
    side: roomy ? side : null,
    close: () => history.back(),
    move: (id: string) => move(id, side?.key),
    /** Un tocco semplice su un movimento lo apre qui; con Ctrl, Cmd o Maiusc il browser fa come sempre. */
    onClick: (e: MouseEvent) => {
      const a = (e.target as Element).closest?.<HTMLAnchorElement>('a[href^="#/m/"]:not([data-full])');
      if (!roomy || !a || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      move(decodeURIComponent(a.hash.slice(4)));
    },
  };
}

/**
 * Ricerca e righe caricate dell'ultimo elenco aperto, per riprenderli tornando indietro (per esempio dopo aver
 * eliminato una spesa dal dettaglio): l'elenco si ridisegna da zero e senza queste la posizione salvata non ci sarebbe.
 */
let lastList: { key: string; q: string; count: number; filters: Filters } | null = null;

/** `Detail`: la pagina del movimento, passata da App perché si carica a parte e non pesi sull'avvio. */
export function Movements({ category, Detail }: { category?: string; Detail: ComponentType<Parameters<typeof TxDetail>[0]> }) {
  const store = useStore();
  const listKey = location.hash;
  const [resume] = useState(() => (isReturning() && lastList?.key === listKey ? lastList : null));
  const [q, setQ] = useState(resume?.q ?? '');
  const [filters, setFilters] = useState<Filters>(() => resume?.filters ?? (category || listKey.includes('?') ? hashFilters() : readSaved()));
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Tx[] | null>(null);
  const [details,setDetails] = useState(()=>readStored('local','ledgy-movement-details',true));
  const [summary, setSummary] = useState<Summary | null>(null);
  const [base, setBase] = useState('EUR');
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cards = useApi<{ items: Array<{ name: string }> }>('/cards');
  const trips = useApi<{ items: Trip[] }>('/trips');
  // Icona degli abbonamenti accanto ai loro pagamenti.
  const recurring = useRecurring();
  const isSub = subscriptionTest(recurring.data?.confirmed ?? [], items ?? []);

  // «Seleziona»: gli id scelti, `null` quando i movimenti si aprono come sempre.
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [months, setMonths] = useState(false);
  const [busy, setBusy] = useState(false);
  const [net, setNet] = useState<Record<string, number>>({});
  const generation = useRef(0);
  const visibleCount = useRef(0);
  const resumeCount = useRef(Math.max(PAGE, resume?.count ?? 0));
  const query = movementQuery(q.trim(), { ...filters, ...(category ? { category } : {}) });

  const load = useCallback(async (offset = 0, count = PAGE) => {
    const request = ++generation.current;
    setBusy(true);
    setError(null);
    try {
      const rows: Tx[] = [];
      const totals: Record<string, number> = {};
      let summary: Summary | null = null;
      let hasMore = true;
      while (hasMore && rows.length < count) {
        // D1 restituisce al massimo 500 righe. Quella in più indica se serve davvero «Carica altri».
        const batch = Math.min(499, count - rows.length);
        const r = await api<MovementPage>(`/transactions?${query}&limit=${batch + 1}&offset=${offset + rows.length}`);
        if (request !== generation.current) return;
        rows.push(...r.items.slice(0, batch));
        Object.assign(totals, r.day_net);
        if (r.summary) summary = r.summary;
        if (!offset && r.currency) setBase(r.currency);
        hasMore = r.items.length > batch;
      }
      visibleCount.current = offset + rows.length;
      lastList = { key: listKey, q: q.trim(), count: visibleCount.current, filters };
      setItems((prev) => offset ? [...(prev ?? []), ...rows] : rows);
      setNet((prev) => offset ? { ...prev, ...totals } : totals);
      if (!offset) setSummary(summary);
      setMore(hasMore);
    } catch (e) {
      if (request === generation.current) setError((e as Error).message);
    } finally {
      if (request === generation.current) setBusy(false);
    }
  }, [query]);

  // Il router rimonta la lista quando cambia l'indirizzo. I percorsi guidati non
  // sovrascrivono la ricerca manuale, neppure dopo aver aperto tutto lo storico.
  useEffect(() => {
    if (!category && !listKey.includes('?')) try { sessionStorage.setItem('ledgy-filters', JSON.stringify(filters)); } catch { /* memoria piena */ }
  }, [category, filters, listKey]);
  const delay = q.trim() ? 250 : 0;
  useEffect(() => {
    setItems(null);
    setMore(false);
    setSummary(null);
    setError(null);
    visibleCount.current = 0;
    // Con un altro filtro o un'altra ricerca le righe scelte non si vedrebbero più: si ricomincia a scegliere.
    setPicked((p) => (p?.size ? new Set() : p));
    // Tornando indietro si ricaricano le righe che c'erano (anche quelle di «Carica altri»), una volta sola.
    const count = resumeCount.current;
    resumeCount.current = PAGE;
    const timer = setTimeout(() => { void load(0, count); }, delay);
    const unsubscribe = onLocalChange(() => { void load(0, Math.max(PAGE, visibleCount.current)); });
    return () => { clearTimeout(timer); unsubscribe(); ++generation.current; };
  }, [load, delay]);

  // Due fusi possono alternare i giorni locali nell’elenco ordinato per istante UTC.
  const byDay = new Map<string, Tx[]>();
  for (const t of items ?? []) {
    const day = t.occurred_at.slice(0, 10);
    const group = byDay.get(day);
    if (group) group.push(t);
    else byDay.set(day, [t]);
  }
  const days = [...byDay.keys()].sort().reverse();
  const chosen = picked ? (items ?? []).filter((t) => picked.has(t.id)) : [];

  // Filtri attivi, come chip che si tolgono con un tocco.
  const chips: Array<[keyof Filters | 'period' | 'amount', string]> = [];
  // Anche i conti archiviati hanno un nome nello storico.
  const accountName = (id: string) => [...store.accounts, ...(store.archived_accounts ?? [])].find((a) => a.id === id)?.name ?? 'Conto';
  if (filters.type) chips.push(['type', TYPES.find(([k]) => k === filters.type)?.[1] ?? filters.type]);
  // L'etichetta dice esattamente l'intervallo: senza data finale non c'è «oggi» (caso 20: contava anche il futuro).
  if (filters.from || filters.to) chips.push(['period', periodChip(filters.from, filters.to)]);
  if (filters.category) chips.push(['category', filters.category === '-' ? 'Senza categoria' : store.catName(filters.category)]);
  if (filters.account) chips.push(['account', accountName(filters.account)]);
  if (filters.type === 'expense' && filters.counted) chips.push(['counted', 'Incluse nelle statistiche']);
  if (filters.notacc) chips.push(['notacc', 'Non dai conti messi via']);
  if (filters.card) chips.push(['card', filters.card === '-' ? 'Senza carta' : filters.card]);
  if (filters.label) chips.push(['label', store.labels.find((l) => l.id === filters.label)?.name ?? 'Etichetta']);
  if (filters.min || filters.max) chips.push(['amount', `${filters.min || '0'} – ${filters.max || '…'} ${displayCurrency()}`]);
  // Valuta e paese hanno etichette diverse: «Valuta THB» e «Paese 🇹🇭 Thailandia» (caso 327: due chip «Thailandia» uguali).
  if (filters.currency) chips.push(['currency', `Valuta ${filters.currency}`]);
  if (filters.country && filters.from) chips.push(['country', `Paese ${countryInfo(filters.country).flag} ${countryInfo(filters.country).name}`]);
  if (filters.trip) chips.push(['trip', trips.data?.items.find((t) => t.id === filters.trip)?.name ?? 'Viaggio']);
  const drop = (k: string) => {
    const next = { ...filters };
    // Senza periodo il paese si toglie anche lui: andrebbe ricalcolato su tutto lo storico.
    if (k === 'period') { delete next.from; delete next.to; delete next.country; } else if (k === 'amount') { delete next.min; delete next.max; } else delete next[k as keyof Filters];
    if (next.type !== 'expense') delete next.counted;
    setFilters(next);
  };
  const scoped = (category || filters.account) && (filters.from || filters.to);
  const filtering = chips.length > 0 || !!q.trim();
  // Totali e netti arrivano già nella valuta delle righe; se il suo cambio manca, in euro convertiti come prima.
  const money = (x: number) => (base !== 'EUR' && base === displayCurrency() ? formatMoney(x, base) : eur(x));
  // Un mese solo già detto dal riquadro in alto (una categoria aperta dalle Statistiche): niente seconda intestazione.
  const oneMonth = !!filters.from && !!filters.to && filters.from.slice(0, 7) === filters.to.slice(0, 7);
  const monthTotals = !(scoped && oneMonth);
  const monthQuery = (m: string) => {
    const range = monthRange(m);
    return movementQuery(q.trim(), {
      ...filters, ...(category ? { category } : {}),
      from: filters.from && filters.from > range.from ? filters.from : range.from,
      to: filters.to && filters.to < range.to ? filters.to : range.to,
    });
  };

  const panel = useSidePanel();
  return (
    <div className={panel.side ? 'with-side' : undefined} onClick={panel.onClick}>
    <div className={`stack movements-page ${details?'ld-detailed':''} ${store.discreet ? 'discreet' : ''}`} style={{ gap: 12 }}>
      <div className="row between movements-top"><h1 className="page-title">{category === '-' ? 'Senza categoria' : category ? store.catName(category) : 'Movimenti'}</h1></div>
      {scoped && (
        <section className="context-banner row between wrap">
          <div className="stack" style={{ gap: 3 }}>
            <b>{filters.account ? accountName(filters.account) : 'Periodo selezionato'} · {periodChip(filters.from, filters.to)}</b>
            {summary && <>
              <strong className="money">{filters.type === 'expense' ? money(summary.spent) : filters.type === 'income' ? money(summary.income) : countOf(summary.count, 'movimento', 'movimenti')}</strong>
              {filters.type && filters.type !== 'transfer' && <span>{countOf(summary.count, 'movimento', 'movimenti')}</span>}
            </>}
          </div>
          <button className="btn small" onClick={() => drop('period')}>Tutto lo storico</button>
        </section>
      )}
      <div className="row movement-search">
        <label className="grow">
          <Icon name="search" size={18} />
          <input className="input" type="search" aria-label="Cerca movimenti" placeholder="Cerca negozio, nota, carta…" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <button className="btn" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-label="Filtri">
          <Icon name="filters" size={18} /><span className="tool-word">Filtri</span>{chips.length ? <span className="chip ok" style={{ padding: '1px 7px', marginLeft: 2 }}>{chips.length}</span> : null}
        </button>
        <button className="btn" aria-label={picked ? 'Fine' : 'Seleziona'} aria-pressed={!!picked} disabled={!picked && !items?.length} onClick={() => setPicked(picked ? null : new Set())}>
          <Icon name={picked ? 'close' : 'select'} size={18} /><span className="tool-word">{picked ? 'Fine' : 'Seleziona'}</span>
        </button>
      </div>
      <div className="row movement-tools">
        {!filtering && store.review_count > 0 && <a className="btn small" href="#/rivedere">Da rivedere · {store.review_count}</a>}
        <button className="btn small" aria-pressed={details} onClick={() => {
          setDetails(!details);
          try { localStorage.setItem('ledgy-movement-details', JSON.stringify(!details)); } catch { /* solo questa sessione */ }
        }}><Icon name="list" size={16} />Dettagli</button>
      </div>
      {chips.length > 0 && (
        <div className="row wrap" style={{ gap: 6 }}>
          {chips.map(([k, label]) => (
            <button key={k} className="chip" style={{ border: 0, cursor: 'pointer', fontSize: 13, padding: '5px 10px', background: 'var(--card)' }} onClick={() => drop(k)} aria-label={`Togli filtro ${label}`}>
              {label} <Icon name="close" size={12} />
            </button>
          ))}
          <button className="btn ghost" style={{ minHeight: 28, fontSize: 13 }} onClick={() => setFilters({})}>Azzera</button>
        </div>
      )}
      {filtering && summary && !(oneMonth && monthTotals) && (!scoped || !filters.type || filters.type === 'transfer') && (
        <span className="muted" style={{ fontSize: 14, padding: '0 4px' }}>
          {countOf(summary.count, 'movimento', 'movimenti')}
          {summary.spent ? <> · spesi <b className="num money" style={{ color: 'var(--ink)' }}>{money(summary.spent)}</b></> : null}
          {summary.income ? <> · entrate <b className="num money" style={{ color: 'var(--pos)' }}>{money(summary.income)}</b></> : null}
        </span>
      )}
      {/* Dalla prima pagina, per tutto il filtro (caso 25: prima dipendeva dalle righe caricate). */}
      {summary?.missing_fx ? <p className="muted" style={{ margin: 0 }}>Totali parziali: {countOf(summary.missing_fx, 'movimento', 'movimenti')} senza cambio non {summary.missing_fx === 1 ? 'è contato' : 'sono contati'}.</p> : null}
      <ErrorBox error={error} />
      {details && !!items?.length && <div className="ld-columns" aria-hidden="true">
        <span>Ora</span><span>Negozio</span><span>Categoria</span><span>Conto</span><span>Originale</span><span>In {displayCurrency()}</span>
      </div>}
      {!items ? (error ? <button className="btn" onClick={() => load()}>Riprova</button> : <Loading />) : !items.length ? <p className="empty">Nessun movimento trovato.</p> : days.map((day, i) => (
        <section key={day} className="movement-day">
          {monthTotals && day.slice(0, 7) !== days[i - 1]?.slice(0, 7) && <MonthHead month={day.slice(0, 7)} query={monthQuery(day.slice(0, 7))} money={money} onPick={() => setMonths(true)} />}
          <header className="row between">
            <h2><time dateTime={day}>{formatWhen(day, false, !monthTotals)}</time></h2>
            {/* Il netto del giorno è un'entrata o un'uscita: si legge col colore degli importi delle righe, non in nero
                (audit grafico del 12 dic 2026). Lo zero resta neutro. */}
            <span>Netto <strong className="num money" style={{ color: (net[day] ?? 0) > 0 ? 'var(--pos)' : (net[day] ?? 0) < 0 ? 'var(--neg)' : undefined }}>{money(net[day] ?? 0)}</strong></span>
          </header>
          <div className="movement-list">
            {byDay.get(day)!.map((t) => <TxRow key={t.id} t={t} inMovements detailed={details} sub={isSub(t)} current={panel.side?.id === t.id}
              pick={picked ? { on: picked.has(t.id), locked: !pickable(t), toggle: () => setPicked((p) => { const n = new Set(p); if (!n.delete(t.id)) n.add(t.id); return n; }) } : undefined} />)}
          </div>
        </section>
      ))}
      {picked && <BulkBar items={chosen} total={money(chosen.reduce((sum, t) => sum + displayValue(t, base === displayCurrency() ? base : null, draftUnit().perEur), 0))}
        onAll={() => setPicked(new Set((items ?? []).filter(pickable).map((t) => t.id)))} onKeep={(ids) => setPicked(ids && new Set(ids))}
        // Il dettaglio accanto non resta aperto su un movimento che non c'è più.
        onDelete={(ids) => { if (panel.side && ids.includes(panel.side.id)) panel.close(); }} />}
      {months && <MonthSheet value={oneMonth ? filters.from!.slice(0, 7) : null} onClose={() => setMonths(false)}
        onPick={(m) => { setMonths(false); if (m) { const r = monthRange(m); setFilters({ ...filters, from: r.from, to: r.to }); } else drop('period'); }} />}
      {more && <button className="btn" disabled={busy} onClick={() => load(visibleCount.current)}>{busy ? 'Caricamento…' : 'Carica altri'}</button>}
      {open && <FilterSheet value={filters} lockCategory={!!category} cards={cards.data?.items.map((c) => c.name) ?? []} trips={trips.data?.items ?? []}
        onClose={() => setOpen(false)} onApply={(v) => { if (v.type !== 'expense') delete v.counted; setFilters(v); setOpen(false); }} />}
    </div>
    {panel.side && <aside className="side-panel" aria-label="Dettaglio del movimento">
      <div className="row between">
        <a className="btn ghost small" data-full href={`#/m/${encodeURIComponent(panel.side.id)}`}>Apri a tutta pagina</a>
        <button className="iconbtn" aria-label="Chiudi il dettaglio" onClick={panel.close}><Icon name="close" size={20} /></button>
      </div>
      <Suspense fallback={<Loading />}><Detail key={panel.side.key} id={panel.side.id} side={panel} /></Suspense>
    </aside>}
    </div>
  );
}

/** Primo e ultimo giorno (compreso) di un mese `YYYY-MM`. */
export function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number);
  return { from: `${month}-01`, to: `${month}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}` };
}

const monthTitle = (month: string) => `${MONTH_NAMES[Number(month.slice(5)) - 1]} ${month.slice(0, 4)}`;

/** Inizio di un mese nell'elenco: quanto è uscito e quanto è entrato, con gli stessi filtri delle righe sotto. */
function MonthHead({ month, query, money, onPick }: { month: string; query: string; money: (x: number) => string; onPick: () => void }) {
  const r = useApi<MovementPage>(`/transactions?${query}&limit=1`);
  const s = r.data?.summary;
  return (
    <div className="month-head">
      <button type="button" onClick={onPick} aria-haspopup="dialog" aria-label={`${monthTitle(month)}: scegli un altro mese`}><span>{monthTitle(month)}</span><Icon name="down" size={14} /></button>
      {s && (
        <span>
          {!!s.spent && <span>Spesi <b className="num money">{money(s.spent)}</b></span>}
          {!!s.income && <span>Entrati <b className="num money" style={{ color: 'var(--pos)' }}>{money(s.income)}</b></span>}
          {!s.spent && !s.income && <span>{countOf(s.count, 'movimento', 'movimenti')}</span>}
        </span>
      )}
    </div>
  );
}

/** Salta a un mese: l'elenco mostra solo quello, come col filtro del periodo. */
function MonthSheet({ value, onPick, onClose }: { value: string | null; onPick: (month: string | null) => void; onClose: () => void }) {
  const now = localDay().slice(0, 7);
  const [year, setYear] = useState(Number((value ?? now).slice(0, 4)));
  return (
    <SheetDialog label="Scegli il mese" onClose={onClose}>
      <div className="modal card sheet">
        <div className="row between">
          <button className="iconbtn" aria-label="Anno prima" onClick={() => setYear(year - 1)}><Icon name="back" /></button>
          <h2 className="h2" aria-live="polite">{year}</h2>
          <button className="iconbtn" aria-label="Anno dopo" disabled={year >= Number(now.slice(0, 4))} onClick={() => setYear(year + 1)}><Icon name="next" /></button>
        </div>
        <div className="month-grid">
          {MONTH_NAMES.map((name, i) => {
            const m = `${year}-${pad(i + 1)}`;
            return <button key={m} className="btn" aria-pressed={m === value} disabled={m > now} onClick={() => onPick(m)}>{name}</button>;
          })}
        </div>
        <div className="row" style={{ gap: 8 }}>
          {value && <button className="btn grow" onClick={() => onPick(null)}>Tutti i mesi</button>}
          <button className="btn grow" onClick={onClose}>Annulla</button>
        </div>
      </div>
    </SheetDialog>
  );
}

function FilterSheet({ value, onApply, onClose, lockCategory, cards, trips }: { value: Filters; onApply: (f: Filters) => void; onClose: () => void; lockCategory: boolean; cards: string[]; trips: Trip[] }) {
  const store = useStore();
  const [f, setF] = useState<Filters>(value);
  const set = (patch: Partial<Filters>) => setF({ ...f, ...patch });
  const amountError = amountFilter(f.min, displayCurrency()).error ?? amountFilter(f.max, displayCurrency()).error;
  const month = (offset: number) => { const p = monthPeriod(offset); return { from: p.from, to: addDays(p.to, -1) }; };
  const year = new Date().getFullYear();
  const quick: Array<[string, Filters]> = [
    ['Questo mese', month(0)], ['Mese scorso', month(-1)], ['Ultimi 3 mesi', { from: month(-2).from, to: localDay() }], ['Quest’anno', { from: `${year}-01-01`, to: localDay() }],
  ];
  return (
    <SheetDialog label="Filtri" onClose={onClose}>
      <div className="modal card sheet" style={{ maxHeight: '86vh', overflowY: 'auto' }}>
        <div className="row between"><h2 className="h2">Filtri</h2><button className="btn ghost" onClick={onClose}>Annulla</button></div>
        <div className="seg" role="group" aria-label="Tipo">
          {TYPES.map(([k, l]) => <button key={k} aria-pressed={(f.type ?? '') === k} onClick={() => set({ type: k || undefined })}>{l}</button>)}
        </div>
        <span className="label">Periodo</span>
        <div className="row wrap" style={{ gap: 6 }}>
          {quick.map(([l, p]) => <button key={l} className="btn small" aria-pressed={f.from === p.from && f.to === p.to} onClick={() => set(p)}>{l}</button>)}
        </div>
        <div className="row" style={{ gap: 8 }}>
          <input className="input grow" type="date" aria-label="Dal" value={f.from ?? ''} onChange={(e) => set({ from: e.target.value || undefined })} />
          <input className="input grow" type="date" aria-label="Al" value={f.to ?? ''} onChange={(e) => set({ to: e.target.value || undefined })} />
        </div>
        {!lockCategory && (
          <>
            <span className="label">Categoria</span>
            {/* «Tutte» e «Senza categoria» sono due scelte diverse (caso 19). */}
            <div className="seg" role="group" aria-label="Categoria">
              <button aria-pressed={!f.category} onClick={() => set({ category: undefined })}>Tutte</button>
              <button aria-pressed={f.category === '-'} onClick={() => set({ category: '-' })}>Senza categoria</button>
            </div>
            {f.category !== '-' && <CategorySelect value={f.category ?? null} kind="all" placeholder="Scegli una categoria" onChange={(v) => set({ category: v ?? undefined })} />}
          </>
        )}
        <div className="row" style={{ gap: 8 }}>
          <label className="field grow"><span>Conto</span>
            <select className="input" value={f.account ?? ''} onChange={(e) => set({ account: e.target.value || undefined })}>
              <option value="">Tutti</option>{store.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>
          <label className="field grow"><span>Carta o banca</span>
            <select className="input" value={f.card ?? ''} onChange={(e) => set({ card: e.target.value || undefined })}>
              <option value="">Tutte</option>{cards.map((c) => <option key={c} value={c}>{c}</option>)}<option value="-">Senza carta</option>
            </select>
          </label>
        </div>
        <div className="row" style={{ gap: 8 }}>
          {store.labels.length > 0 && (
            <label className="field grow"><span>Etichetta</span>
              <select className="input" value={f.label ?? ''} onChange={(e) => set({ label: e.target.value || undefined })}>
                <option value="">Tutte</option>{store.labels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </label>
          )}
          {trips.length > 0 && (
            <label className="field grow"><span>Viaggio</span>
              <select className="input" value={f.trip ?? ''} onChange={(e) => set({ trip: e.target.value || undefined })}>
                <option value="">Nessuno</option>{trips.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </label>
          )}
        </div>
        <span className="label">Importo ({displayCurrency()})</span>
        <div className="row" style={{ gap: 8 }}>
          <input className="input grow num" inputMode="decimal" placeholder="Da" aria-label="Importo da" value={f.min ?? ''} onChange={(e) => set({ min: e.target.value || undefined })} />
          <input className="input grow num" inputMode="decimal" placeholder="A" aria-label="Importo a" value={f.max ?? ''} onChange={(e) => set({ max: e.target.value || undefined })} />
        </div>
        {amountError && <p className="error" role="alert" style={{ margin: 0 }}>{amountError}</p>}
        <div className="row" style={{ gap: 8, paddingTop: 4 }}>
          <button className="btn grow" onClick={() => setF({})}>Azzera</button>
          <button className="btn primary grow" disabled={!!amountError}
            onClick={() => onApply(Object.fromEntries(Object.entries(f).filter(([k, v]) => v && (k !== 'country' || f.from))) as Filters)}>Mostra</button>
        </div>
      </div>
    </SheetDialog>
  );
}
