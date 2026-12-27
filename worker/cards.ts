// Carte e banche: da quale carta arriva una spesa. Si impara dalla fonte della notifica (titolo su iPhone,
// app su Android) e si gestisce in Impostazioni › Carte e banche. La carta non è una categoria: divide lo
// stesso totale delle spese, non si somma ad esso.
import { Hono } from 'hono';
import { bad, body, getTimeZone, notFound, nowIso, uid, type AppEnv } from './lib';
import { zonedIso } from '../shared/time';
import { sourceKey, titleKey } from '../shared/apps';
import { getEurRate } from './fx';
import { isCurrencyCode, roundMilli, toMilli } from '../shared/money';
import { cardsView, fxFeeEstimate, type CardFx } from '../shared/cardfx';
export { fxFeeEstimate, type CardFx };

export const cleanCard = (v: unknown) => (typeof v !== 'string' ? null : v.trim().slice(0, 60) || null);

/**
 * Ricorda carta (e conto) per una fonte di notifiche e li applica ai movimenti già arrivati da lì.
 * `card`/`account` non indicati restano come erano (la carta, se la fonte è nuova, è `fallbackCard`).
 */
export async function learnSource(db: D1Database, userId: string, key: string, card: string | null | undefined, account: string | null | undefined, fallbackCard: string | null = null) {
  const old = await db.prepare('SELECT card, account_id FROM capture_sources WHERE user_id = ? AND key = ?').bind(userId, key).first<{ card: string | null; account_id: string | null }>();
  // "Nessuna carta" è una scelta e si salva come testo vuoto, diverso da "nessuna impostazione" (caso 64).
  const nextStored = card !== undefined ? cleanCard(card) ?? '' : old?.card ?? fallbackCard;
  const nextCard = nextStored || null;
  const nextAccount = account !== undefined ? account : old?.account_id ?? null;
  // Notifiche con la stessa chiave: "app|titolo" (una banca con più carte, caso 64), altrimenti app o titolo. Il confronto
  // si fa con le stesse funzioni che fanno la chiave: in SQL `lower()` non tocca le lettere accentate e gli spazi non si
  // comprimono, e la notifica scelta restava con la carta di prima (audit del 10 dic, D20).
  const caps = await db.prepare('SELECT id, app, title FROM captures WHERE user_id = ?').bind(userId).all<{ id: string; app: string | null; title: string | null }>();
  const ids = JSON.stringify(caps.results.filter((r) => titleKey(r.app, r.title) === key || sourceKey(r.app, r.title) === key).map((r) => r.id));
  const same = 'capture_id IN (SELECT value FROM json_each(?))';
  // Anche le quote di una spesa divisa nate da quelle notifiche (caso 63).
  const split = `split_group IN (SELECT split_group FROM transactions WHERE user_id = ? AND split_group IS NOT NULL AND ${same})`;
  const res = await db.batch([
    db.prepare(`INSERT INTO capture_sources (user_id, key, card, account_id, updated_at) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT (user_id, key) DO UPDATE SET card = excluded.card, account_id = excluded.account_id, updated_at = excluded.updated_at`)
      .bind(userId, key, nextStored, nextAccount, nowIso()),
    db.prepare(`UPDATE transactions SET card = ? WHERE user_id = ? AND (${same} OR ${split}) RETURNING 1`).bind(nextCard, userId, ids, userId, ids),
  ]);
  return { card: nextCard, applied: res[1].results?.length ?? 0 };
}

export const cardsApi = new Hono<AppEnv>();

