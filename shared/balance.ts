// La serie del saldo conserva l'intero intervallo osservabile. Negli intervalli lunghi si valutano
// al massimo 1.100 punti, includendo tutti i movimenti fra un punto e il successivo.
const DAY_MS = 86_400_000;
const MAX_POINTS = 1100;
const stamp = (day: string) => Date.parse(`${day}T00:00:00Z`);
const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);

export function balanceRange(q: { from?: string; to?: string; days?: string }, today: string) {
  const tomorrow = stamp(today) + DAY_MS;
  if (q.from && q.to) {
    const first = stamp(q.from);
    const until = stamp(q.to);
    if (!Number.isFinite(first) || !Number.isFinite(until) || isoDay(first) !== q.from || isoDay(until) !== q.to) return null;
    const days = (Math.min(tomorrow, until) - first) / DAY_MS;
    return days > 0 ? { start: q.from, days } : null;
  }
  const days = Math.min(366, Math.trunc(Number(q.days)) || 30);
  return days > 0 ? { start: isoDay(tomorrow - days * DAY_MS), days } : null;
}

/** I delta sono ordinati per giorno locale crescente, come in SQL e nell'indice cronologico della copia. */
export function balanceSeries(range: { start: string; days: number }, before: number, deltas: Array<{ day: string; delta: number }>) {
  const count = Math.min(range.days, MAX_POINTS);
  const first = stamp(range.start);
  const series: Array<{ day: string; balance: number }> = [];
  let next = 0;
  let balance = before;
  for (let i = 0; i < count; i++) {
    const offset = count === 1 ? 0 : Math.round(i * (range.days - 1) / (count - 1));
    const day = isoDay(first + offset * DAY_MS);
    while (next < deltas.length && deltas[next].day <= day) balance += deltas[next++].delta;
    series.push({ day, balance });
  }
  return series;
}

/**
 * Il saldo di ogni giorno andando all'indietro da quello di adesso (`now`), che conta anche i movimenti con data futura: per un
 * conto solo, nella sua valuta. `deltas` in qualunque ordine, da `from` in poi.
 */
export function balanceBack(now: number, deltas: Array<{ day: string; delta: number }>, from: string, today: string) {
  const byDay = new Map<string, number>();
  let balance = now;
  for (const { day, delta } of deltas) if (day > today) balance -= delta; else byDay.set(day, (byDay.get(day) ?? 0) + delta);
  const series: Array<{ day: string; balance: number }> = [];
  for (let time = stamp(today); time >= stamp(from); time -= DAY_MS) {
    const day = isoDay(time);
    series.push({ day, balance });
    balance -= byDay.get(day) ?? 0;
  }
  return series.reverse();
}

/** Conti attivi come in Home. La partenza è ricostruita, non è uno
 * storico dei cambi. Le rettifiche e gli spostamenti restano separati. */
export interface BalanceDetails {
  start: number; expense: number; income: number; transfer: number; future: number; missing: number;
  upcoming: Array<{ id: string; day: string; merchant: string | null; amount: number }>;
}
export function balanceDetails(initial: number, booked: number, missing: number): BalanceDetails {
  return { start: initial + booked, expense: 0, income: 0, transfer: 0, future: 0, missing, upcoming: [] };
}
export function addFlow(info: BalanceDetails, group: 'expense' | 'income' | 'transfer' | 'future', amount: number) {
  info[group] += amount;
  info.start -= amount;
}
