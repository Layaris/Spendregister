// Copia completa dei dati sul telefono. Il registro `sync_log` (migrazione 0017, scritto dai trigger) dice quali righe
// sono cambiate dopo un certo numero: l'app chiede solo quelle, così le righe lette su D1 restano poche.
// La prima volta (o se l'app è rimasta indietro più del registro tenuto) scarica tutto a pagine da /sync/full.
import { Hono } from 'hono';
import { accountInfo } from './auth';
import { drainInbound, pendingHints } from './capture';
import { getEurRate } from './fx';
import { bad, getSetting, txAfter, txNext, groupsOf, intBetween, isoInDays, parseJson, placeholders, uid, utcToday, type AppEnv, type Env } from './lib';
import { upgradeCatalog } from './seed';

/** Tabelle copiate sul telefono: come si legge una riga dalla sua chiave del registro. */
const LABELS = "(SELECT group_concat(label_id, ',') FROM transaction_labels WHERE transaction_id = t.id) AS label_ids";
export const SYNC_TABLES: Record<string, { select: string; key: string; from: string }> = {
  accounts: { select: 'id, name, type, currency, initial_balance, color, archived, position, external_id, created_at', key: 'id', from: 'accounts' },
  categories: { select: 'id, name, parent_id, kind, nature, color, icon, position, archived, external_id', key: 'id', from: 'categories' },
  labels: { select: 'id, name, color, external_id', key: 'id', from: 'labels' },
  transactions: {
    select: `t.id, t.type, t.account_id, t.amount, t.currency, t.amount_eur, t.fx_rate, t.fx_date, t.occurred_at, t.occurred_utc, t.merchant_raw, t.merchant,
      t.note, t.category_id, t.nature, t.card, t.source, t.status, t.review_reason, t.review_choices, t.transfer_group, t.duplicate_of, t.capture_id,
      t.rule_ids, t.place, t.lat, t.lng, t.external_id, t.created_at, t.updated_at, t.deleted_at, t.ai_tries, t.split_group, t.country, t.phone_tz, ${LABELS}`,
    key: 't.id', from: 'transactions t',
  },
  budgets: { select: 'category_id, amount, percent, rollover_from, rollover_carry, rollover_past, period, updated_at', key: 'category_id', from: 'budgets' },
  recurring: { select: 'id, merchant, category_id, amount_eur, period, every, status, last_date, auto_add, account_id, amount, currency, day, rejected_tx, skipped_dates, created_at, updated_at', key: 'id', from: 'recurring' },
  trips: { select: 'id, name, place, start_date, end_date, country, stages, created_at', key: 'id', from: 'trips' },
  trip_items: { select: "trip_id, transaction_id, mode, trip_id || '|' || transaction_id AS k", key: "trip_id || '|' || transaction_id", from: 'trip_items' },
  card_settings: { select: 'card, currency, markup_bp, sample_tx_id, sample_charged, updated_at', key: 'card', from: 'card_settings' },
  merchant_aliases: { select: 'alias, merchant, created_at', key: 'alias', from: 'merchant_aliases' },
};

/** Oltre questo numero di cambi conviene riscaricare tutto (es. dopo "svuota il bilancio" o un import grande). */
const MAX_CHANGES = 3000;

/** Dati piccoli che l'app rilegge a ogni sincronizzazione: impostazioni, cambi di oggi, telefoni collegati. */
async function extras(db: D1Database, u: string) {
  const info = await accountInfo(db, u);
  const [{ results: devices }, { results: curs }, { results: sources }, { results: parsers }] = await Promise.all([
    db.prepare('SELECT name, last_capture_at FROM devices WHERE user_id = ? AND revoked_at IS NULL').bind(u).all<{ name: string; last_capture_at: string | null }>(),
    db.prepare('SELECT DISTINCT currency FROM accounts WHERE user_id = ?').bind(u).all<{ currency: string }>(),
    // Per la pagina Carte e banche: da quali notifiche arriva ogni carta (stesse query di GET /api/cards).
    db.prepare("SELECT key, card FROM capture_sources WHERE user_id = ? AND card IS NOT NULL AND card <> ''").bind(u).all<{ key: string; card: string }>(),
    db.prepare('SELECT name, app FROM parsers WHERE user_id = ?').bind(u).all<{ name: string; app: string }>(),
  ]);
  const today = utcToday();
  const rates: Record<string, number | null> = {};
  // Insieme, non in fila (ogni sincronizzazione passa di qui); l'ordine delle chiavi resta quello di prima.
  const wanted = [...new Set([...curs.map((x) => x.currency), info.display_currency])].filter((cur) => cur && cur !== 'EUR');
  const found = await Promise.all(wanted.map((cur) => getEurRate(db, cur, today, true)));
  const rate_dates: Record<string, string> = {};
  wanted.forEach((cur, i) => {
    const rate = found[i];
    rates[cur] = rate?.eurPerUnit ?? null;
    if (rate) rate_dates[cur] = rate.date;
  });
  return {
    user_id: u, today, rates, rate_dates, devices, card_sources: sources, parsers,
    settings: { timezone: info.timezone, recovery_created_at: info.recovery_created_at, display_currency: info.display_currency, theme: info.theme, home_layout: info.home_layout, home_layout_v: info.home_layout_v, features: info.features, dismissed_alerts: info.dismissed_alerts, income_plan: info.income_plan },
    account: { email: info.email },
  };
}

