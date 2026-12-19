/** Quote visive in decimi di percentuale. Se la somma torna, i resti maggiori
 * ricevono il decimo mancante, così anche tre terzi danno 100,0%. */
export function percentageShares(values: number[], total: number): number[] {
  if (total <= 0) return [];
  const parts = values.map((value) => value * 1000 / total);
  if (values.reduce((a, b) => a + b, 0) !== total) return parts.map((p) => Math.round(p) / 10);
  const tenths = parts.map(Math.floor);
  const missing = 1000 - tenths.reduce((a, b) => a + b, 0);
  const order = parts.map((p, i) => ({ i, remainder: p - tenths[i] })).sort((a, b) => b.remainder - a.remainder);
  for (const { i } of order.slice(0, missing)) tenths[i]++;
  return tenths.map((p) => p / 10);
}

/** Percentuali in centesimi di punto. Non interpretare “1.000” come 1%. */
export function points(text: string): number | null {
  if (!/^\d{1,3}([.,]\d{1,2})?$/.test(text.trim())) return null;
  const n = Math.round(Number(text.replace(',', '.')) * 100);
  return n > 0 && n <= 10000 ? n : null;
}

/** Distribuisce le unità minime di valuta per resto maggiore, anche a parità di resto.
 * Si moltiplica solo il resto piccolo per evitare di superare gli interi esatti. */
export function splitByPercent(total: number, step: number, shares: number[]): number[] | null {
  if (total <= 0 || total % step || shares.some(n => !Number.isInteger(n) || n < 0) ||
      shares.reduce((a, b) => a + b, 0) !== 10000) return null;
  const units = total / step;
  const amounts = shares.map(n => Math.floor(units / 10000) * n + Math.floor((units % 10000) * n / 10000));
  const left = units - amounts.reduce((a, b) => a + b, 0);
  const order = shares.map((n, i) => ({ i, rem: (units % 10000) * n % 10000 })).sort((a, b) => b.rem - a.rem);
  for (const { i } of order.slice(0, left)) amounts[i]++;
  return amounts.map(x => x * step);
}
