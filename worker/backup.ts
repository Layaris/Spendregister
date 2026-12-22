// Backup locali dell'account: export a pagine e import a blocchi.
// Il piano gratuito di Cloudflare concede 10 ms di CPU per richiesta: il file si compone e si
// legge nel browser, il server lavora su pochi righi alla volta.
// Sicurezza tra account: l'import non sovrascrive mai righe esistenti. Se un id del file appartiene
// già a un altro account, la riga riceve un id nuovo (id~account) e i riferimenti seguono lo stesso cambio.
import { skippedDates } from '../shared/recurring';
import { isTheme } from '../shared/themes';
import { markReceiptTwins } from './capture';
import { readPlan } from '../shared/income';
import { DISPLAY_CURRENCIES } from './catalog';
import { Hono } from 'hono';
import { addDismissed } from '../shared/insights';
import { KEY_COLUMN, PAIR_KEY, sameValue, VERSIONED } from '../shared/restore';
import { DEFAULT_TIMEZONE, isInstant, isValidTimeZone } from '../shared/time';
import { isCountryCode } from '../shared/countries';
import { isCurrencyCode, MAX_MILLI } from '../shared/money';
import { readStages } from '../shared/stages';
import { stringList } from '../shared/text';
import { bad, body, codesOf, groupsOf, markKey, marksToKeep, openingToAdd, openMarks, originId, otherWallet, sameAccountAs, intBetween, placeholders, nowIso, parseJson, runBatchCount, txAfter, txNext, uid, type AppEnv, type AppContext, type Env } from './lib';
import { addWrites, checkWrites, dailyBudget, writesToday, ROWS_PER_ROW, ROWS_PER_ROW_CHANGE, ROWS_PER_TX, ROWS_PER_TX_DELETE, ROWS_PER_TX_UPDATE } from './quota';
import { toUtc, WIPED_CLIENT } from './transactions';
import { isMonth, pastSegments } from '../shared/budget';

/** Riporto e periodo di un budget letti da un file: solo valori validi, il resto diventa un budget semplice. */
const budgetExtras = (r: Record<string, unknown>) => {
  const from = r.category_id === '*' && r.percent == null && isMonth(r.rollover_from) ? r.rollover_from : null;
  const carry = Math.round(Number(r.rollover_carry));
  const past = from ? pastSegments(r.rollover_past).filter((s) => s.from < from) : [];
  return { rollover_from: from, rollover_carry: from && Number.isFinite(carry) && Math.abs(carry) <= 1e15 ? carry : null, rollover_past: past.length ? JSON.stringify(past) : null, period: r.category_id !== '*' && r.period === 'year' ? 'year' : null };
};

export const BACKUP_FORMAT = 'ledgy-backup';
export const BACKUP_VERSION = 1;

/** Tabelle in ordine di dipendenza, con le sole colonne che si esportano e reimportano (mai user_id). */
export const TABLES: Record<string, string[]> = {
  settings: ['key', 'value'],
  accounts: ['id', 'name', 'type', 'currency', 'initial_balance', 'color', 'archived', 'position', 'external_id', 'created_at'],
  categories: ['id', 'name', 'parent_id', 'kind', 'nature', 'color', 'icon', 'position', 'archived', 'external_id'],
  labels: ['id', 'name', 'color', 'external_id'],
  rules: ['id', 'name', 'enabled', 'priority', 'definition', 'created_at', 'updated_at'],
  parsers: ['id', 'name', 'app', 'pattern', 'flags', 'direction', 'default_currency', 'sample', 'enabled', 'created_at'],
  devices: ['id', 'name', 'platform', 'method', 'token_hash', 'token_hint', 'created_at', 'last_seen_at', 'last_capture_at', 'revoked_at', 'client_version'],
  transactions: ['id', 'type', 'account_id', 'amount', 'currency', 'amount_eur', 'fx_rate', 'fx_date', 'occurred_at', 'occurred_utc', 'merchant_raw',
    'merchant', 'note', 'category_id', 'nature', 'card', 'source', 'status', 'review_reason', 'review_choices', 'transfer_group', 'duplicate_of',
    'capture_id', 'rule_ids', 'place', 'lat', 'lng', 'external_id', 'created_at', 'updated_at', 'deleted_at', 'split_group', 'country', 'phone_tz'],
  transaction_labels: ['transaction_id', 'label_id'],
  captures: ['id', 'device_id', 'received_at', 'posted_at', 'app', 'title', 'text', 'hint', 'hash', 'status', 'detail', 'transaction_id'],
  favorites: ['id', 'name', 'type', 'amount', 'currency', 'merchant', 'category_id', 'account_id', 'note', 'position', 'created_at'],
  capture_sources: ['key', 'card', 'account_id', 'updated_at'],
  budgets: ['category_id', 'amount', 'percent', 'rollover_from', 'rollover_carry', 'rollover_past', 'period', 'updated_at'],
  trips: ['id', 'name', 'place', 'start_date', 'end_date', 'country', 'stages', 'created_at'],
  trip_items: ['trip_id', 'transaction_id', 'mode'],
  recurring: ['id', 'merchant', 'category_id', 'amount_eur', 'period', 'every', 'status', 'last_date', 'auto_add', 'account_id', 'amount', 'currency', 'day', 'created_at', 'updated_at', 'rejected_tx', 'skipped_dates'],
  card_settings: ['card', 'currency', 'markup_bp', 'sample_tx_id', 'sample_charged', 'updated_at'],
  merchant_aliases: ['alias', 'merchant', 'created_at'],
};
/** Tabelle dei dati dell'account, nell'ordine in cui si cancellano (prima chi usa le altre). */
export const ACCOUNT_DATA = ['card_settings', 'merchant_aliases', 'trip_items', 'trips', 'recurring', 'budgets', 'capture_sources', 'favorites', 'captures', 'transactions', 'rules', 'parsers', 'devices', 'labels', 'categories', 'accounts'];
export const TABLE_ORDER = Object.keys(TABLES);
const OWNED = ['accounts', 'categories', 'labels', 'rules', 'parsers', 'devices', 'transactions', 'captures', 'favorites', 'trips', 'recurring'] as const;
type Owned = (typeof OWNED)[number];

type Row = Record<string, unknown>;
type Maps = { categories?: Record<string, string>; accounts?: Record<string, string>; labels?: Record<string, string>; transactions?: Record<string, string> };

const milliOk = (v: unknown, nullable = false) => (nullable && v == null) || (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= MAX_MILLI);
const validTxRow = (r: Row) => ['expense', 'income', 'transfer'].includes(String(r.type)) && (r.status == null || r.status === 'confirmed' || r.status === 'review')
  && isInstant(r.occurred_at) && isCurrencyCode(r.currency) && milliOk(r.amount) && milliOk(r.amount_eur);
const validRecurringRow = (r: Row) => ['week', 'month', 'year'].includes(String(r.period)) && milliOk(r.amount_eur) && milliOk(r.amount, true);

export const backupApi = new Hono<AppEnv>();

/**
 * Segno per l'esportazione: l'app lo legge prima, rilegge tutto e poi chiede `?since=<segno>`; `moved` dice se l'account ha
 * scritto qualcosa nel registro della copia sul telefono dopo quel segno. Così un file non mescola righe prese prima e
 * dopo una modifica fatta da un altro telefono a metà lettura (caso 162: due quote riunite tra due pagine lasciavano 60 €
 * di una spesa da 100 €). Il segno è l'ultimo numero del registro di tutti: prima era l'ultima modifica dell'account fra
 * le 5.000 più recenti di tutti, e un import grande in un altro bilancio la spingeva fuori e il segno tornava uguale
 * (audit del 10 dic, D06: file con il saldo iniziale di prima e la spesa di dopo). `seq > ?` legge solo le righe scritte
 * durante l'esportazione. Le tabelle che il registro non segue (regole, lettori, telefoni, notifiche, preferiti, fonti,
 * impostazioni) l'app le rilegge e le confronta (`src/backup.ts`).
 */
backupApi.get('/stamp', async (c) => {
  const db = c.env.DB;
  const top = (await db.prepare('SELECT COALESCE(MAX(seq), 0) AS s FROM sync_log').first<{ s: number }>())?.s ?? 0;
  const raw = c.req.query('since');
  if (raw == null) return c.json({ stamp: top });
  const since = Number(raw);
  if (!Number.isSafeInteger(since) || since < 0) bad('Segno non valido');
  const hit = await db.prepare('SELECT 1 AS x FROM sync_log WHERE seq > ? AND user_id = ? LIMIT 1').bind(since, uid(c)).first();
  return c.json({ stamp: top, moved: !!hit });
});

