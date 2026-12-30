// Copia completa dei dati sul telefono. Il registro `sync_log` (migrazione 0017, scritto dai trigger) dice quali righe
// sono cambiate dopo un certo numero: l'app chiede solo quelle, così le righe lette su D1 restano poche.
// La prima volta (o se l'app è rimasta indietro più del registro tenuto) scarica tutto a pagine da /sync/full.
import { Hono, type MiddlewareHandler } from 'hono';
import { infoOf, type UserRow } from './auth';
import { drainInbound, pendingHints } from './capture';
import { getEurRate } from './fx';
import { bad, txAfter, txNext, groupsOf, intBetween, isoInDays, parseJson, placeholders, uid, utcToday, type AppEnv, type Env } from './lib';
import { addWrites, ROWS_PER_TX_DELETE } from './quota';
import { catalogReady, upgradeCatalog } from './seed';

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

/**
 * Tutto ciò che un giro di sincronizzazione legge prima di sapere quali righe sono cambiate, in un viaggio solo verso
 * D1: ogni salvataggio aspetta questa risposta, e sette letture in fila erano sette viaggi (23 dic 2026).
 * È anche un'istantanea sola: il numero più alto del registro e i cambi letti sono dello stesso momento.
 */
async function readState(db: D1Database, u: string, since: number) {
  const of = (sql: string, ...v: unknown[]) => db.prepare(sql).bind(...v);
  const [user, seq, floor, queue, devices, curs, sources, parsers, log] = await db.batch<Record<string, unknown>>([
    of('SELECT * FROM users WHERE id = ?', u),
    db.prepare('SELECT COALESCE(MAX(seq), 0) AS s FROM sync_log'),
    of("SELECT value FROM settings WHERE key = 'sync_floor'"),
    db.prepare('SELECT EXISTS (SELECT 1 FROM inbound_queue) AS some'),
    of('SELECT name, last_capture_at FROM devices WHERE user_id = ? AND revoked_at IS NULL', u),
    of('SELECT DISTINCT currency FROM accounts WHERE user_id = ?', u),
    // Per la pagina Carte e banche: da quali notifiche arriva ogni carta (stesse query di GET /api/cards).
    of("SELECT key, card FROM capture_sources WHERE user_id = ? AND card IS NOT NULL AND card <> ''", u),
    of('SELECT name, app FROM parsers WHERE user_id = ?', u),
    // Senza un cursore si riscarica tutto: l'elenco dei cambi non serve.
    of('SELECT DISTINCT tbl, row_key FROM sync_log WHERE user_id = ? AND seq > ? LIMIT ?', u, since, since ? MAX_CHANGES + 1 : 0),
  ]);
  return {
    user: (user.results[0] ?? null) as unknown as UserRow | null,
    top: Number(seq.results[0]?.s) || 0, floor: Number(floor.results[0]?.value) || 0, waiting: !!queue.results[0]?.some,
    devices: devices.results, currencies: curs.results.map((x) => x.currency as string), sources: sources.results, parsers: parsers.results,
    log: log.results as Array<{ tbl: string; row_key: string }>,
  };
}
type State = Awaited<ReturnType<typeof readState>>;

/** Dati piccoli che l'app rilegge a ogni sincronizzazione: impostazioni, cambi di oggi, telefoni collegati. */
async function extras(db: D1Database, u: string, state: State) {
  const info = infoOf(state.user);
  const today = utcToday();
  const rates: Record<string, number | null> = {};
  // Insieme, non in fila (ogni sincronizzazione passa di qui); l'ordine delle chiavi resta quello di prima.
  const wanted = [...new Set([...state.currencies, info.display_currency])].filter((cur) => cur && cur !== 'EUR');
  const found = await Promise.all(wanted.map((cur) => getEurRate(db, cur, today, true)));
  const rate_dates: Record<string, string> = {};
  wanted.forEach((cur, i) => {
    const rate = found[i];
    rates[cur] = rate?.eurPerUnit ?? null;
    if (rate) rate_dates[cur] = rate.date;
  });
  return {
    user_id: u, today, rates, rate_dates, devices: state.devices, card_sources: state.sources, parsers: state.parsers,
    settings: { timezone: info.timezone, recovery_created_at: info.recovery_created_at, display_currency: info.display_currency, theme: info.theme, home_layout: info.home_layout, home_layout_v: info.home_layout_v, features: info.features, dismissed_alerts: info.dismissed_alerts, income_plan: info.income_plan },
    account: { email: info.email },
  };
}

