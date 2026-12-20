// Budget totale con riporto nell'anno: i conti puri, uguali sul server (worker/budgets.ts) e sulla copia (shared/local.ts).
// Ogni mese si può spendere l'importo del mese più l'avanzo dei mesi prima, meno quello che si è speso in più.
// A gennaio si riparte da zero: l'anno è il conto intero (importo × mesi).

import { dayNumber } from './time';

export const isMonth = (m: unknown): m is string => typeof m === 'string' && /^(20|21)\d{2}-(0[1-9]|1[0-2])$/.test(m);

export interface RolloverWindow {
  /** Primo mese che conta per il riporto di `month`: il mese di inizio nel suo anno, gennaio negli anni dopo. */
  start: string;
  /** Mesi interi già passati da `start` a `month` (0 nel primo mese). */
  months: number;
  /** Vero nell'anno del mese di inizio: solo lì vale il riporto iniziale salvato. */
  first: boolean;
}

/** Null se il riporto non vale per quel mese (nessun riporto, o mese prima dell'inizio: lì resta l'importo semplice). */
export function rolloverWindow(month: string, from: unknown): RolloverWindow | null {
  if (!isMonth(from) || !isMonth(month) || month < from) return null;
  const first = month.slice(0, 4) === from.slice(0, 4);
  const start = first ? from : `${month.slice(0, 4)}-01`;
  return { start, months: Number(month.slice(5, 7)) - Number(start.slice(5, 7)), first };
}

export interface RolloverView {
  from: string;
  start: string;
  /** Importo di ogni mese. */
  base: number;
  /** Avanzo (positivo) o sforamento (negativo) arrivato dai mesi prima: disponibile del mese = base + carried. */
  carried: number;
  /** Riporto iniziale salvato, contato dentro `carried` (0 dopo il primo anno). */
  carry_base: number;
  spent_before: number;
  /** Spese dei mesi prima senza cambio: contano 0, quindi il riporto è parziale. */
  missing_before: number;
  /** L'anno intero, da `start` a dicembre: budget, speso fino a questo mese compreso, quanto resta e mesi ancora da iniziare. */
  year: { budget: number; spent: number; left: number; months: number; months_left: number };
}

export function rolloverView(month: string, from: string, w: RolloverWindow, base: number, carry: number | null | undefined, spentBefore: number, missingBefore: number, spent: number): RolloverView {
  const carryBase = w.first ? Math.round(Number(carry) || 0) : 0;
  const yearMonths = 12 - Number(w.start.slice(5, 7)) + 1;
  const budget = carryBase + base * yearMonths;
  return {
    from, start: w.start, base, carried: carryBase + base * w.months - spentBefore, carry_base: carryBase, spent_before: spentBefore, missing_before: missingBefore,
    year: { budget, spent: spentBefore + spent, left: budget - spentBefore - spent, months: yearMonths, months_left: 12 - Number(month.slice(5, 7)) },
  };
}

// ---- La situazione dei budget di un mese: stesso calcolo per GET /api/budgets e per la copia sul telefono ----

export interface BudgetRow {
  category_id: string; amount: number; percent?: number | null; rollover_from?: string | null; rollover_carry?: number | null; period?: string | null;
  /** Tratti di prima del riporto (JSON di `RolloverSegment[]`, migrazione 0029): valgono per i mesi prima di `rollover_from`. */
  rollover_past?: string | null;
}

/**
 * Un tratto passato del budget con riporto: importo e riporto iniziale che valevano da `from` fino al tratto dopo.
 * Si salva quando «Solo da questo mese» o «Azzera il riporto» spostano l'inizio in avanti (scelta del proprietario del
 * 9 dic 2026): i mesi passati restano come erano, il cambio vale da adesso.
 */
export interface RolloverSegment { from: string; amount: number; carry: number }

/** Tratti passati validi, in ordine di mese; un valore illeggibile vale nessun tratto. */
export function pastSegments(v: unknown): RolloverSegment[] {
  let list: unknown = v;
  if (typeof v === 'string') { try { list = JSON.parse(v); } catch { return []; } }
  if (!Array.isArray(list)) return [];
  const ok = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 1e15;
  return list.filter((s): s is RolloverSegment => !!s && typeof s === 'object' && isMonth(s.from) && ok(s.amount) && s.amount >= 0 && ok(s.carry))
    .map((s) => ({ from: s.from, amount: Math.round(s.amount), carry: Math.round(s.carry) }))
    .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
}

/**
 * Tratti da salvare quando il riporto passa da `prev` a un nuovo mese di inizio `from`: con un inizio più avanti il tratto
 * di prima si aggiunge a quelli passati; con lo stesso inizio restano com'erano; con un inizio più indietro («Ricalcola»
 * da un mese prima) si tengono solo quelli prima di lui. Null = nessun tratto.
 */
