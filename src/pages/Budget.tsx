// Budget mensile: un totale (il tetto) e, se vuoi, budget per categoria ritagliati dal totale.
// Quello che una categoria spende oltre il suo budget si toglie da "tutto il resto".
// Il totale può avere il riporto nell'anno (l'avanzo o lo sforamento passa al mese dopo, a gennaio si riparte) e una
// categoria può avere un budget annuale invece che mensile (scelte del proprietario, 8 dic 2026).
import { useState } from 'react';
import { currencyDecimals, parseBudgetInput } from '../../shared/money';
import { perDay, type BudgetView } from '../../shared/budget';
import { api, type Tx } from '../api';
import { useRecurring, type Confirmed } from './Recurring';
import { fxMissing } from '../../shared/review';
import { domFor, groupOccurrences, lowerKey, matchWindowDays, nextDate, paymentAccounts, paymentTolerance, similarAmount } from '../../shared/recurring';
import { daysBetween, shiftDay } from '../../shared/time';
import { Icon } from '../icons';
import { useApi, useStore } from '../store';
import { CategoryIcon, CategorySelect, ErrorBox, Loading, TopBar } from '../ui';
import { countOf, draftUnit, eur, fitSize, localDay, monthPeriod, unitToEur } from '../util';

export type { BudgetView };

/** Colore della barra: verde, arancio dall'80%, rosso oltre il 100%. */
export const budgetTone = (pct: number) => (pct > 100 ? 'var(--neg)' : pct >= 80 ? 'var(--budget-warning)' : 'var(--pos)');

export function useBudget(month?: string) {
  const store = useStore();
  const today = localDay();
  return useApi<BudgetView>(`/budgets?today=${today}${month ? `&month=${month}` : ''}`, [store.review_count, month]);
}

/** Barra con la tacca di "oggi": a sinistra della tacca sei nel ritmo, a destra lo stai superando. */
export function BudgetBar({ spent, amount, dayPct, height = 10 }: { spent: number; amount: number; dayPct?: number; height?: number }) {
  // Senza tetto (0 €: percentuale delle entrate su un mese senza entrate) qualunque spesa è già oltre. Con 0 la barra
  // restava vuota e verde accanto a «Hai superato di …» (audit del 12 dic 2026, secondo giro).
  const pct = amount > 0 ? (spent / amount) * 100 : spent > 0 ? 999 : 0;
  return (
    <span style={{ display: 'block', position: 'relative', height, borderRadius: height / 2, background: 'var(--sunken)' }}>
      <span style={{ position: 'absolute', inset: 0, width: `${Math.min(pct, 100)}%`, borderRadius: height / 2, background: budgetTone(pct) }} />
      {dayPct != null && dayPct > 0 && dayPct < 100 && <span aria-hidden="true" style={{ position: 'absolute', left: `${dayPct}%`, top: -3, width: 2, height: height + 6, borderRadius: 1, background: 'var(--ink)', opacity: 0.35 }} />}
    </span>
  );
}

/**
 * Il budget scritto nel campo, in millesimi di euro, o il messaggio da mostrare. Un importo che in euro vale meno di un
 * millesimo (5 Rp) arrivava al server come 0, che vuol dire «togli il budget» (R2, 20 dic 2026).
 */
export function typedBudget(text: string, unit: { currency: string; perEur: number }): number | string {
  const v = parseBudgetInput(text, unit.currency);
  if (typeof v === 'string') return v;
  const milli = unitToEur(Math.round(v * 1000), unit);
  return milli > 0 ? milli : 'Importo troppo piccolo: in euro vale meno di un millesimo';
}

