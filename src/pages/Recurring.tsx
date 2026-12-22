// Abbonamenti (spese ricorrenti): proposte dall'app (tu confermi o scarti) e quelli confermati, con lo stato dell'addebito
// di adesso, la prossima data e i totali; «È il rinnovo di…?» per i pagamenti con un nome simile.
import { fxMissing } from '../../shared/review';
import { useState } from 'react';
import { parseTypedAmount } from '../../shared/money';
import { everyLabel, FREQUENCIES, leftThisMonth, nextDate, subscriptionMatcher, type SubscriptionState } from '../../shared/recurring';
import { daysBetween } from '../../shared/time';
import { api, ApiError, type Tx } from '../api';
import { Icon } from '../icons';
import { useApi, useStore } from '../store';
import { AccountOptions, CategoryIcon, CategorySelect, ErrorBox, Loading, SheetDialog, TopBar } from '../ui';
import { draftUnit, eur, formatDayShort, onDay, formatMoney, localDay, unitToEur, countOf } from '../util';

type Period = 'week' | 'month' | 'year';
/** `day`: giorno del mese della serie quando la data proposta non è il suo (il 31, proposto il 28 febbraio); si rimanda com'è. */
export interface Suggestion { merchant: string; period: Period; every: number; amount_eur: number; last_date: string; next_date: string; count: number; category_id: string | null; day?: number }
export interface Confirmed {
  id: string; merchant: string; category_id: string | null; amount_eur: number; amount?: number | null; currency?: string | null; period: Period; every: number;
  last_date: string | null; next_date: string | null; late: boolean; new_amount: number | null; new_amount_original?: number | null; new_currency?: string | null;
  per_month: number; per_year?: number; auto_add?: number | boolean; account_id?: string | null;
  /** Addebito di adesso: pagato, da pagare, in ritardo, prossimo. */
  state?: SubscriptionState; day?: number | null; skipped?: string[]; paid_on_skip?: boolean;
  /** Ultimo pagamento riconosciuto (collegamento) e se è la copia registrata da Ledgy. */
  last_id?: string | null; last_auto?: boolean;
  /** Giorno della copia di Ledgy tolta perché è arrivata la spesa vera (ultimi 60 giorni). */
  replaced?: string | null;
}
/** «È il rinnovo di…?»: un pagamento recente con un nome simile a quello di un abbonamento. */
export interface RenewalCheck { id: string; merchant: string; tx_id: string; tx_merchant: string; day: string; amount_eur: number; amount: number | null; currency: string | null }
export interface RecurringData { confirmed: Confirmed[]; suggestions: Suggestion[]; per_month: number; per_year?: number; dismissed: number; checks?: RenewalCheck[] }

/**
 * Il movimento è il pagamento di un abbonamento confermato? Stesso nome e importo simile, come nella pagina Abbonamenti
 * (un acquisto diverso nello stesso negozio no). Per l'icona nell'elenco dei movimenti.
 */
export function subscriptionTest(confirmed: Confirmed[], rows: Tx[] = []): (t: Tx) => boolean {
  const isSubscription = subscriptionMatcher(confirmed.map((c) => ({ ...c, amount: c.amount ?? null, currency: c.currency ?? null })));
  // Una spesa divisa è un pagamento solo: ogni quota si confronta col totale delle quote, come nella pagina Abbonamenti e
  // nei Paesi (caso 326: l'icona c'era sulla quota da 60 € e non su quella da 40 €).
  const groups = new Map<string, { amount: number; amount_eur: number; missing: boolean }>();
  for (const t of rows) {
    if (!t.split_group) continue;
    const g = groups.get(t.split_group) ?? { amount: 0, amount_eur: 0, missing: false };
    groups.set(t.split_group, { amount: g.amount + t.amount, amount_eur: g.amount_eur + t.amount_eur, missing: g.missing || fxMissing(t) });
  }
  return (t) => {
    if (t.type !== 'expense') return false;
    const g = t.split_group ? groups.get(t.split_group) : undefined;
    return isSubscription(t.merchant, g
      ? { amount_eur: g.amount_eur, amount: g.amount, currency: t.currency, fx_missing: g.missing ? 1 : 0 }
      : { amount_eur: t.amount_eur, amount: t.amount, currency: t.currency, fx_missing: fxMissing(t) ? 1 : 0 });
  };
}