/** Tutte le carte conosciute: dai movimenti, dalle fonti imparate e dai lettori per banca. */
cardsApi.get('/', async (c) => {
  const db = c.env.DB;
  const u = uid(c);
  // Mese del telefono (caso 50), non quello UTC; senza indicazione, quello del fuso dell'account.
  const month = /^\d{4}-\d{2}$/.test(c.req.query('month') ?? '') ? c.req.query('month')! : zonedIso(new Date(), await getTimeZone(db, u)).slice(0, 7);
  // Solo le spese: prelievi ed entrate non sono spese della carta (caso 48).
  const [txs, sources, parsers] = await Promise.all([
    db.prepare(`SELECT card AS name, COUNT(CASE WHEN type = 'expense' THEN 1 END) AS count,
                  COALESCE(SUM(CASE WHEN type = 'expense' AND amount_eur < 0 AND substr(occurred_at, 1, 7) = ? THEN -amount_eur ELSE 0 END), 0) AS month_spent
                FROM transactions WHERE user_id = ? AND deleted_at IS NULL AND duplicate_of IS NULL AND card IS NOT NULL AND card <> '' GROUP BY card`)
      .bind(month, u).all<{ name: string; count: number; month_spent: number }>(),
    db.prepare("SELECT key, card FROM capture_sources WHERE user_id = ? AND card IS NOT NULL AND card <> ''").bind(u).all<{ key: string; card: string }>(),
    db.prepare('SELECT name, app FROM parsers WHERE user_id = ?').bind(u).all<{ name: string; app: string }>(),
  ]);
  return c.json(cardsView(txs.results, sources.results, parsers.results, await cardFxAll(db, u)));
});

/**
 * Una carta cambia nome (o si toglie, `to` nullo) ovunque: movimenti (prima istruzione, con `RETURNING 1` per contarli),
 * fonti imparate e costo del cambio. Usata da «Rinomina» in Carte e dal lettore rinominato in Cattura.
 */
export function renameCardStatements(db: D1Database, u: string, from: string, to: string | null): D1PreparedStatement[] {
  return [
    db.prepare('UPDATE transactions SET card = ? WHERE user_id = ? AND card = ? RETURNING 1').bind(to, u, from),
    db.prepare('UPDATE capture_sources SET card = ?, updated_at = ? WHERE user_id = ? AND card = ?').bind(to, nowIso(), u, from),
    to ? db.prepare('UPDATE OR IGNORE card_settings SET card = ? WHERE user_id = ? AND card = ?').bind(to, u, from) : db.prepare('DELETE FROM card_settings WHERE user_id = ? AND card = ?').bind(u, from),
    // Unendo due carte già calibrate vince quella di destinazione: il vecchio nome non conserva una tariffa orfana (caso 49).
    db.prepare('DELETE FROM card_settings WHERE user_id = ? AND card = ?').bind(u, from),
  ];
}

cardsApi.post('/rename', async (c) => {
  const b = await body<{ from?: string; to?: string | null }>(c);
  const from = cleanCard(b.from);
  if (!from) return c.json({ error: 'Carta mancante' }, 400);
  const to = cleanCard(b.to);
  // Stesso nome: niente da fare (la batch sotto toglierebbe la calibrazione del cambio della carta).
  if (to === from) return c.json({ ok: true, changed: 0 });
  const db = c.env.DB;
  const u = uid(c);
  const res = await db.batch([
    ...renameCardStatements(db, u, from, to),
    ...(to ? [db.prepare('UPDATE parsers SET name = ? WHERE user_id = ? AND name = ?').bind(to, u, from)] : []),
  ]);
  return c.json({ ok: true, changed: res[0].results?.length ?? 0 });
});

// ---- Costo del cambio di ogni carta ----
// La notifica dice quanto hai pagato in rupie, non quanto ti ha addebitato la carta. Basta scriverlo una volta su una
// spesa: confrontando con il cambio ufficiale di quel giorno si ricava il ricarico della carta e si stima per le altre.

export async function cardFxAll(db: D1Database, u: string): Promise<CardFx[]> {
  return (await db.prepare('SELECT card, currency, markup_bp, sample_tx_id, sample_charged, updated_at FROM card_settings WHERE user_id = ?').bind(u).all<CardFx>()).results;
}

/** Ricarichi credibili, in centesimi di punto. */
const MARKUP_MIN = -500, MARKUP_MAX = 2000;

