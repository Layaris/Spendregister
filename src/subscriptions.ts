// Abbonamenti: i tipi della risposta di /recurring, la sua lettura e il riconoscimento dei pagamenti. Servono anche a Home,
// Movimenti e Budget: stanno qui e non nella pagina Abbonamenti, che si carica a parte (src/App.tsx).
import { fxMissing } from '../shared/review';
import { subscriptionMatcher, type SubscriptionState } from '../shared/recurring';
import type { Tx } from './api';
import { useApi, useStore } from './store';
import { localDay } from './util';

export type Period = 'week' | 'month' | 'year';
/** `day`: giorno del mese della serie quando la data proposta non è il suo (il 31, proposto il 28 febbraio); si rimanda com'è. */
export interface Suggestion { merchant: string; period: Period; every: number; amount_eur: number; last_date: string; next_date: string; count: number; category_id: string | null; day?: number }
export interface Confirmed {
  id: string; merchant: string; category_id: string | null; amount_eur: number; amount?: number | null; currency?: string | null; period: Period; every: number;
  last_date: string | null; next_date: string | null; late: boolean; new_amount: number | null; new_amount_original?: number | null; new_currency?: string | null;
  per_month: number; per_year?: number; auto_add?: number | boolean; account_id?: string | null;
  /** Addebito di adesso: pagato, da pagare, in ritardo, prossimo. */
  state?: SubscriptionState; day?: number | null; skipped?: string[]; paid_on_skip?: boolean;
  /** Ultimo pagamento riconosciuto (collegamento) e se è la copia registrata da Ledgy. */
  last_id?: string | null; last_auto?: boolean;
  /** Giorno della copia di Ledgy tolta perché è arrivata la spesa vera (ultimi 60 giorni). */
  replaced?: string | null;
}
/** «È il rinnovo di…?»: un pagamento recente con un nome simile a quello di un abbonamento. */
export interface RenewalCheck { id: string; merchant: string; tx_id: string; tx_merchant: string; day: string; amount_eur: number; amount: number | null; currency: string | null }
export interface RecurringData { confirmed: Confirmed[]; suggestions: Suggestion[]; per_month: number; per_year?: number; dismissed: number; checks?: RenewalCheck[] }

/**
 * Il movimento è il pagamento di un abbonamento confermato? Stesso nome e importo simile, come nella pagina Abbonamenti
 * (un acquisto diverso nello stesso negozio no). Per l'icona nell'elenco dei movimenti.
 */
export function subscriptionTest(confirmed: Confirmed[], rows: Tx[] = []): (t: Tx) => boolean {
  const isSubscription = subscriptionMatcher(confirmed.map((c) => ({ ...c, amount: c.amount ?? null, currency: c.currency ?? null })));
  // Una spesa divisa è un pagamento solo: ogni quota si confronta col totale delle quote, come nella pagina Abbonamenti e
  // nei Paesi (caso 326: l'icona c'era sulla quota da 60 € e non su quella da 40 €).
  const groups = new Map<string, { amount: number; amount_eur: number; missing: boolean }>();
  for (const t of rows) {
    if (!t.split_group) continue;
    const g = groups.get(t.split_group) ?? { amount: 0, amount_eur: 0, missing: false };
    groups.set(t.split_group, { amount: g.amount + t.amount, amount_eur: g.amount_eur + t.amount_eur, missing: g.missing || fxMissing(t) });
  }
  return (t) => {
    if (t.type !== 'expense') return false;
    const g = t.split_group ? groups.get(t.split_group) : undefined;
    return isSubscription(t.merchant, g
      ? { amount_eur: g.amount_eur, amount: g.amount, currency: t.currency, fx_missing: g.missing ? 1 : 0 }
      : { amount_eur: t.amount_eur, amount: t.amount, currency: t.currency, fx_missing: fxMissing(t) ? 1 : 0 });
  };
}

export function useRecurring(enabled = true) {
  const store = useStore();
  return useApi<RecurringData>(enabled ? `/recurring?today=${localDay()}` : null, [store.review_count]);
}
