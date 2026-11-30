import { Hono } from 'hono';
import { roundMilli, toMilli } from '../shared/money';
import { cleanMerchantName } from '../shared/notification';
import { canonicalMerchant } from './merchants';
import { budgetPush } from './push';
import { replaceAutoTwin } from './recurring';
import { evaluateRules, type Rule, type RuleDefinition, type RuleInput } from '../shared/rules';
import { getEurRate } from './fx';
import { normalizePostedAt } from '../shared/time';
import { fxFeeEstimate, type CardFx } from './cards';
import { bad, body, getTimeZone, HttpError, newId, notFound, nowIso, parseJson, runBatch, uid, type AppEnv } from './lib';
import { seedId } from './seed';
import { categoryFromKeywords } from '../shared/keywords';
import { sourceKey } from '../shared/apps';
import { learnSource } from './cards';
import { aiCategory, aiMessage } from './ai';

export interface TxRow {
  id: string;
  type: 'expense' | 'income' | 'transfer';
  account_id: string | null;
  amount: number;
  currency: string;
  amount_eur: number;
  fx_rate: number | null;
  fx_date: string | null;
  occurred_at: string;
  merchant_raw: string | null;
  merchant: string | null;
  note: string | null;
  category_id: string | null;
  nature: string | null;
  card: string | null;
  source: string;
  status: 'confirmed' | 'review';
  review_reason: string | null;
  review_choices: string | null;
  transfer_group: string | null;
  split_group: string | null;
  duplicate_of: string | null;
  capture_id: string | null;
  rule_ids: string | null;
  place: string | null;
  external_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface NewTx {
  type: TxRow['type'];
  account_id: string | null;
  amount: number;
  currency: string;
  occurred_at: string;
  merchant_raw?: string | null;
  merchant?: string | null;
  note?: string | null;
  category_id?: string | null;
  nature?: string | null;
  card?: string | null;
  source: string;
  status?: TxRow['status'];
  review_reason?: string | null;
  review_choices?: string[] | null;
  duplicate_of?: string | null;
  capture_id?: string | null;
  rule_ids?: string[] | null;
  place?: string | null;
  external_id?: string | null;
  transfer_group?: string | null;
  labels?: string[];
  amount_eur?: number;
  fx_rate?: number | null;
  fx_date?: string | null;
}

export function toUtc(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? new Date().toISOString() : new Date(t).toISOString();
}

export async function loadRules(db: D1Database, userId: string): Promise<Rule[]> {
  const { results } = await db.prepare('SELECT id, name, enabled, priority, definition FROM rules WHERE user_id = ? ORDER BY priority').bind(userId).all<{
    id: string; name: string; enabled: number; priority: number; definition: string;
  }>();
  return results.map((r) => ({ id: r.id, name: r.name, enabled: !!r.enabled, priority: r.priority, definition: parseJson<RuleDefinition>(r.definition, { conditions: [], actions: {} }) }));
}

/** Converte in euro con il tasso del giorno; se il cambio manca restituisce null. */
export async function convertToEur(db: D1Database, amountMilli: number, currency: string, occurredAt: string) {
  const rate = await getEurRate(db, currency, occurredAt.slice(0, 10));
  if (!rate) return null;
  return { amount_eur: roundMilli(Math.round(amountMilli * rate.eurPerUnit), 'EUR'), fx_rate: rate.eurPerUnit, fx_date: rate.date };
}

/** Conto usato quando nessuna regola ne indica uno: il primo della lista. */
export async function defaultAccountId(db: D1Database, userId: string): Promise<string | null> {
  const row = await db.prepare('SELECT id FROM accounts WHERE user_id = ? AND archived = 0 ORDER BY position, created_at LIMIT 1').bind(userId).first<{ id: string }>();
  return row?.id ?? null;
}

/** Categoria più usata in passato per lo stesso merchant (solo movimenti confermati). */
/**
 * Categoria dall'ultima spesa confermata dello stesso negozio: se l'utente ha corretto la categoria,
 * dalla spesa successiva vale la correzione (è la più recente).
 */
export async function categoryFromHistory(db: D1Database, userId: string, merchant: string | null): Promise<string | null> {
  if (!merchant) return null;
  const row = await db
    .prepare(`SELECT t.category_id FROM transactions t JOIN categories c ON c.id = t.category_id AND c.archived = 0
              WHERE t.user_id = ? AND t.merchant = ? COLLATE NOCASE AND t.status = 'confirmed' AND t.deleted_at IS NULL AND t.split_group IS NULL
              ORDER BY t.updated_at DESC LIMIT 1`)
    .bind(userId, merchant)
    .first<{ category_id: string }>();
  return row?.category_id ?? null;
}

/** Categoria dalle parole chiave (in molte lingue), tra quelle attive dell'account. */
export async function categoryFromWords(db: D1Database, userId: string, kind: 'expense' | 'income', ...texts: Array<string | null | undefined>): Promise<string | null> {
  const base = categoryFromKeywords(kind, ...texts);
  if (!base) return null;
  const row = await db.prepare('SELECT id FROM categories WHERE id = ? AND user_id = ? AND archived = 0').bind(seedId(base, userId), userId).first<{ id: string }>();
  return row?.id ?? null;
}

export interface Classified {
  merchant: string | null;
  category_id: string | null;
  via: 'regola' | 'storico' | 'regola predefinita' | 'parole chiave' | null;
  nature: string | null;
  labels: string[];
  ask: string[] | null;
  account_id: string | null;
  ignore: boolean;
  review: boolean;
  matched: string[];
}

/**
 * Categoria e dintorni di un movimento, nell'ordine deciso:
 * 1. regole dell'utente; 2. ultima spesa confermata dello stesso negozio (le correzioni vincono);
 * 3. regole predefinite "morbide"; 4. parole chiave; l'AI, se serve, viene dopo (in background).
 */
export async function classify(db: D1Database, userId: string, input: RuleInput, kind: 'expense' | 'income', extraWords: Array<string | null | undefined> = []): Promise<Classified> {
  const all = await loadRules(db, userId);
  const hard = evaluateRules(all.filter((r) => !r.definition.soft), input);
  const soft = evaluateRules(all.filter((r) => r.definition.soft), { ...input, merchant: hard.merchant ?? input.merchant });
  const finalMerchant = hard.merchant ?? soft.merchant ?? input.merchant;
  const out: Classified = {
    merchant: finalMerchant ?? null, category_id: null, via: null, nature: hard.nature ?? null, labels: [...hard.labels], ask: hard.ask ?? null,
    account_id: hard.account_id ?? null, ignore: hard.ignore, review: hard.review, matched: [...hard.matched],
  };
  if (soft.merchant && !hard.merchant) out.matched.push(...soft.matched.filter((id) => !out.matched.includes(id)));
  if (hard.category_id) { out.category_id = hard.category_id; out.via = 'regola'; return out; }
  if (hard.ask) return out;
  const fromHistory = await categoryFromHistory(db, userId, finalMerchant ?? null);
  if (fromHistory) { out.category_id = fromHistory; out.via = 'storico'; return out; }
  if (soft.category_id && !soft.ignore) {
    out.category_id = soft.category_id;
    out.via = 'regola predefinita';
    out.nature = out.nature ?? soft.nature ?? null;
    out.labels.push(...soft.labels.filter((l) => !out.labels.includes(l)));
    out.account_id = out.account_id ?? soft.account_id ?? null;
    out.matched.push(...soft.matched.filter((id) => !out.matched.includes(id)));
    return out;
  }
  const words = await categoryFromWords(db, userId, kind, finalMerchant, input.merchant_raw, ...extraWords);
  if (words) { out.category_id = words; out.via = 'parole chiave'; }
  return out;
}

/** Una categoria o un conto indicato dal browser deve essere dell'account. */
export async function checkOwned(db: D1Database, table: 'categories' | 'accounts', id: string | null | undefined, userId: string) {
  if (!id) return;
  const row = await db.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND user_id = ?`).bind(id, userId).first();
  if (!row) bad(table === 'categories' ? 'Categoria non valida' : 'Conto non valido');
}

async function ensureLabels(db: D1Database, userId: string, names: string[]): Promise<string[]> {
  const ids: string[] = [];
  for (const raw of names) {
    const name = raw.trim();
    if (!name) continue;
    const found = await db.prepare('SELECT id FROM labels WHERE user_id = ? AND name = ? COLLATE NOCASE').bind(userId, name).first<{ id: string }>();
    if (found) ids.push(found.id);
    else {
      const id = newId('lab');
      await db.prepare('INSERT INTO labels (id, user_id, name) VALUES (?, ?, ?)').bind(id, userId, name).run();
      ids.push(id);
    }
  }
  return ids;
}

export async function insertTransaction(db: D1Database, userId: string, t: NewTx): Promise<string> {
  const id = newId('tx');
  const now = nowIso();
  let fx = t.amount_eur != null ? { amount_eur: t.amount_eur, fx_rate: t.fx_rate ?? null, fx_date: t.fx_date ?? null } : null;
  if (!fx) fx = await convertToEur(db, t.amount, t.currency, t.occurred_at);
  const status = t.status ?? (fx ? 'confirmed' : 'review');
  const reason = t.review_reason ?? (fx ? null : 'Cambio non disponibile');
  await db
    .prepare(`INSERT INTO transactions (id, user_id, type, account_id, amount, currency, amount_eur, fx_rate, fx_date, occurred_at, occurred_utc, merchant_raw, merchant,
              note, category_id, nature, card, source, status, review_reason, review_choices, transfer_group, duplicate_of, capture_id, rule_ids,
              place, external_id, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(
      id, userId, t.type, t.account_id, t.amount, t.currency, fx?.amount_eur ?? 0, fx?.fx_rate ?? null, fx?.fx_date ?? null, t.occurred_at, toUtc(t.occurred_at),
      t.merchant_raw ?? null, t.merchant ?? null, t.note ?? null, t.category_id ?? null, t.nature ?? null, t.card ?? null, t.source,
      status, reason, t.review_choices?.length ? JSON.stringify(t.review_choices) : null, t.transfer_group ?? null, t.duplicate_of ?? null,
      t.capture_id ?? null, t.rule_ids?.length ? JSON.stringify(t.rule_ids) : null, t.place ?? null, t.external_id ?? null, now, now,
    )
    .run();
  if (t.labels?.length) {
    const ids = await ensureLabels(db, userId, t.labels);
    await runBatch(db, ids.map((l) => db.prepare('INSERT OR IGNORE INTO transaction_labels (transaction_id, label_id) VALUES (?, ?)').bind(id, l)));
  }
  return id;
}

async function defaultNature(db: D1Database, categoryId: string | null | undefined): Promise<string | null> {
  if (!categoryId) return null;
  const c = await db.prepare('SELECT nature, parent_id FROM categories WHERE id = ?').bind(categoryId).first<{ nature: string | null; parent_id: string | null }>();
  if (!c) return null;
  if (c.nature) return c.nature;
  return c.parent_id ? defaultNature(db, c.parent_id) : null;
}

async function withLabels(db: D1Database, rows: TxRow[]) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  // D1 accetta al massimo 100 valori per richiesta: a gruppi di 90.
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += 90) chunks.push(ids.slice(i, i + 90));
  const results = (await Promise.all(chunks.map((part) => db
    .prepare(`SELECT tl.transaction_id, l.name FROM transaction_labels tl JOIN labels l ON l.id = tl.label_id WHERE tl.transaction_id IN (${part.map(() => '?').join(',')})`)
    .bind(...part)
    .all<{ transaction_id: string; name: string }>()))).flatMap((r) => r.results);
  const map = new Map<string, string[]>();
  for (const r of results) map.set(r.transaction_id, [...(map.get(r.transaction_id) ?? []), r.name]);
  return rows.map((r) => ({
    ...r,
    labels: map.get(r.id) ?? [],
    review_choices: parseJson<string[]>(r.review_choices, []),
    rule_ids: parseJson<string[]>(r.rule_ids, []),
  }));
}

