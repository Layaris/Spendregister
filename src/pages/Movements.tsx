import { countryInfo } from '../../shared/countries';
import { Suspense, useCallback, useEffect, useRef, useState, type ComponentType, type MouseEvent } from 'react';
import { displayValue, parseTypedAmount } from '../../shared/money';
import { api, localNow, type Tx } from '../api';
import { arrivedSince, lastLook, looked } from '../arrivals';
import { BulkBar, pickable } from '../BulkBar';
import { chooseLater } from '../choices';
import { Icon } from '../icons';
import { setOrder } from '../listOrder';
import { onLocalChange } from '../localcopy';
import { useApi, useStore } from '../store';
import { isReturning } from '../router';
import { busyKeys } from '../shortcuts';
import { CategorySelect, CategorySheet, ErrorBox, Loading, Sheet, TxRow, useWide } from '../ui';
import type { TxDetail } from './TxDetail';
import { subscriptionTest, useRecurring } from '../subscriptions';
import { addDays, displayCurrency, draftUnit, eur, formatDayShort, formatMoney, formatWhen, localDay, monthPeriod, MONTH_NAMES, pad, readStored, countOf, dayWith, yearOf } from '../util';

const PAGE = 60;

/** Filtri dei movimenti: tutti facoltativi. Importi scritti nella valuta di visualizzazione. */
export interface Filters { exact?: string; counted?: string;
  /** Conti esclusi, separati da spazi (dalla Ripartizione del reddito: le spese fatte dentro un conto di destinazione). */
  notacc?: string; type?: string; from?: string; to?: string; category?: string; account?: string; card?: string; label?: string; min?: string; max?: string; trip?: string; currency?: string;
  /** Paese dove eri (da Statistiche › Paesi): vale solo con un periodo, per non ricalcolare tutto lo storico. */
  country?: string;
  /** Il nome esatto di un negozio, dalla sua scheda e da «Da chi arrivano». */
  merchant?: string }
interface Summary { count: number; spent: number; income: number; missing_fx?: number }
/** `currency`: valuta di totali e netti (quella di visualizzazione, o euro se il suo cambio manca). */
interface MovementPage { items: Tx[]; summary?: Summary; day_net: Record<string, number>; currency?: string }
interface Trip { id: string; name: string; start_date: string; end_date: string }

const TYPES: Array<[string, string]> = [['', 'Tutti'], ['expense', 'Spese'], ['income', 'Entrate'], ['transfer', 'Tra conti']];

/** Periodo passato nell'indirizzo (#/movimenti/<categoria>?from=…&to=…), dalle Statistiche (caso 26). */
export function hashFilters(hash: string): Filters {
  const q = new URLSearchParams(hash.split('?')[1] ?? '');
  const day = (k: string) => (/^\d{4}-\d{2}-\d{2}$/.test(q.get(k) ?? '') ? q.get(k)! : undefined);
  // Dalle Statistiche: tipo della vista (caso 257) e categoria esatta, senza figlie (caso 256).
  // Dalla Ripartizione del reddito anche i giroconti del periodo (#/movimenti?type=transfer&from=…&to=…).
  const type = ['expense', 'income', 'transfer'].includes(q.get('type') ?? '') ? q.get('type')! : undefined;
  const exact = q.get('exact') === '1' ? '1' : undefined;
  const notacc = q.get('notacc')?.trim() || undefined;
  return Object.fromEntries(Object.entries({ from: day('from'), to: day('to'), type, exact, notacc,
    counted: type === 'expense' && q.get('counted') === '1' ? '1' : undefined,
    card: q.get('card') || undefined, account: q.get('account') || undefined, merchant: q.get('merchant') || undefined }).filter(([, v]) => v)) as Filters;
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
  return from ? `${dayWith('dal', from)}${a}` : `fino ${dayWith('al', to!)}${b}`;
}

