// Dove eri ogni giorno (shared/countries.ts): lettura dei movimenti che servono, uguale alla copia sul telefono
// (shared/local.ts, `placeInputs`). Si leggono i giorni del periodo più 190 giorni prima e 14 dopo (placeWindow).
import { daysIn, placeDays, placeRows, placeWindow, type PlaceRow, type PlaceSource, type PlaceTrip, type SubscriptionRef } from '../shared/countries';

/** Movimenti, viaggi con il paese e abbonamenti confermati per i giorni da `from` a `to` (escluso). */
export async function loadPlaces(db: D1Database, userId: string, from: string, to: string): Promise<{ rows: PlaceRow[]; trips: PlaceTrip[] }> {
  const w = placeWindow(from, to);
  const [txs, trips, subs] = await Promise.all([
    // Stessa condizione di isPlaceSource: spese e lato in uscita dei prelievi dalle notifiche.
    db.prepare(`SELECT id, occurred_at, currency, type, source, amount, amount_eur, fx_rate, merchant, split_group, country, phone_tz
        FROM transactions INDEXED BY tx_user_occurred
        WHERE user_id = ? AND deleted_at IS NULL AND duplicate_of IS NULL AND occurred_at >= ? AND occurred_at < ?
          AND (type = 'expense' OR (type = 'transfer' AND source = 'capture' AND transfer_group IS NOT NULL AND amount < 0))`)
      .bind(userId, w.from, w.to).all<PlaceSource>(),
    db.prepare('SELECT id, name, country, start_date, end_date FROM trips WHERE user_id = ? AND country IS NOT NULL').bind(userId).all<PlaceTrip>(),
    db.prepare("SELECT merchant, amount_eur, amount, currency, auto_add FROM recurring WHERE user_id = ? AND status = 'confirmed'").bind(userId).all<SubscriptionRef>(),
  ]);
  return { rows: placeRows(txs.results, subs.results), trips: trips.results };
}

/**
 * Filtro «paese» per movimenti e statistiche: un movimento è del paese se l'ha scelto a mano, oppure se non ha una
 * scelta e il suo giorno è lì. SQL da aggiungere alla condizione (colonne della tabella `t` o senza prefisso).
 */
export async function countryFilter(db: D1Database, userId: string, code: string, from: string, to: string, col = (c: string) => c) {
  const { rows, trips } = await loadPlaces(db, userId, from, to);
  const days = daysIn(placeDays(rows, trips, placeWindow(from, to)), code).filter((d) => d >= from && d < to);
  return {
    sql: `(${col('country')} = ? OR (${col('country')} IS NULL AND substr(${col('occurred_at')}, 1, 10) IN (SELECT value FROM json_each(?))))`,
    args: [code, JSON.stringify(days)] as unknown[],
  };
}