export function ruleInputFromTx(t: TxRow, text: string | null = null, app: string | null = null): RuleInput {
  return {
    merchant: t.merchant, merchant_raw: t.merchant_raw, text, app: app ?? t.card, currency: t.currency,
    account_id: t.account_id, amount_eur: t.amount_eur / 1000, occurred_at: t.occurred_at, source: t.source,
  };
}

export const transactionsApi = new Hono<AppEnv>();

transactionsApi.get('/', async (c) => {
  const q = c.req.query();
  const where = ['t.user_id = ?', 't.deleted_at IS NULL'];
  const args: unknown[] = [uid(c)];
  // from/to sono date locali (YYYY-MM-DD), to escluso.
  if (q.from) { where.push('t.occurred_at >= ?'); args.push(q.from); }
  if (q.to) { where.push('t.occurred_at < ?'); args.push(q.to); }
  if (q.status) { where.push('t.status = ?'); args.push(q.status); }
  if (q.account) { where.push('t.account_id = ?'); args.push(q.account); }
  if (q.category) { where.push('(t.category_id = ? OR t.category_id IN (SELECT id FROM categories WHERE parent_id = ? AND user_id = ?))'); args.push(q.category, q.category, uid(c)); }
  if (q.merchant) { where.push('t.merchant = ?'); args.push(q.merchant); }
  if (q.currency && /^[A-Z]{3}$/.test(q.currency)) { where.push('t.currency = ?'); args.push(q.currency); }
  if (q.q) {
    const fields = ['merchant', 'merchant_raw', 'note', 'card', 'place'];
    // Ricerca letterale come nella copia sul telefono, anche per «10%» e nomi con trattino basso.
    where.push(`(${fields.map((f) => `instr(lower(t.${f}), lower(?)) > 0`).join(' OR ')})`);
    args.push(...fields.map(() => q.q));
  }
  if (q.type && ['expense', 'income', 'transfer'].includes(q.type)) { where.push('t.type = ?'); args.push(q.type); }
  if (q.card) { where.push(q.card === '-' ? 't.card IS NULL' : 't.card = ?'); if (q.card !== '-') args.push(q.card); }
  if (q.label) { where.push('t.id IN (SELECT transaction_id FROM transaction_labels WHERE label_id = ?)'); args.push(q.label); }
  // Importo in millesimi di euro, senza segno.
  if (q.min && Number.isFinite(Number(q.min))) { where.push('abs(t.amount_eur) >= ?'); args.push(Number(q.min)); }
  if (q.max && Number.isFinite(Number(q.max))) { where.push('abs(t.amount_eur) <= ?'); args.push(Number(q.max)); }
  if (q.trip) {
    // Viaggio: movimenti nelle sue date, più quelli aggiunti a mano, meno quelli tolti.
    where.push(`((t.occurred_at >= (SELECT start_date FROM trips WHERE id = ? AND user_id = t.user_id) AND t.occurred_at < (SELECT date(end_date, '+1 day') FROM trips WHERE id = ? AND user_id = t.user_id)
      AND t.id NOT IN (SELECT transaction_id FROM trip_items WHERE trip_id = ? AND mode = 'out'))
      OR t.id IN (SELECT transaction_id FROM trip_items WHERE trip_id = ? AND mode = 'in' AND user_id = t.user_id))`);
    args.push(q.trip, q.trip, q.trip, q.trip);
  }
  const limit = Math.min(Number(q.limit) || 100, 500);
  const offset = Number(q.offset) || 0;
  const sql = where.join(' AND ');
  // Con una data d'inizio si legge solo quel periodo (senza, l'ordine per data porterebbe a scorrere dal più recente in giù).
  const by = q.from ? ' INDEXED BY tx_user_occurred' : '';
  const [{ results }, sum] = await Promise.all([
    c.env.DB.prepare(`SELECT t.* FROM transactions t${by} WHERE ${sql} ORDER BY t.occurred_utc DESC, t.created_at DESC, t.id DESC LIMIT ? OFFSET ?`).bind(...args, limit, offset).all<TxRow>(),
    // Totali di tutto il filtro (non solo della pagina), solo alla prima pagina se richiesti.
    q.sum && !offset
      ? c.env.DB.prepare(`SELECT COUNT(*) AS count,
          COALESCE(-SUM(CASE WHEN t.type = 'expense' AND t.duplicate_of IS NULL THEN t.amount_eur END), 0) AS spent,
          COALESCE(SUM(CASE WHEN t.type = 'income' AND t.duplicate_of IS NULL THEN t.amount_eur END), 0) AS income
        FROM transactions t${by} WHERE ${sql}`).bind(...args).first<{ count: number; spent: number; income: number }>()
      : Promise.resolve(null),
  ]);
  const days = q.day_net === '1' ? [...new Set(results.map((t) => t.occurred_at.slice(0, 10)))].sort() : [];
  // Solo l'intervallo delle intestazioni visibili. Il netto comprende anche le righe del giorno nella pagina successiva.
  const [items, net] = await Promise.all([
    withLabels(c.env.DB, results),
    days.length ? c.env.DB.prepare(`SELECT substr(t.occurred_at, 1, 10) AS day,
      SUM(CASE WHEN t.type <> 'transfer' AND t.duplicate_of IS NULL THEN t.amount_eur ELSE 0 END) AS total
      FROM transactions t INDEXED BY tx_user_occurred WHERE ${sql} AND t.occurred_at >= ? AND t.occurred_at < date(?, '+1 day')
      GROUP BY substr(t.occurred_at, 1, 10)`).bind(...args, days[0], days[days.length - 1]).all<{ day: string; total: number }>() : null,
  ]);
  const dayNet = Object.fromEntries((net?.results ?? []).filter((r) => days.includes(r.day)).map((r) => [r.day, r.total]));
  return c.json({ items, limit, offset, ...(sum ? { summary: sum } : {}), ...(q.day_net === '1' ? { day_net: dayNet } : {}) });
});