export function nextPastSegments(prev: BudgetRow | null | undefined, from: string): string | null {
  const prevFrom = prev && prev.percent == null && isMonth(prev.rollover_from) ? prev.rollover_from : null;
  const past = prevFrom ? pastSegments(prev!.rollover_past).filter((s) => s.from < from) : [];
  if (prevFrom && prevFrom < from) past.push({ from: prevFrom, amount: prev!.amount, carry: Math.round(Number(prev!.rollover_carry) || 0) });
  return past.length ? JSON.stringify(past) : null;
}

/**
 * La riga del totale che vale per `month`: prima dell'inizio del riporto, il tratto passato in cui cade il mese; prima
 * del primo tratto, l'importo di quel tratto senza riporto, come prima di «Solo da questo mese» (audit del 10 dic, D21:
 * prendeva l'importo nuovo).
 */
export function totalRowFor(month: string, row: BudgetRow): BudgetRow {
  if (row.percent != null || !isMonth(row.rollover_from) || month >= row.rollover_from) return row;
  const segs = pastSegments(row.rollover_past);
  const seg = segs.filter((s) => s.from <= month).pop() ?? segs[0];
  return seg ? { ...row, amount: seg.amount, rollover_from: seg.from, rollover_carry: seg.carry } : row;
}
/** Somme di `amount_eur` delle spese di una categoria (negative = uscite): `m` nel mese, `y` da gennaio a fine mese, `b` dall'inizio del riporto al mese prima; `mm`/`bm` = spese senza cambio. */
export interface SpendSums { category_id: string | null; m: number; y: number; b: number; mm: number; bm: number; ym: number }
/**
 * `missing` solo nei budget annuali: spese da gennaio senza cambio, che contano 0 € finché il cambio non arriva. Quelle
 * dei mesi prima non stanno in `missing_fx` del mese, e il residuo dell'anno sembrava completo (R1, 20 dic 2026).
 */
export interface CategoryBudget { category_id: string; amount: number; spent: number; left: number; pct: number; missing?: number }

export interface BudgetView {
  month: string;
  days: { total: number; elapsed: number };
  /**
   * Budget totale del mese. Con `percent` (centesimi di punto) l'importo è quella parte delle entrate del mese prima
   * (`base_income`, tutte le categorie di entrata; `base_missing` = entrate senza cambio non contate), caso 31.
   * Con `rollover` l'importo è il disponibile del mese: importo di base più il riporto dei mesi prima (anche negativo).
   */
  total: { amount: number; spent: number; left: number; per_day: number; percent: number | null; base_month: string | null; base_income: number | null; base_missing: number; rollover: RolloverView | null } | null;
  categories: CategoryBudget[];
  /** Budget annuali di categoria: da gennaio a questo mese, fuori dai ritagli del totale mensile. */
  yearly: CategoryBudget[];
  year: { days: number; elapsed: number };
  rest: { amount: number; spent: number; left: number } | null;
  spent: number;
  /** Spese del mese senza cambio: contano 0 € finché il cambio non arriva, quindi il residuo è parziale (caso 23). */
  missing_fx: number;
}