/** Una pagina di una tabella dell'account, in ordine di inserimento. */
backupApi.get('/export', async (c) => {
  const table = c.req.query('table') ?? '';
  const cols = TABLES[table];
  if (!cols) bad('Tabella sconosciuta');
  const u = uid(c);
  if (table === 'settings') {
    const s = await c.env.DB.prepare('SELECT timezone, display_currency, theme, home_layout, home_layout_v, features, dismissed_alerts, income_plan FROM users WHERE id = ?').bind(u).first<{ timezone: string; display_currency: string; theme: string; home_layout: string | null; home_layout_v: number | null; features: string | null; dismissed_alerts: string | null; income_plan: string | null }>();
    // Chiavi e scelte dell'AI: nel backup, così passano a un altro account o a un'installazione nuova (scelta del proprietario).
    const ai = await c.env.DB.prepare('SELECT enabled, gemini_key, nanogpt_key, gemini_model, nanogpt_model FROM ai_settings WHERE user_id = ?').bind(u).first();
    return c.json({ rows: [
      ...(ai ? [{ key: 'ai', value: JSON.stringify(ai) }] : []),
      { key: 'timezone', value: s?.timezone ?? DEFAULT_TIMEZONE }, { key: 'display_currency', value: s?.display_currency ?? 'EUR' }, { key: 'theme', value: s?.theme ?? 'light' }, { key: 'home_layout', value: s?.home_layout ?? null },
      { key: 'features', value: s?.features ?? null },
      { key: 'home_layout_v', value: s?.home_layout_v ?? null },
      { key: 'dismissed_alerts', value: s?.dismissed_alerts ?? null },
      { key: 'income_plan', value: s?.income_plan ?? null },
    ], next: null });
  }
  const limit = intBetween(c.req.query('limit'), 500, 1, 1000);
  // Movimenti: lungo l'indice per utente e data, riprendendo da (data, rowid), come `/api/sync/full` (ottimizzazione 1
  // dell'audit del 13 dic 2026). Con `WHERE user_id = ? AND rowid > ? ORDER BY rowid` SQLite rileggeva e riordinava
  // tutti i movimenti dell'account a ogni pagina: su 32.000 movimenti l'esportazione leggeva più di un milione di righe.
  if (table === 'transactions') {
    const at = txAfter(c.req.query('after'));
    const { results } = await c.env.DB.prepare(`SELECT t.rowid AS _r, ${cols.map((x) => `t.${x}`).join(', ')} FROM transactions t INDEXED BY tx_user_occurred
      WHERE t.user_id = ?1${at ? ' AND (t.occurred_at, t.rowid) > (?3, ?4)' : ''} ORDER BY t.occurred_at, t.rowid LIMIT ?2`)
      .bind(...(at ? [u, limit, at.day, at.rowid] : [u, limit])).all<Row & { _r: number; occurred_at: string }>();
    const next = results.length === limit ? txNext(results[results.length - 1]) : null;
    return c.json({ rows: results.map(({ _r, ...r }) => { void _r; return r; }), next });
  }
  const after = Number(c.req.query('after')) || 0;
  const owner = table === 'transaction_labels' ? 'transaction_id IN (SELECT id FROM transactions WHERE user_id = ?)' : 'user_id = ?';
  const { results } = await c.env.DB
    .prepare(`SELECT rowid AS _rowid, ${cols.join(', ')} FROM ${table} WHERE ${owner} AND rowid > ? ORDER BY rowid LIMIT ?`)
    .bind(u, after, limit)
    .all<Row & { _rowid: number }>();
  const next = results.length === limit ? results[results.length - 1]._rowid : null;
  return c.json({ rows: results.map(({ _rowid, ...r }) => { void _rowid; return r; }), next });
});

/** Righe scritte stimate per `n` righe nuove di una tabella (i movimenti pesano di più: indici, totali, registro). */
const insertCost = (table: string) => (table === 'transactions' ? ROWS_PER_TX : ROWS_PER_ROW);
const updateCost = (table: string) => (table === 'transactions' ? ROWS_PER_TX_UPDATE : ROWS_PER_ROW_CHANGE);
const removeCost = (table: string) => (table === 'transactions' ? ROWS_PER_TX_DELETE : ROWS_PER_ROW_CHANGE);
const writesFor = (table: string, n: number) => n * insertCost(table);

/**
 * Inizio import.
 * - "merge" (aggiungi): niente da preparare, ogni blocco controlla il limite di oggi.
 * - "restore" (sostituisci, shared/restore.ts): il browser dice quante righe scriverà e toglierà; non si cancella
 *   niente qui. Se oggi non ci sta ma ci starebbe in un giorno intero, si rifiuta (domani in una volta sola); se è più
 *   grande di un giorno intero si comincia e si finisce i giorni dopo, riaprendo lo stesso file.
 * Il modo di prima ("replace": cancellava tutto e riscriveva) è tolto: un'app ferma a quella versione riceve
 * "Modalità non valida" senza che niente venga toccato.
 */
backupApi.post('/import/begin', async (c) => {
  const b = await body<{ mode?: string; format?: string; version?: number; rows?: Record<string, number>; plan?: { writes?: Record<string, unknown>; deletes?: Record<string, unknown> } }>(c);
  if (b.format !== BACKUP_FORMAT) bad('Questo file non è un backup di Ledgy');
  if ((b.version ?? 0) > BACKUP_VERSION) bad("Il backup viene da una versione più recente di Ledgy: aggiorna l'app");
  if (b.mode !== 'merge' && b.mode !== 'restore') bad('Modalità non valida');
  if (b.mode === 'restore') {
    const n = (v: unknown) => Math.max(0, Math.floor(Number(v) || 0));
    const sum = (m: Record<string, unknown> | undefined, cost: (t: string) => number) => Object.entries(m ?? {}).reduce((s, [t, v]) => s + (TABLES[t] ? n(v) * cost(t) : 0), 0);
    const estimate = sum(b.plan?.writes, insertCost) + sum(b.plan?.deletes, removeCost);
    const used = await writesToday(c.env);
    const budget = dailyBudget(c.env);
    if (used + estimate > budget && estimate <= budget) await checkWrites(c.env, estimate, 'Ripristino del backup');
    return c.json({ ok: true, parts: used + estimate > budget, estimate, used, budget });
  }
  return c.json({ ok: true });
});

/** Elenco di id salvato come testo JSON (review_choices, rule_ids). */
function parseList(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
  return typeof v === 'string' ? stringList(v) : [];
}

/** Gli id di categorie o conti che l'account ha adesso. */
async function ownIdsOf(db: D1Database, table: 'categories' | 'accounts' | 'rules', u: string): Promise<Set<string>> {
  return new Set((await db.prepare(`SELECT id FROM ${table} WHERE user_id = ?`).bind(u).all<{ id: string }>()).results.map((x) => x.id));
}

/** Le righe che puntano a categorie o conti mancanti perdono il riferimento invece di far fallire il blocco. */
async function keepRefs(db: D1Database, u: string, out: Row[]): Promise<Row[]> {
  const cats = await ownIdsOf(db, 'categories', u);
  const accs = await ownIdsOf(db, 'accounts', u);
  return out.map((r) => ({ ...r, category_id: r.category_id && cats.has(String(r.category_id)) ? r.category_id : null, account_id: r.account_id && accs.has(String(r.account_id)) ? r.account_id : null }));
}

/** Elenco di id salvato come testo JSON (recurring.rejected_tx): solo un array di stringhe, altrimenti niente. */
function idList(v: unknown): string | null {
  if (typeof v !== 'string' || !v) return null;
  try { const a = JSON.parse(v); return Array.isArray(a) && a.every((x) => typeof x === 'string') ? JSON.stringify(a.slice(0, 500)) : null; } catch { return null; }
}

function pick(row: Row, cols: string[]): unknown[] {
  return cols.map((k) => {
    const v = row[k];
    if (v === undefined) return null;
    if (v !== null && typeof v === 'object') return JSON.stringify(v);
    return v;
  });
}

/** Id del file già usati da un altro account, per la tabella indicata. */
async function foreignIds(db: D1Database, table: Owned, ids: unknown[], userId: string): Promise<Set<string>> {
  const list = [...new Set(ids.filter((x): x is string => typeof x === 'string' && x.length > 0))];
  const out = new Set<string>();
  for (const part of groupsOf(list)) {
    const { results } = await db
      .prepare(`SELECT id FROM ${table} WHERE user_id <> ? AND id IN (${placeholders(part)})`)
      .bind(userId, ...part)
      .all<{ id: string }>();
    for (const r of results) out.add(r.id);
    // Già tradotto in un'importazione precedente (id~account): si continua a usare quello, anche se l'account d'origine
    // ha poi tolto la riga e l'id originale è libero (caso 199: la stessa rettifica entrava due volte).
    const own = await db.prepare(`SELECT id FROM ${table} WHERE +user_id = ? AND id IN (${placeholders(part)})`)
      .bind(userId, ...part.map((x) => `${x}~${userId}`)).all<{ id: string }>();
    for (const r of own.results) out.add(r.id.slice(0, -(`~${userId}`).length));
  }
  return out;
}

/** Tabelle con righe iniziali uguali in ogni profilo (`cat_food~<profilo>`): lì la radice dell'id non dice che è la stessa riga. */
const SEEDED = new Set<string>(['accounts', 'categories', 'rules']);