transactionsApi.get('/:id', async (c) => {
  const row = await c.env.DB.prepare('SELECT * FROM transactions WHERE id = ? AND user_id = ? AND deleted_at IS NULL').bind(c.req.param('id'), uid(c)).first<TxRow>();
  if (!row) notFound();
  const [tx] = await withLabels(c.env.DB, [row]);
  const capture = row.capture_id
    ? await c.env.DB.prepare('SELECT id, app, title, text, received_at, posted_at, detail, device_id FROM captures WHERE id = ? AND user_id = ?').bind(row.capture_id, uid(c)).first()
    : null;
  const ruleNames = tx.rule_ids.length
    ? (await c.env.DB.prepare(`SELECT id, name FROM rules WHERE user_id = ? AND id IN (${tx.rule_ids.map(() => '?').join(',')})`).bind(uid(c), ...tx.rule_ids).all()).results
    : [];
  const fx = row.card ? await c.env.DB.prepare('SELECT card, currency, markup_bp, sample_tx_id, sample_charged, updated_at FROM card_settings WHERE user_id = ? AND card = ?').bind(uid(c), row.card).first<CardFx>() : null;
  // Parti di una spesa divisa: le altre righe dello stesso gruppo.
  const split = row.split_group
    ? (await c.env.DB.prepare('SELECT id, amount, currency, amount_eur, category_id FROM transactions WHERE user_id = ? AND split_group = ? AND deleted_at IS NULL ORDER BY created_at, id').bind(uid(c), row.split_group).all()).results
    : null;
  return c.json({ ...tx, capture, rules: ruleNames, card_fx: fx, fx_fee: fxFeeEstimate(fx, row.currency, row.amount_eur), split });
});

