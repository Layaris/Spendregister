// Budget mensili. Il totale è il tetto; i budget di categoria sono ritagli del totale.
// Quello che una categoria spende oltre il suo budget si toglie da "tutto il resto" (scelta del proprietario):
// così "ti restano" = totale − speso, sempre.
import { Hono } from 'hono';
import { bad, body, getTimeZone, nowIso, uid, type AppEnv } from './lib';
import { zonedIso } from '../shared/time';

export const budgetsApi = new Hono<AppEnv>();

export interface BudgetView {
  month: string;
  days: { total: number; elapsed: number };
  /**
   * Budget totale del mese. Con `percent` (centesimi di punto) l'importo è quella parte delle entrate del mese prima
   * (`base_income`, tutte le categorie di entrata; `base_missing` = entrate senza cambio non contate), caso 31.
   */
  total: { amount: number; spent: number; left: number; per_day: number; percent: number | null; base_month: string | null; base_income: number | null; base_missing: number } | null;
  categories: Array<{ category_id: string; amount: number; spent: number; left: number; pct: number }>;
  rest: { amount: number; spent: number; left: number } | null;
  spent: number;
  /** Spese del mese senza cambio: contano 0 € finché il cambio non arriva, quindi il residuo è parziale (caso 23). */
  missing_fx: number;
}