export function useRecurring(enabled = true) {
  const store = useStore();
  return useApi<RecurringData>(enabled ? `/recurring?today=${localDay()}` : null, [store.review_count]);
}

/**
 * Il server ha rifiutato perché la scheda era vecchia (409): il contratto è stato confermato, o la spesa cambiata, da
 * un'altra sessione. Non c'è niente da riprovare: si dice perché e si rilegge (audit del 19 dic 2026).
 */
const isStale = (e: unknown) => e instanceof ApiError && e.status === 409;

/** Riquadro "Sembra un abbonamento": Sì / No. */
export function SuggestionCard({ s, onDone }: { s: Suggestion; onDone: () => void }) {
  const store = useStore();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Un errore resta vicino ai pulsanti e si può riprovare (caso 87).
  const answer = async (status: 'confirmed' | 'dismissed') => {
    setError(null);
    setBusy(true);
    try {
      await api('/recurring', { method: 'POST', json: { ...s, status } });
      store.toast(status === 'confirmed' ? `${s.merchant}: spesa ricorrente` : `${s.merchant}: non te la propongo più`);
      onDone();
    } catch (e) {
      if (isStale(e)) { store.toast((e as Error).message); store.refresh().catch(() => {}); onDone(); return; }
      setError(`${(e as Error).message}. Riprova.`);
    } finally {
      setBusy(false);
    }
  };
  return (
    // Nome in grassetto da solo, importo e storia sotto, pulsanti allineati al testo: a tutta larghezza erano
    // un muro verde, e a destra lasciavano la proposta sparsa su tutta la scheda (12 dic 2026).
    <div className="suggestion">
      <CategoryIcon id={s.category_id} size={36} />
      <div className="stack" style={{ gap: 3, minWidth: 0 }}>
        <span style={{ fontWeight: 650 }}>{s.merchant}</span>
        <span className="muted" style={{ fontSize: 13 }}>
          <span className="num money">{eur(-s.amount_eur)}</span> {everyLabel(s.period, s.every)} · {s.count} volte, l’ultima {onDay(s.last_date)}
        </span>
        <ErrorBox error={error} />
        <div className="row" style={{ gap: 8, marginTop: 5 }}>
          <button className="btn primary small" disabled={busy} onClick={() => answer('confirmed')}>Sì, è ricorrente</button>
          <button className="btn small" disabled={busy} onClick={() => answer('dismissed')}>No</button>
        </div>
      </div>
    </div>
  );
}

/** Stato dell'addebito di adesso, detto in una riga: pagato (con il collegamento alla spesa), da pagare, in ritardo, in arrivo. */
function StateLine({ c }: { c: Confirmed }) {
  const next = c.next_date ? formatDayShort(c.next_date) : null;
  switch (c.state) {
    case 'paid':
      return (
        <span className="row wrap" style={{ gap: 6, fontSize: 13 }}>
          <span className="chip ok"><Icon name="check" size={12} />{c.last_id
            ? <a href={`#/m/${encodeURIComponent(c.last_id)}`} style={{ color: 'inherit' }}>Pagato {onDay(c.last_date!)}</a>
            : <>Pagato {onDay(c.last_date!)}</>}</span>
          {c.last_auto && <span className="muted">registrato da Ledgy</span>}
          {next && <span className="muted">· prossimo {next}</span>}
        </span>
      );
    case 'due':
      return <span className="chip">{c.auto_add ? `Lo registra Ledgy: previsto ${onDay(c.next_date!)}` : `Da pagare: previsto ${onDay(c.next_date!)}`}</span>;
    case 'late':
      return <span className="chip warn">In ritardo: era previsto {onDay(c.next_date!)}. È finito o è cambiato?</span>;
    case 'upcoming':
      return <span className="muted" style={{ fontSize: 13 }}>Prossimo addebito {next}</span>;
    default:
      return c.late ? <span className="chip warn">Non è arrivata: è finita o è cambiata?</span> : null;
  }
}