interface TxInput {
  type?: TxRow['type'];
  account_id?: string | null;
  amount?: number;
  currency?: string;
  occurred_at?: string;
  merchant?: string | null;
  note?: string | null;
  category_id?: string | null;
  nature?: string | null;
  labels?: string[];
  place?: string | null;
  /** Carta o banca (solo modifica). */
  card?: string | null;
  /** Id scelto dall'app per le spese messe in coda senza rete: lo stesso invio due volte crea un solo movimento. */
  client_id?: string;
}

transactionsApi.post('/', async (c) => {
  const b = await body<TxInput>(c);
  if (!b.amount || !(b.amount > 0)) bad('Importo mancante');
  const type = b.type ?? 'expense';
  if (type === 'transfer') bad('I trasferimenti non si creano da qui');
  const currency = (b.currency ?? 'EUR').toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) bad('Valuta non valida');
  const userId = uid(c);
  const externalId = b.client_id && /^[A-Za-z0-9-]{8,64}$/.test(b.client_id) ? `app:${b.client_id}` : null;
  if (externalId) {
    const seen = await c.env.DB.prepare('SELECT id FROM transactions WHERE user_id = ? AND external_id = ?').bind(userId, externalId).first<{ id: string }>();
    if (seen) return c.json({ id: seen.id, repeated: true });
  }
  await checkOwned(c.env.DB, 'categories', b.category_id, userId);
  await checkOwned(c.env.DB, 'accounts', b.account_id, userId);
  const occurred = normalizePostedAt(b.occurred_at, await getTimeZone(c.env.DB, userId));
  const milli = roundMilli(toMilli(b.amount), currency) * (type === 'income' ? 1 : -1);
  const merchantRaw = b.merchant?.trim() || null;
  const merchant = await canonicalMerchant(c.env.DB, userId, cleanMerchantName(merchantRaw));
  let category = b.category_id ?? null;
  let nature = b.nature ?? null;
  let labels = b.labels ?? [];
  const ruleIds: string[] = [];
  if (!category && merchant) {
    const conv = await convertToEur(c.env.DB, milli, currency, occurred);
    const r = await classify(c.env.DB, userId, { merchant, merchant_raw: merchantRaw, text: null, app: null, currency, account_id: b.account_id ?? null, amount_eur: (conv?.amount_eur ?? 0) / 1000, occurred_at: occurred, source: 'manual' }, type === 'income' ? 'income' : 'expense');
    category = r.category_id;
    nature = nature ?? (r.nature as typeof nature) ?? null;
    labels = [...labels, ...r.labels];
    ruleIds.push(...r.matched);
  }
  nature = nature ?? (await defaultNature(c.env.DB, category));
  let id: string;
  try {
    id = await insertTransaction(c.env.DB, userId, {
      type, account_id: b.account_id ?? (await defaultAccountId(c.env.DB, userId)), amount: milli, currency, occurred_at: occurred, merchant_raw: merchantRaw,
      merchant: merchant ?? merchantRaw, note: b.note ?? null, category_id: category, nature, source: 'manual', labels, rule_ids: ruleIds, place: b.place ?? null,
      external_id: externalId,
    });
  } catch (e) {
    // Due invii simultanei della stessa spesa in coda (caso 97): il secondo trova il codice già usato e riceve lo stesso movimento.
    const seen = externalId && /UNIQUE/i.test(String(e))
      ? await c.env.DB.prepare('SELECT id FROM transactions WHERE user_id = ? AND external_id = ?').bind(userId, externalId).first<{ id: string }>()
      : null;
    if (seen) return c.json({ id: seen.id, repeated: true });
    throw e;
  }
  if (type === 'expense') {
    await replaceAutoTwin(c.env.DB, userId, id);
    c.executionCtx.waitUntil(budgetPush(c.env, userId).catch(() => {}));
  }
  return c.json({ id }, 201);
});

