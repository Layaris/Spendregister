// Budget mensili. Il totale è il tetto; i budget di categoria sono ritagli del totale.
// Quello che una categoria spende oltre il suo budget si toglie da "tutto il resto" (scelta del proprietario):
// così "ti restano" = totale − speso, sempre.
import { Hono } from 'hono';
import { bad, body, getTimeZone, nowIso, text, uid, type AppEnv } from './lib';
import { isDay, zonedIso } from '../shared/time';
import { budgetRanges, computeBudget, isMonth, nextPastSegments, pastSegments, type BudgetRow, type BudgetView, type SpendSums } from '../shared/budget';

export const budgetsApi = new Hono<AppEnv>();

const monthOf = (q: string | undefined) => (isMonth(q) ? q : null);
const MISSING = `currency <> 'EUR' AND fx_rate IS NULL AND amount <> 0 AND amount_eur = 0`;

/**
 * Situazione dei budget in un mese (YYYY-MM), con oggi nel fuso del browser (`today`). Prima i budget (poche righe), poi
 * una sola lettura delle spese raggruppate per categoria: il mese, e più indietro solo con il riporto o un budget annuale.
 * I conti sono in `shared/budget.ts`, gli stessi della copia sul telefono.
 */
export async function budgetView(db: D1Database, u: string, month: string, today: string): Promise<BudgetView> {
  const rows = (await db.prepare('SELECT category_id, amount, percent, rollover_from, rollover_carry, rollover_past, period FROM budgets WHERE user_id = ?').bind(u).all<BudgetRow>()).results;
  const r = budgetRanges(month, rows);
  const [sums, kids, income] = await Promise.all([
    db.prepare(`SELECT category_id,
        COALESCE(SUM(CASE WHEN occurred_at >= ?2 THEN amount_eur END), 0) AS m,
        COALESCE(SUM(CASE WHEN occurred_at >= ?3 THEN amount_eur END), 0) AS y,
        COALESCE(SUM(CASE WHEN occurred_at >= ?4 AND occurred_at < ?2 THEN amount_eur END), 0) AS b,
        COUNT(CASE WHEN occurred_at >= ?2 AND ${MISSING} THEN 1 END) AS mm,
        COUNT(CASE WHEN occurred_at >= ?4 AND occurred_at < ?2 AND ${MISSING} THEN 1 END) AS bm
      FROM transactions WHERE user_id = ?1 AND deleted_at IS NULL AND duplicate_of IS NULL AND type = 'expense'
        AND occurred_at >= ?5 AND occurred_at < ?6 GROUP BY category_id`).bind(u, r.from, r.yearStart, r.before, r.lo, r.to).all<SpendSums>(),
    rows.some((x) => x.category_id !== '*')
      ? db.prepare('SELECT id, parent_id FROM categories WHERE user_id = ?1 AND parent_id IN (SELECT category_id FROM budgets WHERE user_id = ?1)').bind(u).all<{ id: string; parent_id: string | null }>()
      : null,
    // Entrate del mese prima: servono solo se il budget totale è in percentuale.
    r.needsIncome
      ? db.prepare(`SELECT COALESCE(SUM(amount_eur), 0) AS income, COUNT(CASE WHEN ${MISSING} THEN 1 END) AS missing FROM transactions
          WHERE user_id = ? AND deleted_at IS NULL AND duplicate_of IS NULL AND type = 'income' AND occurred_at >= ? AND occurred_at < ?`)
        .bind(u, `${r.base}-01`, r.from).first<{ income: number; missing: number }>()
      : null,
  ]);
  return computeBudget(month, today, rows, sums.results, kids?.results ?? [], income);
}

budgetsApi.get('/', async (c) => {
  // Senza la data dell'app vale il giorno nel fuso del bilancio, non quello UTC (a Bali il 1° del mese fino alle 8 era ancora il mese prima).
  const today = isDay(c.req.query('today')) ? c.req.query('today')! : zonedIso(new Date(), await getTimeZone(c.env.DB, uid(c))).slice(0, 10);
  const month = monthOf(c.req.query('month')) ?? today.slice(0, 7);
  return c.json(await budgetView(c.env.DB, uid(c), month, today));
});

/**
 * Imposta (amount in millesimi di euro) o toglie (amount null o 0) un budget. category_id '*' = totale.
 * Sul totale `rollover_from` (YYYY-MM) accende il riporto nell'anno da quel mese, con `rollover_carry` come riporto già
 * presente a inizio mese; senza, il riporto si spegne. Su una categoria `period: 'year'` fa un budget annuale.
 */
