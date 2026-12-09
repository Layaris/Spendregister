// Avvisi calcolati sia dal server sia dall'app (copia locale dei dati).

/** Avvisi chiusi tenuti nell'account (users.dismissed_alerts): oltre si dimenticano i più vecchi, ormai scaduti. */
export const MAX_DISMISSED = 300;

/** Aggiunge in fondo gli avvisi chiusi ora (senza doppioni) e tiene gli ultimi `MAX_DISMISSED`. */
export function addDismissed(saved: readonly string[], ids: readonly string[]): string[] {
  const fresh = new Set(ids);
  return [...saved.filter((k) => !fresh.has(k)), ...fresh].slice(-MAX_DISMISSED);
}

/** Toglie gli avvisi chiusi: uguale per il server e per la copia sul telefono. */
export function hideDismissed<T extends { id: string }>(alerts: T[], dismissed: readonly string[] | undefined): T[] {
  if (!dismissed?.length) return alerts;
  const hidden = new Set(dismissed);
  return alerts.filter((a) => !hidden.has(a.id));
}

/** Il testo lo compone l'app (valuta di visualizzazione): qui solo i dati. */
import type { BudgetView } from './budget';

export interface Alert { id: string; kind: 'unusual' | 'duplicate' | 'fees' | 'budget' | 'capture_silent'; days?: number; device?: string; tx?: string; amount?: number; avg?: number; merchant?: string | null; category_id?: string; pct?: number; yearly?: boolean; cards?: Array<{ card: string; total: number }> }

interface DupRow { id: string; merchant: string | null; amount: number; currency: string; type: string; amount_eur: number; occurred_utc: string; split_group?: string | null }

/** Coppie con stesso importo, valuta, tipo e negozio a meno di un'ora; avvisa sul più recente (al massimo 5). */
export function findDuplicates(rows: DupRow[], from: string): Alert[] {
  const out: Alert[] = [];
  const sorted = [...rows].sort((a, b) => a.occurred_utc.localeCompare(b.occurred_utc) || a.id.localeCompare(b.id));
  for (let i = 0; i < sorted.length && out.length < 5; i++) {
    const b = sorted[i];
    const tb = Date.parse(b.occurred_utc);
    for (let j = i - 1; j >= 0; j--) {
      const a = sorted[j];
      if (tb - Date.parse(a.occurred_utc) >= 3600_000) break;
      if (a.amount !== b.amount || a.currency !== b.currency || a.type !== b.type) continue;
      if ((a.merchant ?? '').toLowerCase() !== (b.merchant ?? '').toLowerCase()) continue;
      // Due parti della stessa spesa divisa non sono doppioni (caso 140).
      if (a.split_group && a.split_group === b.split_group) continue;
      if (a.occurred_utc.slice(0, 10) < from && b.occurred_utc.slice(0, 10) < from) continue;
      const [x, y] = a.id < b.id ? [a.id, b.id] : [b.id, a.id];
      out.push({ id: `dup:${x}:${y}`, kind: 'duplicate', tx: b.id, amount: -b.amount_eur, merchant: b.merchant });
      break;
    }
  }
  return out;
}

/** Telefoni che mandavano spese e tacciono da almeno 2 giorni: uno per uno (caso 142: uno attivo nascondeva gli altri). */
export function silentDevices(devs: Array<{ name: string; last_capture_at: string | null }>, today: string): Alert[] {
  const out: Alert[] = [];
  for (const d of [...devs].filter((x) => x.last_capture_at).sort((a, b) => a.name.localeCompare(b.name) || a.last_capture_at!.localeCompare(b.last_capture_at!))) {
    const days = Math.floor((Date.parse(`${today}T23:59:59Z`) - Date.parse(d.last_capture_at!)) / 86400_000);
    if (days >= 2) out.push({ id: `silent:${d.name}:${d.last_capture_at!.slice(0, 10)}`, kind: 'capture_silent', days, device: d.name });
  }
  return out;
}

/**
 * Avviso di un budget: le soglie sugli importi veri, non sulla percentuale arrotondata (caso 259: €9.951 su €10.000
 * diceva «superato» con €49 ancora disponibili, e l'80% scattava a 79,51%). «Superato» solo oltre l'importo.
 */
export function budgetAlert(categoryId: string, spent: number, amount: number, left: number, month: string): Alert | null {
  if (!(amount > 0) || spent * 100 < amount * 80) return null;
  const over = spent > amount;
  const pct = over ? Math.round((spent / amount) * 100) : Math.min(99, Math.round((spent / amount) * 100));
  return { id: `budget:${categoryId}:${month}:${over ? 100 : 80}`, kind: 'budget', amount: left, category_id: categoryId, pct };
}

/**
 * Avvisi dei budget di oggi, uguali sul server e sulla copia: categorie del mese, totale, budget annuali di categoria.
 * Con il riporto il disponibile del mese può essere zero o negativo (sforamenti dei mesi prima): ogni spesa è già oltre.
 */
export function budgetAlerts(b: Pick<BudgetView, 'categories' | 'yearly' | 'total'>, today: string): Alert[] {
  const month = today.slice(0, 7);
  const out: Alert[] = [];
  const push = (a: Alert | null) => { if (a) out.push(a); };
  for (const c of b.categories) push(budgetAlert(c.category_id, c.spent, c.amount, c.left, month));
  if (b.total && b.total.amount > 0) push(budgetAlert('*', b.total.spent, b.total.amount, b.total.left, month));
  else if (b.total?.rollover && b.total.spent > 0) out.push({ id: `budget:*:${month}:100`, kind: 'budget', amount: b.total.left, category_id: '*', pct: 100 });
  for (const c of b.yearly) {
    const a = budgetAlert(c.category_id, c.spent, c.amount, c.left, today.slice(0, 4));
    if (a) out.push({ ...a, yearly: true });
  }
  return out;
}

/**
 * «Come finirà il mese» (server e copia sul telefono): media per categoria degli ultimi mesi interi (`past`, servono almeno
 * 2 mesi con movimenti) contro il mese in corso (`now`); per ogni categoria si prevede il più alto fra media e già speso.
 */
export function monthForecast(
  past: { m: string; type: string; category_id: string | null; total: number }[],
  now: { type: string; category_id: string | null; total: number }[],
) {
  const months = new Set(past.map((r) => r.m)).size;
  if (months < 2) return { months, spent: null };
  const avg = new Map<string, number>();
  let avgIncome = 0;
  for (const r of past) {
    if (r.type === 'income') avgIncome += r.total / months;
    else avg.set(r.category_id ?? '', (avg.get(r.category_id ?? '') ?? 0) - r.total / months);
  }
  const spentNow = new Map<string, number>();
  let incomeNow = 0;
  for (const r of now) {
    if (r.type === 'income') incomeNow += r.total;
    else spentNow.set(r.category_id ?? '', (spentNow.get(r.category_id ?? '') ?? 0) - r.total);
  }
  let expected = 0;
  let spent = 0;
  for (const k of new Set([...avg.keys(), ...spentNow.keys()])) {
    expected += Math.max(avg.get(k) ?? 0, spentNow.get(k) ?? 0);
    spent += spentNow.get(k) ?? 0;
  }
  return { months, spent: Math.round(spent), expected_spend: Math.round(expected), income: Math.round(incomeNow), expected_income: Math.round(Math.max(avgIncome, incomeNow)) };
}