/** Su una spesa: quanto ha addebitato la carta nella sua valuta → ricarico della carta. */
cardsApi.post('/calibrate', async (c) => {
  const b = await body<{ tx_id?: string; charged?: number; currency?: string }>(c);
  const db = c.env.DB;
  const u = uid(c);
  const tx = await db.prepare('SELECT id, card, amount, currency, amount_eur, occurred_at FROM transactions WHERE id = ? AND user_id = ? AND deleted_at IS NULL')
    .bind(String(b.tx_id ?? ''), u).first<{ id: string; card: string | null; amount: number; currency: string; amount_eur: number; occurred_at: string }>();
  if (!tx) notFound('Movimento non trovato');
  if (!tx.card) bad('Prima scegli la carta di questa spesa');
  const cur = String(b.currency ?? '').toUpperCase();
  if (!isCurrencyCode(cur)) bad('Valuta non valida');
  if (cur === tx.currency) bad(`La spesa è già in ${cur}: serve una spesa in un'altra valuta`);
  const charged = roundMilli(toMilli(Math.abs(Number(b.charged))), cur);
  if (!charged) bad("Scrivi quanto ha addebitato la carta");
  // Importo al cambio ufficiale di quel giorno, nella valuta della carta.
  let official: number;
  if (cur === 'EUR') official = Math.abs(tx.amount_eur);
  else {
    const rate = await getEurRate(db, cur, tx.occurred_at.slice(0, 10));
    if (!rate?.eurPerUnit) bad(`Cambio ufficiale ${cur} non disponibile per quel giorno`);
    official = Math.abs(tx.amount_eur) / rate.eurPerUnit;
  }
  if (!official) bad('Importo della spesa non valido');
  const markup = Math.round((charged / official - 1) * 10000);
  if (markup < MARKUP_MIN || markup > MARKUP_MAX) bad(`Il ricarico verrebbe ${(markup / 100).toFixed(1)}%: controlla l'importo e la valuta`);
  await db.prepare(`INSERT INTO card_settings (user_id, card, currency, markup_bp, sample_tx_id, sample_charged, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (user_id, card) DO UPDATE SET currency = excluded.currency, markup_bp = excluded.markup_bp, sample_tx_id = excluded.sample_tx_id, sample_charged = excluded.sample_charged, updated_at = excluded.updated_at`)
    .bind(u, tx.card, cur, markup, tx.id, charged, nowIso()).run();
  return c.json({ card: tx.card, currency: cur, markup_bp: markup, official: Math.round(official) });
});

/** Il ricarico scritto a mano (Statistiche › Costi bancari): non viene più dalla spesa di riferimento. */
cardsApi.put('/fx', async (c) => {
  const b = await body<{ card?: string; markup_bp?: number }>(c);
  const markup = b.markup_bp;
  if (typeof markup !== 'number' || !Number.isInteger(markup)) bad('Percentuale non valida');
  if (markup < MARKUP_MIN || markup > MARKUP_MAX) bad('Il ricarico va da −5% a 20%');
  const { results } = await c.env.DB.prepare(`UPDATE card_settings SET markup_bp = ?, sample_tx_id = NULL, sample_charged = NULL, updated_at = ?
      WHERE user_id = ? AND card = ? AND currency IS NOT NULL RETURNING 1`).bind(markup, nowIso(), uid(c), cleanCard(b.card) ?? '').all();
  if (!results.length) notFound('Questa carta non ha ancora un ricarico');
  return c.json({ ok: true, markup_bp: markup });
});

/** Toglie il ricarico calcolato di una carta. */
cardsApi.post('/fx/forget', async (c) => {
  const b = await body<{ card?: string }>(c);
  await c.env.DB.prepare('DELETE FROM card_settings WHERE user_id = ? AND card = ?').bind(uid(c), cleanCard(b.card) ?? '').run();
  return c.json({ ok: true });
});
