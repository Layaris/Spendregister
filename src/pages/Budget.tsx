// Budget mensile: un totale (il tetto) e, se vuoi, budget per categoria ritagliati dal totale.
// Quello che una categoria spende oltre il suo budget si toglie da "tutto il resto".
import { useState } from 'react';
import { currencyDecimals, parseBudgetInput } from '../../shared/money';
import { api } from '../api';
import { Icon } from '../icons';
import { useApi, useStore } from '../store';
import { CategoryIcon, CategorySelect, ErrorBox, Loading, TopBar } from '../ui';
import { displayCurrency, draftUnit, eur, fitSize, fromDisplay, localDay, monthPeriod, toDisplay, unitToEur } from '../util';

export interface BudgetView {
  month: string;
  days: { total: number; elapsed: number };
  total: { amount: number; spent: number; left: number; per_day: number; percent?: number | null; base_month?: string | null; base_income?: number | null; base_missing?: number } | null;
  categories: Array<{ category_id: string; amount: number; spent: number; left: number; pct: number }>;
  rest: { amount: number; spent: number; left: number } | null;
  missing_fx: number;
  spent: number;
}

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

const monthName = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString('it-IT', { month: 'long', timeZone: 'UTC' });

/**
 * Budget totale: un importo fisso oppure una percentuale delle entrate del mese prima (tutte le categorie di entrata),
 * scelta del proprietario (caso 31). Con la percentuale ogni mese ha il suo budget: 20% delle entrate di ottobre a novembre.
 */
function TotalEditor({ total, onFixed, onPercent, onRemove }: { total: BudgetView['total']; onFixed: (milliEur: number) => Promise<void>; onPercent: (p: number) => Promise<void>; onRemove?: () => Promise<void> }) {
  const [mode, setMode] = useState<'fixed' | 'percent'>(total?.percent != null ? 'percent' : 'fixed');
  const [pct, setPct] = useState(total?.percent != null ? String(total.percent / 100).replace('.', ',') : '20');
  const [error, setError] = useState<string | null>(null);
  const savePct = async () => {
    const v = parseBudgetInput(pct.replace('%', ''), 'EUR');
    if (typeof v === 'string' || v > 100) { setError('Scrivi una percentuale tra 0 e 100'); return; }
    setError(null);
    await onPercent(v);
  };
  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="seg" role="group" aria-label="Tipo di budget">
        <button aria-pressed={mode === 'fixed'} onClick={() => setMode('fixed')}>Importo fisso</button>
        <button aria-pressed={mode === 'percent'} onClick={() => setMode('percent')}>% delle entrate</button>
      </div>
      {mode === 'fixed' ? (
        <>
          <p className="muted" style={{ margin: 0, fontSize: 14 }}>Lo stesso importo ogni mese, passati e futuri.</p>
          <AmountEditor label="Budget totale del mese" initial={total?.percent == null ? total?.amount ?? null : null} onSave={onFixed} onRemove={onRemove} />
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

  const put = async (category_id: string, amount: number | null, percent?: number) => {
    setError(null);
    try {
      await api('/budgets', { method: 'PUT', json: percent != null ? { category_id, percent } : { category_id, amount } });
      setEditing(null);
      setNewCat(null);
      b.reload();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (!b.data) return <Loading />;
  const v = b.data;
  const dayPct = v.days.total ? (v.days.elapsed / v.days.total) * 100 : undefined;
  const current = offset === 0;
  const daysLeft = v.days.total - v.days.elapsed + 1;

  return (
    <div className="stack" style={{ gap: 14 }}>
      <TopBar backTo="/altro" />
      <div className="row between">
        <h1 className="page-title" style={{ margin: 0 }}>Budget</h1>
        <div className="row" style={{ gap: 2 }}>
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
            <TotalEditor total={v.total} onFixed={(a) => put('*', a)} onPercent={(p) => put('*', null, p)} onRemove={v.total ? () => put('*', null) : undefined} />
          </>
        ) : (
          <>
            <div className="row between" style={{ alignItems: 'flex-start' }}>
              <div className="stack" style={{ gap: 4 }}>
                <span className="label">{v.total.left >= 0 ? 'Ti restano' : 'Hai superato il budget di'}</span>
                <span className="num money" style={{ font: `700 ${fitSize(eur(Math.abs(v.total.left)), 30)}px var(--f-display)`, color: v.total.left < 0 ? 'var(--neg)' : undefined }}>{eur(Math.abs(v.total.left))}</span>
              </div>
              <button className="btn small" onClick={() => setEditing('*')}>Modifica</button>
            </div>
            <BudgetBar spent={v.total.spent} amount={v.total.amount} dayPct={current ? dayPct : undefined} />
            <span className="muted" style={{ fontSize: 14 }}>
              Spesi <b className="num money" style={{ color: 'var(--ink)' }}>{eur(v.total.spent)}</b> di {eur(v.total.amount)}
              {current && v.total.left > 0 && <> · al massimo <b className="num money" style={{ color: 'var(--ink)' }}>{eur(v.total.per_day)}</b> al giorno per {daysLeft} {daysLeft === 1 ? 'giorno' : 'giorni'}</>}
            </span>
            {v.total.percent != null && v.total.base_month && (
              <span className="muted" style={{ fontSize: 14 }}>
                {String(v.total.percent / 100).replace('.', ',')}% delle entrate di {monthName(v.total.base_month)}: <span className="num money">{eur(v.total.base_income ?? 0)}</span>
                {v.total.base_missing ? ` (${v.total.base_missing === 1 ? '1 entrata' : `${v.total.base_missing} entrate`} senza cambio non ${v.total.base_missing === 1 ? 'contata' : 'contate'})` : ''}
                {/* «Nessuna entrata» solo se non ce n'è neanche una senza cambio (caso 268). */}
                {!v.total.base_income && !v.total.base_missing ? ' · nessuna entrata quel mese' : ''}
              </span>
            )}
            {v.missing_fx > 0 && (
              <a className="chip warn" href={`#/rivedere`} style={{ alignSelf: 'flex-start', textDecoration: 'none' }}>
                Residuo parziale: {v.missing_fx === 1 ? '1 spesa' : `${v.missing_fx} spese`} senza cambio non {v.missing_fx === 1 ? 'è contata' : 'sono contate'} ›
              </a>
            )}
          </>
        )}
      </section>

      {/* Anche senza il totale i budget di categoria restano visibili e modificabili: continuano a mandare avvisi (caso 261). */}
      {(v.total || v.categories.length > 0) && (
        <>
          <span className="section-title">Per categoria</span>
          <div className="list">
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
          <section className="card">
            <h2 className="h2">Aggiungi un budget per categoria</h2>
            <CategorySelect value={newCat} kind="expense" onChange={setNewCat} />
            {newCat && <AmountEditor key={newCat} label="Budget della categoria" initial={null} onSave={(a) => put(newCat, a)} />}
          </section>
        </>
      )}
    </div>
  );
}