transactionsApi.put('/:id', async (c) => {
  const id = c.req.param('id');
  const userId = uid(c);
  const row = await c.env.DB.prepare('SELECT * FROM transactions WHERE id = ? AND user_id = ? AND deleted_at IS NULL').bind(id, userId).first<TxRow>();
  if (!row) notFound();
  const b = await body<TxInput>(c);
  await checkOwned(c.env.DB, 'categories', b.category_id, userId);
  await checkOwned(c.env.DB, 'accounts', b.account_id, userId);
  const type = b.type ?? row.type;
  const currency = (b.currency ?? row.currency).toUpperCase();
  const occurred = b.occurred_at ? normalizePostedAt(b.occurred_at, await getTimeZone(c.env.DB, userId)) : row.occurred_at;
  if (!/^[A-Z]{3}$/.test(currency)) bad('Valuta non valida');
  let amount = row.amount;
  if (b.amount != null) amount = roundMilli(toMilli(Math.abs(b.amount)), currency) * (type === 'income' ? 1 : -1);
  else if (b.type && b.type !== row.type) amount = Math.abs(row.amount) * (type === 'income' ? 1 : -1);
  let fx = { amount_eur: row.amount_eur, fx_rate: row.fx_rate, fx_date: row.fx_date };
  if (amount !== row.amount || currency !== row.currency || occurred.slice(0, 10) !== row.occurred_at.slice(0, 10)) {
    const conv = await convertToEur(c.env.DB, amount, currency, occurred);
    if (conv) fx = conv;
  }
  const merchant = b.merchant !== undefined ? b.merchant : row.merchant;
  const category = b.category_id !== undefined ? b.category_id : row.category_id;
  const nature = b.nature !== undefined ? b.nature : category !== row.category_id ? await defaultNature(c.env.DB, category) : row.nature;
  await c.env.DB
    .prepare(`UPDATE transactions SET type = ?, account_id = ?, amount = ?, currency = ?, amount_eur = ?, fx_rate = ?, fx_date = ?, occurred_at = ?,
              occurred_utc = ?, merchant = ?, note = ?, category_id = ?, nature = ?, place = ?, updated_at = ? WHERE id = ? AND user_id = ?`)
    .bind(type, b.account_id !== undefined ? b.account_id : row.account_id, amount, currency, fx.amount_eur, fx.fx_rate, fx.fx_date, occurred, toUtc(occurred),
      merchant, b.note !== undefined ? b.note : row.note, category, nature, b.place !== undefined ? b.place : row.place, nowIso(), id, userId)
    .run();
  if (b.labels) {
    await c.env.DB.prepare('DELETE FROM transaction_labels WHERE transaction_id = ?').bind(id).run();
    const ids = await ensureLabels(c.env.DB, userId, b.labels);
    await runBatch(c.env.DB, ids.map((l) => c.env.DB.prepare('INSERT OR IGNORE INTO transaction_labels (transaction_id, label_id) VALUES (?, ?)').bind(id, l)));
  }
  // Carta o conto di un movimento catturato: Ledgy li ricorda per le notifiche successive della stessa fonte
  // e li mette anche ai movimenti già arrivati da lì.
  let source: { card: string | null; applied: number } | null = null;
  if (row.capture_id && (b.card !== undefined || (b.account_id !== undefined && b.account_id !== row.account_id))) {
    const cap = await c.env.DB.prepare('SELECT app, title FROM captures WHERE id = ? AND user_id = ?').bind(row.capture_id, userId).first<{ app: string | null; title: string | null }>();
    const key = cap ? sourceKey(cap.app, cap.title) : null;
    if (key) source = await learnSource(c.env.DB, userId, key, b.card, b.account_id !== undefined && b.account_id !== row.account_id ? b.account_id : undefined, row.card);
  } else if (b.card !== undefined) {
    await c.env.DB.prepare('UPDATE transactions SET card = ? WHERE id = ? AND user_id = ?').bind(b.card?.trim().slice(0, 60) || null, id, userId).run();
  }
  // Categoria cambiata: quante altre spese dello stesso negozio hanno una categoria diversa (l'app propone di cambiarle).
  let others = 0;
  if (category && category !== row.category_id && merchant) {
    const r = await c.env.DB
      .prepare('SELECT COUNT(*) AS n FROM transactions WHERE user_id = ? AND merchant = ? COLLATE NOCASE AND id <> ? AND deleted_at IS NULL AND (category_id IS NULL OR category_id <> ?)')
      .bind(userId, merchant, id, category).first<{ n: number }>();
    others = r?.n ?? 0;
  }
  return c.json({ ok: true, others, merchant, source });
});