/**
 * Righe di questo account tornate a casa: il backup di A finisce in B («Aggiungi»: gli id diventano `X~B`), il backup
 * di B torna in A e `X~B` sembrava una riga di un altro account, quindi diventava `X~B~A`, cioè una riga nuova con gli
 * stessi soldi. Se togliendo i suffissi si trova un id di questo account, è la stessa riga e si usa quello
 * (G6, audit del 12 dic di Codex: spese, rettifiche e rate raddoppiate a ogni giro).
 */
async function homeIds(db: D1Database, table: Owned, ids: unknown[], userId: string): Promise<Map<string, string>> {
  const want = new Map<string, string[]>();
  // Radici da cui cercare una copia di questo account con dei suffissi in più (vedi sotto).
  const stems = new Map<string, string[]>();
  const push = (m: Map<string, string[]>, k: string, x: string) => m.set(k, [...(m.get(k) ?? []), x]);
  for (const x of ids) {
    if (typeof x !== 'string' || !x) continue;
    push(want, x, x);
    push(stems, x, x);
    let p = x;
    for (let i = 0; i < 3 && p.includes('~'); i++) {
      p = p.slice(0, p.lastIndexOf('~'));
      if (!p) break;
      push(want, p, x);
      if (!SEEDED.has(table)) push(stems, p, x);
    }
  }
  const out = new Map<string, string>();
  for (const part of groupsOf([...want.keys()])) {
    const { results } = await db.prepare(`SELECT id FROM ${table} WHERE +user_id = ? AND id IN (${placeholders(part)})`).bind(userId, ...part).all<{ id: string }>();
    // Il prefisso più lungo vince: `X~B~C` tornato in A dopo due giri si riconosce comunque.
    for (const r of results) for (const x of want.get(r.id) ?? []) if ((out.get(x) ?? '').length < r.id.length) out.set(x, r.id);
  }
  // La stessa riga arrivata qui per un'altra strada: il file porta `X` (o `X~B`) e l'account ha `X~C`, perché l'ha
  // presa da un altro profilo o è entrato in un profilo che l'aveva (audit del 19 dic 2026, S05/S33: la stessa
  // rettifica entrava due volte, e «Sostituisci» scriveva `X~account` accanto a `X~ospite`). Le copie di una riga
  // hanno l'id della riga più un suffisso per profilo: si cercano per intervallo sulla chiave. Per conti, categorie e
  // regole solo le copie dell'id del file stesso: quelle iniziali di due profili hanno la stessa radice senza essere
  // la stessa riga.
  const open = [...stems.keys()].filter((k) => (stems.get(k) ?? []).some((x) => !out.has(x)));
  for (const part of groupsOf(open)) {
    // Una ricerca per chiave primaria per ogni radice (l'elenco passa come JSON): con un `OR` di intervalli il
    // pianificatore scorreva l'intera chiave della tabella, di tutti gli account, a ogni gruppo (5.000 movimenti:
    // 6,5 ms invece di 0,1, e tutte le righe lette).
    const { results } = await db.prepare(`SELECT t.id FROM json_each(?2) j CROSS JOIN ${table} t
        WHERE t.id >= j.value || '~' AND t.id < j.value || char(127) AND +t.user_id = ?1 ORDER BY t.id`)
      .bind(userId, JSON.stringify(part)).all<{ id: string }>();
    for (const r of results) {
      for (let k = r.id; k.includes('~');) {
        k = k.slice(0, k.lastIndexOf('~'));
        for (const x of stems.get(k) ?? []) if (!out.has(x)) out.set(x, r.id);
      }
    }
  }
  return out;
}

/** Traduttore di id per una tabella: abbinamenti per nome (solo "aggiungi"), poi righe tornate a casa, poi id di altri account. */
async function translator(db: D1Database, table: Owned, ids: unknown[], userId: string, map?: Record<string, string>) {
  const raw = ids.map((x) => (typeof x === 'string' ? map?.[x] ?? x : x));
  const home = await homeIds(db, table, raw, userId);
  const foreign = await foreignIds(db, table, raw.map((x) => (typeof x === 'string' ? home.get(x) ?? x : x)), userId);
  return (x: unknown): string | null => {
    if (typeof x !== 'string' || !x) return null;
    const v0 = map?.[x] ?? x;
    const v = home.get(v0) ?? v0;
    return foreign.has(v) ? `${v}~${userId}` : v;
  };
}

type Actions = Record<string, unknown>;

/**
 * Le azioni dentro la definizione di una regola (quella generale e quelle delle fasce). Un file scritto a mano può
 * avere una definizione che non è JSON o con pezzi del tipo sbagliato: non ha azioni da tradurre, si salva com'è e
 * `usableDefinition` la tiene spenta. Prima il blocco intero del backup falliva con un errore del server.
 */
function ruleActions(json: unknown): { def: unknown; actions: Actions[] } {
  const def = typeof json === 'string' ? parseJson<unknown>(json, null) : json;
  if (!def || typeof def !== 'object' || Array.isArray(def)) return { def: null, actions: [] };
  const d = def as { actions?: unknown; bands?: unknown };
  const all = [d.actions, ...(Array.isArray(d.bands) ? d.bands.map((b) => (b as { actions?: unknown } | null)?.actions) : [])];
  return { def, actions: all.filter((a): a is Actions => !!a && typeof a === 'object' && !Array.isArray(a)) };
}

/** Cambia gli id di categorie e conti dentro la definizione di una regola. */
function remapDefinition(json: unknown, cat: (x: unknown) => string | null, acc: (x: unknown) => string | null): string {
  const { def, actions } = ruleActions(json);
  if (!def) return typeof json === 'string' ? json : JSON.stringify(json ?? null);
  for (const a of actions) {
    if (a.category_id) a.category_id = cat(a.category_id);
    if (a.account_id) a.account_id = acc(a.account_id);
    if (Array.isArray(a.ask)) a.ask = a.ask.map(cat);
  }
  return JSON.stringify(def);
}

function ruleRefs(json: unknown): { cats: unknown[]; accs: unknown[] } {
  const cats: unknown[] = [];
  const accs: unknown[] = [];
  for (const a of ruleActions(json).actions) {
    if (a.category_id) cats.push(a.category_id);
    if (a.account_id) accs.push(a.account_id);
    if (Array.isArray(a.ask)) cats.push(...a.ask);
  }
  return { cats, accs };
}

async function insertAll(db: D1Database, table: string, cols: string[], rows: Row[], userId: string) {
  const sql = `INSERT OR IGNORE INTO ${table} (user_id, ${cols.join(', ')}) VALUES (?, ${cols.map(() => '?').join(', ')}) RETURNING 1`;
  const stmts = rows.map((r) => db.prepare(sql).bind(userId, ...pick(r, cols)));
  let inserted = 0;
  inserted += await runBatchCount(db, stmts);
  return inserted;
}

/**
 * "Sostituisci" a differenze: per ogni riga del blocco legge quella attuale con la stessa chiave; se manca la inserisce,
 * se è diversa aggiorna solo le colonne cambiate (meno indici riscritti), se è uguale non scrive niente. UPDATE OR
 * IGNORE: un nome o un codice unico già usato da un'altra riga salta la riga invece di far fallire il blocco.
 */
async function upsertAll(env: Env, db: D1Database, table: string, cols: string[], rows: Row[], userId: string, seen: Record<string, unknown> = {}) {
  const keyCol = KEY_COLUMN[table] ?? 'id';
  const keys = [...new Set(rows.map((r) => r[keyCol]).filter((k): k is string => typeof k === 'string' && k.length > 0))];
  const existing = new Map<string, Row>();
  for (const part of groupsOf(keys)) {
    const { results } = await db.prepare(`SELECT ${keyCol} AS _k, ${cols.join(', ')} FROM ${table} WHERE user_id = ? AND ${keyCol} IN (${placeholders(part)})`)
      .bind(userId, ...part).all<Row & { _k: string }>();
    for (const r of results) existing.set(r._k, r);
  }
  const inserts: Row[] = [];
  const updates: Array<{ key: unknown; cols: string[]; vals: unknown[]; was?: string }> = [];
  let unchanged = 0;
  // Movimenti cambiati da un altro dispositivo dopo il confronto fatto dal browser: restano com'erano (S02).
  const changedKeys: string[] = [];
  for (const r of rows) {
    const old = existing.get(String(r[keyCol]));
    if (!old) { inserts.push(r); continue; }
    const was = seen[String(r[keyCol])];
    if (typeof was === 'string' && old.updated_at !== was) { changedKeys.push(String(r[keyCol])); continue; }
    const vals = pick(r, cols);
    const changed = cols.map((col, i) => [col, vals[i]] as const).filter(([col, v]) => col !== keyCol && !sameValue(old[col], v));
    if (!changed.length) { unchanged++; continue; }
    updates.push({ key: r[keyCol], cols: changed.map(([col]) => col), vals: changed.map(([, v]) => v), ...(typeof was === 'string' ? { was } : {}) });
  }
  await checkWrites(env, inserts.length * insertCost(table) + updates.length * updateCost(table), 'Ripristino del backup');
  let inserted = await insertAll(db, table, cols, inserts, userId);
  // La versione si ricontrolla nella scrittura stessa: fra la lettura qui sopra e questo batch può passare un PUT.
  const stmts = updates.map((x) => db.prepare(`UPDATE OR IGNORE ${table} SET ${x.cols.map((col) => `${col} = ?`).join(', ')} WHERE user_id = ? AND ${keyCol} = ?${x.was ? ' AND updated_at = ?' : ''} RETURNING 1`)
    .bind(...x.vals, userId, x.key, ...(x.was ? [x.was] : [])));
  let updated = 0;
  updated += await runBatchCount(db, stmts);
  // Una riga nuova scartata perché il suo nome unico era ancora di una riga che questo stesso blocco ha poi rinominato
  // (due abbonamenti dopo un'unione dei negozi: «Piscina» non entrava finché l'altra si chiamava ancora così) si
  // riprova adesso: prima il ripristino finiva «riuscito» con un contratto in meno (audit del 19 dic 2026, S11).
  if (inserted < inserts.length && updated) inserted += await insertAll(db, table, cols, inserts, userId);
  await addWrites(env, inserted * insertCost(table) + updated * updateCost(table));
  // Chiavi con cui le righe stanno nell'account (dopo un eventuale cambio di id): il browser le tiene alla fine.
  return { inserted, updated, unchanged, skipped: rows.length - inserted - updated - unchanged, keys: rows.map((r) => String(r[keyCol])), ...(changedKeys.length ? { changed: changedKeys } : {}) };
}