function movementQuery(search: string, filters: Filters) {
  const params = new URLSearchParams({ day_net: '1' });
  // Netto, totali e filtro per importo nella valuta in cui si vedono le righe (caso 35).
  if (displayCurrency() !== 'EUR') { params.set('dcur', displayCurrency()); params.set('today', localDay()); }
  if (search) params.set('q', search);
  if (filters.type === 'expense' && filters.counted) params.set('counted','1');
  for (const key of ['type', 'from', 'category', 'exact', 'account', 'notacc', 'card', 'label', 'trip', 'currency', 'merchant'] as const) {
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
    /** Da tastiera: la riga scelta con le frecce. */
    click: (row: HTMLElement) => { const a = row as HTMLAnchorElement; if (a.hash?.startsWith('#/m/')) move(decodeURIComponent(a.hash.slice(4))); },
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
let lastList: { key: string; q: string; count: number; filters: Filters; look: string | null } | null = null;

/** D1 restituisce al massimo 500 righe per volta. Quella in più dice se ce ne sono altre. */
const pagePath = (query: string, count: number, offset: number) => `/transactions?${query}&limit=${count + 1}&offset=${offset}`;

/** `hash`: l'indirizzo della pagina. `Detail`: la pagina del movimento, passata da App perché si carica a parte e non pesi sull'avvio. */
export function Movements({ category, hash: listKey, Detail }: { category?: string; hash: string; Detail: ComponentType<Parameters<typeof TxDetail>[0]> }) {
  const store = useStore();
  const [resume] = useState(() => (isReturning() && lastList?.key === listKey ? lastList : null));
  const [q, setQ] = useState(resume?.q ?? '');
  const [filters, setFilters] = useState<Filters>(() => resume?.filters ?? (category || listKey.includes('?') ? hashFilters(listKey) : readSaved()));
  const query = movementQuery(q.trim(), { ...filters, ...(category ? { category } : {}) });
  // Le prime righe sono già nella copia sul telefono: l'elenco si disegna con loro, senza passare da una pagina vuota.
  const [first] = useState(() => {
    const count = Math.min(499, Math.max(PAGE, resume?.count ?? 0));
    const page = resume && resume.count > count ? undefined : localNow(pagePath(query, count, 0)) as MovementPage | undefined;
    return page ? { query, count, page } : null;
  });
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Tx[] | null>(first?.page.items.slice(0, first.count) ?? null);
  const [details,setDetails] = useState(()=>readStored('local','ledgy-movement-details',true));
  const [summary, setSummary] = useState<Summary | null>(first?.page.summary ?? null);
  const [base, setBase] = useState(first?.page.currency ?? 'EUR');
  const [more, setMore] = useState(!!first && first.page.items.length > first.count);
  const [error, setError] = useState<string | null>(null);
  const cards = useApi<{ items: Array<{ name: string }> }>('/cards');
  const trips = useApi<{ items: Trip[] }>('/trips');
  // Icona degli abbonamenti accanto ai loro pagamenti.
  const recurring = useRecurring();
  const isSub = subscriptionTest(recurring.data?.confirmed ?? [], items ?? []);

  // «Seleziona»: gli id scelti, `null` quando i movimenti si aprono come sempre.
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [pickMonth, setPickMonth] = useState(false);
  const [busy, setBusy] = useState(false);
  // La riga di cui si sta scegliendo la categoria, toccata sull'icona (quarto giro, proposta 14).
  const [recategorize, setRecategorize] = useState<Tx | null>(null);
  const [net, setNet] = useState<Record<string, number>>(first?.page.day_net ?? {});
  const generation = useRef(0);
  const visibleCount = useRef(0);
  const resumeCount = useRef(Math.max(PAGE, resume?.count ?? 0));
  // Cosa è arrivato da solo dall'ultima volta. Tornando da un movimento è ancora la stessa visita.
  const [look] = useState(() => (resume ? resume.look : lastLook()));

  const remember = () => { lastList = { key: listKey, q: q.trim(), count: visibleCount.current, filters, look }; };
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
        const batch = Math.min(499, count - rows.length);
        const r = await api<MovementPage>(pagePath(query, batch, offset + rows.length));
        if (request !== generation.current) return;
        rows.push(...r.items.slice(0, batch));
        Object.assign(totals, r.day_net);
        if (r.summary) summary = r.summary;
        if (!offset && r.currency) setBase(r.currency);
        hasMore = r.items.length > batch;
      }
      visibleCount.current = offset + rows.length;
      remember();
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
  const drawn = useRef(first);
  useEffect(() => {
    const unsubscribe = onLocalChange(() => { void load(0, Math.max(PAGE, visibleCount.current)); });
    const leave = () => { unsubscribe(); ++generation.current; };
    // Tornando indietro si ricaricano le righe che c'erano (anche quelle arrivate scorrendo), una volta sola.
    const count = resumeCount.current;
    resumeCount.current = PAGE;
    // Disegnate dalla copia un attimo fa: si rileggono solo se intanto è cambiata, e senza svuotare l'elenco.
    const opened = drawn.current?.query === query ? drawn.current : null;
    drawn.current = null;
    if (opened) {
      visibleCount.current = items!.length;
      remember();
      if (localNow(pagePath(query, opened.count, 0)) !== opened.page) void load(0, opened.count);
      return leave;
    }
    visibleCount.current = 0;
    setItems(null);
    setMore(false);
    setSummary(null);
    setError(null);
    // Con un altro filtro o un'altra ricerca le righe scelte non si vedrebbero più: si ricomincia a scegliere.
    setPicked((p) => (p?.size ? new Set() : p));
    const timer = setTimeout(() => { void load(0, count); }, delay);
    return () => { clearTimeout(timer); leave(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
  // Le frecce del dettaglio seguono l'ordine che si vede qui.
  if (items) setOrder({ query, ids: days.flatMap((d) => byDay.get(d)!.map((t) => t.id)), more });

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
  if (filters.merchant) chips.push(['merchant', filters.merchant]);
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
  const whole = !filtering && !category;
  const arrived = arrivedSince(items ?? [], look);
  const fresh = new Set(arrived.map((t) => t.id));
  // Un'uscita può essere anche solo un'entrata: si scrive il verso di quello che è arrivato.
  const arrivedNet = arrived.reduce((sum, t) => sum + (t.type === 'transfer' ? 0 : t.amount_eur), 0);
  // Visto fin qui: quando si lascia la pagina o l'app, e solo se si guardava l'elenco intero.
  const seen = useRef<Tx[] | null>(null);
  seen.current = whole ? items : null;
  useEffect(() => {
    const note = () => { if (seen.current) looked(seen.current); };
    const hidden = () => { if (document.visibilityState === 'hidden') note(); };
    document.addEventListener('visibilitychange', hidden);
    return () => { document.removeEventListener('visibilitychange', hidden); note(); };
  }, []);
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
  // L'elenco continua da solo quando manca poco alla fine. Dopo un errore si riprova col pulsante, non all'infinito.
  const tail = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!more || busy || error || !tail.current || typeof IntersectionObserver === 'undefined') return;
    const near = new IntersectionObserver((seen) => { if (seen.some((x) => x.isIntersecting)) void load(visibleCount.current); }, { rootMargin: '900px' });
    near.observe(tail.current);
    return () => near.disconnect();
  }, [more, busy, error, load]);

  // Computer: le frecce scorrono l'elenco, e il dettaglio accanto le segue; Esc lo chiude (quarto giro, proposta 28).
  const wide = useWide();
  const list = useRef<HTMLDivElement>(null);
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    // In un campo del dettaglio il primo Esc lascia il campo, il secondo chiude.
    if (e.key === 'Escape' && e.target instanceof HTMLElement && e.target.matches('.side-panel :is(input, textarea)')) { e.target.blur(); return; }
    if (busyKeys(e)) return;
    if (e.key === 'Escape') { if (panel.side) { e.preventDefault(); panel.close(); } return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const rows = [...list.current?.querySelectorAll<HTMLElement>('.txrow') ?? []];
    const here = rows.findIndex((r) => r === document.activeElement);
    const at = here >= 0 ? here : rows.findIndex((r) => r.hasAttribute('aria-current'));
    // Prima freccia: si parte dalla prima riga che si vede.
    const to = at >= 0 ? at + (e.key === 'ArrowDown' ? 1 : -1) : rows.findIndex((r) => r.getBoundingClientRect().top > 60);
    if (!rows[to]) return;
    e.preventDefault();
    rows[to].focus();
    if (panel.side && !picked) panel.click(rows[to]);
  };
  useEffect(() => {
    if (!wide) return;
    const on = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [wide]);

  const months: Array<{ month: string; days: string[] }> = [];
  for (const day of days) {
    const month = day.slice(0, 7);
    if (months.at(-1)?.month !== month) months.push({ month, days: [] });
    months.at(-1)!.days.push(day);
  }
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
          <input className="input" type="search" aria-label="Cerca movimenti" title={wide ? 'Tasto /' : undefined} placeholder="Cerca negozio, nota, carta…" value={q} onChange={(e) => setQ(e.target.value)} />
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
      {whole && arrived.length > 0 && (
        <div className="arrived" role="status">
          <i aria-hidden="true" /><span className="grow"><b>{countOf(arrived.length, 'nuovo', 'nuovi')}</b> dall’ultima volta</span>
          {arrivedNet !== 0 && <b className="num money">{eur(arrivedNet, arrivedNet > 0)}</b>}
        </div>
      )}
      <div ref={list} className="movement-months" onClickCapture={(e) => {
        const row = picked ? null : (e.target as Element).closest?.('.category-icon')?.closest<HTMLAnchorElement>('a.txrow');
        const t = row && items?.find((x) => x.id === decodeURIComponent(row.hash.slice(4)));
        if (!t || t.type === 'transfer' || !pickable(t) || e.ctrlKey || e.metaKey || e.shiftKey) return;
        e.preventDefault();
        e.stopPropagation();
        setRecategorize(t);
      }}>
      {!items ? (error ? <button className="btn" onClick={() => load()}>Riprova</button> : <Loading />) : !items.length ? <p className="empty">Nessun movimento trovato.</p> : months.map((m) => (
        <section key={m.month} className="movement-month">
        {monthTotals && <MonthHead month={m.month} query={monthQuery(m.month)} money={money} onPick={() => setPickMonth(true)} />}
        {m.days.map((day) => (
        <section key={day} className="movement-day">
          <header className="row between">
            <h2><time dateTime={day}>{formatWhen(day, false, !monthTotals)}</time></h2>
            {/* Il netto del giorno è un'entrata o un'uscita: si legge col colore degli importi delle righe, non in nero
                (audit grafico del 12 dic 2026). Lo zero resta neutro. */}
            <span>Netto <strong className="num money" style={{ color: (net[day] ?? 0) > 0 ? 'var(--pos)' : (net[day] ?? 0) < 0 ? 'var(--neg)' : undefined }}>{money(net[day] ?? 0)}</strong></span>
          </header>
          <div className="movement-list">
            {byDay.get(day)!.map((t) => <TxRow key={t.id} t={t} inMovements detailed={details} sub={isSub(t)} fresh={fresh.has(t.id)} current={panel.side?.id === t.id}
              pick={picked ? { on: picked.has(t.id), locked: !pickable(t), toggle: () => setPicked((p) => { const n = new Set(p); if (!n.delete(t.id)) n.add(t.id); return n; }) } : undefined} />)}
          </div>
        </section>
        ))}
        </section>
      ))}
      </div>
      {recategorize && <CategorySheet subject={recategorize} value={recategorize.category_id} kind={recategorize.type === 'income' ? 'income' : 'expense'} onClose={() => setRecategorize(null)}
        onPick={(id) => {
          setRecategorize(null);
          if (id !== recategorize.category_id || recategorize.status === 'review') chooseLater(recategorize, id, store.catName(id), store.toast);
        }} />}
      {picked && <BulkBar items={chosen} total={money(chosen.reduce((sum, t) => sum + displayValue(t, base === displayCurrency() ? base : null, draftUnit().perEur), 0))}
        onAll={() => setPicked(new Set((items ?? []).filter(pickable).map((t) => t.id)))} onKeep={(ids) => setPicked(ids && new Set(ids))}
        // Il dettaglio accanto non resta aperto su un movimento che non c'è più.
        onDelete={(ids) => { if (panel.side && ids.includes(panel.side.id)) panel.close(); }} />}
      {pickMonth && <MonthSheet value={oneMonth ? filters.from!.slice(0, 7) : null} onClose={() => setPickMonth(false)}
        onPick={(m) => { setPickMonth(false); if (m) { const r = monthRange(m); setFilters({ ...filters, from: r.from, to: r.to }); } else drop('period'); }} />}
      {more && <button ref={tail} className="btn" disabled={busy} onClick={() => load(visibleCount.current)}>Carica altri</button>}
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

/**
 * Inizio di un mese nell'elenco: quanto è uscito e quanto è entrato, con gli stessi filtri delle righe sotto. Resta fermo in
 * alto finché si scorre il suo mese (quarto giro, proposta 13). Solo il mese: con ferma anche l'intestazione di ogni giorno
 * lo scorrimento costava circa dieci volte tanto.
 */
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
    <Sheet title="Vai al mese" label="Scegli il mese" onClose={onClose}
      footer={value && <button className="btn grow" onClick={() => onPick(null)}>Tutti i mesi</button>}>
        <div className="row between">
          <button className="iconbtn" aria-label="Anno prima" onClick={() => setYear(year - 1)}><Icon name="back" /></button>
          <h3 className="h2" aria-live="polite">{year}</h3>
          <button className="iconbtn" aria-label="Anno dopo" disabled={year >= Number(now.slice(0, 4))} onClick={() => setYear(year + 1)}><Icon name="next" /></button>
        </div>
        <div className="month-grid">
          {MONTH_NAMES.map((name, i) => {
            const m = `${year}-${pad(i + 1)}`;
            return <button key={m} className="btn" aria-pressed={m === value} disabled={m > now} onClick={() => onPick(m)}>{name}</button>;
          })}
        </div>
    </Sheet>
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
    <Sheet title="Filtri" onClose={onClose} footer={<>
      <button className="btn grow" onClick={() => setF({})}>Azzera</button>
      <button className="btn primary grow" disabled={!!amountError}
        onClick={() => onApply(Object.fromEntries(Object.entries(f).filter(([k, v]) => v && (k !== 'country' || f.from))) as Filters)}>Mostra</button>
    </>}>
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
    </Sheet>
  );
}