export const prevMonth = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`;
};
export const nextMonth = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
};
/** Budget dal mese prima: entrate (millesimi di euro) × percentuale (centesimi di punto), arrotondato al centesimo. */
export const percentBudget = (income: number, percent: number) => Math.max(0, Math.round((income * percent) / 10_000 / 10) * 10);
/**
 * Quanto si può spendere al giorno: in centesimi interi per difetto, così «al giorno × giorni rimasti» non supera mai il
 * residuo (caso 36: 0,16 € per 30 giorni davano «0,01 € al giorno»).
 */
export const perDay = (left: number, daysLeft: number) => Math.max(0, Math.floor(left / daysLeft / 10) * 10);

const isYearly = (r: BudgetRow) => r.category_id !== '*' && r.period === 'year';
/** Il totale come valeva in `month` (con il suo tratto passato, se c'è). */
const totalOf = (rows: BudgetRow[], month: string) => {
  const t = rows.find((r) => r.category_id === '*');
  return t && totalRowFor(month, t);
};
/** Il riporto vale solo con un importo fisso. */
const windowOf = (month: string, rows: BudgetRow[]) => {
  const t = totalOf(rows, month);
  return t && t.percent == null ? rolloverWindow(month, t.rollover_from) : null;
};

/** Date che servono per leggere le spese: `lo` è il primo giorno da leggere (il mese, o più indietro per riporto e budget annuali). */
export function budgetRanges(month: string, rows: BudgetRow[]) {
  const from = `${month}-01`;
  const to = `${nextMonth(month)}-01`;
  const yearStart = `${month.slice(0, 4)}-01-01`;
  const w = windowOf(month, rows);
  const before = w ? `${w.start}-01` : from;
  const lo = rows.some(isYearly) ? yearStart : before;
  return { from, to, yearStart, before, lo, needsIncome: totalOf(rows, month)?.percent != null, base: prevMonth(month) };
}


export function computeBudget(month: string, today: string, rows: BudgetRow[], sums: SpendSums[], children: Array<{ id: string; parent_id: string | null }>,
  income: { income: number; missing: number } | null): BudgetView {
  const { from, to, yearStart, base } = budgetRanges(month, rows);
  const totalDays = dayNumber(to) - dayNumber(from);
  const elapsed = today < from ? 0 : today >= to ? totalDays : Number(today.slice(8, 10));
  const yearEnd = `${Number(month.slice(0, 4)) + 1}-01-01`;
  const yearDays = dayNumber(yearEnd) - dayNumber(yearStart);
  const year = { days: yearDays, elapsed: today < yearStart ? 0 : today >= yearEnd ? yearDays : dayNumber(today) - dayNumber(yearStart) + 1 };
  const byCat = new Map(sums.map((s) => [s.category_id, s]));
  // Netto del mese senza bloccarlo a zero: con un rimborso più grande delle spese serve il valore vero a «tutto il resto».
  const net = -sums.reduce((n, s) => n + s.m, 0);
  const ordered = [...rows].sort((a, b) => (a.category_id < b.category_id ? -1 : a.category_id > b.category_id ? 1 : 0));
  const totalRow = totalOf(rows, month);
  // Ogni spesa usa il ritaglio più specifico: una sottocategoria col proprio budget (dello stesso periodo) non consuma anche quello della madre.
  // Netto dei ritagli del mese: quanto hanno speso davvero, rimborsi compresi, per toglierlo da «tutto il resto».
  let carvedNet = 0;
  const list = (yearly: boolean): CategoryBudget[] => {
    const mine = ordered.filter((r) => r.category_id !== '*' && isYearly(r) === yearly);
    const funded = new Set(mine.map((r) => r.category_id));
    return mine.map((r) => {
      const ids = [r.category_id, ...children.filter((c) => c.parent_id === r.category_id && !funded.has(c.id)).map((c) => c.id)];
      const mineNet = -ids.reduce((n, id) => n + ((yearly ? byCat.get(id)?.y : byCat.get(id)?.m) ?? 0), 0);
      if (!yearly) carvedNet += mineNet;
      const s = Math.max(0, mineNet);
      const missing = yearly ? ids.reduce((n, id) => n + (byCat.get(id)?.ym ?? 0), 0) : 0;
      return { category_id: r.category_id, amount: r.amount, spent: s, left: r.amount - s, pct: r.amount > 0 ? Math.round((s / r.amount) * 100) : 0, ...(missing ? { missing } : {}) };
    }).sort((a, b) => b.pct - a.pct);
  };
  const cats = list(false);
  // Lo speso in testa è la somma di quello che la ripartizione mostra, non il netto di tutte le categorie bloccato a
  // zero: un rimborso più grande delle spese dentro una categoria azzerava lo speso dell'intero mese mentre le schede
  // sotto continuavano a mostrarlo (audit del 12 dic 2026, secondo giro; sui dati normali è lo stesso numero).
  const restSpent = Math.max(0, net - carvedNet);
  const spent = cats.reduce((n, c) => n + c.spent, 0) + restSpent;
  // Giorni rimasti contando oggi: il 17 di un mese di 30 ne restano 14.
  const daysLeft = today < from ? totalDays : today >= to ? 1 : totalDays - elapsed + 1;
  let total: BudgetView['total'] = null;
  let rest: BudgetView['rest'] = null;
  if (totalRow) {
    const pct = totalRow.percent ?? null;
    const inc = pct != null ? Math.max(0, income?.income ?? 0) : null;
    const w = windowOf(month, rows);
    const rollover = w ? rolloverView(month, totalRow.rollover_from!, w, totalRow.amount, totalRow.rollover_carry,
      sums.reduce((n, s) => n + Math.max(0, -s.b), 0), sums.reduce((n, s) => n + s.bm, 0), spent) : null;
    const amount = pct != null ? percentBudget(inc!, pct) : totalRow.amount + (rollover?.carried ?? 0);
    const left = amount - spent;
    total = { amount, spent, left, per_day: perDay(left, daysLeft), percent: pct, base_month: pct != null ? base : null, base_income: inc, base_missing: pct != null ? income?.missing ?? 0 : 0, rollover };
    const carved = cats.reduce((s, c) => s + c.amount, 0);
    const over = cats.reduce((s, c) => s + Math.max(0, c.spent - c.amount), 0);
    const restAmount = amount - carved;
    // «Tutto il resto» toglie il netto dei ritagli, non lo speso bloccato a zero: un rimborso dentro una categoria con
    // budget è suo e non deve regalare soldi a «tutto il resto» (audit dell'11 dic 2026).
    rest = { amount: restAmount, spent: restSpent, left: restAmount - restSpent - over };
  }
  return { month, days: { total: totalDays, elapsed }, total, categories: cats, yearly: list(true), year, rest, spent, missing_fx: sums.reduce((n, s) => n + s.mm, 0) };
}