function AmountEditor({ label, initial, onSave, onRemove }: { label: string; initial: number | null; onSave: (milliEur: number) => Promise<void>; onRemove?: () => Promise<void> }) {
  const [unit] = useState(draftUnit);
  const [initialText] = useState(() => initial == null ? '' : (Math.round(initial * unit.perEur) / 1000).toFixed(currencyDecimals(unit.currency)).replace('.', ','));
  const [text, setText] = useState(initialText);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    // Il cambio e i decimali visibili possono arrotondare: salvare la stessa cifra conserva i millesimi originali.
    const milli = initial != null && text === initialText ? initial : typedBudget(text, unit);
    if (typeof milli === 'string') { setError(milli); return; }
    setError(null);
    await onSave(milli);
  };
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="row" style={{ gap: 8 }}>
        <input className="input num grow" inputMode="decimal" aria-label={label} placeholder={`Es. 1000 ${unit.currency}`} value={text} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') save(); }} />
        <button className="btn primary" onClick={save}>Salva</button>
        {onRemove && <button className="iconbtn" style={{ background: 'var(--sunken)' }} aria-label="Togli il budget" onClick={onRemove}><Icon name="trash" size={18} /></button>}
      </div>
      <ErrorBox error={error} />
    </div>
  );
}

/** Mesi contati per la media: quelli interi dall'inizio più la parte del mese in corso già passata. */
const monthsSoFar = (month: string, start: string, days: { total: number; elapsed: number } | null) =>
  Number(month.slice(5, 7)) - Number(start.slice(5, 7)) + (days && days.total ? Math.max(days.elapsed, 1) / days.total : 1);

const monthName = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString('it-IT', { month: 'long', timeZone: 'UTC' });

/**
 * Budget totale: un importo fisso, una percentuale delle entrate del mese prima (tutte le categorie di entrata, caso 31)
 * oppure un importo al mese con riporto nell'anno: quello che avanza o si sfora passa al mese dopo, a gennaio si riparte.
 * `thisMonth` è il mese di oggi: lì si può cambiare l'importo «da questo mese» tenendo il riporto accumulato (`carried`).
 */
