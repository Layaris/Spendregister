// Viaggi: luogo e date. Le spese restano nelle loro categorie; il viaggio è una vista sulle spese di quei giorni,
// più quelle aggiunte a mano (es. il volo comprato prima) e meno quelle tolte (es. l'affitto di casa).
import { Hono } from 'hono';
import { createOnce } from './catalog';
import { bad, body, newId, notFound, uid, type AppEnv } from './lib';
import { isCountryCode } from '../shared/countries';
import { historyDays, isDay } from '../shared/time';

export const tripsApi = new Hono<AppEnv>();

/** Condizione SQL "il movimento t fa parte del viaggio ?" (4 parametri: id del viaggio ripetuto). */
export const IN_TRIP = `((t.occurred_at >= (SELECT start_date FROM trips WHERE id = ?1 AND user_id = t.user_id) AND t.occurred_at < (SELECT date(end_date, '+1 day') FROM trips WHERE id = ?1 AND user_id = t.user_id)
  AND t.id NOT IN (SELECT transaction_id FROM trip_items WHERE trip_id = ?1 AND mode = 'out'))
  OR t.id IN (SELECT transaction_id FROM trip_items WHERE trip_id = ?1 AND mode = 'in' AND user_id = t.user_id))`;
const BASE = "t.user_id = ?2 AND t.deleted_at IS NULL AND t.duplicate_of IS NULL";

function check(b: { name?: string; place?: string | null; start_date?: string; end_date?: string; country?: string | null }) {
  const name = String(b.name ?? b.place ?? '').trim().slice(0, 80);
  if (!name) bad('Dai un nome al viaggio (es. Bangkok)');
  if (!isDay(b.start_date) || !isDay(b.end_date)) bad('Scegli le date del viaggio');
  if (b.end_date < b.start_date) bad('La fine del viaggio è prima dell’inizio');
  // Paese del viaggio: i suoi giorni contano lì in Statistiche › Paesi (shared/countries.ts). Facoltativo.
  if (b.country != null && b.country !== '' && !isCountryCode(b.country)) bad('Paese non valido');
  const country = b.country ? b.country : b.country === undefined ? undefined : null;
  return { name, place: b.place ? String(b.place).trim().slice(0, 120) || null : null, start: b.start_date, end: b.end_date, country };
}

tripsApi.get('/', async (c) => {
  const { results } = await c.env.DB.prepare(`SELECT tr.id, tr.name, tr.place, tr.start_date, tr.end_date, tr.country,
      (SELECT COALESCE(-SUM(t.amount_eur), 0) FROM transactions t WHERE ${BASE.replace(/\?2/g, 'tr.user_id')} AND t.type = 'expense' AND ${IN_TRIP.replace(/\?1/g, 'tr.id')}) AS spent,
      (SELECT COUNT(*) FROM transactions t WHERE ${BASE.replace(/\?2/g, 'tr.user_id')} AND t.type = 'expense' AND (t.currency <> 'EUR' AND t.fx_rate IS NULL AND t.amount <> 0 AND t.amount_eur = 0) AND ${IN_TRIP.replace(/\?1/g, 'tr.id')}) AS missing
    FROM trips tr WHERE tr.user_id = ? ORDER BY tr.start_date DESC`).bind(uid(c)).all();
  return c.json({ items: results });
});

tripsApi.post('/', async (c) => {
  const v = check(await body(c));
  // Doppio tocco, risposta persa o due schede con lo stesso viaggio: un viaggio solo, anche in parallelo (casi 134, 265).
  // Il luogo conta: «Sopralluogo» a Roma e a Napoli sono due viaggi (caso 262).
  // Anche il paese: «Sopralluogo» in Thailandia e in Malesia negli stessi giorni sono due viaggi (caso 328).
  const r = await createOnce(c.env.DB, 'trips', newId('trip'), uid(c), { name: v.name, place: v.place, start_date: v.start, end_date: v.end, country: v.country ?? null }, {});
  return c.json({ id: r.id, ...(r.repeated ? { repeated: true } : {}) });
});