/** «È il rinnovo di Netflix?»: un pagamento recente con un nome simile. Sì lo unisce all'abbonamento (niente doppioni). */
function RenewalCard({ c, onDone }: { c: RenewalCheck; onDone: () => void }) {
  const store = useStore();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const answer = async (answer: 'yes' | 'no') => {
    setError(null);
    setBusy(true);
    try {
      const r = await api<{ merged?: boolean; replaced?: boolean }>(`/recurring/${encodeURIComponent(c.id)}/link`, { method: 'POST', json: { tx_id: c.tx_id, answer } });
      store.toast(answer === 'no' ? `Va bene: «${c.tx_merchant}» non è ${c.merchant}`
        : r.replaced ? `${c.merchant}: pagato. Ledgy ha tolto la sua copia, così non conta due volte`
        : r.merged ? `${c.merchant}: pagato. Anche le prossime spese «${c.tx_merchant}» prendono questo nome`
        : `${c.merchant}: pagato`);
      onDone();
      if (answer === 'yes') store.refresh().catch(() => {});
    } catch (e) {
      if (isStale(e)) { store.toast((e as Error).message); store.refresh().catch(() => {}); onDone(); return; }
      setError(`${(e as Error).message}. Riprova.`);
    } finally {
      setBusy(false);
    }
  };
  const amount = c.amount != null && c.currency ? formatMoney(Math.abs(c.amount), c.currency) : eur(-c.amount_eur);
  return (
    <div className="stack" style={{ gap: 8 }}>
      <span style={{ fontWeight: 600 }}>È il rinnovo di {c.merchant}?</span>
      <a href={`#/m/${encodeURIComponent(c.tx_id)}`} className="muted" style={{ fontSize: 14 }}>
        {c.tx_merchant} · <span className="num money">{amount}</span> · {formatDayShort(c.day)}
      </a>
      <ErrorBox error={error} />
      <div className="row" style={{ gap: 8 }}>
        <button className="btn grow" disabled={busy} onClick={() => answer('no')}>No</button>
        <button className="btn primary grow" disabled={busy} onClick={() => answer('yes')}>Sì, è il rinnovo</button>
      </div>
    </div>
  );
}

/** «oggi», «domani», «fra 3 giorni»: quando arriva un addebito. Una data passata non dice niente (lo dice il suo avviso). */
export function whenDue(date: string | null, today = localDay()): string {
  if (!date || date < today) return '';
  const n = daysBetween(today, date);
  return n === 0 ? 'oggi' : n === 1 ? 'domani' : `fra ${n} giorni`;
}

/** I tre blocchi dell'elenco, con il loro totale: quelli da verificare, quelli di questo mese e quelli dopo. */
export function subscriptionGroups<T extends Pick<Confirmed, 'state' | 'next_date' | 'amount_eur' | 'period' | 'every' | 'skipped'>>(subs: T[], today = localDay()): Array<{ key: 'check' | 'month' | 'later'; items: T[]; total: number }> {
  const sum = (items: T[]) => items.reduce((n, c) => n + Math.abs(c.amount_eur), 0);
  const check = subs.filter(needsCheck), rest = subs.filter((c) => !needsCheck(c));
  const month = rest.filter((c) => c.next_date && c.next_date.slice(0, 7) <= today.slice(0, 7)), later = rest.filter((c) => !month.includes(c));
  return [
    { key: 'check' as const, items: check, total: sum(check) },
    // Un settimanale conta ogni volta che arriva, come nel totale in alto.
    { key: 'month' as const, items: month, total: leftThisMonth(month, today).total },
    { key: 'later' as const, items: later, total: sum(later) },
  ].filter((g) => g.items.length > 0);
}

function needsCheck(c: Pick<Confirmed, 'state'>) {
  return c.state === 'due' || c.state === 'late';
}

