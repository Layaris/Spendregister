// Carte e banche: da quale carta arriva una spesa. Si impara dalla fonte della notifica (titolo su iPhone,
// app su Android) e si gestisce in Impostazioni › Carte e banche. La carta non è una categoria: divide lo
// stesso totale delle spese, non si somma ad esso.
import { Hono } from 'hono';
import { appLabel } from '../shared/apps';
import { bad, body, getTimeZone, notFound, nowIso, uid, type AppEnv } from './lib';
import { zonedIso } from '../shared/time';
import { getEurRate } from './fx';
import { roundMilli, toMilli } from '../shared/money';
import { fxFeeEstimate, type CardFx } from '../shared/cardfx';
export { fxFeeEstimate, type CardFx };

const clean = (v: unknown) => (typeof v !== 'string' ? null : v.trim().slice(0, 60) || null);

/**
 * Ricorda carta (e conto) per una fonte di notifiche e li applica ai movimenti già arrivati da lì.
 * `card`/`account` non indicati restano come erano (la carta, se la fonte è nuova, è `fallbackCard`).
 */
export async function learnSource(db: D1Database, userId: string, key: string, card: string | null | undefined, account: string | null | undefined, fallbackCard: string | null = null) {
  const old = await db.prepare('SELECT card, account_id FROM capture_sources WHERE user_id = ? AND key = ?').bind(userId, key).first<{ card: string | null; account_id: string | null }>();
  // "Nessuna carta" è una scelta e si salva come testo vuoto, diverso da "nessuna impostazione" (caso 64).
  const nextStored = card !== undefined ? clean(card) ?? '' : old?.card ?? fallbackCard;
  const nextCard = nextStored || null;
  const nextAccount = account !== undefined ? account : old?.account_id ?? null;
  // Chiave "app|titolo": solo le notifiche con quel titolo (una banca con più carte, caso 64); altrimenti app o titolo.
  const field = key.includes('|') ? "lower(COALESCE(app, '') || '|' || COALESCE(title, ''))" : "lower(COALESCE(NULLIF(app, ''), title))";
  const same = `capture_id IN (SELECT id FROM captures WHERE user_id = ? AND ${field} = ?)`;
  // Anche le quote di una spesa divisa nate da quelle notifiche (caso 63).
  const split = `split_group IN (SELECT split_group FROM transactions WHERE user_id = ? AND split_group IS NOT NULL AND ${same})`;
  const res = await db.batch([
    db.prepare(`INSERT INTO capture_sources (user_id, key, card, account_id, updated_at) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT (user_id, key) DO UPDATE SET card = excluded.card, account_id = excluded.account_id, updated_at = excluded.updated_at`)
      .bind(userId, key, nextStored, nextAccount, nowIso()),
    db.prepare(`UPDATE transactions SET card = ? WHERE user_id = ? AND (${same} OR ${split}) RETURNING 1`).bind(nextCard, userId, userId, key, userId, userId, key),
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
  const map = new Map<string, { name: string; count: number; month_spent: number; sources: string[] }>();
  const get = (name: string) => {
    if (!map.has(name)) map.set(name, { name, count: 0, month_spent: 0, sources: [] });
    return map.get(name)!;
  };
  for (const t of txs.results) Object.assign(get(t.name), { count: t.count, month_spent: t.month_spent });
  // Fonti con un nome leggibile: "com.revolut.revolut" diventa "Revolut".
  const add = (name: string, key: string) => { const x = get(name); const label = appLabel(key) ?? key; if (!x.sources.includes(label)) x.sources.push(label); };
  for (const s of sources.results) add(s.card, s.key);
  for (const p of parsers.results) add(p.name, p.app.toLowerCase());
  const fx = new Map((await cardFxAll(db, u)).map((f) => [f.card, f]));
  return c.json({ items: [...map.values()].map((x) => ({ ...x, fx: fx.get(x.name) ?? null })).sort((a, b) => b.month_spent - a.month_spent || b.count - a.count || a.name.localeCompare(b.name)) });
});

/** Rinomina una carta ovunque (movimenti, fonti, lettori). Con `to` vuoto la carta si toglie. */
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
  const from = clean(b.from);
  if (!from) return c.json({ error: 'Carta mancante' }, 400);
  const to = clean(b.to);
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
  if (!/^[A-Z]{3}$/.test(cur)) bad('Valuta non valida');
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
  if (markup < -500 || markup > 2000) bad(`Il ricarico verrebbe ${(markup / 100).toFixed(1)}%: controlla l'importo e la valuta`);
  await db.prepare(`INSERT INTO card_settings (user_id, card, currency, markup_bp, sample_tx_id, sample_charged, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (user_id, card) DO UPDATE SET currency = excluded.currency, markup_bp = excluded.markup_bp, sample_tx_id = excluded.sample_tx_id, sample_charged = excluded.sample_charged, updated_at = excluded.updated_at`)
    .bind(u, tx.card, cur, markup, tx.id, charged, nowIso()).run();
  return c.json({ card: tx.card, currency: cur, markup_bp: markup, official: Math.round(official) });
});

/** Toglie il ricarico calcolato di una carta. */
cardsApi.post('/fx/forget', async (c) => {
  const b = await body<{ card?: string }>(c);
  await c.env.DB.prepare('DELETE FROM card_settings WHERE user_id = ? AND card = ?').bind(uid(c), clean(b.card) ?? '').run();
  return c.json({ ok: true });
});