// `carry` assente: stesso mese di inizio, il server tiene il riporto salvato (che nell'anno dopo l'inizio l'app non vede).
type SaveRollover = (milliEur: number, from: string, carry?: number) => Promise<void>;
function TotalEditor({ total, thisMonth, onFixed, onPercent, onRollover, onRemove }: { total: BudgetView['total']; thisMonth: string | null; onFixed: (milliEur: number) => Promise<void>; onPercent: (p: number) => Promise<void>; onRollover: SaveRollover; onRemove?: () => Promise<void> }) {
  const ro = total?.rollover ?? null;
  const [mode, setMode] = useState<'fixed' | 'percent' | 'rollover'>(total?.percent != null ? 'percent' : ro ? 'rollover' : 'fixed');
  const [pct, setPct] = useState(total?.percent != null ? String(total.percent / 100).replace('.', ',') : '20');
  const year = Number(localDay().slice(0, 4));
  const [from, setFrom] = useState(ro?.from ?? `${year}-01`);
  const [scope, setScope] = useState<'start' | 'now'>('start');
  const [error, setError] = useState<string | null>(null);
  const savePct = async () => {
    const v = parseBudgetInput(pct.replace('%', ''), 'EUR');
    if (typeof v === 'string' || v > 100) { setError('Scrivi una percentuale tra 0 e 100'); return; }
    setError(null);
    await onPercent(v);
  };
  const years = [...new Set([year - 3, year - 2, year - 1, year, Number(from.slice(0, 4))])].sort();
  // «Da questo mese»: il riporto di oggi resta com'è e l'importo nuovo vale da adesso. «Dall'inizio»: si ricalcolano tutti i mesi.
  const saveRollover = (a: number) => (scope === 'now' && ro && thisMonth ? onRollover(a, thisMonth, ro.carried) : onRollover(a, from, ro && from === ro.from ? undefined : 0));
  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="seg" role="group" aria-label="Tipo di budget">
        <button aria-pressed={mode === 'fixed'} onClick={() => setMode('fixed')}>Importo fisso</button>
        <button aria-pressed={mode === 'percent'} onClick={() => setMode('percent')}>% delle entrate</button>
        <button aria-pressed={mode === 'rollover'} onClick={() => setMode('rollover')}>Con riporto</button>
      </div>
      {mode === 'fixed' ? (
        <>
          <p className="muted" style={{ margin: 0, fontSize: 14 }}>Lo stesso importo ogni mese, passati e futuri.</p>
          <AmountEditor label="Budget totale del mese" initial={total?.percent == null ? total?.rollover?.base ?? total?.amount ?? null : null} onSave={onFixed} onRemove={onRemove} />
        </>
      ) : mode === 'rollover' ? (
        <>
          <p className="muted" style={{ margin: 0, fontSize: 14 }}>Un importo al mese, ma quello che non spendi passa al mese dopo e quello che spendi in più si toglie. Es. con 4.000 € al mese, se a gennaio ne spendi 2.000 a febbraio puoi spenderne 6.000. A gennaio di ogni anno si riparte da zero.</p>
          <div className="row" style={{ gap: 8, alignItems: 'center' }}>
            <span className="label" style={{ flexShrink: 0 }}>A partire da</span>
            <select className="input" style={{ flex: '1 1 0', minWidth: 0, width: 'auto' }} aria-label="Mese di inizio" value={from.slice(5, 7)} onChange={(e) => { setFrom(`${from.slice(0, 4)}-${e.target.value}`); setScope('start'); }}>
              {Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0')).map((m) => <option key={m} value={m}>{monthName(`2026-${m}`)}</option>)}
            </select>
            <select className="input" style={{ flex: '0 0 96px', width: 96 }} aria-label="Anno di inizio" value={from.slice(0, 4)} onChange={(e) => { setFrom(`${e.target.value}-${from.slice(5, 7)}`); setScope('start'); }}>
              {years.map((y) => <option key={y} value={y}>{y}</option>)}
            </select>
          </div>
          {ro && thisMonth && thisMonth > ro.from && (
            <div className="seg" role="group" aria-label="Da quando vale l'importo">
              <button aria-pressed={scope === 'start'} onClick={() => setScope('start')}>Ricalcola dall'inizio</button>
              <button aria-pressed={scope === 'now'} onClick={() => setScope('now')}>Solo da questo mese</button>
            </div>
          )}
          {scope === 'now' && ro && <p className="muted" style={{ margin: 0, fontSize: 14 }}>Il riporto di oggi ({eur(ro.carried)}) resta com'è; l'importo nuovo vale da {thisMonth ? monthName(thisMonth) : 'questo mese'}.</p>}
          <AmountEditor label="Budget di ogni mese" initial={ro?.base ?? (total?.percent == null ? total?.amount ?? null : null)} onSave={saveRollover} onRemove={onRemove} />
          {ro && thisMonth && ro.carried !== 0 && (
            <button className="btn small" style={{ alignSelf: 'flex-start' }} onClick={() => onRollover(ro.base, thisMonth, 0)}>Azzera il riporto e riparti da {monthName(thisMonth)}</button>
          )}
        </>
      ) : (
        <>
          <p className="muted" style={{ margin: 0, fontSize: 14 }}>Ogni mese il budget è questa parte di tutte le entrate del mese prima. Es. con il 20% e 2.000 € entrati a ottobre, a novembre puoi spendere 400 €.</p>
          <div className="row" style={{ gap: 8 }}>
            <input className="input num grow" inputMode="decimal" aria-label="Percentuale delle entrate" value={pct} onChange={(e) => setPct(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') savePct(); }} />
            <span style={{ fontWeight: 600 }}>%</span>
            <button className="btn primary" onClick={savePct}>Salva</button>
            {onRemove && <button className="iconbtn" style={{ background: 'var(--sunken)' }} aria-label="Togli il budget" onClick={onRemove}><Icon name="trash" size={18} /></button>}
          </div>
          <ErrorBox error={error} />
        </>
      )}
    </div>
  );
}

/** Quota spesa di una riga, per il colore della barra: senza tetto qualunque spesa è già oltre. */
export const share = (spent: number, amount: number) => (amount > 0 ? Math.min(999, (spent / amount) * 100) : spent > 0 ? 999 : 0);
/** Corre più del mese: la quota spesa supera di oltre 5 punti la parte di mese già passata. */
export const runsFast = (c: { spent: number; amount: number }, dayPct: number) => share(c.spent, c.amount) > dayPct + 5;
const pctText = (n: number) => `${n.toFixed(n < 10 ? 1 : 0).replace('.', ',')}%`;
/** «Spesi · 40%»; senza tetto non c'è una percentuale da dire e resta solo «Spesi». */
export const spentLabel = (spent: number, amount: number) => (amount > 0 ? `Spesi · ${pctText(share(spent, amount))}` : 'Spesi');

/**
 * Una riga della ripartizione: intestazione col colore della categoria, poi disponibile, speso e barra.
 * Definita fuori dal componente: dentro, ogni ridisegno le dava un'identità nuova e React rimontava il campo
 * dell'importo mentre lo scrivevi (audit dell'11 dic 2026).
 */
function Slice({ id, name, amount, spent, left, pct, onOpen, open, children, foot }: {
  id: string; name: string; amount: number; spent: number; left: number; pct?: number;
  onOpen?: () => void; open?: boolean; children?: React.ReactNode; foot?: React.ReactNode;
}) {
  const content = <>
    {id ? <CategoryIcon id={id} size={32} /> : <span className="lrow-ic"><Icon name="dots" size={17} /></span>}
    <span className="grow stack" style={{ gap: 6, minWidth: 0 }}>
      <span className="row between wrap">
        <b>{name}</b>
        <strong className="money" style={{ color: left < 0 ? 'var(--neg)' : 'var(--pos)' }}>
          {left < 0 ? 'Oltre di' : 'Restano'} {eur(Math.abs(left))}
        </strong>
      </span>
      <BudgetBar spent={spent} amount={amount} dayPct={pct} height={7} />
      <small className="row between wrap muted"><span className="money">{eur(spent)} su {eur(amount)}</span>
        {amount > 0 && <b>{pctText(share(spent, amount))}</b>}</small>
    </span>
    {onOpen && <Icon name={open ? 'down' : 'next'} size={16} />}
  </>;
  return <div className="slice">
    {onOpen ? <button className="plan-row" aria-expanded={!!open} onClick={onOpen}>{content}</button> : <div className="plan-row">{content}</div>}
    {(children || foot) && <div className="slice-body">{foot}{children}</div>}
  </div>;
}

/** La scadenza viene dalla vista condivisa, già al netto dei pagamenti riconosciuti fino a oggi.
 * Gli acquisti con data futura sono già fra le spese del budget. Li abbiniamo una sola volta. */
export function commitments(confirmed: Confirmed[], future: Tx[], from: string, to: string, mainAccount: string | null = null, archived: string[] = []) {
  const off = new Set(archived);
  const rows = [];
  const payments = groupOccurrences(future.filter(t => !t.duplicate_of && t.type === 'expense').map(t => ({
    id: t.id, group: t.split_group ?? t.id, day: t.occurred_at.slice(0, 10), merchant: t.merchant ?? '',
    amount: t.amount, currency: t.currency, amount_eur: t.amount_eur, fx_missing: fxMissing(t) ? 1 : 0,
    account_id: t.account_id, category_id: t.category_id,
  })));
  const used = new Set<typeof payments[number]>();
  for (const c of confirmed) {
    const accs = paymentAccounts(c, mainAccount, off);
    let day = c.next_date;
    // Una rata arretrata non elimina le successive. Parti dalla prima data utile.
    for (let i = 0; day && day < from && i < 600; i++) day = nextDate(day, c.period, c.every, domFor(null, day, c.period, c.day));
    for (let i = 0; i < 8 && day && day >= from && day < to; i++) {
      const date = day;
      day = nextDate(date, c.period, c.every, domFor(null, date, c.period, c.day));
      if (c.skipped?.includes(date)) continue;
      const paid = payments.find(t => !used.has(t) &&
        lowerKey(t.merchant) === lowerKey(c.merchant) && (!accs.size || !t.account_id || accs.has(t.account_id)) &&
        Math.abs(daysBetween(t.day, date)) <= matchWindowDays(c.period, c.every) &&
        similarAmount(t, { ...c, amount: c.amount ?? null, currency: c.currency ?? null }, paymentTolerance(c)));
      if (paid) used.add(paid);
      else rows.push({ id: c.id, date, name: c.merchant, amount: Math.abs(c.amount_eur) });
    }
  }
  return rows.sort((a, b) => a.date.localeCompare(b.date));
}

function AfterBills({ left, days, to }: { left: number; days: number; to: string }) {
  const store = useStore();
  const today = localDay();
  const r = useRecurring();
  const tomorrow = shiftDay(today, 1);
  const future = useApi<{ items: Tx[] }>(tomorrow < to ? `/transactions?type=expense&from=${tomorrow}&to=${to}&limit=500` : null);
  if (r.error || future.error) return <ErrorBox error={r.error ?? future.error} />;
  if (!r.data || (tomorrow < to && !future.data)) return <Loading />;
  const booked = tomorrow < to ? future.data?.items ?? [] : [];
  if (booked.length >= 500) return <span>Troppi movimenti futuri per una stima affidabile.</span>;
  const rows = commitments(r.data.confirmed, booked, today, to, store.accounts[0]?.id ?? null, (store.archived_accounts ?? []).map(a => a.id));
  const reserved = rows.reduce((sum, row) => sum + row.amount, 0);
  return <div className="stack" style={{ gap: 8 }}>
    {rows.map(row => <div key={row.id + row.date} className="row between"><span>{row.name} · {row.date.slice(8)} del mese</span><b className="money">{eur(row.amount)}</b></div>)}
    {!rows.length && <small>Nessun rinnovo confermato ancora da pagare entro fine mese.</small>}
    <span className="row between wrap">Residuo dopo i rinnovi <b className="money">{eur(left - reserved)}</b></span>
    <strong className="money">{eur(perDay(left - reserved, days))} al giorno</strong>
    <small>Stima sulle scadenze da oggi a fine mese. Il budget impostato resta invariato.</small>
  </div>;
}

export function Budget() {
  const store = useStore();
  const [plan, setPlan] = useState(false);
  const [offset, setOffset] = useState(0);
  const period = monthPeriod(offset);
  const month = period.from.slice(0, 7);
  const b = useBudget(month);
  const [editing, setEditing] = useState<string | null>(null);
  const [newCat, setNewCat] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [newPeriod, setNewPeriod] = useState<'month' | 'year'>('month');
  const [adding, setAdding] = useState(false);
  const put = async (category_id: string, amount: number | null, percent?: number, extra?: { rollover_from?: string; rollover_carry?: number; period?: 'year' }) => {
    setError(null);
    try {
      await api('/budgets', { method: 'PUT', json: percent != null ? { category_id, percent } : { category_id, amount, ...extra } });
      setEditing(null);
      setNewCat(null);
      b.reload();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (!b.data || b.data.month !== month) return <Loading error={b.error} />;
  const v = b.data;
  const dayPct = v.days.total ? (v.days.elapsed / v.days.total) * 100 : undefined;
  const current = offset === 0;
  const daysLeft = v.days.total - v.days.elapsed + 1;
  const ro = v.total?.rollover ?? null;
  const yearPct = v.year.days ? (v.year.elapsed / v.year.days) * 100 : undefined;
  const over = v.categories.filter(c => c.left < 0);
  const yearLabel = month.slice(0, 4);
  const slice = (c: { category_id: string; amount: number; spent: number; left: number }) => (
    <Slice key={c.category_id} id={c.category_id} name={store.catName(c.category_id)}
      amount={c.amount} spent={c.spent} left={c.left} pct={current ? dayPct : undefined} open={editing === c.category_id}
      onOpen={() => setEditing(editing === c.category_id ? null : c.category_id)}>
      {editing === c.category_id && <AmountEditor label={`Budget per ${store.catName(c.category_id)}`} initial={c.amount} onSave={(a) => put(c.category_id, a)} onRemove={() => put(c.category_id, null)} />}
    </Slice>
  );
  const rest = v.rest && v.rest.amount >= 0 ? { amount: v.rest.amount, spent: v.rest.amount - v.rest.left, left: v.rest.left } : null;
  const restSlice = rest && <Slice key="rest" id="" name="Tutto il resto" {...rest} pct={current ? dayPct : undefined} />;
  // Nel mese in corso prima ciò che corre più del calendario, dal più avanti; il resto in un elenco solo (G4).
  const pace = current ? dayPct ?? 0 : null;
  const fast = pace == null ? [] : v.categories.filter((c) => runsFast(c, pace)).sort((a, b) => share(b.spent, b.amount) - share(a.spent, a.amount));
  const calm = v.categories.filter((c) => !fast.includes(c));
  const restFast = !!rest && pace != null && runsFast(rest, pace);
  const fastCount = fast.length + (restFast ? 1 : 0);
  const calmCount = calm.length + (rest && !restFast ? 1 : 0);

  return (
    <div className={`stack budget-page ${store.discreet ? 'discreet' : ''}`} style={{ gap: 14 }}>
      <div className="row wrap between">
        <TopBar heading title="Budget" backTo="/altro" />
        <div className="row" style={{ gap: 2, marginLeft: 'auto' }}>
          <button className="iconbtn" aria-label="Mese precedente" onClick={() => setOffset(offset - 1)}><Icon name="back" size={18} /></button>
          <span style={{ fontWeight: 600, fontSize: 14, minWidth: 110, textAlign: 'center' }}>{period.label}</span>
          <button className="iconbtn" aria-label="Mese successivo" disabled={offset >= 0} onClick={() => setOffset(offset + 1)}><Icon name="next" size={18} /></button>
        </div>
      </div>
      <ErrorBox error={error} />
      <div className="budget-layout"><div className="stack">
      <section className="card">
        {!v.total || editing === '*' ? (
          <>
            <h2 className="h2">Budget totale del mese</h2>
            <TotalEditor total={v.total} thisMonth={current ? month : null} onFixed={(a) => put('*', a)} onPercent={(p) => put('*', null, p)}
              onRollover={(a, from, carry) => put('*', a, undefined, { rollover_from: from, rollover_carry: carry })} onRemove={v.total ? () => put('*', null) : undefined} />
          </>
        ) : (
          <>
            <div className="context-banner plan-total stack">
            <div className="row between wrap">
              <div className="stack" style={{ gap: 4 }}>
                <span style={{ fontWeight: 700, fontSize: 15 }}>{v.total.left < 0 ? 'Oltre il budget' : 'Disponibili'} · {period.label}</span>
                <span className="num money" style={{ font: `700 ${fitSize(eur(Math.abs(v.total.left)), 30)}px var(--f-display)` }}>{eur(Math.abs(v.total.left))}</span>
              </div>
              <button className="btn small" onClick={() => setEditing('*')}>Modifica</button>
            </div>
            <div className="splitbar" aria-hidden="true">
              <i style={{ width: `${Math.min(100, Math.max(0, share(v.total.spent, v.total.amount)))}%` }} />
            </div>
            <div className="row between wrap">
              <span>{spentLabel(v.total.spent, v.total.amount)} · <b className="money">{eur(v.total.spent)}</b></span>
              <span>{ro ? 'Con riporto' : 'Tetto'} <b className="money">{eur(v.total.amount)}</b></span>
            </div>
            {current && <div className="plan-daily">
              <b className="money">{eur(v.total.per_day)}</b> al giorno per {countOf(daysLeft, 'giorno', 'giorni')}
            </div>}
            </div>
            {current && <>
              <button className="btn" aria-expanded={plan} onClick={() => setPlan(!plan)}>Dopo gli impegni <Icon name={plan ? 'up-arrow' : 'down'} size={16} /></button>
              {plan && <AfterBills left={v.total.left} days={daysLeft} to={period.to} />}
            </>}
            {over.length > 0 && <div className="plan-warning">
              <b className="row between wrap">{countOf(over.length, 'categoria', 'categorie')} oltre il tetto <span className="money">{eur(over.reduce((s, c) => s - c.left, 0))}</span></b>
              <small>Importo già scalato da «Tutto il resto».</small>
            </div>}
            {ro && (
              <>
                <span className="muted" style={{ fontSize: 14 }}>
                  {eur(ro.base)} al mese
                  {ro.carried > 0 ? <> + <span className="num money">{eur(ro.carried)}</span> avanzati dai mesi prima</> : ro.carried < 0 ? <> − <span className="num money">{eur(-ro.carried)}</span> spesi in più nei mesi prima</> : month === ro.start ? ', primo mese del riporto' : ', nessun riporto'}
                </span>
                {ro.year.months > 1 && <span className="muted" style={{ fontSize: 14 }}>
                  {yearLabel}, da {monthName(ro.start)}: spesi <b className="num money" style={{ color: 'var(--ink)' }}>{eur(ro.year.spent)}</b> di {eur(ro.year.budget)}
                  {' · '}media <span className="num money">{eur(Math.round(ro.year.spent / Math.max(1, monthsSoFar(month, ro.start, current ? v.days : null))))}</span> al mese
                  {' · '}{ro.year.left >= 0 ? <>restano <span className="num money">{eur(ro.year.left)}</span> fino a dicembre</> : <>oltre di <span className="num money" style={{ color: 'var(--neg)' }}>{eur(-ro.year.left)}</span></>}
                </span>}
                {ro.missing_before > 0 && (
                  <a className="chip warn" href="#/rivedere" style={{ alignSelf: 'flex-start', textDecoration: 'none' }}>
                    Riporto parziale: {countOf(ro.missing_before, 'spesa', 'spese')} dei mesi prima senza cambio ›
                  </a>
                )}
              </>
            )}
            {v.total.percent != null && v.total.base_month && (
              <span className="muted" style={{ fontSize: 14 }}>
                {String(v.total.percent / 100).replace('.', ',')}% delle entrate di {monthName(v.total.base_month)}: <span className="num money">{eur(v.total.base_income ?? 0)}</span>
                {v.total.base_missing ? ` (${countOf(v.total.base_missing, 'entrata', 'entrate')} senza cambio non ${v.total.base_missing === 1 ? 'contata' : 'contate'})` : ''}
                {!v.total.base_income && !v.total.base_missing ? ' · nessuna entrata quel mese' : ''}
              </span>
            )}
            {v.missing_fx > 0 && (
              <a className="chip warn" href={`#/rivedere`} style={{ alignSelf: 'flex-start', textDecoration: 'none' }}>
                Residuo parziale: {countOf(v.missing_fx, 'spesa', 'spese')} senza cambio non {v.missing_fx === 1 ? 'è contata' : 'sono contate'} ›
              </a>
            )}
          </>
        )}
      </section>

      </div><div className="stack">
      {/* Anche senza il totale i budget di categoria restano visibili e modificabili: continuano a mandare avvisi (caso 261). */}
      {(v.total || v.categories.length > 0 || v.yearly.length > 0) && (
        <>
          {v.categories.length > 0 && (
            <>
              <div className="stack" style={{ gap: 2, padding: '0 4px' }}>
                <h2 className="h2" style={{ margin: 0 }}>Ripartizione del budget</h2>
                <span className="muted" style={{ fontSize: 14 }}>Quanto puoi ancora spendere in ogni categoria.</span>
              </div>
              <div className="stack" style={{ gap: 10 }}>
                {fastCount > 0 && <>
                  <h3 className="slice-title fast">Corrono più del mese · {fastCount}</h3>
                  <div className="slice-list fast">{fast.map(slice)}{restFast && restSlice}</div>
                </>}
                {calmCount > 0 && <>
                  {current && <h3 className="slice-title">In linea · {calmCount}</h3>}
                  <div className="slice-list">{calm.map(slice)}{!restFast && restSlice}</div>
                </>}
                {v.rest && v.rest.amount < 0 && (
                  <div className="slice">
                    <div className="slice-head" style={{ background: 'var(--warn-soft)' }}>
                      <span className="lrow-ic"><Icon name="dots" size={16} /></span>
                      <span className="grow" style={{ fontWeight: 700 }}>Tutto il resto</span>
                      <span className="chip warn">Sovra-allocato di <span className="num money">{eur(-v.rest.amount)}</span></span>
                    </div>
                    {/* Le categorie insieme superano il tetto (caso 30): niente «−30 € liberi di −30 €», si dice cosa riequilibrare. */}
                    <div className="slice-body">
                      <p className="muted" style={{ margin: 0, fontSize: 14 }}>I budget delle categorie sommano {eur(v.total!.amount - v.rest.amount)}, più del tetto di {eur(v.total!.amount)}: abbassa una categoria o alza il tetto.</p>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
          {v.yearly.length > 0 && (
            <>
              <h2 className="h2" style={{ margin: '2px 4px 0' }}>All'anno · {yearLabel}</h2>
              <div className="stack" style={{ gap: 10 }}>
                {v.yearly.map((c) => (
                  <Slice key={c.category_id} id={c.category_id} name={store.catName(c.category_id)}
                    amount={c.amount} spent={c.spent} left={c.left} pct={current ? yearPct : undefined} open={editing === c.category_id}
                    onOpen={() => setEditing(editing === c.category_id ? null : c.category_id)}
                    foot={<span style={{ fontSize: 13, color: c.left < 0 ? 'var(--neg)' : 'var(--muted)' }}>
                      {c.left < 0 ? `${eur(-c.left)} oltre il budget dell'anno` : `Restano ${eur(c.left)} fino a dicembre`} · da gennaio a {monthName(month)}
                      {c.missing ? ` · residuo parziale: ${countOf(c.missing, 'spesa', 'spese')} senza cambio non ${c.missing === 1 ? 'è contata' : 'sono contate'}` : ''}
                    </span>}>
                    {editing === c.category_id && <AmountEditor label={`Budget annuale per ${store.catName(c.category_id)}`} initial={c.amount} onSave={(a) => put(c.category_id, a, undefined, { period: 'year' })} onRemove={() => put(c.category_id, null)} />}
                  </Slice>
                ))}
              </div>
            </>
          )}
          {adding || (v.categories.length === 0 && v.yearly.length === 0) ? (
            <section className="card">
              <h2 className="h2">Aggiungi un budget per categoria</h2>
              <div className="seg" role="group" aria-label="Periodo del budget">
                <button aria-pressed={newPeriod === 'month'} onClick={() => setNewPeriod('month')}>Al mese</button>
                <button aria-pressed={newPeriod === 'year'} onClick={() => setNewPeriod('year')}>All'anno</button>
              </div>
              <p className="muted" style={{ margin: 0, fontSize: 14 }}>
                {newPeriod === 'month' ? 'Una parte del budget del mese riservata a questa categoria.' : "Un tetto per tutto l'anno, da gennaio a dicembre (es. 2.000 € in Elettronica). Non si toglie dal budget del mese: le spese contano in tutti e due."}
              </p>
              <CategorySelect value={newCat} kind="expense" onChange={setNewCat} />
              {newCat && <AmountEditor key={`${newCat}:${newPeriod}`} label={newPeriod === 'year' ? 'Budget annuale della categoria' : 'Budget della categoria'} initial={null}
                onSave={(a) => put(newCat, a, undefined, newPeriod === 'year' ? { period: 'year' } : undefined)} />}
            </section>
          ) : (
            <button className="dashed" onClick={() => setAdding(true)}><Icon name="plus" size={17} /> Aggiungi un budget per categoria</button>
          )}
          {v.categories.length > 0 && (
            <p className="rulenote">Se una categoria supera il suo tetto, la differenza viene scalata da <b>Tutto il resto</b>.</p>
          )}
        </>
      )}
      </div></div>
    </div>
  );
}