/** Le righe cambiate per tabella e le chiavi da togliere, dall'elenco del registro. */
async function changedRows(db: D1Database, u: string, log: State['log']) {
  const keys = new Map<string, Set<string>>();
  for (const l of log) {
    const tbl = l.tbl === 'transaction_labels' ? 'transactions' : l.tbl;
    if (!SYNC_TABLES[tbl]) continue; // "users": le impostazioni arrivano sempre in `settings`
    keys.set(tbl, (keys.get(tbl) ?? new Set()).add(l.row_key));
  }
  // D1 accetta al massimo 100 parametri per query: a gruppi di 90, tutti in un viaggio solo.
  // Movimenti: si cercano per id (chiave primaria) e l'account si controlla sulla riga trovata. Con `user_id = ?`
  // scritto normalmente, da tre id in su il pianificatore partiva da un indice per utente e rileggeva tutto lo
  // storico a ogni sincronizzazione con qualche modifica (misurato il 19 dic 2026 su 5.000 movimenti: 5.013 righe
  // lette per tre note cambiate, 15 così). Il «+» toglie quel termine dalla scelta dell'indice, niente altro.
  const asked = [...keys].flatMap(([tbl, set]) => groupsOf([...set]).map((part) => ({ tbl, part })));
  const rows = asked.length ? await db.batch<Record<string, unknown> & { _k: string }>(asked.map(({ tbl, part }) => {
    const t = SYNC_TABLES[tbl];
    const mine = `${tbl === 'transactions' ? '+' : ''}${t.from.endsWith(' t') ? 't.' : ''}user_id = ?`;
    return db.prepare(`SELECT ${t.select}, ${t.key} AS _k FROM ${t.from} WHERE ${mine} AND ${t.key} IN (${placeholders(part)})`).bind(u, ...part);
  })) : [];
  const changes: Record<string, unknown[]> = {};
  const removed: Record<string, string[]> = {};
  for (const [tbl, set] of keys) {
    const found = rows.flatMap((r, i) => (asked[i].tbl === tbl ? r.results : []));
    const seen = new Set(found.map((r) => r._k));
    changes[tbl] = found.map(({ _k, ...r }) => { void _k; return r; });
    const gone = [...set].filter((k) => !seen.has(k));
    if (gone.length) removed[tbl] = gone;
  }
  return { changes, removed };
}

export const syncApi = new Hono<AppEnv>();

/**
 * Cosa è cambiato dopo `since`. Risposta: `cursor` (da mandare la volta dopo), `changes` (righe nuove o cambiate per
 * tabella), `removed` (chiavi da togliere), più impostazioni, cambi e telefoni. `reset: true` = riscaricare tutto.
 */
