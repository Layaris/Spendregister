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