/** Le versioni mandate dal browser (`id → updated_at`): solo un oggetto di testi, altrimenti niente. */
const seenOf = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});

/** Tabelle da cui il ripristino può togliere righe (quelle che nel backup non ci sono). */
const REMOVABLE = new Set([...ACCOUNT_DATA, 'transaction_labels']);

/** Toglie righe dell'account per chiave, con quelle che dipendono da loro. */
async function removeRows(db: D1Database, table: string, keys: Array<string | [string, string]>, u: string, seen: Record<string, unknown> = {}, changed: string[] = []): Promise<number> {
  const run = async (stmts: D1PreparedStatement[]) => {
    let n = 0;
    n += await runBatchCount(db, stmts);
    return n;
  };
  const pairs = keys as Array<[string, string]>;
  if (table === 'transaction_labels') {
    return run(pairs.map(([t, l]) => db.prepare('DELETE FROM transaction_labels WHERE transaction_id = ? AND label_id = ? AND EXISTS (SELECT 1 FROM transactions WHERE id = ? AND user_id = ?) RETURNING 1').bind(t, l, t, u)));
  }
  if (table === 'trip_items') return run(pairs.map(([trip, t]) => db.prepare('DELETE FROM trip_items WHERE user_id = ? AND trip_id = ? AND transaction_id = ? RETURNING 1').bind(u, trip, t)));
  const col = KEY_COLUMN[table] ?? 'id';
  const ids = keys as string[];
  let removed = 0;
  for (const part of groupsOf(ids)) {
    const q = placeholders(part);
    const first: D1PreparedStatement[] = [];
    let del: D1PreparedStatement;
    if (table === 'transactions') {
      // Solo i movimenti rimasti alla versione che il browser ha confrontato: uno corretto nel frattempo da un altro
      // dispositivo resta, con etichette e viaggi (S03). La versione si guarda nella stessa istruzione che cancella.
      const was = JSON.stringify(Object.fromEntries(part.filter((k) => typeof seen[k] === 'string').map((k) => [k, seen[k]])));
      const still = 'NOT EXISTS (SELECT 1 FROM json_each(?) j WHERE j.key = transactions.id AND j.value <> transactions.updated_at)';
      first.push(
        db.prepare(`DELETE FROM transaction_labels WHERE transaction_id IN (SELECT id FROM transactions WHERE +user_id = ? AND id IN (${q}) AND ${still})`).bind(u, ...part, was),
        db.prepare(`DELETE FROM trip_items WHERE user_id = ? AND transaction_id IN (SELECT id FROM transactions WHERE +user_id = ? AND id IN (${q}) AND ${still})`).bind(u, u, ...part, was),
      );
      const res = await db.batch([...first, db.prepare(`DELETE FROM transactions WHERE +user_id = ? AND id IN (${q}) AND ${still} RETURNING 1`).bind(u, ...part, was)]);
      const n = res[first.length].results?.length ?? 0;
      removed += n;
      if (n < part.length && was !== '{}') {
        changed.push(...(await db.prepare(`SELECT id FROM transactions WHERE +user_id = ? AND id IN (${q})`).bind(u, ...part).all<{ id: string }>()).results.map((r) => r.id));
      }
      continue;
    }
    if (table === 'labels') {
      first.push(db.prepare(`DELETE FROM transaction_labels WHERE label_id IN (SELECT id FROM labels WHERE user_id = ? AND id IN (${q}))`).bind(u, ...part));
    } else if (table === 'trips') {
      first.push(db.prepare(`DELETE FROM trip_items WHERE user_id = ? AND trip_id IN (${q})`).bind(u, ...part));
    } else if (table === 'devices') {
      first.push(db.prepare(`UPDATE captures SET device_id = NULL WHERE user_id = ? AND device_id IN (${q})`).bind(u, ...part));
    }
    if (table === 'categories') {
      // Solo se nessun movimento e nessuna sottocategoria la usa ancora (es. una spesa arrivata durante il ripristino).
      del = db.prepare(`DELETE FROM categories WHERE user_id = ? AND id IN (${q})
                          AND NOT EXISTS (SELECT 1 FROM transactions t WHERE t.user_id = ? AND t.category_id = categories.id)
                          AND NOT EXISTS (SELECT 1 FROM categories k WHERE k.user_id = ? AND k.parent_id = categories.id) RETURNING 1`).bind(u, ...part, u, u);
    } else if (table === 'accounts') {
      del = db.prepare(`DELETE FROM accounts WHERE user_id = ? AND id IN (${q}) AND NOT EXISTS (SELECT 1 FROM transactions t WHERE t.account_id = accounts.id) RETURNING 1`).bind(u, ...part);
    } else if (VERSIONED.has(table)) {
      // Come i movimenti: una regola, un abbonamento o un budget cambiato da un altro dispositivo dopo il confronto del
      // browser resta com'è (20 dic 2026). La versione si guarda nella stessa istruzione che cancella.
      const was = JSON.stringify(Object.fromEntries(part.filter((k) => typeof seen[k] === 'string').map((k) => [k, seen[k]])));
      const res = await db.prepare(`DELETE FROM ${table} WHERE user_id = ? AND ${col} IN (${q})
          AND NOT EXISTS (SELECT 1 FROM json_each(?) j WHERE j.key = ${table}.${col} AND j.value <> ${table}.updated_at) RETURNING 1`).bind(u, ...part, was).all();
      removed += res.results.length;
      if (res.results.length < part.length && was !== '{}') {
        changed.push(...(await db.prepare(`SELECT ${col} AS k FROM ${table} WHERE user_id = ? AND ${col} IN (${q})`).bind(u, ...part).all<{ k: string }>()).results.map((r) => r.k));
      }
      continue;
    } else {
      del = db.prepare(`DELETE FROM ${table} WHERE user_id = ? AND ${col} IN (${q}) RETURNING 1`).bind(u, ...part);
    }
    // Categorie: due passate, perché SQLite controlla le sottocategorie prima di cancellare (la madre di una
    // sottocategoria tolta nella stessa istruzione resterebbe).
    const dels = table === 'categories' ? [del, del] : [del];
    const res = await db.batch([...first, ...dels]);
    for (const r of res.slice(first.length)) removed += r.results?.length ?? 0;
  }
  return removed;
}

/** "Sostituisci" a differenze: toglie le righe dell'account che nel backup non ci sono (a blocchi guidati dal browser). */
backupApi.post('/import/remove', async (c) => {
  const b = await body<{ table?: string; keys?: unknown[]; seen?: unknown }>(c);
  const table = String(b.table ?? '');
  if (!REMOVABLE.has(table)) bad('Tabella sconosciuta');
  const seen = seenOf(b.seen);
  const changed: string[] = [];
  if (!Array.isArray(b.keys)) bad('Chiavi mancanti');
  if (b.keys.length > 500) bad('Massimo 500 chiavi per blocco');
  const keys: Array<string | [string, string]> = PAIR_KEY[table]
    ? b.keys.filter((k): k is [string, string] => Array.isArray(k) && k.length === 2 && k.every((x) => typeof x === 'string' && x.length > 0))
    : b.keys.filter((k): k is string => typeof k === 'string' && k.length > 0);
  if (!keys.length) return c.json({ removed: 0 });
  await checkWrites(c.env, keys.length * removeCost(table), 'Ripristino del backup');
  const removed = await removeRows(c.env.DB, table, keys, uid(c), seen, changed);
  // Ricevute tolte dal ripristino: anche la loro prenotazione, così la stessa ricevuta reinviata si registra (caso 305).
  // Non gli scarti di uno svuotamento: non sono ricevute (audit del 10 dic, D27).
  if (table === 'captures' && removed) {
    await c.env.DB.prepare('DELETE FROM capture_claims WHERE user_id = ?1 AND instr(hash, ?2) != 1 AND NOT EXISTS (SELECT 1 FROM captures k WHERE k.user_id = ?1 AND k.hash = capture_claims.hash)').bind(uid(c), WIPED_CLIENT).run();
  }
  await addWrites(c.env, removed * removeCost(table));
  return c.json({ removed, ...(changed.length ? { changed } : {}) });
});

