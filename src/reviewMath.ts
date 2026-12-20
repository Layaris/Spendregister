import { toMilli } from '../shared/money';

type Article = { category_id: string | null; amount: number; eligible: boolean };

/** Ripartizione del buono per articolo, poi aggregazione per categoria. Tutti gli importi in millesimi.
 * BigInt solo per il prodotto intermedio, che può superare MAX_SAFE_INTEGER anche su uno scontrino IDR. */
export function receiptShares(rows: Article[], discount: number, step: number) {
  const valid = (n: number) => Number.isSafeInteger(n) && n >= 0 && n % step === 0;
  if (!rows.length || !valid(discount) || rows.some((r) => !valid(r.amount) || !r.amount || !r.category_id)) return null;
  const base = rows.reduce((sum, r) => sum + (r.eligible ? r.amount : 0), 0);
  if (!valid(base) || discount > base) return null;
  const denominator = BigInt(base || 1);
  const parts = rows.map((r, i) => {
    const n = BigInt(r.eligible ? r.amount : 0) * BigInt(discount / step);
    return { i, units: Number(n / denominator), remainder: Number(n % denominator) };
  });
  const missing = discount / step - parts.reduce((sum, p) => sum + p.units, 0);
  for (const p of [...parts].sort((a, b) => b.remainder - a.remainder).slice(0, missing)) p.units++;
  const totals = new Map<string, number>();
  rows.forEach((r, i) => totals.set(r.category_id!, (totals.get(r.category_id!) ?? 0) + r.amount - parts[i].units * step));
  return [...totals].filter(([, v]) => v > 0).map(([category_id, amount]) => ({ category_id, amount }));
}

/** L'assenza di un'ora non permette di distinguere pagamenti di uguale importo. */
export function dayMatches(
  rows: { amount: number; currency: string; occurred_at: string }[],
  amount: number,
  currency: string,
  time: string | null
) {
  return rows.flatMap((r, i) =>
    r.amount === -toMilli(amount) && currency === r.currency && (!time || r.occurred_at.slice(11, 16) === time) ? [i] : []
  );
}
