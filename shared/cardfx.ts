// Costo del cambio stimato per carta (ricarico calcolato da una spesa con l'addebito vero).

export interface CardFx { card: string; currency: string | null; markup_bp: number | null; sample_tx_id: string | null; sample_charged: number | null; updated_at: string }

/** Ricarico stimato in millesimi di euro. `missing`: la spesa non ha cambio, il costo non si sa (null, non zero: U34). */
export function fxFeeEstimate(fx: CardFx | null | undefined, currency: string, amountEur: number, missing = false): number | null {
  if (!fx || fx.markup_bp == null || !fx.currency || fx.currency === currency || missing) return null;
  return Math.round((Math.abs(amountEur) * Math.max(0, fx.markup_bp)) / 10000);
}