export function Recurring() {
  const store = useStore();
  const r = useRecurring();
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [exception, setException] = useState<{ id: string; date: string; skip: boolean; name: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [allSuggestions, setAllSuggestions] = useState(false);
  // Il cambio si fissa all’apertura del modulo (casi 286, 306).
  const [unit, setUnit] = useState(draftUnit);
  if (r.error) return <div className="stack"><TopBar backTo="/altro" /><ErrorBox error={r.error} /></div>;
  if (!r.data) return <Loading error={r.error} />;
  const d = r.data;
  const act = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); r.reload(); } catch (e) { setError((e as Error).message); } };
  const due = d.confirmed.filter(needsCheck);
  const perYear = d.per_year ?? d.per_month * 12;
  const left = leftThisMonth(d.confirmed, localDay());
  const month = new Date(`${localDay()}T12:00:00`).toLocaleDateString('it-IT', { month: 'long' });
  const stillIn = `Ancora ${/^a/.test(month) ? 'ad' : 'a'} ${month}`;
  const showSuggestions = allSuggestions || !d.confirmed.length;
  return (
    <div className={`stack finance-page ${store.discreet ? 'discreet' : ''}`}>
      <TopBar backTo="/altro" title="Abbonamenti" heading right={!adding &&
        <button className="btn primary finance-action" aria-label="Aggiungi un abbonamento o una spesa fissa" onClick={() => { setUnit(draftUnit()); setAdding(true); }}>
          <Icon name="plus" size={17} />Aggiungi
        </button>} />
      <ErrorBox error={error} />
      <AddRecurring open={adding} unit={unit} onClose={() => setAdding(false)} onDone={r.reload} />
      {d.confirmed.length > 0 && (
        <section className="card finance-card subscription-totals" aria-label="Totale degli abbonamenti">
          {due.length > 0 && <div className="context-banner">
            <span>In scadenza o già scaduti</span>
            <small>{due.length} {due.length === 1 ? 'addebito' : 'addebiti'} senza riscontro</small>
            <b className="num money">{eur(due.reduce((sum, c) => sum + Math.abs(c.amount_eur), 0))}</b>
          </div>}
          <div className="subscription-left"><span>{stillIn}</span><b className="num money">{eur(left.total)}</b>
            <small>{left.count ? countOf(left.count, 'addebito da arrivare', 'addebiti da arrivare') : 'Tutto pagato'}</small></div>
          <div><span>Al mese</span><b className="num money">{eur(-d.per_month)}</b></div>
          <div><span>All’anno</span><b className="num money">{eur(-perYear)}</b></div>
        </section>
      )}
      {(d.checks?.length ?? 0) > 0 && (
        <section className="card warn">
          <h2 className="h2">Da controllare</h2>
          {d.checks!.map((c) => <RenewalCard key={`${c.id}:${c.tx_id}`} c={c} onDone={r.reload} />)}
        </section>
      )}
      {d.confirmed.length > 0 ? (
        subscriptionGroups(d.confirmed).map((group) => <section key={group.key} className={`card finance-card ${group.key === 'check' ? 'due-list' : ''}`}>
          <div className="row between"><h2 className="h2">{group.key === 'check' ? 'Da verificare' : group.key === 'month' ? stillIn : 'Più avanti'}</h2><b className="num money muted">{eur(group.total)}</b></div>
          <div className="subscription-columns" aria-hidden="true"><span>Scadenza</span><span>Abbonamento</span><span>Importo</span></div>
          <div>{group.items.map((c) => {
            const amount = eur(-c.amount_eur);
            const [day, month] = c.next_date ? formatDayShort(c.next_date).split(' ') : ['—', ''];
            return (
              <details key={c.id} className="subscription-row" data-wide={amount.length > 12}>
                <summary>
                  <time className="subscription-date" dateTime={c.next_date ?? undefined} aria-label={c.next_date ? `Scadenza ${formatDayShort(c.next_date)} ${c.next_date.slice(0, 4)}` : 'Scadenza sconosciuta'}>
                    <b>{day}</b><small>{month}</small>
                  </time>
                  <span className="subscription-name"><CategoryIcon id={c.category_id} size={32} />
                    <span><b>{c.merchant}</b><small>{[whenDue(c.next_date), c.period === 'month' && c.every === 1 ? '' : everyLabel(c.period, c.every),
                      c.state === 'paid' && c.last_date ? `pagato ${onDay(c.last_date)}${c.last_auto ? ', registrato da Ledgy' : ''}` : ''].filter(Boolean).join(' · ')}</small>
                      {c.state !== 'paid' && c.state !== 'upcoming' && <StateLine c={c} />}
                      {c.skipped?.filter(date => date >= localDay()).map(date => <small key={date}>Saltata {onDay(date)}</small>)}
                      {c.paid_on_skip && <small className="finance-warning">Pagamento ricevuto vicino alla rata saltata. Verifica la spesa.</small>}
                      {c.new_amount != null && <small className="finance-warning">Prezzo da verificare</small>}
                    </span>
                  </span>
                  <b className="subscription-amount num money">{amount}</b>
                  <span className="disclosure-chevron" aria-hidden="true" />
                </summary>
                <div className="subscription-edit">
                  {c.state === 'paid' && <StateLine c={c} />}
                  <span className="row wrap" style={{ gap: 6, fontSize: 13 }}>
                    <select className="chip" style={{ border: 0, font: 'inherit', fontSize: 13 }} aria-label={`Ogni quanto: ${c.merchant}`} value={`${c.period}:${c.every}`}
                      onChange={(e) => { const [period, every] = e.target.value.split(':'); act(() => api(`/recurring/${c.id}`, { method: 'PUT', json: { period, every: Number(every) } })); }}>
                      {FREQUENCIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </select>
                    <select className="chip" style={{ border: 0, font: 'inherit', fontSize: 13 }} aria-label={`Come la paghi: ${c.merchant}`} value={c.auto_add ? 'auto' : 'card'}
                      onChange={(e) => act(() => api(`/recurring/${c.id}`, { method: 'PUT', json: { auto_add: e.target.value === 'auto' } }))}>
                      <option value="card">Dalla carta</option>
                      <option value="auto">Automatico</option>
                    </select>
                  </span>
                  {!!c.auto_add && c.next_date && c.next_date > localDay() &&
                    <button className="btn" onClick={() => setException({ id: c.id, name: c.merchant, date: c.next_date!, skip: true })}>Salta {onDay(c.next_date)}</button>}
                  {c.skipped?.filter(date => date > localDay()).map(date =>
                    <button className="btn" key={date} onClick={() => setException({ id: c.id, name: c.merchant, date, skip: false })}>Ripristina {onDay(date)}</button>)}
                  {c.replaced && (
                    <span className="muted" style={{ fontSize: 13 }}>
                      Il {formatDayShort(c.replaced)} è arrivata la spesa vera: Ledgy ha tolto la sua copia, così non conta due volte.
                    </span>
                  )}
                  {c.new_amount != null && (
                    <span className="row wrap" style={{ gap: 6, fontSize: 13 }}>
                      <span style={{ color: 'var(--warn)' }}>L’ultima volta {eur(-c.new_amount)}: è cambiato il prezzo?</span>
                      <button className="btn small" onClick={() => act(() => api(`/recurring/${c.id}`, { method: 'PUT', json: { amount_eur: c.new_amount, amount: c.new_amount_original ?? null, currency: c.new_currency ?? null } }))}>Aggiorna</button>
                    </span>
                  )}
                  <button className="btn" aria-label={`Non è più ricorrente: ${c.merchant}`} onClick={() => act(() => api(`/recurring/${c.id}`, { method: 'DELETE' }))}>Non è più ricorrente</button>
                </div>
              </details>
            );
          })}</div>
        </section>)
      ) : !d.suggestions.length && <p className="empty">Nessun abbonamento per ora. Usa Aggiungi o apri il dettaglio di un movimento.</p>}
      {/* Una riga sotto l'elenco (F4): le proposte davanti spingevano fuori schermo gli abbonamenti veri. */}
      {d.suggestions.length > 0 && (showSuggestions ? (
        <section className="card warn">
          <h2 className="h2">Sembrano abbonamenti</h2>
          {d.suggestions.map((s) => <SuggestionCard key={s.merchant} s={s} onDone={r.reload} />)}
        </section>
      ) : (
        <button className="card suggestion-line" onClick={() => setAllSuggestions(true)}>
          <Icon name="repeat" size={19} /><span className="grow">{d.suggestions.length === 1 ? `${d.suggestions[0].merchant} sembra un abbonamento` : `${d.suggestions.length} spese sembrano abbonamenti`}</span><b>Controlla</b>
        </button>
      ))}
      {exception && <SheetDialog label={exception.skip ? 'Salta una rata' : 'Ripristina una rata'} onClose={() => !saving && setException(null)}>
        <div className="stack">
          <h2 className="h2">{exception.name} · {formatDayShort(exception.date)} {exception.date.slice(0, 4)}</h2>
          <div>{exception.skip ? 'Ledgy salterà solo questa registrazione automatica.' : 'Ledgy registrerà di nuovo questa rata alla scadenza.'} Il contratto resta invariato. I pagamenti reali verranno comunque registrati.</div>
          <button disabled={saving} className="btn primary" onClick={async () => {
            setSaving(true);
            await act(() => api(`/recurring/${exception.id}/skip`, { method: 'PUT', json: { date: exception.date, skip: exception.skip } }));
            setException(null); setSaving(false);
          }}>Conferma su Ledgy</button>
          <button disabled={saving} className="btn" onClick={() => setException(null)}>Annulla</button>
        </div>
      </SheetDialog>}
      <details className="subscription-help"><summary>Come funzionano gli abbonamenti</summary>
        <p>Ledgy propone un abbonamento se lo stesso negozio torna almeno 3 volte con importo simile e a intervalli regolari. Decidi tu se lo è.</p>
        <p>«Dalla carta» aspetta la notifica della carta. Con «Automatico» (PayPal, bonifico, contanti…), Ledgy registra la spesa il giorno previsto. Se arriva anche la spesa vera, tiene quella e toglie la sua copia.</p>
      </details>
    </div>
  );
}