/** Un blocco di righe di una tabella. In "aggiungi" restituisce come sono stati abbinati gli id per nome. */
backupApi.post('/import/chunk', async (c) => {
  // Unica rotta che leggeva il corpo da sé: con «null» il primo campo dava un errore interno (12 dic, quinto giro).
  const b = await body<{ mode?: string; table?: string; rows?: unknown[] }>(c);
  const table = String(b.table ?? '');
  const n = Array.isArray(b.rows) ? b.rows.length : 0;
  // "Aggiungi": ogni blocco controlla il limite di oggi. "Sostituisci" a differenze controlla dentro, sulle righe che
  // scrive davvero.
  if (b.mode !== 'merge' && b.mode !== 'restore') bad('Modalità non valida');
  if (b.mode === 'merge') await checkWrites(c.env, writesFor(table, n), 'Import del backup');
  const res = await importChunk(c);
  if (b.mode === 'merge') {
    const r = (await res.clone().json().catch(() => ({}))) as { inserted?: number };
    await addWrites(c.env, writesFor(table, Number(r.inserted) || 0));
  }
  return res;
});

async function importChunk(c: AppContext): Promise<Response> {
  const b = await body<{ mode?: 'merge' | 'restore'; table?: string; rows?: Row[]; maps?: Maps; seen?: unknown }>(c);
  const table = b.table ?? '';
  const cols = TABLES[table];
  if (!cols) bad('Tabella sconosciuta');
  if (!Array.isArray(b.rows)) bad('Righe mancanti');
  if (b.rows.length > 500) bad('Massimo 500 righe per blocco');
  if (b.rows.some((r) => !r || typeof r !== 'object' || Array.isArray(r))) bad('Righe non valide');
  const db = c.env.DB;
  const u = uid(c);
  const merge = b.mode === 'merge';
  const restore = b.mode === 'restore';
  const maps: Maps = b.maps ?? {};
  // Le categorie madri prima delle figlie, per rispettare i riferimenti.
  // Righe di un file scritto a mano o rovinato: un movimento con data impossibile, importo che non è un numero intero
  // entro il tetto, tipo, stato o valuta sbagliati, o una ricorrente senza importo o periodo validi non si scrivono
  // (prima finivano com'erano nel database e in `account_totals`); una categoria non è madre di sé stessa (audit Fable del 9 dic).
  const rows = (table === 'categories' ? [...b.rows].sort((x, y) => (x.parent_id ? 1 : 0) - (y.parent_id ? 1 : 0)) : b.rows)
    .filter((r) => (table === 'transactions' ? validTxRow(r) : table === 'recurring' ? validRecurringRow(r) : true))
    .map((r) => (table === 'categories' && r.parent_id != null && r.parent_id === r.id ? { ...r, parent_id: null } : r))
    // Una ricorrente è una spesa, come quando si crea a mano: importi sempre negativi (audit del 10 dic, D14: un file con
    // +45 € faceva registrare al cron un canone che alzava il saldo).
    .map((r) => (table === 'recurring' ? { ...r, amount_eur: -Math.abs(r.amount_eur as number), amount: r.amount == null ? null : -Math.abs(r.amount as number) } : r));

  if (table === 'settings') {
    // AI: in "sostituisci" vince il backup; in "aggiungi" riempie solo ciò che manca.
    const aiRow = rows.find((r) => r.key === 'ai')?.value;
    if (typeof aiRow === 'string') {
      try {
        const a = JSON.parse(aiRow) as { enabled?: number; gemini_key?: string | null; nanogpt_key?: string | null; gemini_model?: string | null; nanogpt_model?: string | null };
        const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 300) : null);
        await db.prepare(`INSERT INTO ai_settings (user_id, enabled, gemini_key, nanogpt_key, gemini_model, nanogpt_model, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
                          ON CONFLICT (user_id) DO UPDATE SET
                            enabled = CASE WHEN ? THEN excluded.enabled ELSE ai_settings.enabled END,
                            gemini_key = CASE WHEN ? THEN COALESCE(excluded.gemini_key, ai_settings.gemini_key) ELSE COALESCE(ai_settings.gemini_key, excluded.gemini_key) END,
                            nanogpt_key = CASE WHEN ? THEN COALESCE(excluded.nanogpt_key, ai_settings.nanogpt_key) ELSE COALESCE(ai_settings.nanogpt_key, excluded.nanogpt_key) END,
                            gemini_model = COALESCE(CASE WHEN ? THEN excluded.gemini_model ELSE ai_settings.gemini_model END, ai_settings.gemini_model, excluded.gemini_model),
                            nanogpt_model = COALESCE(CASE WHEN ? THEN excluded.nanogpt_model ELSE ai_settings.nanogpt_model END, ai_settings.nanogpt_model, excluded.nanogpt_model),
                            gemini_paused_until = NULL, updated_at = excluded.updated_at`)
          .bind(u, a.enabled === 0 ? 0 : 1, str(a.gemini_key), str(a.nanogpt_key), str(a.gemini_model), str(a.nanogpt_model), nowIso(), !merge, !merge, !merge, !merge, !merge)
          .run();
      } catch { /* riga illeggibile: si ignora */ }
    }
    if (!merge) {
      const get = (k: string) => rows.find((r) => r.key === k)?.value;
      const tz = get('timezone');
      if (typeof tz === 'string' && isValidTimeZone(tz)) await db.prepare('UPDATE users SET timezone = ? WHERE id = ? AND timezone IS NOT ?').bind(tz, u, tz).run();
      const cur = get('display_currency');
      if (typeof cur === 'string' && DISPLAY_CURRENCIES.includes(cur)) await db.prepare('UPDATE users SET display_currency = ? WHERE id = ? AND display_currency IS NOT ?').bind(cur, u, cur).run();
      const theme = get('theme');
      if (isTheme(theme)) await db.prepare('UPDATE users SET theme = ? WHERE id = ? AND theme IS NOT ?').bind(theme, u, theme).run();
      // Valore predefinito dichiarato nel file (null): si rimette il predefinito; una chiave assente non tocca niente (caso 90).
      const has = (k: string) => rows.some((r) => r.key === k);
      for (const k of ['home_layout', 'features', 'dismissed_alerts', 'income_plan']) {
        if (has(k) && get(k) === null) await db.prepare(`UPDATE users SET ${k} = NULL WHERE id = ? AND ${k} IS NOT NULL`).bind(u).run();
      }
      // Piano della Ripartizione del reddito: solo se leggibile (un piano rovinato lascia quello di adesso).
      const plan = get('income_plan');
      if (typeof plan === 'string') {
        const p = readPlan(plan);
        if (p) { const v = JSON.stringify(p); await db.prepare('UPDATE users SET income_plan = ? WHERE id = ? AND income_plan IS NOT ?').bind(v, u, v).run(); }
      }
      const home = get('home_layout');
      if (typeof home === 'string') {
        try { if (Array.isArray(JSON.parse(home))) await db.prepare('UPDATE users SET home_layout = ? WHERE id = ? AND home_layout IS NOT ?').bind(home, u, home).run(); } catch { /* ignora */ }
      }
      // Versione della disposizione: quella del file; un file vecchio con una disposizione salvata è già della versione 3.
      const lv = has('home_layout_v') ? get('home_layout_v') : typeof home === 'string' ? 3 : undefined;
      if (lv === null || typeof lv === 'number') await db.prepare('UPDATE users SET home_layout_v = ? WHERE id = ? AND home_layout_v IS NOT ?').bind(lv, u, lv).run();
      // Avvisi chiusi con la X: quelli del file, così un ripristino non li fa tornare.
      const closed = get('dismissed_alerts');
      if (typeof closed === 'string') {
        try {
          const v = JSON.parse(closed);
          if (Array.isArray(v) && v.every((k) => typeof k === 'string')) {
            const keep = JSON.stringify(addDismissed([], v));
            await db.prepare('UPDATE users SET dismissed_alerts = ? WHERE id = ? AND dismissed_alerts IS NOT ?').bind(keep, u, keep).run();
          }
        } catch { /* ignora */ }
      }
      const features = get('features');
      if (typeof features === 'string') {
        try { const f = JSON.parse(features); if (f && typeof f === 'object' && !Array.isArray(f)) await db.prepare('UPDATE users SET features = ? WHERE id = ? AND features IS NOT ?').bind(JSON.stringify(f), u, JSON.stringify(f)).run(); } catch { /* ignora */ }
      }
    }
    return c.json({ inserted: merge ? 0 : rows.length, skipped: merge ? rows.length : 0 });
  }

  if ((table === 'categories' || table === 'accounts' || table === 'labels') && restore) {
    // Stesso id (o id~account se l'id è di un altro account); niente abbinamenti per nome: l'account diventa il backup.
    const tr = await translator(db, table, rows.map((r) => r.id), u);
    const parentTr = table === 'categories' ? await translator(db, 'categories', rows.map((r) => r.parent_id), u) : null;
    const out = rows.map((r) => ({ ...r, id: tr(r.id), ...(parentTr ? { parent_id: r.parent_id ? parentTr(r.parent_id) : null } : {}) }));
    return c.json(await upsertAll(c.env, db, table, cols, out, u));
  }
  if (table === 'categories' || table === 'accounts' || table === 'labels') {
    const map: Record<string, string> = {};
    let skipped = 0;
    const toInsert: Row[] = [];
    const tr = await translator(db, table, rows.map((r) => r.id), u);
    const parentTr = table === 'categories' ? await translator(db, 'categories', rows.map((r) => r.parent_id), u, maps.categories) : null;
    // Abbinamento con ciò che l'account ha già: per id e, in "aggiungi", per nome (e categoria madre).
    // Categorie: anche il tipo fa parte del nome (caso 302: «Consulenza» di entrata e «Consulenza» di spesa restano due).
    const existing = (await db.prepare(table === 'categories' ? "SELECT id, name, COALESCE(parent_id, '') || '|' || kind AS parent_id FROM categories WHERE user_id = ?"
      : table === 'accounts' ? 'SELECT id, name, currency AS parent_id, archived, external_id FROM accounts WHERE user_id = ?' : `SELECT id, name FROM ${table} WHERE user_id = ?`)
      .bind(u).all<{ id: string; name: string; parent_id?: string | null; archived?: number; external_id?: string | null }>()).results;
    // Conti del file già assorbiti da un conto omonimo in un «Aggiungi» di prima: il segno resta in `external_id`, così
    // ricaricare lo stesso file non somma una seconda volta la loro apertura.
    const absorbed = new Set(existing.flatMap((e) => [...openMarks(e.external_id).keys()].map((from) => `${e.id}|${from}`)));
    const byIdRow = new Map(existing.map((e) => [e.id, e]));
    const usedCodes = new Set(existing.flatMap((e) => codesOf(e.external_id)));
    const byId = new Set(existing.map((e) => e.id));
    // Un conto si riconosce per nome solo con la stessa valuta (caso 89: "Viaggio" in SGD non è "Viaggio" in EUR).
    const key = (name: unknown, parent: unknown) => `${String(name).trim().toLocaleLowerCase()}|${parent ?? ''}`;
    const byName = new Map(existing.filter((e) => !e.archived).map((e) => [key(e.name, e.parent_id ?? null), e.id]));
    // Un conto archiviato si abbina per nome solo a un conto archiviato del file: un conto attivo non finisce nell'archivio (caso 315).
    const archivedByName = new Map(existing.filter((e) => e.archived).map((e) => [key(e.name, e.parent_id ?? null), e.id]));
    // Due conti diversi del file con lo stesso nome restano due conti: un conto dell'account si abbina a uno solo e un
    // conto appena aggiunto dal file non si abbina più per nome (caso 202: 90 € e 180 € diventavano un conto da 70 €).
    // Anche quelli presi nei blocchi precedenti dello stesso file (caso 291: i due omonimi in blocchi diversi diventavano
    // un conto solo).
    const claimed = new Set<string>(Object.values(maps[table] ?? {}));
    const opened: [string, number, string][] = [];
    for (const r of rows) {
      const original = String(r.id);
      const id = tr(original)!;
      const parent = parentTr && r.parent_id ? (map[String(r.parent_id)] ?? parentTr(r.parent_id)) : table === 'accounts' ? String(r.currency ?? 'EUR').toUpperCase() : null;
      const nameParent = table === 'categories' ? `${parent ?? ''}|${r.kind ?? 'expense'}` : parent;
      const named = merge ? (table === 'accounts' && r.archived ? archivedByName.get(key(r.name, nameParent)) : undefined) ?? byName.get(key(r.name, nameParent)) : undefined;
      // Prima del nome, lo stesso conto riconosciuto dai codici: quello che ha già assorbito questo conto del file in un
      // «Aggiungi» di prima (segno `bk:`), o che ha lo stesso codice esterno (lo stesso conto Wallet). Rinominato dopo
      // il primo «Aggiungi», il conto non si ritrovava più per nome e lo stesso file ne creava un secondo con
      // l'apertura intera (audit del 19 dic 2026: 290 € diventavano 390 €).
      const coded = merge && table === 'accounts'
        ? sameAccountAs({ id: original, external_id: r.external_id }, existing.filter((e) => String(e.parent_id ?? '') === parent))?.id : undefined;
      const found = byId.has(id) ? id : coded ?? (named && !(table === 'accounts' && (claimed.has(named) || otherWallet(r, byIdRow.get(named)))) ? named : undefined);
      if (found) {
        // Il conto del file sparisce dentro un conto omonimo dell'account: il suo saldo iniziale va sommato, se no
        // quei soldi non tornano più da nessuna parte (G4, audit del 12 dic di Codex: l'apertura da 100 € spariva e il
        // saldo restava −10 €). Come nell'unione dell'ospite. Per id è lo stesso conto: l'apertura è una sola.
        // Non sempre tutta: l'apertura che il conto del file ha preso da questo stesso conto in un «Aggiungi» di prima
        // è già qui, e sommarla di nuovo gonfiava il saldo a ogni giro fra due profili (audit del 13 dic).
        if (table === 'accounts' && !byId.has(id) && !absorbed.has(`${found}|${originId(original)}`)) {
          const add = openingToAdd({ ...r, id: original }, byIdRow.get(found) ?? { id: found });
          // Il segno si scrive anche con un'apertura di zero, e il conto prende il collegamento a Wallet di quello che
          // assorbe, se nessun altro conto ce l'ha: rinominato dopo, lo stesso file o la stessa banca lo ritrovano
          // invece di aprirne un secondo (audit del 19 dic 2026, S21/S22: 420 € diventavano 840, e le spese del
          // secondo file finivano su un conto nuovo). Solo i codici di Wallet: quello dell'app (`app:`) dice quale
          // conto era nel profilo d'origine, e due conti che l'avessero preso entrambi sembrerebbero lo stesso conto.
          const codes = codesOf(r.external_id).filter((x) => x.startsWith('wallet:') && !usedCodes.has(x));
          for (const x of codes) usedCodes.add(x);
          opened.push([found, add, [...marksToKeep({ ...r, id: original }, byIdRow.get(found) ?? { id: found }), ...codes].join(' ')]);
          absorbed.add(`${found}|${originId(original)}`);
        }
        map[original] = found; claimed.add(found); skipped++; continue;
      }
      toInsert.push({ ...r, id, ...(table === 'categories' ? { parent_id: parent } : {}) });
      map[original] = id;
      byId.add(id);
      claimed.add(id);
      if (table !== 'accounts') byName.set(key(r.name, nameParent), id);
    }
    const inserted = await insertAll(db, table, cols, toInsert, u);
    if (opened.length) {
      await db.batch(opened.map(([acc, amount, mark]) => db.prepare(`UPDATE accounts SET initial_balance = initial_balance + ?1,
          external_id = CASE WHEN external_id IS NULL OR external_id = '' THEN ?2 ELSE external_id || ' ' || ?2 END
        WHERE id = ?3 AND user_id = ?4 AND instr(' ' || COALESCE(external_id, ''), ' ' || ?5) = 0`).bind(amount, mark, acc, u, markKey(mark) + ':')));
      // Anche queste scritture entrano nel conto di oggi: il tetto è per tutto l'account Cloudflare e il chiamante
      // conta solo gli inserimenti del blocco.
      await addWrites(c.env, opened.length * updateCost('accounts'));
    }
    return c.json({ inserted, skipped: skipped + toInsert.length - inserted, map });
  }

  const catTr = async (ids: unknown[]) => translator(db, 'categories', ids, u, maps.categories);
  const accTr = async (ids: unknown[]) => translator(db, 'accounts', ids, u, maps.accounts);
  let out: Row[] = rows;

  if (table === 'rules') {
    const refs = rows.map((r) => ruleRefs(r.definition));
    const cat = await catTr(refs.flatMap((x) => x.cats));
    const acc = await accTr(refs.flatMap((x) => x.accs));
    const id = await translator(db, 'rules', rows.map((r) => r.id), u);
    // Regole iniziali (id "base~account"): se questo account ha già la sua copia, non se ne aggiunge un'altra (caso 92).
    const mine = await ownIdsOf(db, 'rules', u);
    const seeded = (rid: unknown) => typeof rid === 'string' && rid.includes('~') && mine.has(`${rid.split('~')[0]}~${u}`);
    out = rows.filter((r) => !(merge && seeded(r.id))).map((r) => ({ ...r, id: id(r.id), definition: remapDefinition(r.definition, cat, acc) }));
  } else if (table === 'parsers' || table === 'devices') {
    const id = await translator(db, table, rows.map((r) => r.id), u);
    out = rows.map((r) => ({ ...r, id: id(r.id) }));
    if (table === 'devices') {
      // `devices.token_hash` è unico su tutto il database: se il profilo d'origine del backup esiste ancora, l'indirizzo
      // è occupato e `INSERT OR IGNORE` scartava il telefono in silenzio, lasciando le notifiche del file senza telefono
      // e Altro › Cattura vuota (audit del 12 dic 2026, terzo giro). Il telefono entra con un indirizzo nuovo e
      // irraggiungibile: quello vecchio resta dell'altro profilo e qui si rifà con «Nuovo indirizzo».
      const hashes = out.map((r) => r.token_hash).filter((h): h is string => typeof h === 'string' && !!h);
      const taken = new Set<string>();
      for (const part of groupsOf(hashes)) {
        for (const r of (await db.prepare(`SELECT token_hash FROM devices WHERE user_id != ? AND token_hash IN (${placeholders(part)})`)
          .bind(u, ...part).all<{ token_hash: string }>()).results) taken.add(r.token_hash);
      }
      // Sostituto fisso (non casuale): «Sostituisci» ripetuto non riscrive la riga ogni volta.
      if (taken.size) out = out.map((r) => (typeof r.token_hash === 'string' && taken.has(r.token_hash)
        ? { ...r, token_hash: `ripristino:${u}:${r.id}`, token_hint: '' } : r));
    }
  } else if (table === 'transactions') {
    // Movimenti che l'account ha già con lo stesso id esterno (es. lo stesso import da Wallet): si usa la sua riga, così
    // etichette e viaggi del backup si agganciano a lei (caso 95).
    const ext = rows.map((r) => r.external_id).filter((x): x is string => typeof x === 'string' && !!x);
    const known = new Map<string, string>();
    for (const part of groupsOf(ext)) {
      for (const r of (await db.prepare(`SELECT id, external_id FROM transactions WHERE user_id = ? AND external_id IN (${placeholders(part)})`).bind(u, ...part)
        .all<{ id: string; external_id: string }>()).results) known.set(r.external_id, r.id);
    }
    const txMap: Record<string, string> = { ...(maps.transactions ?? {}) };
    for (const r of rows) { const k = known.get(String(r.external_id ?? '')); if (k && k !== r.id) txMap[String(r.id)] = k; }
    const id = await translator(db, 'transactions', rows.flatMap((r) => [r.id, r.duplicate_of, r.split_group]), u, txMap);
    const cap = await translator(db, 'captures', rows.map((r) => r.capture_id), u);
    // Le scelte "chiedimi" e le regole applicate sono id dentro il testo: si traducono come categorie e regole (caso 91).
    const choices = rows.map((r) => parseList(r.review_choices));
    const ruleIdsIn = rows.map((r) => parseList(r.rule_ids));
    const cat = await catTr([...rows.map((r) => r.category_id), ...choices.flat()]);
    const acc = await accTr(rows.map((r) => r.account_id));
    const rulTr = await translator(db, 'rules', ruleIdsIn.flat(), u);
    // Regola iniziale di un altro profilo: non si aggiunge (caso 92), quindi il movimento indica la copia di questo account.
    const own = merge && ruleIdsIn.some((l) => l.length) ? await ownIdsOf(db, 'rules', u) : new Set<string>();
    const rul = (x: string) => (x.includes('~') && own.has(`${x.split('~')[0]}~${u}`) ? `${x.split('~')[0]}~${u}` : rulTr(x));
    // Rata registrata da sola (`rec:<ricorrente>:<data>`): l'id della ricorrente cambia come quello della riga di
    // `recurring`, se no la spesa vera non la riconosce e il pagamento si conta due volte (caso 287).
    const recOf = (x: unknown) => (typeof x === 'string' ? /^rec:([^:]+):(.+)$/.exec(x) : null);
    const rec = await translator(db, 'recurring', rows.map((r) => recOf(r.external_id)?.[1]), u);
    out = rows.map((r, i) => ({
      ...r,
      id: id(r.id),
      external_id: recOf(r.external_id) ? `rec:${rec(recOf(r.external_id)![1])}:${recOf(r.external_id)![2]}` : r.external_id ?? null,
      duplicate_of: id(r.duplicate_of),
      split_group: r.split_group == null ? null : id(r.split_group),
      capture_id: cap(r.capture_id),
      account_id: acc(r.account_id),
      category_id: cat(r.category_id),
      // Lista vuota = nessuna scelta: un file con «[]» al posto di NULL lasciava movimenti che l'elenco dava per
      // pronti e che «Conferma i pronti» non confermava (audit del 18 dic 2026).
      review_choices: choices[i].length ? JSON.stringify(choices[i].map(cat)) : null,
      rule_ids: ruleIdsIn[i].length ? JSON.stringify(ruleIdsIn[i].map(rul)) : null,
      occurred_utc: r.occurred_utc ?? toUtc(String(r.occurred_at)),
      updated_at: r.updated_at ?? nowIso(),
      created_at: r.created_at ?? nowIso(),
      // Paese scelto a mano e fuso del telefono (migrazione 0025): solo valori validi, un file vecchio non li ha.
      country: isCountryCode(r.country) ? r.country : null,
      phone_tz: r.phone_tz ? 1 : null,
    }));
    if (merge) {
      const skip = new Set<string>();
      // Quota di una spesa divisa il cui originale l'account ha già intero, riconosciuto dall'id o dall'id esterno
      // (caso 164): il pagamento è già
      // contato, la quota non si aggiunge. Prima bastava che l'account avesse la testa con lo stesso id esterno: ma
      // se la testa l'aveva scritta questo stesso «Aggiungi», fermato da un errore fra due blocchi del database, la
      // quota mancante non entrava più nemmeno ripetendolo (audit del 19 dic 2026, S28: −99 € invece di −129).
      // Quota di una spesa divisa il cui originale (stesso id) l'account ha già intero: il pagamento è già
      // contato, la quota non si aggiunge (caso 333: dopo un backup intero, quello diviso aggiungeva 40 € a 100 €).
      // Si confrontano i soldi del gruppo, non la sola presenza della testa: l'account ha già almeno quanto il
      // backup per quella spesa? Allora le quote non si aggiungono. Chiedere «non divisa» lasciava passare le quote
      // quando l'account aveva ridiviso quella spesa o quando la testa era a sua volta la quota di una divisione più
      // grande (G1, audit del 12 dic di Codex: 80 € diventavano 100 €); chiedere solo che la testa ci fosse perdeva
      // la quota di un gruppo a cavallo di due blocchi da 200, perché la testa l'aveva appena inserita il blocco
      // prima, e nemmeno ripetere «Aggiungi» la recuperava (audit del 13 dic).
      const partOfSplit = (r: Row) => r.split_group != null && String(r.split_group) !== String(r.id);
      const heads = [...new Set(out.filter(partOfSplit).map((r) => String(r.split_group)))];
      // Quanto vale il gruppo secondo il backup (il client manda ogni gruppo tutto in un blocco: src/backup.ts).
      // Solo le quote vive: una quota eliminata prima di ridividere restava nel file, gonfiava il valore del gruppo
      // (50 + 30 più i 20 cancellati = 100 contro gli 80 dell'account) e faceva aggiungere la quota da 30 a una spesa
      // che l'account aveva già intera (audit del 19 dic 2026: 110 € invece di 80).
      const wanted = new Map<string, number>();
      for (const r of out) {
        if (r.split_group == null || r.deleted_at != null) continue;
        const g = String(r.split_group);
        wanted.set(g, (wanted.get(g) ?? 0) + Math.abs(Number(r.amount) || 0));
      }
      // Quanto vale lo stesso gruppo nell'account: la testa intera, oppure le quote in cui l'ha divisa.
      // Se l'account ha la spesa intera (non divisa) il pagamento è tutto lì, qualunque cosa valgano le quote del file:
      // una quota cambiata di valuta (600.000 Rp) non si confronta con gli 80 € sommando i due numeri.
      const mine = new Map<string, number>();
      const whole = new Set<string>();
      for (const part of groupsOf(heads, 45)) {
        const sql = `SELECT COALESCE(split_group, id) AS g, SUM(ABS(amount)) AS s, MAX(split_group IS NULL) AS whole FROM transactions WHERE +user_id = ? AND deleted_at IS NULL AND (id IN (${placeholders(part)}) OR split_group IN (${placeholders(part)})) GROUP BY g`;
        for (const r of (await db.prepare(sql).bind(u, ...part, ...part).all<{ g: string; s: number; whole: number }>()).results) {
          mine.set(String(r.g), Number(r.s) || 0);
          if (r.whole) whole.add(String(r.g));
        }
      }
      const ownIds = new Set(out.map((r) => String(r.id)));
      const existing = new Set<string>();
      for (const part of groupsOf([...ownIds])) {
        for (const r of (await db.prepare(`SELECT id FROM transactions WHERE +user_id = ? AND id IN (${placeholders(part)})`).bind(u, ...part).all<{ id: string }>()).results) existing.add(r.id);
      }
      for (const r of out) {
        if (!partOfSplit(r) || existing.has(String(r.id))) continue;
        const g = String(r.split_group);
        if (whole.has(g) || (mine.get(g) ?? 0) >= (wanted.get(g) ?? 0)) skip.add(String(r.id));
      }
      // Lato di un giroconto (o di un prelievo) che l'account ha eliminato: eliminare un lato elimina il giroconto, quindi
      // l'altro lato non si aggiunge da solo. Dopo un «Aggiungi» interrotto, chi toglieva il lato rimasto e ripeteva
      // l'importazione si trovava il solo lato opposto: 65 € entrati in un conto senza uscire dall'altro (S12).
      const groups = [...new Set(out.filter((r) => r.transfer_group != null && r.deleted_at == null && !existing.has(String(r.id))).map((r) => String(r.transfer_group)))];
      const gone = new Set<string>();
      for (const part of groupsOf(groups)) {
        for (const r of (await db.prepare(`SELECT DISTINCT transfer_group AS g FROM transactions INDEXED BY tx_transfer
            WHERE user_id = ? AND transfer_group IN (${placeholders(part)}) AND deleted_at IS NOT NULL`).bind(u, ...part).all<{ g: string }>()).results) gone.add(r.g);
      }
      for (const r of out) if (r.transfer_group != null && gone.has(String(r.transfer_group)) && !existing.has(String(r.id))) skip.add(String(r.id));
      const inserted = await insertAll(db, table, cols, (await keepRefs(db, u, out)).filter((r) => !known.has(String(r.external_id ?? '')) && !skip.has(String(r.id))), u);
      return c.json({ inserted, skipped: out.length - inserted, map: txMap });
    }
  } else if (table === 'favorites') {
    const id = await translator(db, 'favorites', rows.map((r) => r.id), u);
    const cat = await catTr(rows.map((r) => r.category_id));
    const acc = await accTr(rows.map((r) => r.account_id));
    out = rows.map((r) => ({ ...r, id: id(r.id), category_id: cat(r.category_id), account_id: acc(r.account_id), created_at: r.created_at ?? nowIso() }));
  } else if (table === 'budgets') {
    const cat = await catTr(rows.map((r) => (r.category_id === '*' ? null : r.category_id)));
    const cats = await ownIdsOf(db, 'categories', u);
    out = rows.map((r) => ({ ...r, category_id: r.category_id === '*' ? '*' : cat(r.category_id), updated_at: r.updated_at ?? nowIso(), ...budgetExtras(r) }))
      .filter((r) => r.category_id === '*' || cats.has(String(r.category_id)));
  } else if (table === 'trips') {
    const id = await translator(db, 'trips', rows.map((r) => r.id), u);
    const lists = rows.map((r) => readStages(r.stages, String(r.start_date), String(r.end_date)));
    const acc = await accTr(lists.flatMap((list) => list.map((s) => s.account_id)));
    out = rows.map((r, i) => ({
      ...r,
      id: id(r.id),
      stages: lists[i].length ? JSON.stringify(lists[i].map((s) => ({ ...s, account_id: acc(s.account_id) ?? null }))) : null,
      country: isCountryCode(r.country) ? r.country : null,
      created_at: r.created_at ?? nowIso(),
    }));
  } else if (table === 'recurring') {
    const id = await translator(db, 'recurring', rows.map((r) => r.id), u);
    const cat = await catTr(rows.map((r) => r.category_id));
    const acc = await accTr(rows.map((r) => r.account_id));
    const cats = await ownIdsOf(db, 'categories', u);
    // I «No» a «È il rinnovo di…?» puntano a movimenti: con gli id tradotti come i movimenti, se no la domanda torna (caso 321).
    const lists = rows.map((r) => idList(r.rejected_tx));
    const txId = await translator(db, 'transactions', lists.flatMap((l) => (l ? JSON.parse(l) as string[] : [])), u, maps.transactions);
    out = rows.map((r, i) => {
      const cid = cat(r.category_id);
      const no = lists[i] ? JSON.stringify((JSON.parse(lists[i]!) as string[]).map((x) => txId(x) ?? x)) : null;
      return { ...r, id: id(r.id), category_id: cid && cats.has(cid) ? cid : null, every: Number(r.every) >= 1 ? Number(r.every) : 1, auto_add: r.auto_add ? 1 : 0, account_id: acc(r.account_id),
        created_at: r.created_at ?? nowIso(), updated_at: r.updated_at ?? nowIso(), rejected_tx: no,
        skipped_dates: typeof r.skipped_dates === 'string' ? JSON.stringify(skippedDates(r.skipped_dates)) : null };
    });
  } else if (table === 'trip_items') {
    // Solo se viaggio e movimento esistono e sono dell'account.
    const trip = await translator(db, 'trips', rows.map((r) => r.trip_id), u);
    const txId = await translator(db, 'transactions', rows.map((r) => r.transaction_id), u, maps.transactions);
    const stmts = rows.map((r) => {
      const t = trip(r.trip_id);
      const x = txId(r.transaction_id);
      const sql = "INTO trip_items (user_id, trip_id, transaction_id, mode) SELECT ?, ?, ?, ? WHERE ? IN ('in', 'out') AND EXISTS (SELECT 1 FROM trips WHERE id = ? AND user_id = ?) AND EXISTS (SELECT 1 FROM transactions WHERE id = ? AND user_id = ?)";
      return db.prepare(restore
        ? `INSERT ${sql} ON CONFLICT (trip_id, transaction_id) DO UPDATE SET mode = excluded.mode WHERE trip_items.mode IS NOT excluded.mode AND trip_items.user_id = excluded.user_id RETURNING 1`
        : `INSERT OR IGNORE ${sql} RETURNING 1`).bind(u, t, x, r.mode, r.mode, t, u, x, u);
    });
    let inserted = 0;
    inserted += await runBatchCount(db, stmts);
    return c.json({ inserted, skipped: rows.length - inserted });
  } else if (table === 'card_settings') {
    const txId = await translator(db, 'transactions', rows.map((r) => r.sample_tx_id), u, maps.transactions);
    out = rows.map((r) => ({ ...r, sample_tx_id: txId(r.sample_tx_id), updated_at: r.updated_at ?? nowIso() }));
  } else if (table === 'merchant_aliases') {
    out = rows.filter((r) => r.alias && r.merchant).map((r) => ({ ...r, alias: String(r.alias).toLowerCase(), created_at: r.created_at ?? nowIso() }));
  } else if (table === 'capture_sources') {
    const acc = await accTr(rows.map((r) => r.account_id));
    out = rows.map((r) => ({ ...r, account_id: acc(r.account_id), updated_at: r.updated_at ?? nowIso() }));
  } else if (table === 'captures') {
    const id = await translator(db, 'captures', rows.map((r) => r.id), u);
    // `maps.transactions`: un movimento che l'account aveva già con lo stesso id esterno non si riscrive, e il suo id nel
    // file vale per la riga già presente. Senza la mappa la notifica restava attaccata a un id che non esiste e in
    // Cattura non mostrava più la spesa (audit dell'11 dic 2026); lo stesso per il campione del ricarico della carta.
    const txId = await translator(db, 'transactions', rows.map((r) => r.transaction_id), u, maps.transactions);
    const dev = await translator(db, 'devices', rows.map((r) => r.device_id), u);
    const own = new Set((await db.prepare('SELECT id FROM devices WHERE user_id = ?').bind(u).all<{ id: string }>()).results.map((d) => d.id));
    out = rows.map((r) => {
      const d = dev(r.device_id);
      return { ...r, id: id(r.id), transaction_id: txId(r.transaction_id), device_id: d && own.has(d) ? d : null };
    });
  } else if (table === 'transaction_labels') {
    // Collega solo se movimento ed etichetta esistono e sono dell'account.
    const txId = await translator(db, 'transactions', rows.map((r) => r.transaction_id), u, maps.transactions);
    const lab = await translator(db, 'labels', rows.map((r) => r.label_id), u, maps.labels);
    const stmts = rows.map((r) => {
      const t = txId(r.transaction_id);
      const l = lab(r.label_id);
      return db.prepare(
        'INSERT OR IGNORE INTO transaction_labels (transaction_id, label_id) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM transactions WHERE id = ? AND user_id = ?) AND EXISTS (SELECT 1 FROM labels WHERE id = ? AND user_id = ?) RETURNING 1',
      ).bind(t, l, t, u, l, u);
    });
    let inserted = 0;
    inserted += await runBatchCount(db, stmts);
    return c.json({ inserted, skipped: rows.length - inserted });
  }

  // Le righe che puntano a categorie o conti mancanti perdono il riferimento invece di far fallire il blocco.
  if (table === 'transactions' || table === 'favorites' || table === 'capture_sources') out = await keepRefs(db, u, out);
  if (restore) return c.json(await upsertAll(c.env, db, table, cols, out, u, VERSIONED.has(table) ? seenOf(b.seen) : {}));
  const inserted = await insertAll(db, table, cols, out, u);
  // «Aggiungi» con una ricevuta che l'account ha già (stessa impronta, movimento diverso): la copia è un possibile
  // doppione, come alla cattura (caso 329).
  if (table === 'captures' && inserted) await markReceiptTwins(db, u);
  return c.json({ inserted, skipped: out.length - inserted });
}
