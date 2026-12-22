import { readStages } from '../shared/stages';
// Viaggi: luogo e date. Le spese restano nelle loro categorie; il viaggio è una vista sulle spese di quei giorni,
// più quelle aggiunte a mano (es. il volo comprato prima) e meno quelle tolte (es. l'affitto di casa).
import { Hono } from 'hono';
import { createOnce } from './catalog';
import { HttpError, bad, body, fxMissingSql, newId, notFound, optText, text, uid, type AppEnv } from './lib';
import { loadFixed } from './places';
import { isCountryCode } from '../shared/countries';
import { daysBetween, historyDays, isDay, shiftDay } from '../shared/time';

export const tripsApi = new Hono<AppEnv>();

/** Condizione SQL "il movimento t fa parte del viaggio ?1"; ?3 = pagamenti degli abbonamenti (`loadFixed`), fuori se non contati a mano. */
export const IN_TRIP = `((t.occurred_at >= (SELECT start_date FROM trips WHERE id = ?1 AND user_id = t.user_id) AND t.occurred_at < (SELECT date(end_date, '+1 day') FROM trips WHERE id = ?1 AND user_id = t.user_id)
  AND t.id NOT IN (SELECT transaction_id FROM trip_items WHERE trip_id = ?1 AND mode = 'out') AND t.id NOT IN (SELECT value FROM json_each(?3)))
  OR t.id IN (SELECT transaction_id FROM trip_items WHERE trip_id = ?1 AND mode = 'in' AND user_id = t.user_id))`;
const BASE = "t.user_id = ?2 AND t.deleted_at IS NULL AND t.duplicate_of IS NULL";

function check(b: { name?: unknown; place?: unknown; start_date?: string; end_date?: string; country?: string | null }) {
  // Nome e luogo sono testo: un valore di un altro tipo è 400, non una riga con «1,2» dentro (audit del 12 dic 2026).
  const name = text(b.name ?? b.place, 80, 'Dai un nome al viaggio (es. Bangkok)');
  if (!isDay(b.start_date) || !isDay(b.end_date)) bad('Scegli le date del viaggio');
  if (b.end_date < b.start_date) bad('La fine del viaggio è prima dell’inizio');
  // Paese del viaggio: i suoi giorni contano lì in Statistiche › Paesi (shared/countries.ts). Facoltativo.
  if (b.country != null && b.country !== '' && !isCountryCode(b.country)) bad('Paese non valido');
  const country = b.country ? b.country : b.country === undefined ? undefined : null;
  return { name, place: optText(b.place, 120, 'Luogo') ?? null, start: b.start_date, end: b.end_date, country };
}