/** Come all'apertura dell'app (bootstrap): catalogo aggiornato, notifiche rimaste in coda, categorie in attesa. */
function startup(env: Env, ctx: Pick<ExecutionContext, 'waitUntil'>, u: string) {
  ctx.waitUntil(drainInbound(env, ctx).catch(() => 0));
  ctx.waitUntil(pendingHints(env, ctx, u).catch(() => {}));
}

/** Il numero più alto del registro dei cambi (0 se è vuoto). */
const topSeq = async (db: D1Database): Promise<number> =>
  (await db.prepare('SELECT COALESCE(MAX(seq), 0) AS s FROM sync_log').first<{ s: number }>())?.s ?? 0;

export const syncApi = new Hono<AppEnv>();

/**
 * Cosa è cambiato dopo `since`. Risposta: `cursor` (da mandare la volta dopo), `changes` (righe nuove o cambiate per
 * tabella), `removed` (chiavi da togliere), più impostazioni, cambi e telefoni. `reset: true` = riscaricare tutto.
 */
syncApi.get('/', async (c) => {
  const db = c.env.DB;
  const u = uid(c);
  await upgradeCatalog(db, u);
  startup(c.env, c.executionCtx, u);
  // Il numero più alto PRIMA di leggere i cambi: quello che arriva nel frattempo si rilegge la volta dopo.
  const top = await topSeq(db);
  const since = Number(c.req.query('since')) || 0;
  const floor = Number(await getSetting(db, 'sync_floor')) || 0;
  // Mai sotto il pavimento: con il registro svuotato dalla pulizia il cursore tornava 0 e ogni /sync riscaricava tutto
  // (audit dell'8 dic sera, B6).
  const cursor = Math.max(top, floor);
  const more = await extras(db, u);
  if (!since || since < floor || since > cursor) return c.json({ reset: true, cursor, ...more });
  const { results: log } = await db.prepare('SELECT DISTINCT tbl, row_key FROM sync_log WHERE user_id = ? AND seq > ? LIMIT ?')
    .bind(u, since, MAX_CHANGES + 1).all<{ tbl: string; row_key: string }>();
  if (log.length > MAX_CHANGES) return c.json({ reset: true, cursor, ...more });
  const keys = new Map<string, Set<string>>();
  for (const l of log) {
    const tbl = l.tbl === 'transaction_labels' ? 'transactions' : l.tbl;
    if (!SYNC_TABLES[tbl]) continue; // "users": le impostazioni arrivano sempre in `settings`
    keys.set(tbl, (keys.get(tbl) ?? new Set()).add(l.row_key));
  }
  const changes: Record<string, unknown[]> = {};
  const removed: Record<string, string[]> = {};
  for (const [tbl, set] of keys) {
    const t = SYNC_TABLES[tbl];
    const all = [...set];
    const found: Array<Record<string, unknown> & { _k: string }> = [];
    // D1 accetta al massimo 100 parametri per query: a gruppi di 90.
    // Movimenti: si cercano per id (chiave primaria) e l'account si controlla sulla riga trovata. Con `user_id = ?`
    // scritto normalmente, da tre id in su il pianificatore partiva da un indice per utente e rileggeva tutto lo
    // storico a ogni sincronizzazione con qualche modifica (misurato il 19 dic 2026 su 5.000 movimenti: 5.013 righe
    // lette per tre note cambiate, 15 così). Il «+» toglie quel termine dalla scelta dell'indice, niente altro.
    const mine = `${tbl === 'transactions' ? '+' : ''}${t.from.endsWith(' t') ? 't.' : ''}user_id = ?`;
    for (const part of groupsOf(all)) {
      const { results } = await db.prepare(`SELECT ${t.select}, ${t.key} AS _k FROM ${t.from} WHERE ${mine} AND ${t.key} IN (${placeholders(part)})`)
        .bind(u, ...part).all<Record<string, unknown> & { _k: string }>();
      found.push(...results);
    }
    const seen = new Set(found.map((r) => r._k));
    changes[tbl] = found.map(({ _k, ...r }) => { void _k; return r; });
    const gone = all.filter((k) => !seen.has(k));
    if (gone.length) removed[tbl] = gone;
  }
  return c.json({ cursor, changes, removed, ...more });
});