/** Categoria chiesta all'AI (Gemini, poi NanoGPT), con una ricerca sul web del negozio. La applica e la conferma. */
transactionsApi.post('/:id/ai', async (c) => {
  const userId = uid(c);
  const row = await c.env.DB.prepare('SELECT * FROM transactions WHERE id = ? AND user_id = ?').bind(c.req.param('id'), userId).first<TxRow>();
  if (!row) notFound();
  const cap = row.capture_id ? await c.env.DB.prepare('SELECT title, text FROM captures WHERE id = ?').bind(row.capture_id).first<{ title: string | null; text: string }>() : null;
  let r;
  try {
    r = await aiCategory(c.env, userId, { merchant: row.merchant ?? row.merchant_raw, text: cap ? `${cap.title ?? ''} ${cap.text}` : row.note, amount_eur: row.amount_eur, currency: row.currency, kind: row.amount_eur > 0 ? 'income' : 'expense' });
  } catch (e) {
    throw new HttpError(400, aiMessage(e));
  }
  if (!r) bad("L'AI non ha trovato una categoria adatta");
  return c.json(r);
});

/** Mette la stessa categoria a tutte le spese di un negozio (dopo una correzione). */
transactionsApi.post('/recategorize', async (c) => {
  const b = await body<{ merchant?: string; category_id?: string }>(c);
  if (!b.merchant?.trim() || !b.category_id) bad('Negozio e categoria sono obbligatori');
  const userId = uid(c);
  await checkOwned(c.env.DB, 'categories', b.category_id, userId);
  const nature = await defaultNature(c.env.DB, b.category_id);
  const r = await c.env.DB
    .prepare(`UPDATE transactions SET category_id = ?, nature = COALESCE(?, nature), updated_at = ?,
                status = CASE WHEN status = 'review' AND duplicate_of IS NULL THEN 'confirmed' ELSE status END,
                review_reason = CASE WHEN status = 'review' AND duplicate_of IS NULL THEN NULL ELSE review_reason END,
                review_choices = CASE WHEN status = 'review' AND duplicate_of IS NULL THEN NULL ELSE review_choices END
              WHERE user_id = ? AND merchant = ? COLLATE NOCASE AND deleted_at IS NULL AND (category_id IS NULL OR category_id <> ?) RETURNING 1`)
    .bind(b.category_id, nature, nowIso(), userId, b.merchant.trim(), b.category_id)
    .all();
  return c.json({ changed: r.results.length });
});

