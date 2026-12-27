// Costo del cambio stimato per carta (ricarico calcolato da una spesa con l'addebito vero).
import { appLabel } from './apps';

export interface CardFx { card: string; currency: string | null; markup_bp: number | null; sample_tx_id: string | null; sample_charged: number | null; updated_at: string }

/** Ricarico stimato in millesimi di euro. `missing`: la spesa non ha cambio, il costo non si sa (null, non zero: U34). */
export function fxFeeEstimate(fx: CardFx | null | undefined, currency: string, amountEur: number, missing = false): number | null {
  if (!fx || fx.markup_bp == null || !fx.currency || fx.currency === currency || missing) return null;
  return Math.round((Math.abs(amountEur) * Math.max(0, fx.markup_bp)) / 10000);
}

/** Una riga di `/stats/fees` prima della stima: commissioni, prelievi e pagato per carta e valuta. */
export interface FeeRow { card: string; currency: string; fees: number; fees_n: number; cash: number; cash_n: number; paid: number; paid_missing: number }

/**
 * Risposta di `/stats/fees` (server e copia sul telefono): per carta commissioni, prelievi e costo del cambio stimato,
 * cioè il ricarico della carta sulle spese in una valuta diversa dalla sua. Le spese senza cambio valgono 0 € e il loro
 * costo non si sa: si contano a parte (`fx_missing`, U34), non come zero. `categories`: dove l'app trova i movimenti contati.
 */
export function feesView(rows: FeeRow[], cardsFx: CardFx[], categories: { fees: string; cash: string }) {
  const fxBy = new Map(cardsFx.map((f) => [f.card, f]));
  const by = new Map<string, { card: string; fees: number; fees_n: number; cash: number; cash_n: number; fx: number; fx_pct: number | null; fx_missing: number }>();
  for (const r of rows) {
    const x = by.get(r.card) ?? { card: r.card, fees: 0, fees_n: 0, cash: 0, cash_n: 0, fx: 0, fx_pct: null, fx_missing: 0 };
    x.fees += r.fees; x.fees_n += r.fees_n; x.cash += r.cash; x.cash_n += r.cash_n;
    const f = fxBy.get(r.card);
    const est = fxFeeEstimate(f, r.currency, r.paid);
    if (est != null) { x.fx += est; x.fx_pct = (f!.markup_bp ?? 0) / 100; x.fx_missing += r.paid_missing; }
    by.set(r.card, x);
  }
  // Una commissione ancora senza cambio vale 0 € ma c'è: si deve poter aprire e correggere. Lo stesso un ricarico dello 0%.
  const cards = [...by.values()].filter((x) => x.fees_n > 0 || x.cash_n > 0 || x.fx_pct != null).sort((p, q) => q.fees + q.fx - (p.fees + p.fx));
  const sum = (f: (x: (typeof cards)[number]) => number) => cards.reduce((a, x) => a + f(x), 0);
  return { cards, categories, fees: sum((x) => x.fees), cash: sum((x) => x.cash), fx: sum((x) => x.fx), fx_missing: sum((x) => x.fx_missing) };
}

/**
 * Elenco di `/cards` (server e copia sul telefono): le carte viste nei movimenti (`used`), più quelle delle fonti imparate
 * e dei lettori, con il nome leggibile della fonte («com.revolut.revolut» diventa «Revolut») e il costo del cambio.
 */
export function cardsView<F extends { card: string }>(
  used: { name: string; count: number; month_spent: number }[],
  sources: { card: string; key: string }[],
  parsers: { name: string; app: string }[],
  cardsFx: F[],
) {
  const map = new Map<string, { name: string; count: number; month_spent: number; sources: string[] }>();
  const get = (name: string) => {
    if (!map.has(name)) map.set(name, { name, count: 0, month_spent: 0, sources: [] });
    return map.get(name)!;
  };
  for (const t of used) Object.assign(get(t.name), { count: t.count, month_spent: t.month_spent });
  const add = (name: string, key: string) => { const x = get(name); const label = appLabel(key) ?? key; if (!x.sources.includes(label)) x.sources.push(label); };
  for (const s of sources) add(s.card, s.key);
  for (const p of parsers) add(p.name, p.app.toLowerCase());
  const fx = new Map(cardsFx.map((f) => [f.card, f]));
  return { items: [...map.values()].map((x) => ({ ...x, fx: fx.get(x.name) ?? null })).sort((a, b) => b.month_spent - a.month_spent || b.count - a.count || a.name.localeCompare(b.name)) };
}