tripsApi.put('/:id', async (c) => {
  const v = check(await body(c));
  // Senza `country` nella richiesta (app di prima) il paese resta quello di prima.
  const r = await c.env.DB.prepare(`UPDATE trips SET name = ?, place = ?, start_date = ?, end_date = ?${v.country !== undefined ? ', country = ?' : ''} WHERE id = ? AND user_id = ?`)
    .bind(v.name, v.place, v.start, v.end, ...(v.country !== undefined ? [v.country] : []), c.req.param('id'), uid(c)).run();
  if (!r.meta.changes) notFound('Viaggio non trovato');
  return c.json({ ok: true });
});

tripsApi.delete('/:id', async (c) => {
  const db = c.env.DB;
  const id = c.req.param('id');
  const u = uid(c);
  await db.batch([
    db.prepare('DELETE FROM trip_items WHERE trip_id = ? AND user_id = ?').bind(id, u),
    db.prepare('DELETE FROM trips WHERE id = ? AND user_id = ?').bind(id, u),
  ]);
  return c.json({ ok: true });
});

/** Riepilogo: totale, al giorno, confronto con un periodo normale, per categoria e per valuta. */
tripsApi.get('/:id', async (c) => {
  const db = c.env.DB;
  const id = c.req.param('id');
  const u = uid(c);
  const trip = await db.prepare('SELECT id, name, place, start_date, end_date, country FROM trips WHERE id = ? AND user_id = ?').bind(id, u)
    .first<{ id: string; name: string; place: string | null; start_date: string; end_date: string; country: string | null }>();
  if (!trip) notFound('Viaggio non trovato');
  const where = `${BASE} AND ${IN_TRIP}`;
  const days = Math.round((Date.parse(`${trip.end_date}T00:00:00Z`) - Date.parse(`${trip.start_date}T00:00:00Z`)) / 86400_000) + 1;
  // "Normale": la spesa media al giorno nei 90 giorni prima del viaggio, senza i movimenti di questo viaggio.
  const before = new Date(Date.parse(`${trip.start_date}T00:00:00Z`) - 90 * 86400_000).toISOString().slice(0, 10);
  const [tot, byCat, byCur, normal, dups, first] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS count, COALESCE(-SUM(CASE WHEN t.type = 'expense' THEN t.amount_eur END), 0) AS spent,
        COALESCE(SUM(CASE WHEN t.type = 'income' THEN t.amount_eur END), 0) AS income FROM transactions t WHERE ${where}`).bind(id, u).first<{ count: number; spent: number; income: number }>(),
    db.prepare(`SELECT t.category_id, -SUM(t.amount_eur) AS total, COUNT(*) AS count FROM transactions t WHERE ${where} AND t.type = 'expense'
        GROUP BY t.category_id ORDER BY total DESC, t.category_id`).bind(id, u).all<{ category_id: string | null; total: number; count: number }>(),
    // Per valuta, con quante spese non hanno ancora il cambio (caso 136: 50 CHF non sono 0 €).
    db.prepare(`SELECT t.currency, -SUM(t.amount) AS amount, -SUM(t.amount_eur) AS eur, SUM(CASE WHEN (t.currency <> 'EUR' AND t.fx_rate IS NULL AND t.amount <> 0 AND t.amount_eur = 0) THEN 1 ELSE 0 END) AS missing,
        -SUM(CASE WHEN (t.currency <> 'EUR' AND t.fx_rate IS NULL AND t.amount <> 0 AND t.amount_eur = 0) THEN t.amount ELSE 0 END) AS pending FROM transactions t WHERE ${where} AND t.type = 'expense'
        GROUP BY t.currency ORDER BY eur DESC, t.currency`).bind(id, u).all<{ currency: string; amount: number; eur: number; missing: number; pending: number }>(),
    db.prepare(`SELECT COALESCE(-SUM(t.amount_eur), 0) AS spent FROM transactions t WHERE ${BASE} AND t.type = 'expense'
        AND t.occurred_at >= ?3 AND t.occurred_at < ?4 AND NOT ${IN_TRIP}`).bind(id, u, before, trip.start_date).first<{ spent: number }>(),
    // Possibili doppioni nelle date del viaggio: esclusi dai totali, ma l'elenco li mostra (caso 133).
    db.prepare(`SELECT COUNT(*) AS n FROM transactions t WHERE t.user_id = ?2 AND t.deleted_at IS NULL AND t.duplicate_of IS NOT NULL AND ${IN_TRIP}`).bind(id, u).first<{ n: number }>(),
    // Primo movimento del bilancio: la media «normale» si fa sui giorni di storico che ci sono davvero, non sempre su 90
    // (con un bilancio cominciato da poco i giorni normali sembravano costare una frazione del vero).
    db.prepare(`SELECT t.occurred_at AS first FROM transactions t WHERE ${BASE} ORDER BY t.occurred_at LIMIT 1`).bind(id, u).first<{ first: string | null }>(),
  ]);
  const normalDays = historyDays(first?.first, trip.start_date, 90);
  const spent = tot?.spent ?? 0;
  return c.json({
    ...trip, days, count: tot?.count ?? 0, spent, income: tot?.income ?? 0, per_day: Math.round(spent / days),
    normal_per_day: normal?.spent && normalDays ? Math.round(normal.spent / normalDays) : null,
    by_category: byCat.results, by_currency: byCur.results, duplicates: dups?.n ?? 0, missing: byCur.results.reduce((a, r) => a + r.missing, 0),
  });
});

/** Il viaggio di un movimento (se c'è) e i viaggi in cui le sue date cadono. */
tripsApi.get('/of/:txId', async (c) => {
  const db = c.env.DB;
  const u = uid(c);
  const tx = await db.prepare('SELECT id, occurred_at FROM transactions WHERE id = ? AND user_id = ?').bind(c.req.param('txId'), u).first<{ id: string; occurred_at: string }>();
  if (!tx) notFound('Movimento non trovato');
  const { results } = await db.prepare(`SELECT tr.id, tr.name,
      (SELECT mode FROM trip_items WHERE trip_id = tr.id AND transaction_id = ?) AS mode,
      (substr(?, 1, 10) BETWEEN tr.start_date AND tr.end_date) AS in_dates
    FROM trips tr WHERE tr.user_id = ?`).bind(tx.id, tx.occurred_at, u).all<{ id: string; name: string; mode: string | null; in_dates: number }>();
  // Viaggi sovrapposti: il movimento conta in tutti quelli che lo includono, e il dettaglio li dice tutti (caso 137).
  const all = results.filter((r) => r.mode === 'in' || (r.in_dates && r.mode !== 'out')).map((r) => ({ id: r.id, name: r.name }));
  return c.json({ trip: all[0] ?? null, trips: all });
});

/** Mette un movimento in un viaggio (trip_id) o lo toglie da tutti (null). */
tripsApi.put('/of/:txId', async (c) => {
  const db = c.env.DB;
  const u = uid(c);
  const b = await body<{ trip_id?: string | null }>(c);
  const tx = await db.prepare('SELECT id, occurred_at FROM transactions WHERE id = ? AND user_id = ?').bind(c.req.param('txId'), u).first<{ id: string; occurred_at: string }>();
  if (!tx) notFound('Movimento non trovato');
  const day = tx.occurred_at.slice(0, 10);
  const { results: trips } = await db.prepare('SELECT id, start_date, end_date FROM trips WHERE user_id = ?').bind(u).all<{ id: string; start_date: string; end_date: string }>();
  if (b.trip_id && !trips.some((t) => t.id === b.trip_id)) notFound('Viaggio non trovato');
  const stmts: D1PreparedStatement[] = [db.prepare('DELETE FROM trip_items WHERE transaction_id = ? AND user_id = ?').bind(tx.id, u)];
  for (const t of trips) {
    const inDates = day >= t.start_date && day <= t.end_date;
    const want = t.id === b.trip_id;
    // Scelta esplicita: resta anche se poi cambia la data (caso 264).
    if (want) stmts.push(db.prepare("INSERT INTO trip_items (user_id, trip_id, transaction_id, mode) VALUES (?, ?, ?, 'in')").bind(u, t.id, tx.id));
    if (!want && inDates) stmts.push(db.prepare("INSERT INTO trip_items (user_id, trip_id, transaction_id, mode) VALUES (?, ?, ?, 'out')").bind(u, t.id, tx.id));
  }
  await db.batch(stmts);
  return c.json({ ok: true });
});