transactionsApi.delete('/:id', async (c) => {
  await c.env.DB.prepare('UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE id = ? AND user_id = ?').bind(nowIso(), nowIso(), c.req.param('id'), uid(c)).run();
  return c.json({ ok: true });
});

/**
 * Divide una spesa in più categorie (es. supermercato: 30 cibo, 12 casa). Il movimento resta come prima parte;
 * le altre sono movimenti nuovi con la stessa data, conto, carta, negozio ed etichette, legati da `split_group`.
 * La somma delle parti deve essere l'importo originale; il valore in euro si divide in proporzione.
 */
transactionsApi.post('/:id/split', async (c) => {
  const db = c.env.DB;
  const id = c.req.param('id');
  const userId = uid(c);
  const b = await body<{ parts?: Array<{ amount?: number | string; category_id?: string | null }> }>(c);
  const row = await db.prepare('SELECT * FROM transactions WHERE id = ? AND user_id = ? AND deleted_at IS NULL').bind(id, userId).first<TxRow>();
  if (!row) notFound();
  if (row.type === 'transfer') bad('Gli spostamenti tra conti non si dividono');
  const parts = b.parts ?? [];
  if (parts.length < 2 || parts.length > 10) bad('Servono da 2 a 10 parti');
  const sign = row.amount < 0 ? -1 : 1;
  const amounts = parts.map((p) => roundMilli(toMilli(typeof p.amount === 'string' ? Number(p.amount.replace(',', '.')) : p.amount ?? 0), row.currency));
  if (amounts.some((a) => !Number.isFinite(a) || a <= 0)) bad('Ogni parte deve avere un importo');
  if (amounts.reduce((a, x) => a + x, 0) !== Math.abs(row.amount)) bad('La somma delle parti deve essere uguale alla spesa');
  for (const p of parts) await checkOwned(db, 'categories', p.category_id ?? null, userId);
  const natures = await Promise.all(parts.map((p) => defaultNature(db, p.category_id ?? null)));
  // Euro in proporzione; l'ultima parte prende il resto, così la somma resta esatta.
  let restEur = row.amount_eur;
  const eurs = amounts.map((a, i) => {
    if (i === amounts.length - 1) return restEur;
    const e = Math.round((row.amount_eur * a) / Math.abs(row.amount));
    restEur -= e;
    return e;
  });
  const group = row.split_group ?? row.id;
  const now = nowIso();
  const stmts: D1PreparedStatement[] = [
    db.prepare(`UPDATE transactions SET amount = ?, amount_eur = ?, category_id = ?, nature = ?, split_group = ?,
                status = CASE WHEN ? IS NOT NULL AND duplicate_of IS NULL THEN 'confirmed' ELSE status END,
                review_reason = CASE WHEN ? IS NOT NULL AND duplicate_of IS NULL THEN NULL ELSE review_reason END, updated_at = ?
                WHERE id = ? AND user_id = ?`)
      .bind(amounts[0] * sign, eurs[0], parts[0].category_id ?? null, natures[0], group, parts[0].category_id ?? null, parts[0].category_id ?? null, now, id, userId),
  ];
  const ids: string[] = [id];
  for (let i = 1; i < parts.length; i++) {
    const nid = newId('tx');
    ids.push(nid);
    stmts.push(
      db.prepare(`INSERT INTO transactions (id, user_id, type, account_id, amount, currency, amount_eur, fx_rate, fx_date, occurred_at, occurred_utc, merchant_raw, merchant,
                  note, category_id, nature, card, source, status, place, lat, lng, split_group, created_at, updated_at)
                  SELECT ?, user_id, type, account_id, ?, currency, ?, fx_rate, fx_date, occurred_at, occurred_utc, merchant_raw, merchant,
                  note, ?, ?, card, source, CASE WHEN ? IS NULL THEN 'review' ELSE 'confirmed' END, place, lat, lng, ?, ?, ?
                  FROM transactions WHERE id = ? AND user_id = ?`)
        .bind(nid, amounts[i] * sign, eurs[i], parts[i].category_id ?? null, natures[i], parts[i].category_id ?? null, group, now, now, id, userId),
      db.prepare('INSERT OR IGNORE INTO transaction_labels (transaction_id, label_id) SELECT ?, label_id FROM transaction_labels WHERE transaction_id = ?').bind(nid, id),
      db.prepare('INSERT OR IGNORE INTO trip_items (user_id, trip_id, transaction_id, mode) SELECT user_id, trip_id, ?, mode FROM trip_items WHERE transaction_id = ? AND user_id = ?').bind(nid, id, userId),
    );
  }
  await db.batch(stmts);
  return c.json({ ids, split_group: group });
});