const monthOf = (q: string | undefined) => (q && /^\d{4}-\d{2}$/.test(q) ? q : null);
const prevMonth = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`;
};
/** Budget dal mese prima: entrate (millesimi di euro) × percentuale (centesimi di punto), arrotondato al centesimo. */
export const percentBudget = (income: number, percent: number) => Math.max(0, Math.round((income * percent) / 10_000 / 10) * 10);
const nextMonth = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
};

/**
 * Quanto si può spendere al giorno: in centesimi interi per difetto, così «al giorno × giorni rimasti» non supera mai il
 * residuo (caso 36: 0,16 € per 30 giorni davano «0,01 € al giorno»).
 */
export const perDay = (left: number, daysLeft: number) => Math.max(0, Math.floor(left / daysLeft / 10) * 10);

/** Situazione dei budget in un mese (YYYY-MM), con oggi nel fuso del browser (`today`). */
export async function budgetView(db: D1Database, u: string, month: string, today: string): Promise<BudgetView> {
  const from = `${month}-01`;
  const to = `${nextMonth(month)}-01`;
  const totalDays = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400_000);
  const elapsed = today < from ? 0 : today >= to ? totalDays : Number(today.slice(8, 10));
  // Ogni spesa usa il ritaglio più specifico: una sottocategoria col proprio budget non consuma anche quello della madre.
  const base = prevMonth(month);
  const [rows, spentRow, incomeRow] = await Promise.all([
    db.prepare(`SELECT b.category_id, b.amount, b.percent,
        CASE WHEN b.category_id = '*' THEN 0 ELSE COALESCE((SELECT -SUM(t.amount_eur) FROM transactions t
          WHERE t.user_id = b.user_id AND t.deleted_at IS NULL AND t.duplicate_of IS NULL AND t.type = 'expense'
            AND t.occurred_at >= ? AND t.occurred_at < ?
            AND (t.category_id = b.category_id OR t.category_id IN (
              SELECT child.id FROM categories child WHERE child.parent_id = b.category_id AND child.user_id = b.user_id
                AND NOT EXISTS (SELECT 1 FROM budgets own WHERE own.user_id = child.user_id AND own.category_id = child.id)
            ))), 0) END AS spent
      FROM budgets b WHERE b.user_id = ?`).bind(from, to, u).all<{ category_id: string; amount: number; percent: number | null; spent: number }>(),
    db.prepare(`SELECT COALESCE(-SUM(amount_eur), 0) AS spent,
        COUNT(CASE WHEN currency <> 'EUR' AND fx_rate IS NULL AND amount <> 0 AND amount_eur = 0 THEN 1 END) AS missing FROM transactions WHERE user_id = ? AND deleted_at IS NULL AND duplicate_of IS NULL
      AND type = 'expense' AND occurred_at >= ? AND occurred_at < ?`).bind(u, from, to).first<{ spent: number; missing: number }>(),
    // Entrate del mese prima: servono solo se il budget totale è in percentuale.
    db.prepare(`SELECT COALESCE(SUM(amount_eur), 0) AS income,
        COUNT(CASE WHEN currency <> 'EUR' AND fx_rate IS NULL AND amount <> 0 AND amount_eur = 0 THEN 1 END) AS missing FROM transactions
      WHERE user_id = ? AND deleted_at IS NULL AND duplicate_of IS NULL AND type = 'income' AND occurred_at >= ? AND occurred_at < ?
        AND EXISTS (SELECT 1 FROM budgets WHERE user_id = ?1 AND category_id = '*' AND percent IS NOT NULL)`)
      .bind(u, `${base}-01`, from).first<{ income: number; missing: number }>(),
  ]);
  const spent = Math.max(0, spentRow?.spent ?? 0);
  const totalRow = rows.results.find((r) => r.category_id === '*');
  const cats = rows.results.filter((r) => r.category_id !== '*').map((r) => {
    const s = Math.max(0, r.spent);
    return { category_id: r.category_id, amount: r.amount, spent: s, left: r.amount - s, pct: r.amount > 0 ? Math.round((s / r.amount) * 100) : 0 };
  }).sort((a, b) => b.pct - a.pct);
  // Giorni rimasti contando oggi: il 17 di un mese di 30 ne restano 14.
  const daysLeft = today < from ? totalDays : today >= to ? 1 : totalDays - elapsed + 1;
  let total: BudgetView['total'] = null;
  let rest: BudgetView['rest'] = null;
  if (totalRow) {
    const pct = totalRow.percent ?? null;
    const income = pct != null ? Math.max(0, incomeRow?.income ?? 0) : null;
    const amount = pct != null ? percentBudget(income!, pct) : totalRow.amount;
    const left = amount - spent;
    total = { amount, spent, left, per_day: perDay(left, daysLeft), percent: pct, base_month: pct != null ? base : null, base_income: income, base_missing: pct != null ? incomeRow?.missing ?? 0 : 0 };
    const carved = cats.reduce((s, c) => s + c.amount, 0);
    const inCats = cats.reduce((s, c) => s + c.spent, 0);
    const over = cats.reduce((s, c) => s + Math.max(0, c.spent - c.amount), 0);
    const restAmount = amount - carved;
    const restSpent = spent - inCats;
    rest = { amount: restAmount, spent: restSpent, left: restAmount - restSpent - over };
  }
  return { month, days: { total: totalDays, elapsed }, total, categories: cats, rest, spent, missing_fx: spentRow?.missing ?? 0 };
}

budgetsApi.get('/', async (c) => {
  // Senza la data dell'app vale il giorno nel fuso del bilancio, non quello UTC (a Bali il 1° del mese fino alle 8 era ancora il mese prima).
  const today = /^\d{4}-\d{2}-\d{2}$/.test(c.req.query('today') ?? '') ? c.req.query('today')! : zonedIso(new Date(), await getTimeZone(c.env.DB, uid(c))).slice(0, 10);
  const month = monthOf(c.req.query('month')) ?? today.slice(0, 7);
  return c.json(await budgetView(c.env.DB, uid(c), month, today));
});

/** Imposta (amount in millesimi di euro) o toglie (amount null o 0) un budget. category_id '*' = totale. */
budgetsApi.put('/', async (c) => {
  const b = await body<{ category_id?: string; amount?: number | null; percent?: number | null }>(c);
  const db = c.env.DB;
  const u = uid(c);
  const cat = b.category_id;
  if (!cat) bad('Categoria mancante');
  if (cat !== '*') {
    const row = await db.prepare('SELECT kind FROM categories WHERE id = ? AND user_id = ?').bind(cat, u).first<{ kind: string }>();
    if (!row) bad('Categoria non trovata');
    if (row.kind !== 'expense') bad('Il budget si mette sulle categorie di spesa');
  }
  // Budget totale in percentuale delle entrate del mese prima (caso 31): `percent` da 0,01 a 100.
  if (b.percent != null) {
    if (cat !== '*') bad('La percentuale delle entrate vale solo per il budget totale');
    const p = Number(b.percent);
    if (!Number.isFinite(p) || p <= 0 || p > 100) bad('Percentuale non valida: da 0,01 a 100');
    await db.prepare(`INSERT INTO budgets (user_id, category_id, amount, percent, updated_at) VALUES (?, '*', 0, ?, ?)
      ON CONFLICT (user_id, category_id) DO UPDATE SET percent = excluded.percent, updated_at = excluded.updated_at`)
      .bind(u, Math.round(p * 100), nowIso()).run();
    return c.json({ ok: true });
  }
  if (b.amount == null || b.amount === 0) {
    await db.prepare('DELETE FROM budgets WHERE user_id = ? AND category_id = ?').bind(u, cat).run();
    return c.json({ ok: true });
  }
  const amount = Math.round(Number(b.amount));
  if (!Number.isFinite(amount) || amount < 0 || amount > 1e15) bad('Importo non valido');
  // Un importo fisso toglie la percentuale.
  await db.prepare('INSERT INTO budgets (user_id, category_id, amount, percent, updated_at) VALUES (?, ?, ?, NULL, ?) ON CONFLICT (user_id, category_id) DO UPDATE SET amount = excluded.amount, percent = NULL, updated_at = excluded.updated_at')
    .bind(u, cat, amount, nowIso()).run();
  return c.json({ ok: true });
});
