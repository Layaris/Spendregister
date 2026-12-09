// Costo del cambio stimato per carta (ricarico calcolato da una spesa con l'addebito vero).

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
 * costo non si sa: si contano a parte (`fx_missing`, U34), non come zero.
 */
export function feesView(rows: FeeRow[], cardsFx: CardFx[]) {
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
  const cards = [...by.values()].filter((x) => x.fees > 0 || x.cash > 0 || x.fx > 0 || x.fx_missing > 0).sort((p, q) => q.fees + q.fx - (p.fees + p.fx));
  const sum = (f: (x: (typeof cards)[number]) => number) => cards.reduce((a, x) => a + f(x), 0);
  return { cards, fees: sum((x) => x.fees), cash: sum((x) => x.cash), fx: sum((x) => x.fx), fx_missing: sum((x) => x.fx_missing) };
}