/** Riunisce una spesa divisa: torna un movimento solo, con la categoria della prima parte. */
transactionsApi.post('/:id/unsplit', async (c) => {
  const db = c.env.DB;
  const userId = uid(c);
  const row = await db.prepare('SELECT split_group FROM transactions WHERE id = ? AND user_id = ? AND deleted_at IS NULL').bind(c.req.param('id'), userId).first<{ split_group: string | null }>();
  if (!row?.split_group) bad('Questa spesa non è divisa');
  const parts = (await db.prepare('SELECT id, amount, amount_eur FROM transactions WHERE user_id = ? AND split_group = ? AND deleted_at IS NULL ORDER BY created_at, id')
    .bind(userId, row.split_group).all<{ id: string; amount: number; amount_eur: number }>()).results;
  const keep = parts.find((p) => p.id === row.split_group) ?? parts[0];
  const now = nowIso();
  const stmts = [
    db.prepare('UPDATE transactions SET amount = ?, amount_eur = ?, split_group = NULL, updated_at = ? WHERE id = ? AND user_id = ?')
      .bind(parts.reduce((a, p) => a + p.amount, 0), parts.reduce((a, p) => a + p.amount_eur, 0), now, keep.id, userId),
    ...parts.filter((p) => p.id !== keep.id).map((p) => db.prepare('UPDATE transactions SET deleted_at = ?, split_group = NULL, updated_at = ? WHERE id = ? AND user_id = ?').bind(now, now, p.id, userId)),
  ];
  await db.batch(stmts);
  return c.json({ id: keep.id });
});

/** Conferma un movimento da rivedere, con la categoria scelta. */
transactionsApi.post('/:id/confirm', async (c) => {
  const id = c.req.param('id');
  const b = await body<{ category_id?: string | null }>(c).catch(() => ({} as { category_id?: string | null }));
  const row = await c.env.DB.prepare('SELECT * FROM transactions WHERE id = ? AND user_id = ?').bind(id, uid(c)).first<TxRow>();
  if (!row) notFound();
  await checkOwned(c.env.DB, 'categories', b.category_id, uid(c));
  const category = b.category_id ?? row.category_id;
  const nature = row.nature ?? (await defaultNature(c.env.DB, category));
  await c.env.DB
    .prepare("UPDATE transactions SET status = 'confirmed', category_id = ?, nature = ?, review_reason = NULL, review_choices = NULL, duplicate_of = NULL, updated_at = ? WHERE id = ? AND user_id = ?")
    .bind(category, nature, nowIso(), id, uid(c))
    .run();
  return c.json({ ok: true });
});

/** Doppione: elimina questo movimento e tiene l'originale. */
transactionsApi.post('/:id/merge', async (c) => {
  const id = c.req.param('id');
  const row = await c.env.DB.prepare('SELECT duplicate_of FROM transactions WHERE id = ? AND user_id = ?').bind(id, uid(c)).first<{ duplicate_of: string | null }>();
  if (!row?.duplicate_of) bad('Questo movimento non è segnato come doppione');
  await c.env.DB.prepare('UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE id = ? AND user_id = ?').bind(nowIso(), nowIso(), id, uid(c)).run();
  return c.json({ ok: true, kept: row.duplicate_of });
});

/** Non è un doppione: resta come spesa a sé, da rivedere solo se manca la categoria. */
transactionsApi.post('/:id/not-duplicate', async (c) => {
  const id = c.req.param('id');
  const row = await c.env.DB.prepare('SELECT category_id, review_choices FROM transactions WHERE id = ? AND user_id = ?').bind(id, uid(c)).first<{ category_id: string | null; review_choices: string | null }>();
  if (!row) notFound();
  const ready = !!row.category_id && !row.review_choices;
  await c.env.DB
    .prepare('UPDATE transactions SET duplicate_of = NULL, status = ?, review_reason = ?, updated_at = ? WHERE id = ? AND user_id = ?')
    .bind(ready ? 'confirmed' : 'review', ready ? null : row.review_choices ? 'Scegli la categoria' : 'Categoria da scegliere', nowIso(), id, uid(c))
    .run();
  return c.json({ ok: true, status: ready ? 'confirmed' : 'review' });
});

/** Conferma in blocco i movimenti da rivedere che hanno già una categoria. */
transactionsApi.post('/confirm-ready', async (c) => {
  const r = await c.env.DB
    .prepare("UPDATE transactions SET status = 'confirmed', review_reason = NULL, updated_at = ? WHERE user_id = ? AND status = 'review' AND category_id IS NOT NULL AND duplicate_of IS NULL AND review_choices IS NULL AND deleted_at IS NULL RETURNING 1")
    .bind(nowIso(), uid(c))
    .all();
  return c.json({ confirmed: r.results.length });
});