budgetsApi.put('/', async (c) => {
  const b = await body<{ category_id?: string; amount?: number | null; percent?: number | null; rollover_from?: string | null; rollover_carry?: number | null; period?: string | null }>(c);
  const db = c.env.DB;
  const u = uid(c);
  const cat = text(b.category_id, 120, 'Categoria mancante');
  if (cat !== '*') {
    const row = await db.prepare('SELECT kind FROM categories WHERE id = ? AND user_id = ?').bind(cat, u).first<{ kind: string }>();
    if (!row) bad('Categoria non trovata');
    if (row.kind !== 'expense') bad('Il budget si mette sulle categorie di spesa');
  }
  // Budget totale in percentuale delle entrate del mese prima (caso 31): `percent` da 0,01 a 100.
  if (b.percent != null) {
    if (cat !== '*') bad('La percentuale delle entrate vale solo per il budget totale');
    if (b.rollover_from != null) bad('Il riporto vale solo con un importo fisso');
    const p = typeof b.percent === 'number' ? b.percent : NaN;
    if (!Number.isFinite(p) || p <= 0 || p > 100) bad('Percentuale non valida: da 0,01 a 100');
    await db.prepare(`INSERT INTO budgets (user_id, category_id, amount, percent, updated_at) VALUES (?, '*', 0, ?, ?)
      ON CONFLICT (user_id, category_id) DO UPDATE SET percent = excluded.percent, rollover_from = NULL, rollover_carry = NULL, rollover_past = NULL, updated_at = excluded.updated_at`)
      .bind(u, Math.round(p * 100), nowIso()).run();
    return c.json({ ok: true });
  }
  if (b.amount == null || b.amount === 0) {
    await db.prepare('DELETE FROM budgets WHERE user_id = ? AND category_id = ?').bind(u, cat).run();
    return c.json({ ok: true });
  }
  // Solo un numero vero (non `true`, «0», `[5]`) e almeno un millesimo: prima `true` salvava 1 e 0,4 un budget da 0 (audit Fable del 9 dic).
  const amount = typeof b.amount === 'number' ? Math.round(b.amount) : NaN;
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1e15) bad('Importo non valido');
  let from: string | null = null;
  let carry: number | null = null;
  let past: string | null = null;
  if (b.rollover_from != null) {
    if (cat !== '*') bad('Il riporto vale solo per il budget totale');
    if (!isMonth(b.rollover_from)) bad('Mese di inizio non valido');
    from = b.rollover_from;
    const prev = await db.prepare(`SELECT category_id, amount, percent, rollover_from, rollover_carry, rollover_past FROM budgets WHERE user_id = ? AND category_id = '*'`)
      .bind(u).first<BudgetRow>();
    // Senza riporto nella richiesta e con lo stesso mese di inizio resta quello salvato: nell'anno dopo l'inizio l'app
    // non lo vede (carry_base = 0) e «Ricalcola dall'inizio» lo azzerava (audit dell'8 dic sera, A2). Vale anche per
    // l'inizio di un tratto passato (modifica fatta guardando un mese di quel tratto).
    const kept = prev?.percent == null && prev?.rollover_from === from ? prev.rollover_carry : pastSegments(prev?.rollover_past).find((s) => s.from === from)?.carry;
    carry = b.rollover_carry === undefined ? Math.round(Number(kept) || 0) : Math.round(Number(b.rollover_carry ?? 0));
    if (!Number.isFinite(carry) || Math.abs(carry) > 1e15) bad('Riporto non valido');
    // Un inizio spostato in avanti («Solo da questo mese», «Azzera il riporto») conserva il tratto di prima: i mesi passati non cambiano.
    past = nextPastSegments(prev, from);
  } else if (b.rollover_carry != null) bad('Il riporto iniziale vuole il mese di inizio');
  if (b.period != null && b.period !== 'month' && b.period !== 'year') bad('Periodo non valido: month o year');
  if (b.period === 'year' && cat === '*') bad('Il budget annuale vale per le categorie: per il totale usa il riporto');
  // Un importo fisso toglie la percentuale; senza `rollover_from` toglie anche il riporto.
  await db.prepare(`INSERT INTO budgets (user_id, category_id, amount, percent, rollover_from, rollover_carry, rollover_past, period, updated_at) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, category_id) DO UPDATE SET amount = excluded.amount, percent = NULL, rollover_from = excluded.rollover_from, rollover_carry = excluded.rollover_carry,
      rollover_past = excluded.rollover_past, period = excluded.period, updated_at = excluded.updated_at`)
    .bind(u, cat, amount, from, carry, past, b.period === 'year' ? 'year' : null, nowIso()).run();
  return c.json({ ok: true });
});
