// Budget mensile: un totale (il tetto) e, se vuoi, budget per categoria ritagliati dal totale.
// Quello che una categoria spende oltre il suo budget si toglie da "tutto il resto".
// Il totale può avere il riporto nell'anno (l'avanzo o lo sforamento passa al mese dopo, a gennaio si riparte) e una
// categoria può avere un budget annuale invece che mensile (scelte del proprietario, 8 dic 2026).
import { useState } from 'react';
import { currencyDecimals, parseBudgetInput } from '../../shared/money';
import type { BudgetView } from '../../shared/budget';
import { api } from '../api';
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
  const pct = amount > 0 ? (spent / amount) * 100 : 0;
  return (
    <div style={{ position: 'relative', height, borderRadius: height / 2, background: 'var(--sunken)' }}>
      <div style={{ position: 'absolute', inset: 0, width: `${Math.min(pct, 100)}%`, borderRadius: height / 2, background: budgetTone(pct) }} />
      {dayPct != null && dayPct > 0 && dayPct < 100 && <div aria-hidden="true" style={{ position: 'absolute', left: `${dayPct}%`, top: -3, width: 2, height: height + 6, borderRadius: 1, background: 'var(--ink)', opacity: 0.35 }} />}
    </div>
  );
}

function AmountEditor({ label, initial, onSave, onRemove }: { label: string; initial: number | null; onSave: (milliEur: number) => Promise<void>; onRemove?: () => Promise<void> }) {
  const [unit] = useState(draftUnit);
  const [initialText] = useState(() => initial == null ? '' : (Math.round(initial * unit.perEur) / 1000).toFixed(currencyDecimals(unit.currency)).replace('.', ','));
  const [text, setText] = useState(initialText);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    const v = parseBudgetInput(text, unit.currency);
    if (typeof v === 'string') { setError(v); return; }
    setError(null);
    // Il cambio e i decimali visibili possono arrotondare: salvare la stessa cifra conserva i millesimi originali.
    await onSave(initial != null && text === initialText ? initial : unitToEur(Math.round(v * 1000), unit));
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

export function Budget() {
  const store = useStore();
  const [offset, setOffset] = useState(0);
  const period = monthPeriod(offset);
  const month = period.from.slice(0, 7);
  const b = useBudget(month);
  const [editing, setEditing] = useState<string | null>(null);
  const [newCat, setNewCat] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [newPeriod, setNewPeriod] = useState<'month' | 'year'>('month');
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

  if (!b.data) return <Loading error={b.error} />;
  const v = b.data;
  const dayPct = v.days.total ? (v.days.elapsed / v.days.total) * 100 : undefined;
  const current = offset === 0;
  const daysLeft = v.days.total - v.days.elapsed + 1;
  const ro = v.total?.rollover ?? null;
  const yearPct = v.year.days ? (v.year.elapsed / v.year.days) * 100 : undefined;
  const yearLabel = month.slice(0, 4);

  return (
    <div className="stack" style={{ gap: 14 }}>
      <TopBar backTo="/altro" />
      {/* A 320 px titolo e mesi non stanno su una riga: i mesi vanno sotto, a destra (audit del 10 dic, D16). */}
      <div className="row between" style={{ flexWrap: 'wrap', rowGap: 4 }}>
        <h1 className="page-title" style={{ margin: 0 }}>Budget</h1>
        <div className="row" style={{ gap: 2, marginLeft: 'auto' }}>
          <button className="iconbtn" aria-label="Mese precedente" onClick={() => setOffset(offset - 1)}><Icon name="back" size={18} /></button>
          <span style={{ fontWeight: 600, fontSize: 14, minWidth: 110, textAlign: 'center' }}>{period.label}</span>
          <button className="iconbtn" aria-label="Mese successivo" disabled={offset >= 0} onClick={() => setOffset(offset + 1)}><Icon name="next" size={18} /></button>
        </div>
      </div>
      <p className="lead">Il budget totale è il tetto del mese. Puoi ritagliarne una parte per alcune categorie: se una categoria sfora, quello che spende in più si toglie da tutto il resto.</p>
      <ErrorBox error={error} />

      <section className="card">
        {!v.total || editing === '*' ? (
          <>
            <h2 className="h2">Budget totale del mese</h2>
            <TotalEditor total={v.total} thisMonth={current ? month : null} onFixed={(a) => put('*', a)} onPercent={(p) => put('*', null, p)}
              onRollover={(a, from, carry) => put('*', a, undefined, { rollover_from: from, rollover_carry: carry })} onRemove={v.total ? () => put('*', null) : undefined} />
          </>
        ) : (
          <>
            <div className="row between" style={{ alignItems: 'flex-start' }}>
              <div className="stack" style={{ gap: 4 }}>
                <span className="label">{v.total.left >= 0 ? (ro ? 'Puoi ancora spendere' : 'Ti restano') : 'Hai superato il budget di'}</span>
                <span className="num money" style={{ font: `700 ${fitSize(eur(Math.abs(v.total.left)), 30)}px var(--f-display)`, color: v.total.left < 0 ? 'var(--neg)' : undefined }}>{eur(Math.abs(v.total.left))}</span>
              </div>
              <button className="btn small" onClick={() => setEditing('*')}>Modifica</button>
            </div>
            <BudgetBar spent={v.total.spent} amount={v.total.amount} dayPct={current ? dayPct : undefined} />
            <span className="muted" style={{ fontSize: 14 }}>
              Spesi <b className="num money" style={{ color: 'var(--ink)' }}>{eur(v.total.spent)}</b> di {eur(v.total.amount)}
              {current && v.total.left > 0 && <> · al massimo <b className="num money" style={{ color: 'var(--ink)' }}>{eur(v.total.per_day)}</b> al giorno per {countOf(daysLeft, 'giorno', 'giorni')}</>}
            </span>
            {ro && (
              <>
                <span className="muted" style={{ fontSize: 14 }}>
                  {current ? 'Questo mese puoi spendere' : 'Disponibile del mese'} <b className="num money" style={{ color: 'var(--ink)' }}>{eur(v.total.amount)}</b>: {eur(ro.base)}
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
                {/* «Nessuna entrata» solo se non ce n'è neanche una senza cambio (caso 268). */}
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

      {/* Anche senza il totale i budget di categoria restano visibili e modificabili: continuano a mandare avvisi (caso 261). */}
      {(v.total || v.categories.length > 0 || v.yearly.length > 0) && (
        <>
          {v.categories.length > 0 && <span className="section-title">Per categoria</span>}
          <div className="list" style={v.categories.length > 0 ? undefined : { display: 'none' }}>
            {v.categories.map((c) => (
              <div key={c.category_id} className="lrow" style={{ cursor: 'default', flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
                <button className="row" style={{ gap: 10, border: 0, background: 'none', padding: 0, font: 'inherit', color: 'inherit', cursor: 'pointer', textAlign: 'left' }}
                  onClick={() => setEditing(editing === c.category_id ? null : c.category_id)} aria-expanded={editing === c.category_id}>
                  <CategoryIcon id={c.category_id} size={32} />
                  <span className="grow" style={{ fontWeight: 600 }}>{store.catName(c.category_id)}</span>
                  <span className="num money" style={{ fontSize: 14 }}><b style={{ color: c.left < 0 ? 'var(--neg)' : undefined }}>{eur(c.spent)}</b> <span className="muted">di {eur(c.amount)}</span></span>
                </button>
                <BudgetBar spent={c.spent} amount={c.amount} dayPct={current ? dayPct : undefined} height={8} />
                {c.left < 0 && <span style={{ fontSize: 13, color: 'var(--neg)' }}>{eur(-c.left)} oltre il budget: tolti da tutto il resto</span>}
                {editing === c.category_id && <AmountEditor label={`Budget per ${store.catName(c.category_id)}`} initial={c.amount} onSave={(a) => put(c.category_id, a)} onRemove={() => put(c.category_id, null)} />}
              </div>
            ))}
            {v.rest && v.categories.length > 0 && (
              <div className="lrow" style={{ cursor: 'default', flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
                <div className="row" style={{ gap: 10 }}>
                  <span className="lrow-ic"><Icon name="dots" size={18} /></span>
                  <span className="grow" style={{ fontWeight: 600 }}>Tutto il resto</span>
                  {v.rest.amount < 0
                    ? <span className="chip warn">Sovra-allocato di <span className="num money">{eur(-v.rest.amount)}</span></span>
                    : <span className="num money" style={{ fontSize: 14 }}><b style={{ color: v.rest.left < 0 ? 'var(--neg)' : 'var(--accent)' }}>{eur(v.rest.left)}</b> <span className="muted">liberi di {eur(v.rest.amount)}</span></span>}
                </div>
                {/* Le categorie insieme superano il tetto (caso 30): niente «−30 € liberi di −30 €», si dice cosa riequilibrare. */}
                {v.rest.amount < 0
                  ? <p className="muted" style={{ margin: 0, fontSize: 14 }}>I budget delle categorie sommano {eur(v.total!.amount - v.rest.amount)}, più del tetto di {eur(v.total!.amount)}: abbassa una categoria o alza il tetto.</p>
                  : <BudgetBar spent={v.rest.amount - v.rest.left} amount={v.rest.amount} dayPct={current ? dayPct : undefined} height={8} />}
              </div>
            )}
          </div>
          {v.yearly.length > 0 && (
            <>
              <span className="section-title">All'anno · {yearLabel}</span>
              <div className="list">
                {v.yearly.map((c) => (
                  <div key={c.category_id} className="lrow" style={{ cursor: 'default', flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
                    <button className="row" style={{ gap: 10, border: 0, background: 'none', padding: 0, font: 'inherit', color: 'inherit', cursor: 'pointer', textAlign: 'left' }}
                      onClick={() => setEditing(editing === c.category_id ? null : c.category_id)} aria-expanded={editing === c.category_id}>
                      <CategoryIcon id={c.category_id} size={32} />
                      <span className="grow" style={{ fontWeight: 600 }}>{store.catName(c.category_id)}</span>
                      <span className="num money" style={{ fontSize: 14 }}><b style={{ color: c.left < 0 ? 'var(--neg)' : undefined }}>{eur(c.spent)}</b> <span className="muted">di {eur(c.amount)}</span></span>
                    </button>
                    <BudgetBar spent={c.spent} amount={c.amount} dayPct={current ? yearPct : undefined} height={8} />
                    <span style={{ fontSize: 13, color: c.left < 0 ? 'var(--neg)' : 'var(--muted)' }}>
                      {c.left < 0 ? `${eur(-c.left)} oltre il budget dell'anno` : `Restano ${eur(c.left)} fino a dicembre`} · da gennaio a {monthName(month)}
                    </span>
                    {editing === c.category_id && <AmountEditor label={`Budget annuale per ${store.catName(c.category_id)}`} initial={c.amount} onSave={(a) => put(c.category_id, a, undefined, { period: 'year' })} onRemove={() => put(c.category_id, null)} />}
                  </div>
                ))}
              </div>
            </>
          )}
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
        </>
      )}
    </div>
  );
}
