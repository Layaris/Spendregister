// Spese fisse di casa che cadono nelle date di un viaggio (F3): l'affitto o Netflix pagati mentre sei a Bangkok non sono
// costi del viaggio e ne falsavano totale e media al giorno. Sono i pagamenti degli abbonamenti confermati: restano fuori
// finché non li si conta a mano nel viaggio (`trip_items` con `in`). Stessa regola per server e copia sul telefono.
import { placeRows, type PlaceSource, type SubscriptionRef } from './countries';

/** Come `COLLATE NOCASE` di SQLite: solo le lettere A–Z. */
const nocase = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** Id delle spese che sono il pagamento di un abbonamento. `rows` porta anche tutte le quote delle spese divise. */
export function fixedPayments(rows: PlaceSource[], subs: SubscriptionRef[]): Set<string> {
  const names = new Set(subs.map((s) => nocase(s.merchant)));
  const known = new Set(rows.filter((t) => t.merchant != null && names.has(nocase(t.merchant))).map((t) => t.id));
  return new Set(placeRows(rows, subs).filter((r) => r.recurring && r.expense && known.has(r.id)).map((r) => r.id));
}