// Elenco: una sola somma per tutti i viaggi. Le spese dei giorni di ogni viaggio (dall'indice utente+data, senza quelle
// aggiunte o tolte a mano) più quelle aggiunte a mano, come IN_TRIP. Prima due sottoquery per viaggio rileggevano tutto
// lo storico: con 4.000 spese e 30 viaggi 368.000 righe lette (audit del 10 dic, P05). CROSS JOIN tiene l'ordine
// scritto (prima i viaggi, poi le loro spese): con JOIN SQLite partiva da tutti i movimenti dell'utente.
tripsApi.get('/', async (c) => {
  const live = "t.deleted_at IS NULL AND t.duplicate_of IS NULL AND t.type = 'expense'";
  const fixed = await loadFixed(c.env.DB, uid(c));
  const { results } = await c.env.DB.prepare(`WITH member AS (
      SELECT tr.id AS trip, t.amount_eur AS eur, (${fxMissingSql('t')}) AS missing
        FROM trips tr CROSS JOIN transactions t INDEXED BY tx_user_occurred
        WHERE tr.user_id = ?1 AND t.user_id = tr.user_id AND t.occurred_at >= tr.start_date AND t.occurred_at < date(tr.end_date, '+1 day')
          AND ${live} AND NOT EXISTS (SELECT 1 FROM trip_items i WHERE i.trip_id = tr.id AND i.transaction_id = t.id)
          AND t.id NOT IN (SELECT value FROM json_each(?2))
      UNION ALL
      SELECT tr.id, t.amount_eur, (${fxMissingSql('t')})
        FROM trips tr CROSS JOIN trip_items i CROSS JOIN transactions t
        WHERE tr.user_id = ?1 AND i.trip_id = tr.id AND i.user_id = tr.user_id AND i.mode = 'in'
          AND t.id = i.transaction_id AND t.user_id = tr.user_id AND ${live}
    ), sums AS (SELECT trip, -SUM(eur) AS spent, SUM(missing) AS missing FROM member GROUP BY trip)
    SELECT tr.id, tr.name, tr.place, tr.start_date, tr.end_date, tr.country, tr.stages, COALESCE(s.spent, 0) AS spent, COALESCE(s.missing, 0) AS missing
    FROM trips tr LEFT JOIN sums s ON s.trip = tr.id WHERE tr.user_id = ?1 ORDER BY tr.start_date DESC, tr.id`).bind(uid(c), fixed).all();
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

tripsApi.put('/:id/stages', async (c) => {
  const { stages, expected } = await body<{ stages: unknown; expected: string | null }>(c);
  const db = c.env.DB,
    u = uid(c),
    id = c.req.param('id');
  const trip = await db
    .prepare('SELECT start_date,end_date FROM trips WHERE id=? AND user_id=?')
    .bind(id, u)
    .first<{ start_date: string; end_date: string }>();
  if (!trip) notFound('Viaggio non trovato');
  if (!Array.isArray(stages) || stages.length > 40 || !(expected === null || typeof expected === 'string')) bad('Tappe non valide');
  const list = readStages(JSON.stringify(stages), trip.start_date, trip.end_date);
  if (list.length !== stages.length) bad('Controlla nomi, valute e date. Le tappe non possono sovrapporsi o uscire dal viaggio.');
  const accounts = [...new Set(list.flatMap((s) => (s.account_id ? [s.account_id] : [])))];
  if (accounts.length) {
    const n = await db
      .prepare(`SELECT count(*) AS n FROM accounts WHERE user_id=? AND archived=0 AND id IN (${accounts.map(() => '?').join(',')})`)
      .bind(u, ...accounts)
      .first<{ n: number }>();
    if (n?.n !== accounts.length) bad('Conto non disponibile. Scegli un conto attivo.');
  }
  const raw = list.length ? JSON.stringify(list) : null;
  const r = await db
    .prepare('UPDATE trips SET stages=? WHERE id=? AND user_id=? AND start_date=? AND end_date=? AND (stages IS ? OR stages IS ?)')
    .bind(raw, id, u, trip.start_date, trip.end_date, expected, raw)
    .run();
  if (!r.meta.changes) throw new HttpError(409, 'Viaggio cambiato. Riapri le tappe e riprova.');
  return c.json({ ok: true });
});

tripsApi.put('/:id', async (c) => {
  const v = check(await body(c));
  const old = await c.env.DB.prepare('SELECT stages FROM trips WHERE id=? AND user_id=?')
    .bind(c.req.param('id'),uid(c)).first<{stages:string|null}>();
  if (!old) notFound('Viaggio non trovato');
  if (old.stages && !readStages(old.stages,v.start,v.end).length) bad('Modifica prima le tappe che escono dalle nuove date.');
  // Senza `country` nella richiesta (app di prima) il paese resta quello di prima.
  const r = await c.env.DB.prepare(`UPDATE trips SET name = ?, place = ?, start_date = ?, end_date = ?${v.country !== undefined ? ', country = ?' : ''} WHERE id = ? AND user_id = ? AND stages IS ?`)
    .bind(v.name, v.place, v.start, v.end, ...(v.country !== undefined ? [v.country] : []), c.req.param('id'), uid(c),old.stages).run();
  // Il viaggio c'era due righe fa: sono cambiate le tappe nel frattempo, da un'altra scheda.
  if (!r.meta.changes) throw new HttpError(409, 'Viaggio cambiato. Riaprilo e riprova.');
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
  const trip = await db.prepare('SELECT id, name, place, start_date, end_date, country, stages FROM trips WHERE id = ? AND user_id = ?').bind(id, u)
    .first<{ id: string; name: string; place: string | null; start_date: string; end_date: string; stages: string | null; country: string | null }>();
  if (!trip) notFound('Viaggio non trovato');
  const where = `${BASE} AND ${IN_TRIP}`;
  const days = daysBetween(trip.start_date, trip.end_date) + 1;
  // "Normale": la spesa media al giorno nei 90 giorni prima del viaggio, senza i movimenti di questo viaggio.
  const before = shiftDay(trip.start_date, -90);
  const fixed = await loadFixed(db, u);
  const [tot, byCat, byCur, normal, dups, first, home] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS count, COALESCE(-SUM(CASE WHEN t.type = 'expense' THEN t.amount_eur END), 0) AS spent,
        COALESCE(SUM(CASE WHEN t.type = 'income' THEN t.amount_eur END), 0) AS income FROM transactions t WHERE ${where}`).bind(id, u, fixed).first<{ count: number; spent: number; income: number }>(),
    db.prepare(`SELECT t.category_id, -SUM(t.amount_eur) AS total, COUNT(*) AS count FROM transactions t WHERE ${where} AND t.type = 'expense'
        GROUP BY t.category_id ORDER BY total DESC, t.category_id`).bind(id, u, fixed).all<{ category_id: string | null; total: number; count: number }>(),
    // Per valuta, con quante spese non hanno ancora il cambio (caso 136: 50 CHF non sono 0 €).
    db.prepare(`SELECT t.currency, -SUM(t.amount) AS amount, -SUM(t.amount_eur) AS eur, SUM(CASE WHEN (${fxMissingSql('t')}) THEN 1 ELSE 0 END) AS missing,
        -SUM(CASE WHEN (${fxMissingSql('t')}) THEN t.amount ELSE 0 END) AS pending FROM transactions t WHERE ${where} AND t.type = 'expense'
        GROUP BY t.currency ORDER BY eur DESC, t.currency`).bind(id, u, fixed).all<{ currency: string; amount: number; eur: number; missing: number; pending: number }>(),
    db.prepare(`SELECT COALESCE(-SUM(t.amount_eur), 0) AS spent FROM transactions t WHERE ${BASE} AND t.type = 'expense'
        AND t.occurred_at >= ?4 AND t.occurred_at < ?5 AND t.id NOT IN (SELECT value FROM json_each(?3)) AND NOT ${IN_TRIP}`).bind(id, u, fixed, before, trip.start_date).first<{ spent: number }>(),
    // Possibili doppioni nelle date del viaggio: esclusi dai totali, ma l'elenco li mostra (caso 133).
    db.prepare(`SELECT COUNT(*) AS n FROM transactions t WHERE t.user_id = ?2 AND t.deleted_at IS NULL AND t.duplicate_of IS NOT NULL AND ${IN_TRIP}`).bind(id, u, fixed).first<{ n: number }>(),
    // Primo movimento del bilancio: la media «normale» si fa sui giorni di storico che ci sono davvero, non sempre su 90
    // (con un bilancio cominciato da poco i giorni normali sembravano costare una frazione del vero).
    db.prepare(`SELECT t.occurred_at AS first FROM transactions t WHERE ${BASE} ORDER BY t.occurred_at LIMIT 1`).bind(id, u).first<{ first: string | null }>(),
    // Le spese fisse di casa lasciate fuori, senza una scelta a mano: la pagina le elenca con «Conta nel viaggio».
    fixed === '[]' ? null : db.prepare(`SELECT t.id, t.merchant, substr(t.occurred_at, 1, 10) AS day, -t.amount_eur AS spent, t.category_id FROM transactions t
        WHERE ${BASE} AND t.id IN (SELECT value FROM json_each(?3)) AND t.occurred_at >= ?4 AND t.occurred_at < date(?5, '+1 day')
          AND NOT EXISTS (SELECT 1 FROM trip_items i WHERE i.trip_id = ?1 AND i.transaction_id = t.id) ORDER BY t.occurred_at, t.id`)
      .bind(id, u, fixed, trip.start_date, trip.end_date).all<{ id: string; merchant: string; day: string; spent: number; category_id: string | null }>(),
  ]);
  const normalDays = historyDays(first?.first, trip.start_date, 90);
  const spent = tot?.spent ?? 0;
  const stage_days = trip.stages ? (await db.prepare(`SELECT substr(t.occurred_at,1,10) AS day,t.currency,
    -SUM(t.amount) AS amount,-SUM(t.amount_eur) AS eur,SUM(${fxMissingSql('t')}) AS missing
    FROM transactions t WHERE ${where} AND t.type='expense' GROUP BY day,t.currency ORDER BY day,t.currency`)
    .bind(id,u,fixed).all()).results : undefined;
  return c.json({
    ...trip, stage_days, days, count: tot?.count ?? 0, spent, income: tot?.income ?? 0, per_day: Math.round(spent / days),
    fixed: home?.results ?? [],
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
  const home = results.some((r) => r.in_dates && !r.mode) && (JSON.parse(await loadFixed(db, u)) as string[]).includes(tx.id);
  // Viaggi sovrapposti: il movimento conta in tutti quelli che lo includono, e il dettaglio li dice tutti (caso 137).
  const all = results.filter((r) => r.mode === 'in' || (r.in_dates && r.mode !== 'out' && !home)).map((r) => ({ id: r.id, name: r.name }));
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