/** Indice per utente (solo `user_id`, quindi già in ordine di rowid) delle tabelle che ne hanno uno. */
const FULL_INDEX: Record<string, string> = { accounts: 'accounts_user', categories: 'categories_user' };
// Segno di pagina dei movimenti: «<rowid>.<occurred_at in esadecimale>», solo lettere e cifre, così l'app lo rimanda
// nell'indirizzo com'è. Un numero semplice (un'app a metà scaricamento durante un aggiornamento) vale «da capo»: le
// righe già prese si ritrovano uguali e la copia esce completa.

/**
 * Scaricamento completo a pagine, per tabella. Si leggono solo le righe dell'account (audit del 10 dic, P01: con
 * `NOT INDEXED` un profilo vuoto leggeva tutti i movimenti e tutte le categorie degli altri profili).
 * - Movimenti: lungo l'indice per utente e data che c'è già (`tx_user_occurred`), riprendendo da (data, rowid): nessun
 *   indice nuovo, quindi nessuna riga scritta in più per movimento. Ogni riga porta `_r` (rowid) e `LocalDb` le
 *   rimette nell'ordine di inserimento. Un movimento che cambia data durante lo scaricamento può saltare una pagina:
 *   è nel registro dopo il cursore di partenza e arriva col giro di /sync che l'app fa sempre alla fine.
 * - Conti e categorie: indice per utente, in ordine di rowid.
 * - Le altre tabelle sono piccole e senza un indice così: si scorrono in ordine di rowid come prima (con un indice
 *   per utente e altro SQLite rileggeva e riordinava tutte le righe dell'account a ogni pagina).
 */
syncApi.get('/full', async (c) => {
  const table = c.req.query('table') ?? '';
  const t = SYNC_TABLES[table];
  if (!t) bad('Tabella sconosciuta');
  // Numeri interi: per SQLite «LIMIT 1.5» è un errore (500, e l'app riproverebbe uguale).
  const limit = intBetween(c.req.query('limit'), 1000, 1, 2000);
  const u = uid(c);
  if (table === 'transactions') {
    const at = txAfter(c.req.query('after'));
    const { results } = await c.env.DB.prepare(`SELECT t.rowid AS _r, ${t.select} FROM transactions t INDEXED BY tx_user_occurred
      WHERE t.user_id = ?1${at ? ' AND (t.occurred_at, t.rowid) > (?3, ?4)' : ''} ORDER BY t.occurred_at, t.rowid LIMIT ?2`)
      .bind(...(at ? [u, limit, at.day, at.rowid] : [u, limit])).all<Record<string, unknown> & { _r: number; occurred_at: string }>();
    return c.json({ rows: results, next: results.length === limit ? txNext(results[results.length - 1]) : null });
  }
  // «1e999» diventava Infinity e D1 rifiutava il confronto con un 500 (audit del 12 dic, quinto giro).
  const after = intBetween(c.req.query('after'), 0, 0, Number.MAX_SAFE_INTEGER);
  const alias = t.from.endsWith(' t') ? 't.' : '';
  const by = FULL_INDEX[table] ? `INDEXED BY ${FULL_INDEX[table]}` : 'NOT INDEXED';
  const { results } = await c.env.DB.prepare(`SELECT ${alias}rowid AS _rowid, ${t.select} FROM ${t.from} ${by} WHERE ${alias}user_id = ? AND ${alias}rowid > ? ORDER BY ${alias}rowid LIMIT ?`)
    .bind(u, after, limit).all<Record<string, unknown> & { _rowid: number }>();
  const next = results.length === limit ? results[results.length - 1]._rowid : null;
  return c.json({ rows: results.map(({ _rowid, ...r }) => { void _rowid; return r; }), next });
});

/**
 * Cron: il registro tiene circa 45 giorni. Ogni notte si annota il numero più alto; quello di 45 giorni fa diventa
 * il "pavimento": chi chiede cambi da prima riscarica tutto.
 */
export async function pruneSyncLog(db: D1Database): Promise<void> {
  const top = (await db.prepare('SELECT COALESCE(MAX(seq), 0) AS s FROM sync_log').first<{ s: number }>())?.s ?? 0;
  const today = utcToday();
  let marks = parseJson<Array<[string, number]>>(await getSetting(db, 'sync_marks'), []);
  if (!marks.length || marks[marks.length - 1][0] !== today) marks.push([today, top]);
  const cut = isoInDays(-45).slice(0, 10);
  const old = marks.filter(([d]) => d < cut);
  marks = marks.filter(([d]) => d >= cut);
  const floor = old.length ? old[old.length - 1][1] : 0;
  const stmts = [db.prepare("INSERT INTO settings (key, value) VALUES ('sync_marks', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(JSON.stringify(marks))];
  if (floor) {
    stmts.push(
      db.prepare('DELETE FROM sync_log WHERE seq <= ?').bind(floor),
      db.prepare("INSERT INTO settings (key, value) VALUES ('sync_floor', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(String(floor)),
    );
  }
  await db.batch(stmts);
}