syncApi.get('/', async (c) => {
  const db = c.env.DB;
  const u = uid(c);
  const since = intBetween(c.req.query('since'), 0, 0, Number.MAX_SAFE_INTEGER);
  let state = await readState(db, u, since);
  // Catalogo di una versione di prima (una volta sola): si aggiorna e si rilegge, così le righe nuove partono subito.
  if (!catalogReady(state.user)) {
    await upgradeCatalog(db, u);
    state = await readState(db, u, since);
  }
  // Come all'apertura dell'app (bootstrap): notifiche rimaste in coda e categorie in attesa. Dopo la lettura, così non
  // si mettono davanti nella fila di D1; con la coda vuota (quasi sempre) non si chiede niente.
  const { floor, log, waiting } = state;
  if (waiting) c.executionCtx.waitUntil(drainInbound(c.env, c.executionCtx).catch(() => 0));
  c.executionCtx.waitUntil(pendingHints(c.env, c.executionCtx, u).catch(() => {}));
  // Mai sotto il pavimento: con il registro svuotato dalla pulizia il cursore tornava 0 e ogni /sync riscaricava tutto
  // (audit dell'8 dic sera, B6).
  const cursor = Math.max(state.top, floor);
  const reset = !since || since < floor || since > cursor || log.length > MAX_CHANGES;
  const [more, rows] = await Promise.all([extras(db, u, state), reset ? null : changedRows(db, u, log)]);
  // `waiting`: ci sono notifiche che si stanno registrando adesso, l'app torna a chiedere fra poco.
  return c.json({ ...(rows ? { cursor, ...rows } : { reset: true, cursor }), ...(waiting ? { waiting } : {}), ...more });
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

/** Per quanto il server ricorda un'eliminazione, con il suo orologio: chiavi nel registro e movimenti con `deleted_at`. */
export const TRACE_DAYS = 60;
/** Movimenti eliminati tolti per notte: il resto la notte dopo. */
const TRACES_PER_NIGHT = 500;

/**
 * Prima di ogni scrittura dell'app (27 dic 2026). Finché il server non ha tolto nessuna traccia non cambia niente. Poi:
 * - un'app che non dice a che punto è la sua copia (versione di prima) non sa riallinearsi: 403, che per lei vuol dire
 *   «riprova più tardi», quindi le spese in coda restano sul telefono e partono dopo l'aggiornamento;
 * - una copia ferma a prima delle tracce tolte si riallinea per intero prima di scrivere (`resync`: lo fa da sola).
 * Le iscrizioni alle notifiche non toccano i dati.
 */
export const requireAligned: MiddlewareHandler<AppEnv> = async (c, next) => {
  const floor = c.get('syncFloor');
  if (!floor || c.req.method === 'GET' || c.req.method === 'HEAD' || c.req.path.startsWith('/api/push/')) return next();
  const at = c.req.header('x-ledgy-sync');
  if (at === undefined) return c.json({ error: 'Questa versione di Ledgy è troppo vecchia: chiudi e riapri l’app per aggiornarla. Le spese in attesa restano sul telefono' }, 403);
  if (!(Number(at) >= floor)) return c.json({ error: 'Il telefono si sta riallineando: riprova fra un momento', resync: true }, 409);
  return next();
};

/**
 * Cron: ogni notte si annota il numero più alto del registro; quello di 60 giorni fa diventa il «pavimento»: chi chiede
 * cambi da prima riscarica tutto. Le tracce dei movimenti eliminati si tolgono con lo stesso segno, mai per conto loro:
 * un'eliminazione di prima di quel giorno ha un numero sotto il pavimento, quindi un telefono che non l'ha vista è
 * sempre riconosciuto. Senza un segno così vecchio non si toglie niente. Restituisce i movimenti tolti.
 */
export async function pruneSyncLog(env: Env): Promise<number> {
  const db = env.DB;
  const [last, saved] = await db.batch<{ s: number; key: string; value: string }>([
    db.prepare('SELECT COALESCE(MAX(seq), 0) AS s FROM sync_log'),
    db.prepare("SELECT key, value FROM settings WHERE key IN ('sync_floor', 'sync_marks')"),
  ]);
  const setting = (key: string) => saved.results.find((r) => r.key === key)?.value ?? null;
  const top = last.results[0]?.s ?? 0;
  const today = utcToday();
  const before = Number(setting('sync_floor')) || 0;
  let marks = parseJson<Array<[string, number]>>(setting('sync_marks'), []);
  // Mai sotto il pavimento: con il registro appena svuotato il massimo tornerebbe 0.
  if (!marks.length || marks[marks.length - 1][0] !== today) marks.push([today, Math.max(top, before)]);
  const cut = isoInDays(-TRACE_DAYS).slice(0, 10);
  const mark = marks.filter(([d]) => d <= cut).pop();
  // Il segno usato resta: una seconda pulizia nello stesso giorno ritrova lo stesso confine.
  marks = marks.filter((m) => m[0] > cut || m === mark);
  const stmts = [db.prepare("INSERT INTO settings (key, value) VALUES ('sync_marks', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(JSON.stringify(marks))];
  const floor = Math.max(before, mark?.[1] ?? 0);
  if (floor) {
    stmts.push(
      db.prepare('DELETE FROM sync_log WHERE seq <= ?').bind(floor),
      db.prepare("INSERT INTO settings (key, value) VALUES ('sync_floor', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(String(floor)),
    );
  }
  await db.batch(stmts);
  return mark && floor ? pruneDeleted(env, mark[0]) : 0;
}

/**
 * Toglie i movimenti eliminati prima di `day`. Solo tracce: `deleted_at` vuoto non entra mai. Restano quelle che servono
 * ancora a qualcosa di vivo: l'originale o l'altra quota di una spesa divisa, l'altro lato di un giroconto, il movimento
 * di cui un altro è la copia. Restano anche quelle importate da Wallet: sono la memoria che impedisce a una nuova
 * importazione di rimettere ciò che hai eliminato. La riga tolta lascia a sua volta una chiave nel registro.
 */
async function pruneDeleted(env: Env, day: string): Promise<number> {
  const db = env.DB;
  const live = (col: string, value: string) => `NOT EXISTS (SELECT 1 FROM transactions o WHERE ${col === 'split_group' ? '+' : ''}o.user_id = t.user_id AND o.${col} = ${value} AND o.deleted_at IS NULL)`;
  const { results } = await db.prepare(`SELECT t.id FROM transactions t INDEXED BY tx_deleted
      WHERE t.deleted_at IS NOT NULL AND t.deleted_at < ?1 AND (t.external_id IS NULL OR instr(t.external_id, 'wallet:') <> 1)
        AND (t.split_group IS NULL OR ${live('split_group', 't.split_group')})
        AND (t.transfer_group IS NULL OR ${live('transfer_group', 't.transfer_group')})
        AND ${live('duplicate_of', 't.id')}
      ORDER BY t.deleted_at LIMIT ?2`).bind(day, TRACES_PER_NIGHT).all<{ id: string }>();
  // La condizione si ripete nella scrittura: fra la lettura e qui un ripristino può aver riportato in vita un movimento.
  for (const part of groupsOf(results.map((r) => r.id))) {
    const gone = `SELECT id FROM transactions WHERE id IN (${placeholders(part)}) AND deleted_at IS NOT NULL AND deleted_at < ?`;
    await db.batch([
      db.prepare(`DELETE FROM transaction_labels WHERE transaction_id IN (${gone})`).bind(...part, day),
      db.prepare(`DELETE FROM trip_items WHERE transaction_id IN (${gone})`).bind(...part, day),
      db.prepare(`DELETE FROM transactions WHERE id IN (${gone})`).bind(...part, day),
    ]);
  }
  await addWrites(env, results.length * ROWS_PER_TX_DELETE);
  return results.length;
}