/** Aggiunta a mano: un abbonamento o una spesa fissa anche senza movimenti registrati. */
function AddRecurring({ open, unit, onClose, onDone }: { open: boolean; unit: ReturnType<typeof draftUnit>; onClose: () => void; onDone: () => void }) {
  const store = useStore();
  const [f, setF] = useState({ merchant: '', amount: '', freq: 'month:1', next: localDay(), category: null as string | null, auto: false, account: null as string | null });
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setError(null);
    // Stessa lettura degli altri campi: «9,999» in euro è un decimale di troppo, non 9.999 € al mese (audit del 22 dic).
    const v = parseTypedAmount(f.amount, unit.currency);
    if (!f.merchant.trim()) { setError('Scrivi il nome (es. Netflix): è anche il negozio delle spese future'); return; }
    if (!v || v <= 0) { setError(f.amount.trim() ? `«${f.amount.trim()}» non è un importo in ${unit.currency}` : 'Scrivi l’importo'); return; }
    const [period, every] = f.freq.split(':');
    try {
      await api('/recurring', { method: 'POST', json: {
        new: true, merchant: f.merchant.trim(), period, every: Number(every), amount_eur: unitToEur(Math.round(v * 1000), unit), amount: Math.round(v * 1000), currency: unit.currency,
        category_id: f.category, next_date: f.next, status: 'confirmed', auto_add: f.auto, account_id: f.auto ? f.account : null,
      } });
      store.toast(`${f.merchant.trim()}: aggiunta`);
      setF({ merchant: '', amount: '', freq: 'month:1', next: localDay(), category: null, auto: false, account: null });
      onClose();
      onDone();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  if (!open) return null;
  return (
    <section className="card">
      <h2 className="h2">Nuovo abbonamento o spesa fissa</h2>
      <label className="field"><span>Nome (come appare nelle spese)</span><input autoFocus className="input" value={f.merchant} onChange={(e) => setF({ ...f, merchant: e.target.value })} placeholder="Es. Netflix, Affitto villa, Assicurazione" /></label>
      <div className="row" style={{ gap: 8 }}>
        <label className="field grow"><span>Importo ({unit.currency})</span><input className="input num" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></label>
        <label className="field grow"><span>Ogni quanto</span>
          <select className="input" value={f.freq} onChange={(e) => setF({ ...f, freq: e.target.value })}>{FREQUENCIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        </label>
      </div>
      <label className="field"><span>Prossimo addebito</span><input className="input" type="date" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} /></label>
      <span className="label">Categoria</span>
      <CategorySelect value={f.category} kind="expense" onChange={(v) => setF({ ...f, category: v })} />
      <PayModeChoice auto={f.auto} onChange={(auto) => setF({ ...f, auto })} account={f.account} onAccount={(account) => setF({ ...f, account })} />
      <ErrorBox error={error} />
      <div className="row" style={{ gap: 8 }}>
        <button className="btn grow" onClick={onClose}>Annulla</button>
        <button className="btn primary grow" onClick={save}>Aggiungi</button>
      </div>
    </section>
  );
}

/** Come si paga una ricorrente: scelta del pannello, uguale nel dettaglio e nell'aggiunta a mano. */
export function PayModeChoice({ auto, onChange, account, onAccount }: { auto: boolean; onChange: (auto: boolean) => void; account: string | null; onAccount: (id: string | null) => void }) {
  return (
    <div className="stack" style={{ gap: 6 }}>
      <span className="label">Come la paghi?</span>
      <button type="button" className="sheet-option" aria-pressed={!auto} onClick={() => onChange(false)} style={{ display: 'grid', gap: 2 }}>
        <span>Dalla carta</span>
        <span className="muted" style={{ fontSize: 13, fontWeight: 400 }}>La paghi con una carta che Ledgy legge: aspetta la notifica. Se l’addebito arriva qualche giorno prima o dopo, resta una spesa sola.</span>
      </button>
      <button type="button" className="sheet-option" aria-pressed={auto} onClick={() => onChange(true)} style={{ display: 'grid', gap: 2 }}>
        <span>Automatico</span>
        <span className="muted" style={{ fontSize: 13, fontWeight: 400 }}>La paghi in un altro modo (PayPal, bonifico, contanti…): Ledgy la registra da sola il giorno previsto. Se poi arriva anche la spesa vera, tiene quella e toglie la sua.</span>
      </button>
      {auto && (
        <label className="field"><span>Conto da cui esce</span>
          <select className="input" value={account ?? ''} onChange={(e) => onAccount(e.target.value || null)}>
            <option value="">Conto principale</option>
            <AccountOptions />
          </select>
        </label>
      )}
    </div>
  );
}

interface RecurringOf { id: string; period: Period; every: number; status: string; auto_add: boolean; account_id: string | null; next_date: string | null; day?: number | null }

/** Riga nel dettaglio di un movimento: tocchi e scegli se è ricorrente, ogni quanto, la prossima data e come la paghi. */
export function RecurringRowForTx({ t }: { t: { id: string; merchant: string; amount: number; currency: string; amount_eur: number; category_id: string | null; account_id: string | null; card: string | null; source: string; occurred_at: string } }) {
  const store = useStore();
  const st = useApi<{ item: RecurringOf | null }>(t.merchant ? `/recurring/of/${encodeURIComponent(t.merchant)}?today=${localDay()}` : null);
  const [open, setOpen] = useState(false);
  const item = st.data?.item?.status === 'confirmed' ? st.data.item : null;
  const label = item ? FREQUENCIES.find(([k]) => k === `${item.period}:${item.every ?? 1}`)?.[1] ?? 'Sì' : 'No';
  return (
    <>
      <button type="button" className="lrow" onClick={() => setOpen(true)} aria-label="Spesa ricorrente">
        <span className="lrow-ic"><Icon name="repeat" size={18} /></span>
        <span className="lrow-label grow" style={{ textAlign: 'left' }}>Ricorrente</span>
        <span className="muted" style={{ textAlign: 'right' }}>{label}{item?.auto_add ? ' · da sola' : ''}</span>
        <Icon name="next" size={18} />
      </button>
      {open && (st.data || !t.merchant) && <RecurringSheet t={t} item={item} onClose={() => setOpen(false)} onSaved={() => { setOpen(false); st.reload(); store.refresh(); }} />}
    </>
  );
}

function RecurringSheet({ t, item, onClose, onSaved }: { t: Parameters<typeof RecurringRowForTx>[0]['t']; item: RecurringOf | null; onClose: () => void; onSaved: () => void }) {
  const store = useStore();
  const day = t.occurred_at.slice(0, 10);
  const [freq, setFreq] = useState(item ? `${item.period}:${item.every ?? 1}` : 'month:1');
  const [period0, every0] = freq.split(':');
  const [next, setNext] = useState(item?.next_date ?? nextDate(day, period0 as Period, Number(every0)));
  const [touched, setTouched] = useState(!!item);
  // Data scritta a mano in questo pannello: il giorno del mese lo decide lei. Una data solo proposta, o già salvata e non
  // toccata, parte con il giorno che rappresenta: pagato il 31 gennaio il pannello propone il 28 febbraio, e senza il 31
  // l'abbonamento restava al 28 per sempre (B1, PR 19 ripresa il 20 dic 2026).
  const [picked, setPicked] = useState(false);
  // Pagata con una carta letta da Ledgy (notifica) → aspetta la notifica; altrimenti la propone da sola.
  const [auto, setAuto] = useState(item ? item.auto_add : !(t.source === 'capture' || t.card));
  const [account, setAccount] = useState<string | null>(item?.account_id ?? t.account_id);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState(t.merchant);
  const changeFreq = (v: string) => {
    setFreq(v);
    const [p, e] = v.split(':');
    if (!touched) setNext(nextDate(day, p as Period, Number(e)));
  };
  const save = async () => {
    setError(null);
    const [period, every] = freq.split(':');
    const merchant = name.trim();
    if (!merchant) { setError('Scrivi il nome (es. Netflix, Internet): è quello delle spese future'); return; }
    // Giorno del mese della data, se nessuno l'ha scritta a mano: quello già salvato per la data arrivata dal server,
    // quello del pagamento aperto per la data proposta da lui. Il server lo tiene solo se la data è proprio quel giorno
    // accorciato dal mese; le settimanali non lo usano.
    const dayOfMonth = picked || period === 'week' ? undefined : item?.next_date ? item.day ?? undefined : Number(day.slice(8, 10));
    try {
      // Già ricorrente: si cambiano solo frequenza, data, modo e conto; prezzo e categoria restano quelli attuali,
      // anche se il dettaglio aperto è una fattura vecchia (caso 84).
      if (item) await api(`/recurring/${item.id}`, { method: 'PUT', json: { period, every: Number(every), next_date: next, day: dayOfMonth, auto_add: auto, account_id: auto ? account : null } });
      else await api('/recurring', { method: 'POST', json: {
        merchant, period, every: Number(every), amount_eur: t.amount_eur, amount: t.amount, currency: t.currency, category_id: t.category_id,
        status: 'confirmed', next_date: next, day: dayOfMonth, auto_add: auto, account_id: auto ? account : null,
      } });
      // Movimento senza negozio: il nome scelto diventa anche il suo. Dopo la ricorrente, non prima: se quel nome è già
      // di un altro contratto il server rifiuta, e la spesa non resta rinominata come lui (audit del 19 dic 2026).
      if (merchant !== t.merchant) await api(`/transactions/${t.id}`, { method: 'PUT', json: { merchant } });
      store.toast(`${merchant}: ricorrente, ${FREQUENCIES.find(([k]) => k === freq)?.[1].toLowerCase()}${auto ? ', la registra Ledgy' : ''}`);
      onSaved();
    } catch (e) { setError((e as Error).message); }
  };
  const remove = async () => {
    if (item) await api(`/recurring/${item.id}`, { method: 'DELETE' });
    store.toast(`${t.merchant}: non più ricorrente`);
    onSaved();
  };
  return (
    <SheetDialog label="Spesa ricorrente" onClose={onClose}>
      <div className="modal card sheet" role="dialog" aria-modal="true" aria-label="Spesa ricorrente" onClick={(e) => e.stopPropagation()} style={{ overflowY: 'auto', gap: 12 }}>
        <div className="row between"><h2 className="h2">Spesa ricorrente</h2><button className="btn ghost" onClick={onClose}>Chiudi</button></div>
        {t.merchant
          ? <span className="muted" style={{ fontSize: 14 }}>{t.merchant} · <span className="num money">{formatMoney(Math.abs(t.amount), t.currency)}</span></span>
          : <label className="field"><span>Nome (come appare nelle spese)</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Es. Netflix, Internet, Affitto" /></label>}
        <label className="field"><span>Ogni quanto</span>
          <select className="input" aria-label="Ogni quanto" value={freq} onChange={(e) => changeFreq(e.target.value)}>{FREQUENCIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        </label>
        <label className="field"><span>Prossimo addebito</span>
          <input className="input" type="date" aria-label="Prossimo addebito" value={next} onChange={(e) => { setNext(e.target.value); setTouched(true); setPicked(true); }} />
        </label>
        <PayModeChoice auto={auto} onChange={setAuto} account={account} onAccount={setAccount} />
        <ErrorBox error={error} />
        <button className="btn primary" onClick={save}>{item ? 'Salva' : 'È ricorrente'}</button>
        {item && <button className="btn ghost" style={{ color: 'var(--danger)' }} onClick={remove}>Non è più ricorrente</button>}
      </div>
    </SheetDialog>
  );
}
