import { Hono } from 'hono';
import { foldSearch, foldSql } from '../shared/text';
import { isCurrencyCode, MAX_AMOUNT, MAX_OFFSET, roundMilli, toMilli } from '../shared/money';
import { AMBIGUOUS, ARCHIVED_TARGET, ASK_CATEGORY, DUPLICATE, FX_MISSING, fxMissing, hasChoices, LOW_CONFIDENCE, NO_CATEGORY, ORPHAN, PICK_SOURCE, reasonList, RULE_REVIEW, SOLVED_BY_CATEGORY, WALLET_CHANGED } from '../shared/review';
import { cleanMerchantName } from '../shared/notification';
import { canonicalMerchant } from './merchants';
import { budgetPush } from './push';
import { replaceAutoTwin } from './recurring';
import { evaluateRules, NATURES, usableDefinition, type Nature, type Rule, type RuleInput } from '../shared/rules';
import { getEurRate } from './fx';
import { civilToday, DEFAULT_TIMEZONE, isDay, isInstant, normalizePostedAt } from '../shared/time';
import { cleanCard, fxFeeEstimate, learnSource, type CardFx } from './cards';
import { bad, body, fxMissingSql, getTimeZone, groupsOf, HttpError, intBetween, isoInDays, noChoicesSql, placeholders, newId, notFound, nowIso, optText, parseJson, text, uid, type AppEnv } from './lib';
import { seedCategory } from './seed';
import { categoryFromKeywords } from '../shared/keywords';
import { cardEnding, sourceKey, titleKey } from '../shared/apps';
import { aiCategory, aiMessage, kindOf } from './ai';
import { COUNTRY_FROM, COUNTRY_TO, isCountryCode, isPlaceCode } from '../shared/countries';
import { countryFilter, inTrip, loadFixed } from './places';

// I motivi di revisione stanno in shared/review.ts (li usa anche l'app): da qui li prendono gli altri file del Worker.
export { AMBIGUOUS, ARCHIVED_TARGET, ASK_CATEGORY, DUPLICATE, FX_MISSING, fxMissing, LOW_CONFIDENCE, NO_CATEGORY, ORPHAN, PICK_SOURCE, reasonList, RULE_REVIEW, SOLVED_BY_CATEGORY };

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
  /** Paese scelto a mano (migrazione 0025); null = dove eri quel giorno, deciso da Ledgy. */
  country?: string | null;
  /** 1 = l'ora porta il fuso del telefono (comando iPhone). */
  phone_tz?: number | null;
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
  country?: string | null;
  phone_tz?: number | null;
}

/**
 * In SQL: i motivi di prima senza «Possibile doppione» (e senza un ORPHAN già presente), più ORPHAN. Gli altri motivi
 * (separatore ambiguo, conto archiviato, conto da scegliere…) restano: prima la frase li sostituiva tutti e «Conferma
 * tutte» confermava un importo letto male (audit dell'8 dic sera, A10).
 */
export const orphanReason = (col = 'review_reason') => {
  const strip = (x: string, what: string) => `replace(${x}, ' · ${what} · ', ' · ')`;
  const rest = `trim(${strip(strip(`' · ' || COALESCE(${col}, '') || ' · '`, DUPLICATE), ORPHAN)}, ' ·')`;
  return `CASE WHEN ${rest} = '' THEN '${ORPHAN}' ELSE ${rest} || ' · ${ORPHAN}' END`;
};
/** Parti di un importo in centesimi interi che sommano esattamente al totale (resti più grandi), mai di segno opposto. */
export function shareCents(totalMilli: number, weights: number[]): number[] {
  const sign = totalMilli < 0 ? -1 : 1;
  const abs = Math.abs(totalMilli);
  const cents = Math.floor(abs / 10);
  // I millesimi che avanzano restano attaccati alla parte più grande: un controvalore in euro può averli (Wallet lo dà
  // con tre decimali) e arrotondandoli la divisione cambiava il totale — dividere e riunire 6,515 € dava 6,52 €, su molti
  // movimenti una differenza vera nel saldo (audit del 13 dic, blocco 14). Con un importo tondo nulla cambia.
  const extra = abs - cents * 10;
  const sum = weights.reduce((a, w) => a + w, 0) || 1;
  const ideal = weights.map((w) => (cents * w) / sum);
  const base = ideal.map((x) => Math.floor(x));
  let rest = cents - base.reduce((a, x) => a + x, 0);
  const order = ideal.map((x, i) => [x - Math.floor(x), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) { if (rest <= 0) break; base[i]++; rest--; }
  const out = base.map((x) => x * 10);
  if (extra) {
    const big = out.reduce((best, x, i) => (x > out[best] ? i : best), 0);
    out[big] += extra;
  }
  return out.map((x) => (x ? x * sign : 0));
}

export function toUtc(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? new Date().toISOString() : new Date(t).toISOString();
}

export async function loadRules(db: D1Database, userId: string): Promise<Rule[]> {
  const { results } = await db.prepare('SELECT id, name, enabled, priority, definition FROM rules WHERE user_id = ? ORDER BY priority').bind(userId).all<{
    id: string; name: string; enabled: number; priority: number; definition: string;
  }>();
  // Una definizione illeggibile non si applica (regola spenta), invece di far fallire ogni spesa nuova.
  return results.map((r) => {
    const def = usableDefinition(parseJson<unknown>(r.definition, null));
    return { id: r.id, name: r.name, enabled: !!r.enabled && !!def, priority: r.priority, definition: def ?? { conditions: [], actions: {} } };
  });
}

/** Converte in euro con il tasso del giorno; se il cambio manca restituisce null. */
export async function convertToEur(db: D1Database, amountMilli: number, currency: string, occurredAt: string) {
  const rate = await getEurRate(db, currency, occurredAt.slice(0, 10));
  if (!rate) return null;
  return { amount_eur: roundMilli(amountMilli * rate.eurPerUnit, 'EUR'), fx_rate: rate.eurPerUnit, fx_date: rate.date };
}

/** Il conto, se esiste ancora ed è attivo; altrimenti null. Un conto archiviato non riceve movimenti nuovi (casi 119, 236). */
export async function activeAccount(db: D1Database, userId: string, id: string | null | undefined): Promise<string | null> {
  if (!id) return null;
  return (await activeAccountSql(db, userId, id).first<{ id: string }>())?.id ?? null;
}
export const activeAccountSql = (db: D1Database, userId: string, id: string) =>
  db.prepare('SELECT id FROM accounts WHERE id = ? AND user_id = ? AND archived = 0').bind(id, userId);

/** Categoria utilizzabile per un movimento di quel tipo: esiste, è del tipo giusto ed è accesa (lei e il suo gruppo). */
export async function usableCategory(db: D1Database, userId: string, id: string, kind: 'expense' | 'income'): Promise<boolean> {
  const c = await db.prepare(`SELECT c.kind, c.archived, COALESCE(p.archived, 0) AS parent_off FROM categories c LEFT JOIN categories p ON p.id = c.parent_id AND p.user_id = c.user_id
      WHERE c.id = ? AND c.user_id = ?`).bind(id, userId).first<{ kind: string; archived: number; parent_off: number }>();
  return !!c && c.kind === kind && !c.archived && !c.parent_off;
}

/** Conto usato quando nessuna regola ne indica uno: il primo della lista. */
export async function defaultAccountId(db: D1Database, userId: string): Promise<string | null> {
  return (await defaultAccountSql(db, userId).first<{ id: string }>())?.id ?? null;
}
export const defaultAccountSql = (db: D1Database, userId: string) =>
  db.prepare('SELECT id FROM accounts WHERE user_id = ? AND archived = 0 ORDER BY position, created_at LIMIT 1').bind(userId);

/**
 * Categoria dall'ultima spesa confermata dello stesso negozio: se l'utente ha corretto la categoria,
 * dalla spesa successiva vale la correzione (è la più recente).
 */
export async function categoryFromHistory(db: D1Database, userId: string, merchant: string | null, kind: 'expense' | 'income' = 'expense'): Promise<string | null> {
  if (!merchant) return null;
  // Solo movimenti dello stesso tipo (caso 116: un rimborso non eredita la categoria di un acquisto).
  // E solo categorie di quel tipo: un'entrata finita in una categoria di spesa (quando l'AI leggeva come spesa le entrate
  // senza cambio) la passava a tutte le entrate successive dello stesso negozio.
  const row = await db
    .prepare(`SELECT t.category_id FROM transactions t JOIN categories c ON c.id = t.category_id AND c.user_id = t.user_id AND c.archived = 0 AND c.kind = t.type
              WHERE t.user_id = ? AND t.merchant = ? COLLATE NOCASE AND t.status = 'confirmed' AND t.deleted_at IS NULL AND t.split_group IS NULL AND t.type = ?
              ORDER BY t.updated_at DESC LIMIT 1`)
    .bind(userId, merchant, kind)
    .first<{ category_id: string }>();
  return row?.category_id ?? null;
}

/** Categoria dalle parole chiave (in molte lingue), tra quelle attive dell'account. */
export async function categoryFromWords(db: D1Database, userId: string, kind: 'expense' | 'income', ...texts: Array<string | null | undefined>): Promise<string | null> {
  const base = categoryFromKeywords(kind, ...texts);
  if (!base) return null;
  const row = await seedCategory(db, userId, base);
  return row && !row.archived ? row.id : null;
}

export interface Classified {
  merchant: string | null;
  /** Nome dato da una regola dell'utente (non dai nomi puliti delle catene predefiniti). */
  user_merchant?: string | null;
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
export async function classify(db: D1Database, userId: string, input: RuleInput, kind: 'expense' | 'income', extraWords: Array<string | null | undefined> = [], rules?: Rule[]): Promise<Classified> {
  // `rules`: già lette da chi chiama, insieme ad altre letture (un giro verso D1 in meno, «Salva spesa»).
  const all = rules ?? await loadRules(db, userId);
  const hard = evaluateRules(all.filter((r) => !r.definition.soft), input);
  const soft = evaluateRules(all.filter((r) => r.definition.soft), { ...input, merchant: hard.merchant ?? input.merchant });
  // Il nome scritto da una regola passa dai nomi uniti come quello della notifica: «Edera Gestioni Est» → regola →
  // «Edera Gestioni» → unito a «Palestra Cedro». Senza questo il pagamento restava col nome di mezzo, l'abbonamento
  // (spostato dall'unione) non lo riconosceva e la rata si registrava una seconda volta (G90-12b, 19 dic 2026).
  const renamed = hard.merchant ?? soft.merchant ?? null;
  const finalMerchant = renamed ? await canonicalMerchant(db, userId, renamed) : input.merchant;
  const out: Classified = {
    merchant: finalMerchant ?? null, user_merchant: hard.merchant ? finalMerchant ?? null : null, category_id: null, via: null, nature: hard.nature ?? null, labels: [...hard.labels], ask: hard.ask ?? null,
    account_id: hard.account_id ?? null, ignore: hard.ignore, review: hard.review, matched: [...hard.matched],
  };
  if (soft.merchant && !hard.merchant) out.matched.push(...soft.matched.filter((id) => !out.matched.includes(id)));
  // La categoria di una regola vale solo se è del tipo giusto (una spesa non va in una categoria di entrata, caso 276) e
  // accesa (una categoria spenta non si vede e non si sceglie, caso 277); se no si cerca come senza regola.
  if (hard.category_id && await usableCategory(db, userId, hard.category_id, kind)) { out.category_id = hard.category_id; out.via = 'regola'; return out; }
  // Le scelte di «Chiedimi» con gli stessi controlli (audit dell'8 dic sera, B1): una scelta di un altro tipo o spenta
  // non si propone (toccarla dava 400). Una sola rimasta è la categoria; nessuna: si cerca come senza regola.
  if (hard.ask) {
    const ok = (await Promise.all(hard.ask.map(async (id) => (await usableCategory(db, userId, id, kind)) ? id : null))).filter((x): x is string => !!x);
    if (ok.length > 1) { out.ask = ok; return out; }
    out.ask = null;
    if (ok.length === 1) { out.category_id = ok[0]; out.via = 'regola'; return out; }
  }
  // Storico, regola predefinita e parole chiave si leggono insieme (un giro verso D1 invece di tre, ognuno una riga o
  // poche) e si scelgono nello stesso ordine di prima: vince lo storico, poi la regola predefinita, poi le parole.
  const [fromHistory, softOk, words] = await Promise.all([
    categoryFromHistory(db, userId, finalMerchant ?? null, kind),
    soft.category_id && !soft.ignore ? usableCategory(db, userId, soft.category_id, kind) : false,
    categoryFromWords(db, userId, kind, finalMerchant, input.merchant_raw, ...extraWords),
  ]);
  if (fromHistory) { out.category_id = fromHistory; out.via = 'storico'; return out; }
  // Anche le regole predefinite: un rimborso Spotify non va in Streaming (spesa) e un gruppo spento non riceve pagamenti (caso 348).
  if (softOk && soft.category_id) {
    out.category_id = soft.category_id;
    out.via = 'regola predefinita';
    out.nature = out.nature ?? soft.nature ?? null;
    out.labels.push(...soft.labels.filter((l) => !out.labels.includes(l)));
    out.account_id = out.account_id ?? soft.account_id ?? null;
    out.matched.push(...soft.matched.filter((id) => !out.matched.includes(id)));
    return out;
  }
  if (words) { out.category_id = words; out.via = 'parole chiave'; }
  return out;
}

/** Un'entrata prende solo categorie di entrata e una spesa solo di spesa (caso 107), anche creando o modificando a mano. */
export async function checkKind(db: D1Database, userId: string, categoryId: string | null | undefined, type: string) {
  if (!categoryId || (type !== 'expense' && type !== 'income')) return;
  const k = await db.prepare('SELECT kind FROM categories WHERE id = ? AND user_id = ?').bind(categoryId, userId).first<{ kind: string }>();
  if (k && k.kind !== type) bad(type === 'income' ? 'Per un’entrata scegli una categoria di entrata' : 'Per una spesa scegli una categoria di spesa');
}

/** Una categoria o un conto indicato dal browser deve essere dell'account. */
export async function checkOwned(db: D1Database, table: 'categories' | 'accounts', id: string | null | undefined, userId: string) {
  if (!id) return;
  const row = await db.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND user_id = ?`).bind(id, userId).first();
  if (!row) bad(table === 'categories' ? 'Categoria non valida' : 'Conto non valido');
}

/**
 * Le istruzioni che mettono queste etichette a un movimento, creando quelle che mancano: vanno nello stesso batch del movimento.
 * Prima erano due richieste al database per etichetta, dopo la spesa: se la risposta si perdeva in mezzo, il reinvio
 * trovava la spesa già registrata e le etichette non arrivavano più (24 dic 2026).
 */
function labelStmts(db: D1Database, userId: string, txId: string, names: string[]): D1PreparedStatement[] {
  // Nomi brevi e al massimo 30 etichette per movimento: un nome lungo quanto un libro finirebbe in ogni elenco e nella
  // copia sul telefono.
  return names.slice(0, 30).map((raw) => raw.trim().slice(0, 60).trim()).filter(Boolean).flatMap((name) => {
    // Stessa etichetta anche con maiuscole accentate: «CAFFÈ» e «caffè» sono una (caso 128; NOCASE vale solo per l'ASCII).
    // Creata solo se manca, in un'unica istruzione: due spese salvate insieme con la stessa etichetta nuova non ne creano
    // due né fanno fallire la seconda a metà (caso 280).
    const found = `SELECT id FROM labels WHERE user_id = ?2 AND ${foldSql('name')} = ?3 ORDER BY rowid LIMIT 1`;
    return [
      db.prepare(`INSERT OR IGNORE INTO labels (id, user_id, name) SELECT ?4, ?2, ?5 WHERE NOT EXISTS (${found}) AND EXISTS (SELECT 1 FROM transactions WHERE id = ?1)`)
        .bind(txId, userId, foldSearch(name), newId('lab'), name),
      db.prepare(`INSERT OR IGNORE INTO transaction_labels (transaction_id, label_id) SELECT t.id, l.id FROM transactions t, (${found}) l WHERE t.id = ?1`)
        .bind(txId, userId, foldSearch(name)),
    ];
  });
}

export async function insertTransaction(db: D1Database, userId: string, t: NewTx, guard?: { sql: string; binds: unknown[] }): Promise<string> {
  const { id, stmt } = await prepareInsert(db, userId, t, guard);
  // Con le etichette, tutto insieme o niente.
  const done = t.labels?.length ? (await db.batch([stmt, ...labelStmts(db, userId, id, t.labels)]))[0] : await stmt.all();
  if (!done.results.length) throw new HttpError(409, 'I dati sono cambiati nel frattempo: riprova');
  return id;
}

/**
 * Più movimenti senza etichette scritti insieme (un solo batch di D1, quindi tutti o nessuno): i due lati di un prelievo
 * non restano mai a metà (caso 190).
 */
export async function insertTransactions(db: D1Database, userId: string, list: NewTx[], guard?: { sql: string; binds: unknown[] }): Promise<string[]> {
  const prepared = await Promise.all(list.map((t) => prepareInsert(db, userId, t, guard)));
  const done = await db.batch(prepared.map((p) => p.stmt));
  if (done.some((d) => !d.results.length)) throw new HttpError(409, 'I dati sono cambiati nel frattempo: riprova');
  return prepared.map((p) => p.id);
}

/** Il movimento da scrivere e il suo id: per chi lo mette in un batch con altro. Senza righe nella risposta non è stato scritto. */
export async function prepareInsert(db: D1Database, userId: string, t: NewTx, guard?: { sql: string; binds: unknown[] }) {
  const id = newId('tx');
  const now = nowIso();
  let fx = t.amount_eur != null ? { amount_eur: t.amount_eur, fx_rate: t.fx_rate ?? null, fx_date: t.fx_date ?? null } : null;
  if (!fx) fx = await convertToEur(db, t.amount, t.currency, t.occurred_at);
  // Senza cambio il movimento resta da rivedere anche se chi lo crea lo dà per confermato (casi 61, 76).
  const missing = t.currency !== 'EUR' && t.amount !== 0 && (!fx || (fx.fx_rate == null && !fx.amount_eur));
  const status = missing ? 'review' : t.status ?? (fx ? 'confirmed' : 'review');
  const reasons = reasonList(t.review_reason);
  if (missing && !reasons.includes(FX_MISSING)) reasons.push(FX_MISSING);
  const reason = reasons.join(' · ') || null;
  // Con `guard` l'inserimento avviene solo se la condizione vale ancora in quell'istante (una sola istruzione: atomica).
  // Il profilo deve esistere ancora: entrando in un account mentre arrivava una notifica, la spesa restava all'ospite
  // appena cancellato e spariva. Così la notifica torna in coda e si registra nell'account, dove è passato il telefono.
  const stmt = db
    .prepare(`INSERT INTO transactions (id, user_id, type, account_id, amount, currency, amount_eur, fx_rate, fx_date, occurred_at, occurred_utc, merchant_raw, merchant,
              note, category_id, nature, card, source, status, review_reason, review_choices, transfer_group, duplicate_of, capture_id, rule_ids,
              place, external_id, created_at, updated_at, country, phone_tz)
              SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ?) AND ${guard?.sql ?? '1'} RETURNING 1`)
    .bind(
      id, userId, t.type, t.account_id, t.amount, t.currency, fx?.amount_eur ?? 0, fx?.fx_rate ?? null, fx?.fx_date ?? null, t.occurred_at, toUtc(t.occurred_at),
      t.merchant_raw ?? null, t.merchant ?? null, t.note ?? null, t.category_id ?? null, t.nature ?? null, t.card ?? null, t.source,
      status, reason, t.review_choices?.length ? JSON.stringify(t.review_choices) : null, t.transfer_group ?? null, t.duplicate_of ?? null,
      t.capture_id ?? null, t.rule_ids?.length ? JSON.stringify(t.rule_ids) : null, t.place ?? null, t.external_id ?? null, now, now,
      isCountryCode(t.country) ? t.country : null, t.phone_tz ? 1 : null, userId, ...(guard?.binds ?? []),
    );
  return { id, stmt };
}

/** Natura della categoria (o del suo gruppo). Sempre con l'account: le letture su `categories` filtrano `user_id` (U43). */
export async function defaultNature(db: D1Database, userId: string, categoryId: string | null | undefined): Promise<string | null> {
  if (!categoryId) return null;
  const c = await db.prepare('SELECT nature, parent_id FROM categories WHERE id = ? AND user_id = ?').bind(categoryId, userId).first<{ nature: string | null; parent_id: string | null }>();
  if (!c) return null;
  if (c.nature) return c.nature;
  return c.parent_id ? defaultNature(db, userId, c.parent_id) : null;
}

async function withLabels(db: D1Database, rows: TxRow[]) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  // D1 accetta al massimo 100 valori per richiesta: a gruppi di 90.
  const results = (await Promise.all(groupsOf(ids).map((part) => db
    .prepare(`SELECT tl.transaction_id, l.name FROM transaction_labels tl JOIN labels l ON l.id = tl.label_id WHERE tl.transaction_id IN (${placeholders(part)})`)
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
    merchant: t.merchant, merchant_raw: t.merchant_raw, text, app, card: t.card, currency: t.currency,
    account_id: t.account_id, amount_eur: t.amount_eur / 1000, occurred_at: t.occurred_at, source: t.source, amount_known: !fxMissing(t),
  };
}

/**
 * Da mettere in un batch subito dopo un UPDATE: se quell'UPDATE non ha cambiato esattamente una riga (un altro
 * dispositivo è arrivato prima) l'istruzione fallisce apposta e D1 annulla tutto il batch.
 */
const abortUnlessChanged = (db: D1Database) => db.prepare('SELECT CASE WHEN changes() = 1 THEN 1 ELSE abs(-9223372036854775808) END');

/** Un movimento dell'account, non eliminato. */
export const liveTx = (db: D1Database, userId: string, id: string) =>
  db.prepare('SELECT * FROM transactions WHERE id = ? AND user_id = ? AND deleted_at IS NULL').bind(id, userId).first<TxRow>();

export const transactionsApi = new Hono<AppEnv>();

transactionsApi.get('/', async (c) => {
  const q = c.req.query();
  const where = ['t.user_id = ?', 't.deleted_at IS NULL'];
  const args: unknown[] = [uid(c)];
  // Valuta di visualizzazione (`dcur`): riga, netto, totali e filtro per importo nella stessa base (caso 35).
  const dcur = isCurrencyCode(q.dcur) && q.dcur !== 'EUR' ? q.dcur : null;
  const dRate = dcur ? (await getEurRate(c.env.DB, dcur, civilToday(q.today)))?.eurPerUnit ?? null : null;
  const perEur = dRate ? 1 / dRate : null;
  const val = dcur && perEur ? '(CASE WHEN t.currency = ? THEN t.amount ELSE ROUND(t.amount_eur * ?) END)' : 't.amount_eur';
  const valArgs: unknown[] = dcur && perEur ? [dcur, perEur] : [];
  // Senza cambio un importo non è zero: è sconosciuto (casi 24 e 25).
  const unknown = `(${fxMissingSql('t')}${dcur && perEur ? ' AND t.currency <> ?' : ''})`;
  const unknownArgs: unknown[] = dcur && perEur ? [dcur] : [];
  // from/to sono date locali (YYYY-MM-DD), to escluso. Una data illeggibile è 400: col filtro paese finiva in
  // placeWindow e new Date(NaN) rispondeva 500 (audit dell'8 dic sera, A4).
  if ((q.from && !isDay(q.from)) || (q.to && !isDay(q.to))) bad('Data non valida');
  if (q.from) { where.push('t.occurred_at >= ?'); args.push(q.from); }
  if (q.to) { where.push('t.occurred_at < ?'); args.push(q.to); }
  if (q.counted==='1') where.push('t.duplicate_of IS NULL AND (t.amount_eur<0 OR (t.amount_eur=0 AND t.fx_rate IS NOT NULL AND t.amount<0))');
  if (q.status) { where.push('t.status = ?'); args.push(q.status); }
  if (q.account) { where.push('t.account_id = ?'); args.push(q.account); }
  // Conti esclusi (separati da spazi): dalla Ripartizione del reddito, le spese fatte dentro un conto di destinazione non
  // contano (audit del 10 dic: D09).
  if (q.notacc) { where.push("(t.account_id IS NULL OR instr(' ' || ? || ' ', ' ' || t.account_id || ' ') = 0)"); args.push(q.notacc); }
  // «-» = senza categoria (caso 19: prima la scelta toglieva il filtro).
  if (q.category === '-') where.push('t.category_id IS NULL');
  else if (q.category && q.exact === '1') { where.push('t.category_id = ?'); args.push(q.category); }
  else if (q.category) { where.push('t.category_id IN (SELECT id FROM categories WHERE user_id = ? AND (id = ? OR parent_id = ?))'); args.push(uid(c), q.category, q.category); }
  // Come l'elenco dei negozi: maiuscole e minuscole sono lo stesso nome.
  if (q.merchant) { where.push('t.merchant = ? COLLATE NOCASE'); args.push(q.merchant); }
  if (q.currency && isCurrencyCode(q.currency)) { where.push('t.currency = ?'); args.push(q.currency); }
  // Paese = dove eri quel giorno (shared/countries.ts), come in Statistiche › Paesi.
  if (isPlaceCode(q.country)) {
    const f = await countryFilter(c.env.DB, uid(c), q.country, q.from || COUNTRY_FROM, q.to || COUNTRY_TO, (col) => `t.${col}`);
    where.push(f.sql); args.push(...f.args);
  }
  if (q.q) {
    const fields = ['merchant', 'merchant_raw', 'note', 'card', 'place'];
    // Ricerca letterale come nella copia sul telefono, anche per «10%» e nomi con trattino basso.
    where.push(`(${fields.map((f) => `instr(${foldSql(`t.${f}`)}, ?) > 0`).join(' OR ')})`);
    args.push(...fields.map(() => foldSearch(q.q)));
  }
  if (q.type && ['expense', 'income', 'transfer'].includes(q.type)) { where.push('t.type = ?'); args.push(q.type); }
  if (q.card) { where.push(q.card === '-' ? 't.card IS NULL' : 't.card = ?'); if (q.card !== '-') args.push(q.card); }
  if (q.label) { where.push('t.id IN (SELECT transaction_id FROM transaction_labels WHERE label_id = ?)'); args.push(q.label); }
  // Importo in millesimi della valuta di visualizzazione (euro senza `dcur`), senza segno. Un importo senza cambio
  // non rientra in nessun intervallo (caso 24: valeva zero).
  const min = q.min && Number.isFinite(Number(q.min)) ? Number(q.min) : null;
  const max = q.max && Number.isFinite(Number(q.max)) ? Number(q.max) : null;
  if (min != null || max != null) { where.push(`NOT ${unknown}`); args.push(...unknownArgs); }
  if (min != null) { where.push(`abs(${val}) >= ?`); args.push(...valArgs, min); }
  if (max != null) { where.push(`abs(${val}) <= ?`); args.push(...valArgs, max); }
  if (q.trip) {
    // Viaggio: movimenti nelle sue date senza gli abbonamenti di casa, più quelli aggiunti a mano, meno quelli tolti.
    where.push(inTrip('?', '?', '?'));
    args.push(q.trip, uid(c), q.trip, await loadFixed(c.env.DB, uid(c)), q.trip, uid(c));
    // Si parte dall'elenco del viaggio, non dallo storico dell'account (vedi `inTrip`).
    if (!q.from) where[0] = '+t.user_id = ?';
  }
  // Mai negativi: per SQLite «LIMIT -1» vuol dire tutte le righe (tutto lo storico letto in una richiesta).
  const limit = intBetween(q.limit, 100, 1, 500);
  // Come `limit`: «1e999» e un intero enorme diventano Infinity o 1e22, passano il «|| 0» e D1 rifiuta l'OFFSET con un
  // 500, che l'app crede un guasto del server e rimanda uguale all'infinito (audit del 12 dic 2026, secondo giro).
  const offset = intBetween(q.offset, 0, 0, MAX_OFFSET);
  const sql = where.join(' AND ');
  // Con una data d'inizio si legge solo quel periodo (senza, l'ordine per data porterebbe a scorrere dal più recente in giù).
  // Per un negozio si parte dal suo nome: ordinando prima per data si leggeva tutto lo storico.
  const by = q.from ? ' INDEXED BY tx_user_occurred' : q.merchant && !q.trip ? ' INDEXED BY tx_user_merchant' : '';
  const [{ results }, sum] = await Promise.all([
    c.env.DB.prepare(`SELECT t.* FROM transactions t${by} WHERE ${sql} ORDER BY t.occurred_utc DESC, t.created_at DESC, t.id DESC LIMIT ? OFFSET ?`).bind(...args, limit, offset).all<TxRow>(),
    // Totali di tutto il filtro (non solo della pagina), solo alla prima pagina se richiesti.
    q.sum && !offset
      ? c.env.DB.prepare(`SELECT COUNT(*) AS count,
          COALESCE(-SUM(CASE WHEN t.type = 'expense' AND t.duplicate_of IS NULL THEN ${val} END), 0) AS spent,
          COALESCE(SUM(CASE WHEN t.type = 'income' AND t.duplicate_of IS NULL THEN ${val} END), 0) AS income,
          COUNT(CASE WHEN t.type <> 'transfer' AND t.duplicate_of IS NULL AND ${unknown} THEN 1 END) AS missing_fx
        FROM transactions t${by} WHERE ${sql}`).bind(...valArgs, ...valArgs, ...unknownArgs, ...args).first<{ count: number; spent: number; income: number; missing_fx: number }>()
      : Promise.resolve(null),
  ]);
  const days = q.day_net === '1' ? [...new Set(results.map((t) => t.occurred_at.slice(0, 10)))].sort() : [];
  // Solo l'intervallo delle intestazioni visibili. Il netto comprende anche le righe del giorno nella pagina successiva.
  const [items, net] = await Promise.all([
    withLabels(c.env.DB, results),
    days.length ? c.env.DB.prepare(`SELECT substr(t.occurred_at, 1, 10) AS day,
      SUM(CASE WHEN t.type <> 'transfer' AND t.duplicate_of IS NULL THEN ${val} ELSE 0 END) AS total
      FROM transactions t INDEXED BY tx_user_occurred WHERE ${sql.replace(/^\+/, '')} AND t.occurred_at >= ? AND t.occurred_at < date(?, '+1 day')
      GROUP BY substr(t.occurred_at, 1, 10)`).bind(...valArgs, ...args, days[0], days[days.length - 1]).all<{ day: string; total: number }>() : null,
  ]);
  const dayNet = Object.fromEntries((net?.results ?? []).filter((r) => days.includes(r.day)).map((r) => [r.day, r.total]));
  // `currency`: valuta di totali e netti (quella di visualizzazione se ha il cambio, altrimenti euro).
  return c.json({ items, limit, offset, currency: dcur && perEur ? dcur : 'EUR', ...(sum ? { summary: sum } : {}), ...(q.day_net === '1' ? { day_net: dayNet } : {}) });
});

transactionsApi.get('/:id', async (c) => {
  // Spesa salvata dal telefono e aperta dalla sua riga provvisoria (`attesa-<client_id>`, src/outbox.ts): è il movimento
  // arrivato con quel codice, come per PUT (8 dic 2026: il dettaglio si apre prima della risposta del server).
  const held = /^attesa-(.+)$/.exec(c.req.param('id'));
  const row = held
    ? await c.env.DB.prepare('SELECT * FROM transactions WHERE user_id = ? AND external_id = ? AND deleted_at IS NULL').bind(uid(c), `app:${held[1]}`).first<TxRow>()
    : await liveTx(c.env.DB, uid(c), c.req.param('id'));
  if (!row) notFound();
  const [tx] = await withLabels(c.env.DB, [row]);
  const capture = row.capture_id
    ? await c.env.DB.prepare('SELECT id, app, title, text, received_at, posted_at, detail, device_id FROM captures WHERE id = ? AND user_id = ?').bind(row.capture_id, uid(c)).first()
    : null;
  // A gruppi di 90: D1 accetta al massimo 100 valori per istruzione, e un movimento che ha incontrato tante regole
  // (o un backup scritto a mano) faceva fallire il dettaglio con un 500 (audit del 12 dic 2026, terzo giro).
  const ruleNames = (await Promise.all(groupsOf(tx.rule_ids).map(async (part) =>
    (await c.env.DB.prepare(`SELECT id, name FROM rules WHERE user_id = ? AND id IN (${placeholders(part)})`).bind(uid(c), ...part).all()).results))).flat();
  const fx = row.card ? await c.env.DB.prepare('SELECT card, currency, markup_bp, sample_tx_id, sample_charged, updated_at FROM card_settings WHERE user_id = ? AND card = ?').bind(uid(c), row.card).first<CardFx>() : null;
  // Parti di una spesa divisa: le altre righe dello stesso gruppo.
  const split = row.split_group
    ? (await c.env.DB.prepare('SELECT id, amount, currency, amount_eur, fx_rate, category_id FROM transactions WHERE user_id = ? AND split_group = ? AND deleted_at IS NULL ORDER BY created_at, id').bind(uid(c), row.split_group).all()).results
    : null;
  return c.json({ ...tx, capture, rules: ruleNames, card_fx: fx, fx_fee: fxFeeEstimate(fx, row.currency, row.amount_eur, fxMissing(row)), split });
});

interface TxInput {
  /** Solo spese in coda: a che punto era la copia del telefono al primo invio (0 = non si sa, versione di prima). */
  tried?: number | null;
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
  /** Dove eri (solo modifica): codice del paese, o null per lasciarlo decidere a Ledgy. */
  country?: string | null;
  /** Id scelto dall'app per le spese messe in coda senza rete: lo stesso invio due volte crea un solo movimento. */
  client_id?: string;
}

/**
 * Importo scritto dal browser, in unità della valuta: solo un numero vero, finito, non zero e sotto il tetto (U18).
 * `true` valeva 1 €, `[5]` 5 €, `1e300` finiva salvato come REAL e lasciava sbagliato il totale del conto anche dopo
 * aver tolto il movimento. In modifica il segno non conta (vale il tipo).
 */
function checkAmount(v: unknown, currency: string): number {
  if (v === undefined || v === null || v === '' || v === 0) bad('Importo mancante');
  if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > MAX_AMOUNT) bad('Importo non valido');
  const milli = roundMilli(toMilli(Math.abs(v)), currency);
  if (!milli) bad('Importo mancante');
  return milli;
}

/**
 * Campi scritti dal browser: un valore del tipo sbagliato è un errore chiaro (400), non un errore interno del database.
 * Una data illeggibile o impossibile è 400 (U04): `normalizePostedAt` la farebbe diventare «adesso», che vale solo per le
 * notifiche dei telefoni (una notifica non si può rimandare corretta, una modifica sì).
 */
function checkInput(b: TxInput) {
  if (b.type !== undefined && !['expense', 'income', 'transfer'].includes(b.type)) bad('Tipo non valido');
  if (b.nature != null && !NATURES.includes(b.nature as Nature)) bad('Natura non valida');
  if (b.labels !== undefined && (!Array.isArray(b.labels) || b.labels.some((l) => typeof l !== 'string'))) bad('Etichette non valide');
  if (b.card != null && typeof b.card !== 'string') bad('Testo non valido');
  if (b.card !== undefined) b.card = cleanCard(b.card);
  // Testi con una lunghezza massima (U26): una nota di megabyte superava il limite di riga di D1 (500, e l'app rimandava).
  b.merchant = optText(b.merchant, 200, 'Negozio');
  b.place = optText(b.place, 200, 'Luogo');
  b.note = optText(b.note, 2000, 'Nota');
  if (b.occurred_at != null && b.occurred_at !== '' && (typeof b.occurred_at !== 'string' || !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(b.occurred_at.trim()) || !isInstant(b.occurred_at))) bad('Data non valida');
  if (b.currency != null && typeof b.currency !== 'string') bad('Valuta non valida');
  // Conto e categoria: un testo vuoto vale «nessuno» (scritto com'era, il database lo rifiutava con un errore interno).
  if (b.account_id !== undefined) b.account_id = optText(b.account_id, 120, 'Conto');
  if (b.category_id !== undefined) b.category_id = optText(b.category_id, 120, 'Categoria');
}

/** Prefisso della prenotazione (in capture_claims) di una spesa del telefono scartata (svuotamento del bilancio o eliminata dalla riga provvisoria): il suo invio non la crea. */
export const WIPED_CLIENT = 'app-svuotata|';
/**
 * Movimenti tolti davvero (svuotamento, ripristino): non resta la riga con `deleted_at` a riconoscere un reinvio, quindi
 * il codice delle spese scritte nell'app si segna come scartato. Un altro telefono con quella spesa ancora in coda (la
 * risposta si era persa) la rimetteva nel bilancio svuotato (27 dic 2026). `which`: solo quelli di un elenco di id.
 */
export const forgetApps = (db: D1Database, u: string, which = '', binds: unknown[] = []) =>
  db.prepare(`INSERT OR IGNORE INTO capture_claims (user_id, hash, created_at)
    SELECT user_id, ? || substr(external_id, 5), ? FROM transactions WHERE ${which ? '+' : ''}user_id = ? AND instr(external_id, 'app:') = 1 AND created_at > ?${which && ` AND ${which}`}`)
    .bind(WIPED_CLIENT, nowIso(), u, isoInDays(-90), ...binds);

const testFailed = new Set<string>();
// Giroconto manuale. Il vincolo univoco (utente, external_id) e il batch proteggono
// sia dal doppio tocco sia dalla perdita della risposta dopo aver scritto le due righe.
transactionsApi.post('/transfer', async (c) => {
  const db = c.env.DB, u = uid(c);
  const b = await body<{ from: string; to: string; amount: number; currency: string; occurred_at: string; client_id: string }>(c);
  if (typeof b.client_id !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(b.client_id)) bad('Codice giroconto non valido');
  if (!b.from || !b.to || typeof b.from !== 'string' || typeof b.to !== 'string' || b.from === b.to) bad('Scegli due conti diversi');
  if (typeof b.currency !== 'string' || !isCurrencyCode(b.currency)) bad('Valuta non valida');
  // Giorno e ora, come per le spese: col solo giorno la data veniva scartata e il giroconto prendeva l'ora di adesso (R9b).
  if (typeof b.occurred_at !== 'string' || !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(b.occurred_at.trim()) || !isInstant(b.occurred_at)) bad('Data non valida');
  const amount = checkAmount(b.amount, b.currency);
  if (b.amount <= 0 || !Number.isSafeInteger(amount) || amount !== toMilli(b.amount)) bad('Importo non valido nella valuta scelta');
  const key = 'move:' + b.client_id;
  const existing = async () => {
    const rows = (await db.prepare(`SELECT id, account_id, amount, currency, deleted_at FROM transactions
      WHERE user_id = ? AND external_id IN (?, ?) ORDER BY amount`).bind(u, key, key + ':in').all<TxRow & { deleted_at: string | null }>()).results;
    if (!rows.length) return null;
    if (rows.length !== 2 || rows.some(r => r.deleted_at || r.currency !== b.currency)
        || rows[0].account_id !== b.from || rows[1].account_id !== b.to || rows[0].amount !== -amount || rows[1].amount !== amount)
      throw new HttpError(409, 'Il giroconto precedente è cambiato. Verifica i movimenti prima di continuare.');
    return rows[0].id;
  };
  const old = await existing();
  if (old) return c.json({ id: old });
  const accounts = (await db.prepare('SELECT id, name FROM accounts WHERE user_id = ? AND id IN (?, ?) AND currency = ? AND archived = 0')
    .bind(u, b.from, b.to, b.currency).all<{ id: string; name: string }>()).results;
  if (accounts.length !== 2) bad('Servono due conti attivi nella stessa valuta');
  const when = normalizePostedAt(b.occurred_at, await getTimeZone(db, u));
  const fx = await convertToEur(db, amount, b.currency, when);
  const common = { type: 'transfer' as const, currency: b.currency, source: 'manual', transfer_group: newId('tr'),
    occurred_at: when, amount_eur: fx?.amount_eur ?? 0, fx_rate: fx?.fx_rate ?? null, fx_date: fx?.fx_date ?? null };
  const guard = { sql: '(SELECT count(*) FROM accounts WHERE user_id = ? AND id IN (?, ?) AND currency = ? AND archived = 0) = 2',
    binds: [u, b.from, b.to, b.currency] };
  const legs = await Promise.all([b.from, b.to].map((id, i) => prepareInsert(db, u, { ...common,
    merchant: (i ? 'Da ' : 'A ') + accounts.find(a => a.id !== id)!.name,
    amount: i ? amount : -amount, amount_eur: i ? common.amount_eur : -common.amount_eur,
    external_id: i ? key + ':in' : key, account_id: id }, guard)));
  try {
    const written = await db.batch(legs.map(l => l.stmt));
    if (written.some(r => !r.results.length)) throw new HttpError(409, 'I conti sono cambiati. Riapri il giroconto.');
  } catch (error) {
    const id = await existing();
    if (id) return c.json({ id });
    throw error;
  }
  return c.json({ id: legs[0].id }, 201);
});

transactionsApi.post('/', async (c) => {
  const b = await body<TxInput>(c);
  checkInput(b);
  const type = b.type ?? 'expense';
  if (type === 'transfer') bad('I trasferimenti non si creano da qui');
  const currency = (b.currency ?? 'EUR').toUpperCase();
  if (!isCurrencyCode(currency)) bad('Valuta non valida');
  if (typeof b.amount === 'number' && b.amount < 0) bad('Importo non valido');
  const abs = checkAmount(b.amount, currency);
  const userId = uid(c);
  const db = c.env.DB;
  const externalId = b.client_id && /^[A-Za-z0-9-]{8,64}$/.test(b.client_id) ? `app:${b.client_id}` : null;
  const merchantRaw = b.merchant?.trim() || null;
  const cleaned = cleanMerchantName(merchantRaw);
  // Il fuso dell'account serve solo per un'ora senza fuso (l'app manda sempre lo scostamento).
  const tzFree = typeof b.occurred_at === 'string' && /[+-](0\d|1[0-4]):?[0-5]\d$/.test(b.occurred_at.trim());
  const milli = abs * (type === 'income' ? 1 : -1);
  // Ora e cambio del giorno: il cambio si calcola una volta sola, serve alle regole (importo in euro) e alla riga (prima si
  // rileggeva in prepareInsert).
  const when = async () => {
    const at = normalizePostedAt(b.occurred_at, tzFree ? DEFAULT_TIMEZONE : await getTimeZone(db, userId));
    return { at, fx: await convertToEur(db, milli, currency, at) };
  };
  // Tutte le letture che non dipendono l'una dall'altra partono insieme (8 dic 2026: «Salva spesa» ne faceva 18 in fila,
  // ognuna un viaggio fino a D1). I controlli si valutano poi nello stesso ordine di prima, con gli stessi errori.
  const [seen, wiped, cat, acc, { at: occurred, fx: conv }, merchant, rules, hasAuto, firstAccount] = await Promise.all([
    externalId ? db.prepare('SELECT id FROM transactions WHERE user_id = ? AND external_id = ?').bind(userId, externalId).first<{ id: string }>() : null,
    externalId ? db.prepare('SELECT 1 FROM capture_claims WHERE user_id = ? AND hash = ?').bind(userId, `${WIPED_CLIENT}${b.client_id}`).first() : null,
    // Categoria: dell'account (checkOwned), del tipo giusto (checkKind) e la sua natura (defaultNature), in una lettura.
    b.category_id ? db.prepare(`SELECT c.kind, c.nature, p.nature AS parent_nature, p.parent_id AS grand_id, c.parent_id FROM categories c
        LEFT JOIN categories p ON p.id = c.parent_id AND p.user_id = c.user_id WHERE c.id = ? AND c.user_id = ?`).bind(b.category_id, userId)
      .first<{ kind: string; nature: string | null; parent_nature: string | null; grand_id: string | null; parent_id: string | null }>() : null,
    // Conto: dell'account (checkOwned) e non archiviato (caso 119), in una lettura.
    b.account_id ? db.prepare('SELECT archived FROM accounts WHERE id = ? AND user_id = ?').bind(b.account_id, userId).first<{ archived: number }>() : null,
    when(),
    canonicalMerchant(db, userId, cleaned),
    cleaned ? loadRules(db, userId) : null,
    // Una ricorrente qualsiasi, anche spenta: la rata gia' registrata resta la copia del pagamento (replaceAutoTwin).
    type === 'expense' ? db.prepare('SELECT 1 FROM recurring WHERE user_id = ? LIMIT 1').bind(userId).first() : null,
    b.account_id ? null : defaultAccountId(db, userId),
  ]);
  if (seen) {
    // Il primo invio può essersi fermato dopo aver scritto la spesa e prima di togliere la rata già registrata: sarebbero
    // due spese per lo stesso pagamento. Se era già tutto a posto non cambia niente.
    const { replaced } = hasAuto ? await replaceAutoTwin(db, userId, seen.id, { chosenCategory: !!b.category_id, hasAuto: true }) : { replaced: false };
    return c.json({ id: seen.id, repeated: true, ...(replaced ? { replaced_auto: true } : {}) });
  }
  // Spesa che era in coda quando il bilancio è stato svuotato: l'invio arrivato dopo non la rimette (caso 314).
  if (wiped) return c.json({ discarded: true });
  // Era già partita prima delle tracce tolte dalla pulizia, e qui non c'è: o non era mai arrivata, o era arrivata ed è
  // stata eliminata altrove. Il server non può più saperlo: non la scrive e lo chiede a chi l'ha in coda (27 dic 2026).
  if (externalId && typeof b.tried === 'number' && b.tried < c.get('syncFloor')) {
    return c.json({ error: 'è rimasta sul telefono molto a lungo e forse era già arrivata ed è stata eliminata da un altro dispositivo: se la vuoi, salvala di nuovo', unsure: true }, 409);
  }
  if (b.category_id && !cat) bad('Categoria non valida');
  if (cat && cat.kind !== type) bad(type === 'income' ? 'Per un’entrata scegli una categoria di entrata' : 'Per una spesa scegli una categoria di spesa');
  if (b.account_id && !acc) bad('Conto non valido');
  // Un movimento nuovo non va su un conto archiviato, che non conta nei saldi della Home (caso 119).
  if (acc?.archived === 1) bad('Il conto scelto è archiviato: scegline un altro o riattivalo');
  let category = b.category_id ?? null;
  let nature = b.nature ?? null;
  let labels = b.labels ?? [];
  const ruleIds: string[] = [];
  let renamed: string | null = null;
  let ask: string[] | null = null;
  let ruleAccount: string | null = null;
  // Anche con la categoria scelta a mano valgono le altre azioni delle regole (nome, etichette, conto): la scelta vince
  // solo sulla categoria (caso 183). Anche senza negozio: una regola può guardare importo, valuta, conto o giorno, e
  // l'anteprima della regola la contava già fra le spese trovate (G90-8); storico e parole chiave senza nome non trovano nulla.
  {
    const chosen = category;
    const r = await classify(db, userId, { merchant, merchant_raw: merchantRaw, text: null, app: null, card: b.card ?? null, currency, account_id: b.account_id ?? null, amount_eur: (conv?.amount_eur ?? 0) / 1000, amount_known: currency === 'EUR' || !!conv, occurred_at: occurred, source: 'manual' }, type === 'income' ? 'income' : 'expense', [], rules ?? undefined);
    category = chosen ?? r.category_id;
    // La natura di una regola vale anche con la categoria scelta a mano: la scelta vince solo sulla categoria (caso 274).
    nature = nature ?? (r.nature as typeof nature) ?? null;
    // Fascia «Chiedimi» senza categoria scelta: la spesa resta da rivedere con le scelte (caso 275).
    if (!chosen && r.ask?.length) ask = r.ask;
    labels = [...new Set([...labels, ...r.labels])];
    ruleIds.push(...r.matched);
    // Tutte le azioni delle regole dell'utente, come nella cattura: anche il nome del negozio e il conto (caso 115).
    // Il nome scritto a mano non si cambia con i nomi puliti predefiniti delle catene.
    renamed = r.user_merchant ?? null;
    ruleAccount = r.account_id ?? null;
  }
  // Natura della categoria scelta già letta sopra (la sua o quella del gruppo); per una categoria trovata dalle regole si legge.
  if (nature == null) {
    nature = category && cat && category === b.category_id
      ? cat.nature || cat.parent_nature || (cat.grand_id ? await defaultNature(db, userId, cat.grand_id) : null)
      : await defaultNature(db, userId, category);
  }
  // Conto scelto da una regola ma archiviato (es. bozza dell'Assistente): va sul conto principale, da rivedere (caso 296).
  const ruleArchived = !b.account_id && !!ruleAccount && !(await activeAccount(db, userId, ruleAccount));
  if (ruleArchived) ruleAccount = null;
  // Scartata mentre questo invio era in corso («Elimina» sulla riga provvisoria, svuotamento): il segno letto sopra non
  // c'era ancora, quindi si ricontrolla dentro la stessa scrittura (audit del 10 dic, secondo giro).
  const notDropped = externalId
    ? { sql: 'NOT EXISTS (SELECT 1 FROM capture_claims WHERE user_id = ? AND hash = ?)', binds: [userId, `${WIPED_CLIENT}${b.client_id}`] }
    : undefined;
  let id: string;
  try {
    id = await insertTransaction(c.env.DB, userId, {
      ...(ruleArchived ? { status: 'review' as const, review_reason: ARCHIVED_TARGET } : {}),
      type, account_id: b.account_id ?? ruleAccount ?? firstAccount, amount: milli, currency, occurred_at: occurred, merchant_raw: merchantRaw, ...(conv ?? {}),
      merchant: renamed ?? merchant ?? merchantRaw, card: b.card, note: b.note ?? null, category_id: category, nature, source: 'manual', labels, rule_ids: ruleIds, place: b.place ?? null,
      external_id: externalId, ...(ask && !category ? { status: 'review' as const, review_reason: ASK_CATEGORY, review_choices: ask } : {}),
    }, notDropped);
  } catch (e) {
    if (notDropped && e instanceof HttpError && e.status === 409) return c.json({ discarded: true });
    // Due invii simultanei della stessa spesa in coda (caso 97): il secondo trova il codice già usato e riceve lo stesso movimento.
    const seen = externalId && /UNIQUE/i.test(String(e))
      ? await c.env.DB.prepare('SELECT id FROM transactions WHERE user_id = ? AND external_id = ?').bind(userId, externalId).first<{ id: string }>()
      : null;
    if (seen) return c.json({ id: seen.id, repeated: true });
    throw e;
  }
  let replacedAuto = false;
  if (type === 'expense') {
    try {
      // Solo test: «-RICONCILIA» nel negozio fa fallire la prima sostituzione della rata per questo client_id (caso 213).
      const marker = c.env.TEST_DB_DOWN?.replace('GIU', 'RICONCILIA');
      const failWrite = !!marker && !!merchantRaw?.includes(marker) && !!b.client_id && !testFailed.has(b.client_id);
      if (failWrite) testFailed.add(b.client_id!);
      replacedAuto = (await replaceAutoTwin(c.env.DB, userId, id, { chosenCategory: !!b.category_id, failWrite, hasAuto: !!hasAuto })).replaced;
    } catch (e) {
      // Rata non sostituita: la spesa appena scritta si toglie, così l'app la rimanda e tutto si rifà (caso 213: dopo
      // il reinvio restavano spesa e rata, 50 € invece di 25 €).
      await c.env.DB.batch([
        c.env.DB.prepare('DELETE FROM transaction_labels WHERE transaction_id = ?').bind(id),
        c.env.DB.prepare('DELETE FROM transactions WHERE id = ? AND user_id = ?').bind(id, userId),
      ]).catch(() => {});
      throw e;
    }
    c.executionCtx.waitUntil(budgetPush(c.env, userId).catch(() => {}));
  }
  // `replaced_auto`: era il pagamento di un abbonamento che Ledgy aveva già registrato da solo; la sua copia si è tolta.
  return c.json({ id, ...(replacedAuto ? { replaced_auto: true } : {}) }, 201);
});

transactionsApi.put('/:id', async (c) => {
  const userId = uid(c);
  const db = c.env.DB;
  // Modifica fatta senza rete su una spesa ancora in attesa (`attesa-<client_id>`): vale per la spesa arrivata con
  // quel codice (caso 235: la nota spariva con un 404).
  const asked = c.req.param('id');
  const held = /^attesa-(.+)$/.exec(asked);
  const id = held ? (await db.prepare('SELECT id FROM transactions WHERE user_id = ? AND external_id = ? AND deleted_at IS NULL').bind(userId, `app:${held[1]}`).first<{ id: string }>())?.id ?? asked : asked;
  const row = await liveTx(db, userId, id);
  if (!row) notFound();
  const b = await body<TxInput & { if_unchanged?: unknown }>(c);
  // Modifica scritta senza rete e partita dopo: vale solo se nessuno ha cambiato quel campo nel frattempo. Il telefono
  // manda il valore che aveva sotto gli occhi quando l'ha scritta, e un campo già cambiato da un'altra scheda (o da un
  // PUT più recente arrivato prima) non si riscrive (audit del 13 dic 2026: la modifica vecchia vinceva sulla nuova).
  const conflicts: Record<string, unknown> = {};
  // Lo stesso confronto si ripete dentro la scrittura (`unchanged`): un PUT dell'altro dispositivo arrivato fra questa
  // lettura e il batch non si sovrascrive (audit del 19 dic 2026, C5).
  const unchanged = new Map<string, unknown>();
  if (b.if_unchanged && typeof b.if_unchanged === 'object' && !Array.isArray(b.if_unchanged)) {
    for (const [k, was] of Object.entries(b.if_unchanged as Record<string, unknown>)) {
      if (!['merchant', 'note', 'card'].includes(k) || !(k in b)) continue;
      const now = (row as unknown as Record<string, unknown>)[k] ?? null;
      if ((was ?? null) !== now) {
        const fields = b as Record<string, unknown>;
        // Con una risposta persa il valore può già essere quello desiderato.
        if ((fields[k] || null) !== now) conflicts[k] = now;
        delete fields[k];
      } else unchanged.set(k, now);
    }
  }
  // Etichette scritte senza rete: il telefono manda anche quelle che vedeva. Se nel frattempo un altro dispositivo le
  // ha cambiate, sulle etichette di adesso si riportano solo le sue aggiunte e le sue rimozioni, invece di sostituire
  // tutto (audit del 19 dic 2026, C5b: «Ufficio» aggiunta dal computer spariva). Due sostituzioni fatte in rete restano
  // sostituzioni (caso 281).
  const wasLabels = (b.if_unchanged as { labels?: unknown } | undefined)?.labels;
  const labelBase = Array.isArray(wasLabels) && wasLabels.every((l) => typeof l === 'string') ? wasLabels as string[] : null;
  delete (b as Record<string, unknown>).if_unchanged;
  if (!Object.keys(b).length) return c.json({ ok: true, ...(Object.keys(conflicts).length ? { conflicts } : {}) });
  checkInput(b);
  await checkOwned(db, 'categories', b.category_id, userId);
  await checkOwned(db, 'accounts', b.account_id, userId);
  // Come alla creazione: uno spostamento ha due lati, una spesa non lo diventa cambiando il tipo (resterebbe senza arrivo
  // e sparirebbe da statistiche e budget).
  if (row.type !== 'transfer' && b.type === 'transfer') bad('Una spesa o un’entrata non diventa uno spostamento tra conti');
  if (row.type === 'transfer' && b.type && b.type !== 'transfer') bad('Uno spostamento tra conti non diventa spesa o entrata: eliminalo e registra la spesa');
  // Uno spostamento non ha una categoria (come nella conferma): si ignora invece di salvarla su un lato solo.
  if (row.type === 'transfer') b.category_id = undefined;
  const type = row.type === 'transfer' ? 'transfer' : b.type ?? row.type;
  // Categoria nuova, o tipo cambiato tenendo la categoria di prima: devono andare d'accordo (l'app toglie la categoria da sola).
  if (b.category_id !== undefined || type !== row.type) await checkKind(db, userId, b.category_id !== undefined ? b.category_id : row.category_id, type);
  const currency = (b.currency ?? row.currency).toUpperCase();
  const occurred = b.occurred_at ? normalizePostedAt(b.occurred_at, await getTimeZone(db, userId)) : row.occurred_at;
  if (!isCurrencyCode(currency)) bad('Valuta non valida');
  // Verso: spesa negativa, entrata positiva; uno spostamento o una correzione del saldo tengono il loro (casi 42, 43).
  const sign = type === 'transfer' ? (row.amount < 0 ? -1 : 1) : type === 'income' ? 1 : -1;
  let amount = row.amount;
  if (b.amount != null) amount = checkAmount(b.amount, currency) * sign;
  else if (type !== row.type) amount = Math.abs(row.amount) * sign;
  // Si scrivono solo i campi cambiati: due modifiche simultanee a campi diversi non si annullano (caso 62).
  const sets: string[] = [];
  const vals: unknown[] = [];
  const set = (col: string, v: unknown) => { sets.push(`${col} = ?`); vals.push(v); };
  const guard: string[] = [];
  const guardVals: unknown[] = [];
  const moneyChanged = amount !== row.amount || currency !== row.currency || occurred !== row.occurred_at || type !== row.type;
  let reasons = reasonList(row.review_reason);
  let status = row.status;
  let fx: { amount_eur: number; fx_rate: number | null; fx_date: string | null } | null = { amount_eur: row.amount_eur, fx_rate: row.fx_rate, fx_date: row.fx_date };
  if (moneyChanged) {
    // Stessa valuta e stesso giorno: vale il cambio con cui il movimento era stato valutato, anche se il riferimento
    // del giorno è diverso (caso 174: cambiare solo l'ora riscriveva 70 € in 65 €). Un movimento importato con il solo
    // controvalore (Wallet) ha il suo cambio implicito: euro / importo (caso 175).
    const ownRate = row.fx_rate ?? (row.amount && row.amount_eur && row.currency !== 'EUR' ? row.amount_eur / row.amount : null);
    const sameDay = occurred.slice(0, 10) === row.occurred_at.slice(0, 10);
    if (currency === row.currency && amount === row.amount && sameDay) {
      // Cambiata solo l'ora: il controvalore resta quello di prima, al centesimo (caso 226: una quota da 0 € diventava 0,01 €).
      fx = { amount_eur: row.amount_eur, fx_rate: row.fx_rate, fx_date: row.fx_date };
      if (fxMissing(row)) fx = null;
    } else if (currency === row.currency && sameDay && ownRate) {
      fx = { amount_eur: currency === 'EUR' ? amount : roundMilli(amount * ownRate, 'EUR'), fx_rate: currency === 'EUR' ? 1 : ownRate, fx_date: row.fx_date ?? row.occurred_at.slice(0, 10) };
    } else fx = await convertToEur(db, amount, currency, occurred);
    if (fx) reasons = reasons.filter((r) => !r.startsWith(FX_MISSING));
    else if (!reasons.includes(FX_MISSING)) reasons.push(FX_MISSING);
    set('type', type); set('amount', amount); set('currency', currency); set('amount_eur', fx?.amount_eur ?? 0); set('fx_rate', fx?.fx_rate ?? null); set('fx_date', fx?.fx_date ?? null);
    set('occurred_at', occurred); set('occurred_utc', toUtc(occurred));
    // I campi che dipendono l'uno dall'altro si scrivono solo se nessuno li ha cambiati nel frattempo.
    guard.push('amount = ?', 'currency = ?', 'occurred_at = ?', 'type = ?');
    guardVals.push(row.amount, row.currency, row.occurred_at, row.type);
    if (!fx) status = 'review';
    else if (row.status === 'review' && !reasons.length) status = 'confirmed';
  }
  // Da un dettaglio rimasto aperto: un conto appena archiviato non riceve movimenti (caso 236), come all'inserimento (caso 119).
  if (b.account_id && b.account_id !== row.account_id && !(await activeAccount(db, userId, b.account_id))) bad('Il conto scelto è archiviato: scegline un altro o riattivalo');
  if (b.account_id !== undefined) set('account_id', b.account_id);
  // Una scelta esplicita risolve il suo dubbio: l'importo scritto a mano chiude il separatore ambiguo (caso 346: restava
  // «Separatore ambiguo» anche dopo la correzione) e un conto attivo scelto chiude il conto di ripiego (caso 341).
  const before = reasons.length;
  if (b.amount != null) reasons = reasons.filter((r) => r !== AMBIGUOUS);
  if (b.account_id) reasons = reasons.filter((r) => r !== ARCHIVED_TARGET);
  if (reasons.length < before && status === 'review' && !reasons.length && !row.duplicate_of && !row.review_choices && (row.type === 'transfer' || (b.category_id ?? row.category_id))) status = 'confirmed';
  const manualMove = row.type === 'transfer' && row.source === 'manual' && !!row.external_id && row.external_id.indexOf('move:') === 0;
  let moveName: { from: string; to: string } | null = null;
  if (row.type === 'transfer' && row.transfer_group && b.account_id !== undefined) {
    // I due lati di uno spostamento stanno su conti diversi (caso 170: lo stesso conto sui due lati era accettato).
    const other = await db.prepare('SELECT account_id FROM transactions WHERE user_id = ? AND transfer_group = ? AND id <> ? AND deleted_at IS NULL LIMIT 1')
      .bind(userId, row.transfer_group, id).first<{ account_id: string | null }>();
    if (b.account_id && other?.account_id === b.account_id) bad('I due lati dello spostamento devono stare su conti diversi');
    // Giroconto scritto a mano: resta fra due conti nella sua valuta, come alla creazione. «Nessuno» sul lato che esce
    // faceva salire il totale dei conti (700 → 775 €) e un conto in un'altra valuta lo cambiava senza avviso (audit del
    // 19 dic 2026, E4). Prelievi letti dalle notifiche e giroconti di Wallet tengono le loro regole, qui sotto.
    if (manualMove && b.account_id !== row.account_id) {
      if (!b.account_id) bad('Un giroconto ha bisogno dei suoi due conti: scegline un altro, oppure elimina il giroconto');
      const names = (await db.prepare('SELECT id, name, currency FROM accounts WHERE user_id = ? AND id IN (?, ?)').bind(userId, b.account_id, row.account_id ?? '')
        .all<{ id: string; name: string; currency: string }>()).results;
      const chosen = names.find((a) => a.id === b.account_id);
      if (chosen?.currency !== row.currency) bad(`Scegli un conto in ${row.currency}: il giroconto resta nella sua valuta`);
      // L'altro lato porta il nome del conto di questo («Da Banca»): segue, se nessuno l'ha riscritto.
      const was = names.find((a) => a.id === row.account_id);
      const word = row.amount < 0 ? 'Da ' : 'A ';
      if (was && chosen) moveName = { from: word + was.name, to: word + chosen.name };
    }
    // Il lato che entra ha bisogno del suo conto: senza, i soldi uscirebbero e basta (caso 203).
    if (row.amount > 0 && !b.account_id) bad('Scegli il conto in cui entrano i soldi: uno spostamento senza arrivo toglierebbe soldi dal totale');
    // Due dispositivi che spostano insieme i due lati sullo stesso conto: si controlla anche nell'istante della scrittura (caso 204).
    if (b.account_id) {
      guard.push('NOT EXISTS (SELECT 1 FROM transactions o WHERE o.user_id = ? AND o.transfer_group = ? AND o.id <> ? AND o.deleted_at IS NULL AND o.account_id = ?)');
      guardVals.push(userId, row.transfer_group, id, b.account_id);
    }
    // Prelievo da una fonte nuova: la coppia si conferma solo quando il lato che esce (negativo) ha il suo conto, non
    // cambiando il conto dei contanti (caso 170; caso 52).
    if (row.amount < 0 && b.account_id && reasons.includes(PICK_SOURCE)) {
      reasons = reasons.filter((r) => r !== PICK_SOURCE);
      if (row.status === 'review' && !reasons.length && !row.duplicate_of) status = 'confirmed';
    }
    if (row.amount < 0 && !b.account_id && !reasons.includes(PICK_SOURCE)) { reasons.push(PICK_SOURCE); status = 'review'; }
  }
  for (const k of ['merchant', 'note'] as const) {
    if (b[k] === undefined) continue;
    if (!unchanged.has(k)) set(k, b[k]);
    else { sets.push(`${k} = CASE WHEN ${k} IS ? THEN ? ELSE ${k} END`); vals.push(unchanged.get(k), b[k]); }
  }
  if (b.place !== undefined) set('place', b.place);
  if (b.country !== undefined) {
    if (b.country !== null && !isCountryCode(b.country)) bad('Paese non valido');
    set('country', b.country);
  }
  const category = b.category_id !== undefined ? b.category_id : row.category_id;
  if (b.category_id !== undefined) set('category_id', category);
  if (b.nature !== undefined) set('nature', b.nature);
  else if (category !== row.category_id) set('nature', await defaultNature(db, userId, category));
  const reason = reasons.join(' · ') || null;
  if (reason !== row.review_reason) set('review_reason', reason);
  if (status !== row.status) set('status', status);
  set('updated_at', nowIso());
  // Spostamento tra conti (prelievo, giroconto): l'altro lato segue nella stessa transazione e solo se nessuno l'ha
  // cambiato nel frattempo (caso 168: due modifiche simultanee ai due lati lasciavano −80/+60). Con valute diverse
  // (giroconto importato da Wallet, −100 EUR / +1.720.000 IDR) l'altro lato tiene importo e valuta suoi: segue solo
  // la data (caso 167: cambiare l'ora lo trasformava in +100 EUR).
  const legs = moneyChanged && row.transfer_group
    ? (await db.prepare('SELECT id, amount, currency, occurred_at, amount_eur, fx_rate, fx_date FROM transactions WHERE user_id = ? AND transfer_group = ? AND id <> ? AND deleted_at IS NULL')
      .bind(userId, row.transfer_group, id).all<{ id: string; amount: number; currency: string; occurred_at: string; amount_eur: number; fx_rate: number | null; fx_date: string | null }>()).results
    : [];
  for (const o of legs) {
    guard.push('EXISTS (SELECT 1 FROM transactions o WHERE o.id = ? AND o.user_id = ? AND o.deleted_at IS NULL AND o.amount = ? AND o.currency = ? AND o.occurred_at = ?)');
    guardVals.push(o.id, userId, o.amount, o.currency, o.occurred_at);
  }
  const ownUpdate = db.prepare(`UPDATE transactions SET ${sets.join(', ')} WHERE id = ? AND user_id = ? AND deleted_at IS NULL${guard.map((g) => ` AND ${g}`).join('')}`)
    .bind(...vals, id, userId, ...guardVals);
  // L'altro lato segue importo e valuta solo se era davvero l'opposto (caso 205: una commissione −105/+100 diventava −105/+105)
  // e la data solo se era la stessa (caso 227: un accredito regolato giorni dopo tornava al giorno dell'uscita).
  const legUpdates: D1PreparedStatement[] = [];
  for (const o of legs) {
    const opposite = o.currency === row.currency && o.currency === currency && o.amount === -row.amount;
    const sameDate = o.occurred_at.slice(0, 10) === row.occurred_at.slice(0, 10);
    // Data e ora dell'altro lato cambiano solo se è cambiata quella di questo lato: cambiare l'importo non sposta
    // l'accredito delle 22:00 alle 06:00 dell'uscita (caso 295). Stesso istante: segue; stesso giorno: cambia il giorno,
    // l'ora resta la sua.
    const moved = occurred !== row.occurred_at;
    const when = !moved || !sameDate ? o.occurred_at : o.occurred_at === row.occurred_at ? occurred : `${occurred.slice(0, 10)}${o.occurred_at.slice(10)}`;
    if (opposite && (amount !== row.amount || currency !== row.currency || when.slice(0, 10) !== o.occurred_at.slice(0, 10))) {
      // L'altro lato tiene il suo cambio salvato se resta nella stessa valuta e nello stesso giorno (caso 338: −65/+70 €
      // diventava −65/+65 €); altrimenti prende quello di questo lato.
      const oRate = o.fx_rate ?? (o.amount && o.amount_eur && o.currency !== 'EUR' ? o.amount_eur / o.amount : null);
      // Il cambio dell'altro lato vale anche quando questo lato non ce l'ha: prima il suo controvalore veniva azzerato
      // e i soldi sparivano dal saldo (S3, audit del 12 dic di Codex: un conto da 70 € andava a 0). In quel caso lo
      // stato dell'altro lato resta il suo: ha un cambio, non è «senza cambio» come questo.
      const keepOwn = currency === o.currency && when.slice(0, 10) === o.occurred_at.slice(0, 10) && oRate;
      const legFx = keepOwn
        ? { amount_eur: currency === 'EUR' ? -amount : roundMilli(-amount * oRate, 'EUR'), fx_rate: currency === 'EUR' ? 1 : oRate, fx_date: o.fx_date ?? o.occurred_at.slice(0, 10) }
        : { amount_eur: -(fx?.amount_eur ?? 0), fx_rate: fx?.fx_rate ?? null, fx_date: fx?.fx_date ?? null };
      const legState = keepOwn && !fx ? '' : ', status = ?8, review_reason = ?9';
      legUpdates.push(db.prepare(`UPDATE transactions SET amount = ?1, currency = ?2, amount_eur = ?3, fx_rate = ?4, fx_date = ?5, occurred_at = ?6, occurred_utc = ?7${legState}, updated_at = ?10
                  WHERE id = ?11 AND user_id = ?12 AND deleted_at IS NULL`)
        .bind(-amount, currency, legFx.amount_eur, legFx.fx_rate, legFx.fx_date, when, toUtc(when), status, reasons.join(' · ') || null, nowIso(), o.id, userId));
    } else if (when !== o.occurred_at) {
      // Cambiata solo l'ora (o un lato non opposto): l'altro lato si sposta e tiene importo, controvalore e cambio suoi
      // (caso 338: −65/+70 € diventava −65/+65 €).
      legUpdates.push(db.prepare('UPDATE transactions SET occurred_at = ?, occurred_utc = ?, updated_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL')
        .bind(when, toUtc(when), nowIso(), o.id, userId));
    }
  }
  if (moveName && row.transfer_group) {
    legUpdates.push(db.prepare('UPDATE transactions SET merchant = ?, updated_at = ? WHERE user_id = ? AND transfer_group = ? AND id <> ? AND merchant = ? AND deleted_at IS NULL')
      .bind(moveName.to, nowIso(), userId, row.transfer_group, id, moveName.from));
  }
  try {
    await db.batch([ownUpdate, abortUnlessChanged(db), ...legUpdates]);
  } catch (e) {
    if (/overflow/i.test(String(e))) throw new HttpError(409, 'Il movimento è cambiato nel frattempo: riaprilo e riprova');
    throw e;
  }
  // La spesa usata per calcolare il ricarico della carta non è più quella misurata: il collegamento si toglie (caso 57).
  // Lo stesso quando la spesa passa a un'altra carta: la carta di prima rimandava a un acquisto non più suo (C57, 19 dic).
  const cardChanged = b.card !== undefined && (b.card?.trim() || null) !== (row.card ?? null);
  if (moneyChanged || cardChanged) await db.prepare('UPDATE card_settings SET sample_tx_id = NULL WHERE user_id = ? AND sample_tx_id = ?').bind(userId, id).run();
  // Anche riconfermando lo stesso importo: «Separatore ambiguo» si chiude sui due lati.
  const sameMoney = !moneyChanged || (amount === row.amount && currency === row.currency && occurred === row.occurred_at);
  if (sameMoney && row.transfer_group && reason !== row.review_reason) {
    await db.prepare('UPDATE transactions SET review_reason = ?, status = ?, updated_at = ? WHERE user_id = ? AND transfer_group = ? AND id <> ? AND deleted_at IS NULL')
      .bind(reason, status, nowIso(), userId, row.transfer_group, id).run();
  }
  if (b.labels) {
    let names = b.labels;
    if (labelBase) {
      const key = (l: string) => foldSearch(l.trim());
      const now = (await db.prepare('SELECT l.name FROM transaction_labels tl JOIN labels l ON l.id = tl.label_id WHERE tl.transaction_id = ?').bind(id).all<{ name: string }>()).results.map((r) => r.name);
      const [was, wanted] = [new Set(labelBase.map(key)), new Set(names.map(key))];
      names = [...now.filter((l) => !was.has(key(l)) || wanted.has(key(l))), ...names.filter((l) => !was.has(key(l)) && !now.some((n) => key(n) === key(l)))];
    }
    // Sostituzione intera in un batch solo: due schede che cambiano le etichette insieme non ne lasciano l'unione (caso 281).
    await db.batch([db.prepare('DELETE FROM transaction_labels WHERE transaction_id = ?').bind(id), ...labelStmts(db, userId, id, names)]);
  }
  // Carta o conto di un movimento catturato: Ledgy li ricorda per le notifiche successive della stessa fonte
  // e li mette anche ai movimenti già arrivati da lì. Il conto che riceve un prelievo non è la fonte dei pagamenti (caso 53).
  const receiving = row.type === 'transfer' && row.amount > 0;
  const learnAccount = b.account_id !== undefined && b.account_id !== row.account_id && !receiving;
  let source: { card: string | null; applied: number } | null = null;
  if (row.capture_id && (b.card !== undefined || learnAccount)) {
    const cap = await db.prepare('SELECT app, title, device_id, text FROM captures WHERE id = ? AND user_id = ?').bind(row.capture_id, userId).first<{ app: string | null; title: string | null; device_id: string | null; text: string | null }>();
    const key = cap ? sourceKey(cap.app, cap.title) : null;
    if (key) source = await learnSource(db, userId, key, b.card, learnAccount ? b.account_id : undefined, row.card);
    // Anche per il solo telefono da cui è arrivata: vince sulla scelta generale della stessa banca (caso 253).
    if (cap?.device_id && learnAccount) {
      const dk = `dev:${cap.device_id}|${titleKey(cap.app, cap.title) ?? key}`;
      await db.prepare(`INSERT INTO capture_sources (user_id, key, card, account_id, updated_at) VALUES (?, ?, NULL, ?, ?)
          ON CONFLICT (user_id, key) DO UPDATE SET account_id = excluded.account_id, updated_at = excluded.updated_at`).bind(userId, dk, b.account_id ?? null, nowIso()).run();
    }
    // E per la carta scritta nella notifica (caso 300: 1111 → Personale, 2222 → Lavoro sullo stesso iPhone).
    const ending = cardEnding(cap?.text);
    if (ending && learnAccount && cap) {
      const ck = `card:${titleKey(cap.app, cap.title) ?? key}|${ending}`;
      await db.prepare(`INSERT INTO capture_sources (user_id, key, card, account_id, updated_at) VALUES (?, ?, NULL, ?, ?)
          ON CONFLICT (user_id, key) DO UPDATE SET account_id = excluded.account_id, updated_at = excluded.updated_at`).bind(userId, ck, b.account_id ?? null, nowIso()).run();
    }
  }
  // Il movimento stesso prende sempre la carta scelta: senza titolo né app la fonte non si può ricordare, e un titolo con
  // spazi o lettere accentate maiuscole non corrisponde alla chiave in SQL (audit Fable del 9 dic: la scelta spariva).
  const card = source ? source.card : b.card?.trim().slice(0, 60) || null;
  if (b.card !== undefined) {
    await db.prepare(`UPDATE transactions SET card = ? WHERE id = ? AND user_id = ?${unchanged.has('card') ? ' AND card IS ?' : ''}`)
      .bind(card, id, userId, ...(unchanged.has('card') ? [unchanged.get('card')] : [])).run();
  }
  // Campi che l'altro dispositivo ha cambiato proprio durante questa scrittura: restano i suoi, e la risposta lo dice.
  if (unchanged.size) {
    const saved = await db.prepare('SELECT merchant, note, card FROM transactions WHERE id = ? AND user_id = ?').bind(id, userId).first<Record<string, string | null>>();
    const wanted: Record<string, unknown> = { merchant: b.merchant, note: b.note, card };
    for (const k of unchanged.keys()) if (saved && (saved[k] ?? null) !== (wanted[k] ?? null)) conflicts[k] = saved[k];
  }
  const merchant = b.merchant !== undefined ? b.merchant : row.merchant;
  // Categoria cambiata: quante altre spese (o entrate) dello stesso negozio hanno una categoria diversa (caso 116: stesso tipo).
  let others = 0;
  if (category && category !== row.category_id && merchant) {
    const r = await db
      // Senza le quote delle spese divise: «/recategorize» non le tocca (U37).
      .prepare('SELECT COUNT(*) AS n FROM transactions WHERE user_id = ? AND merchant = ? COLLATE NOCASE AND id <> ? AND type = ? AND deleted_at IS NULL AND split_group IS NULL AND (category_id IS NULL OR category_id <> ?)')
      .bind(userId, merchant, id, type, category).first<{ n: number }>();
    others = r?.n ?? 0;
  }
  return c.json({ ok: true, others, merchant: 'merchant' in conflicts ? conflicts.merchant : merchant, source, status, review_reason: reason, ...(Object.keys(conflicts).length ? { conflicts } : {}) });
});

/** Categoria chiesta all'AI (Gemini, poi NanoGPT), con una ricerca sul web del negozio: la propone, la salva l'app. */
transactionsApi.post('/:id/ai', async (c) => {
  const userId = uid(c);
  const row = await c.env.DB.prepare('SELECT * FROM transactions WHERE id = ? AND user_id = ?').bind(c.req.param('id'), userId).first<TxRow>();
  if (!row) notFound();
  const cap = row.capture_id ? await c.env.DB.prepare('SELECT title, text FROM captures WHERE id = ? AND user_id = ?').bind(row.capture_id, userId).first<{ title: string | null; text: string }>() : null;
  let r;
  try {
    r = await aiCategory(c.env, userId, { merchant: row.merchant ?? row.merchant_raw, text: cap ? `${cap.title ?? ''} ${cap.text}` : row.note, amount_eur: row.amount_eur, currency: row.currency, kind: kindOf(row.type) });
  } catch (e) {
    throw new HttpError(400, aiMessage(e));
  }
  if (!r) bad("L'AI non ha trovato una categoria adatta");
  return c.json(r);
});

/** Mette la stessa categoria a tutte le spese di un negozio (dopo una correzione). */
transactionsApi.post('/recategorize', async (c) => {
  const raw = await body<{ merchant?: unknown; category_id?: unknown }>(c);
  const b = { merchant: text(raw.merchant, 200, 'Negozio e categoria sono obbligatori'), category_id: text(raw.category_id, 120, 'Negozio e categoria sono obbligatori') };
  const userId = uid(c);
  await checkOwned(c.env.DB, 'categories', b.category_id, userId);
  const nature = await defaultNature(c.env.DB, uid(c), b.category_id);
  // Solo i movimenti dello stesso tipo della categoria (caso 116: un rimborso non prende la categoria di una spesa).
  // Il cambio mancante resta da rivedere (caso 39). Le quote di una spesa divisa restano come le ha divise l'utente (U37).
  const r = await c.env.DB
    .prepare(`UPDATE transactions SET category_id = ?, nature = COALESCE(?, nature), updated_at = ?,
                status = CASE WHEN status = 'review' AND duplicate_of IS NULL AND NOT (${fxMissingSql()})
                  AND instr(COALESCE(review_reason, ''), '${AMBIGUOUS}') = 0 AND instr(COALESCE(review_reason, ''), '${ARCHIVED_TARGET}') = 0 THEN 'confirmed' ELSE status END,
                review_reason = CASE WHEN status = 'review' AND duplicate_of IS NULL AND instr(COALESCE(review_reason, ''), '${AMBIGUOUS}') = 0
                  AND instr(COALESCE(review_reason, ''), '${ARCHIVED_TARGET}') = 0
                  THEN (CASE WHEN (${fxMissingSql()}) THEN '${FX_MISSING}' ELSE NULL END) ELSE review_reason END,
                review_choices = CASE WHEN status = 'review' AND duplicate_of IS NULL THEN NULL ELSE review_choices END
              WHERE user_id = ? AND merchant = ? COLLATE NOCASE AND deleted_at IS NULL AND split_group IS NULL AND (category_id IS NULL OR category_id <> ?)
                AND type = (SELECT CASE WHEN kind = 'income' THEN 'income' ELSE 'expense' END FROM categories WHERE id = ? AND user_id = ?) RETURNING 1`)
    .bind(b.category_id, nature, nowIso(), userId, b.merchant.trim(), b.category_id, b.category_id, userId)
    .all();
  return c.json({ changed: r.results.length });
});

transactionsApi.delete('/:id', async (c) => {
  const db = c.env.DB;
  const u = uid(c);
  const now = nowIso();
  // Spesa eliminata dalla sua riga provvisoria (`attesa-<client_id>`) senza sapere se il server l'aveva già registrata
  // (risposta persa): si toglie quella arrivata e si segna come scartata, così un invio che arriva dopo non la rimette
  // (audit del 10 dic, D03: «Movimento eliminato» e sul server restavano −17 €).
  const held = /^attesa-([A-Za-z0-9-]{8,64})$/.exec(c.req.param('id'));
  let id = c.req.param('id');
  if (held) {
    // Prima il segno, poi la ricerca (non insieme): un invio che scrive in mezzo o trova il segno e si scarta, o è già
    // scritto e la ricerca lo trova. Insieme, la ricerca poteva passare prima dell'invio e il segno dopo.
    await db.prepare('INSERT OR IGNORE INTO capture_claims (user_id, hash, created_at) VALUES (?, ?, ?)').bind(u, `${WIPED_CLIENT}${held[1]}`, now).run();
    const live = await db.prepare('SELECT id FROM transactions WHERE user_id = ? AND external_id = ? AND deleted_at IS NULL').bind(u, `app:${held[1]}`).first<{ id: string }>();
    if (!live) return c.json({ ok: true, deleted: false });
    id = live.id;
  }
  const row = await db.prepare('SELECT transfer_group, split_group FROM transactions WHERE id = ? AND user_id = ?').bind(id, u).first<{ transfer_group: string | null; split_group: string | null }>();
  // Una quota di una spesa divisa: le altre quote restano, quindi la copia esclusa della ricevuta resta una copia e passa
  // a puntare a una quota rimasta (caso 206: la copia da 100 € tornava attiva accanto ai 40 €). La quota rimasta si
  // sceglie dentro la stessa scrittura, non prima: due eliminazioni insieme delle ultime quote si vedono a vicenda e
  // la copia torna una spesa a sé (caso 339: puntava a una quota appena tolta e spariva dai saldi).
  // Eliminata dalla riga provvisoria: l'utente toglie la spesa che aveva appena scritto, non una delle sue quote. La
  // divisione gliel'ha data il server (la rata che la spesa vera sostituisce era divisa), quindi vanno via tutte le
  // quote: prima ne restava una, con i suoi soldi nei saldi (audit del 13 dic: −15 € dopo «Elimina»). Una quota vera
  // si elimina sempre dal suo id, non da `attesa-…`.
  if (row?.split_group && !row.transfer_group && !held) {
    const alive = 'SELECT s.id FROM transactions s WHERE s.user_id = ? AND s.split_group = ? AND s.deleted_at IS NULL ORDER BY s.created_at, s.id LIMIT 1';
    await db.batch([
      db.prepare('UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE id = ? AND user_id = ?').bind(now, now, id, u),
      db.prepare(`UPDATE transactions SET duplicate_of = (${alive}),
                  review_reason = CASE WHEN EXISTS (${alive}) THEN review_reason ELSE ${orphanReason()} END,
                  updated_at = ? WHERE user_id = ? AND deleted_at IS NULL
                  AND duplicate_of IN (SELECT id FROM transactions WHERE user_id = ? AND split_group = ? AND deleted_at IS NOT NULL)`)
        .bind(u, row.split_group, u, row.split_group, now, u, u, row.split_group),
      db.prepare('UPDATE card_settings SET sample_tx_id = NULL WHERE user_id = ? AND sample_tx_id = ?').bind(u, id),
    ]);
    return c.json({ ok: true });
  }
  await db.batch([
    // Un prelievo è una coppia: se ne togli un lato sparisce anche l'altro, il patrimonio non cambia (caso 42).
    row?.transfer_group
      ? db.prepare('UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE user_id = ? AND transfer_group = ? AND deleted_at IS NULL').bind(now, now, u, row.transfer_group)
      : row?.split_group
        ? db.prepare('UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE user_id = ? AND split_group = ? AND deleted_at IS NULL').bind(now, now, u, row.split_group)
        : db.prepare('UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE id = ? AND user_id = ?').bind(now, now, id, u),
    // Chi era segnato come suo doppione non può più essere "unito" a lui: resta da rivedere come spesa a sé (caso 105).
    // Per un prelievo vale per entrambi i lati: la copia punta all'addebito anche se si elimina l'accredito (caso 195).
    row?.transfer_group || row?.split_group
      ? db.prepare(`UPDATE transactions SET duplicate_of = NULL, review_reason = ${orphanReason()}, updated_at = ?
                WHERE user_id = ? AND deleted_at IS NULL AND duplicate_of IN (SELECT id FROM transactions WHERE user_id = ? AND ${row.transfer_group ? 'transfer_group' : 'split_group'} = ?)`)
        .bind(now, u, u, row.transfer_group ?? row.split_group)
      : db.prepare(`UPDATE transactions SET duplicate_of = NULL, review_reason = ${orphanReason()}, updated_at = ?
                WHERE user_id = ? AND duplicate_of = ? AND deleted_at IS NULL`).bind(now, u, id),
    db.prepare('UPDATE card_settings SET sample_tx_id = NULL WHERE user_id = ? AND sample_tx_id = ?').bind(u, id),
  ]);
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
  const row = await liveTx(db, userId, id);
  if (!row) notFound();
  const parts = b.parts ?? [];
  if (!Array.isArray(parts) || parts.some((p) => !p || typeof p !== 'object')) bad('Parti non valide');
  for (const p of parts) p.category_id = optText(p.category_id, 120, 'Categoria') ?? null;
  const amounts = parts.map((p) => partAmount(p.amount, row.currency));
  // Ogni categoria si controlla una volta, non una per quota (dieci quote nella stessa categoria: 30 letture, ora 3).
  const chosen = [...new Set(parts.map((p) => p.category_id ?? null))];
  for (const cat of chosen) await checkOwned(db, 'categories', cat, userId);
  // Ogni parte nel tipo del movimento: una quota di spesa in «Stipendio» era confermata così (U06).
  for (const cat of chosen) await checkKind(db, userId, cat, row.type);
  const ids = await splitTransaction(db, userId, row, parts.map((p, i) => ({ amount: amounts[i], category_id: p.category_id ?? null })));
  return c.json({ ids, split_group: row.split_group ?? row.id });
});

/**
 * L'importo di una quota mandato dal browser: un numero vero, o un testo di sole cifre con una virgola o un punto
 * decimale («12,50»). `true`, `[1]` e «0x1» valevano 1 e la divisione passava (C2, PR 19 ripresa il 20 dic 2026).
 */
function partAmount(v: unknown, currency: string): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+(?:[.,]\d+)?$/.test(v.trim()) ? Number(v.trim().replace(',', '.')) : NaN;
  if (!Number.isFinite(n) || n <= 0 || n > MAX_AMOUNT) bad('Ogni parte deve avere un importo');
  return roundMilli(toMilli(n), currency);
}

/** Divide un movimento in parti (importi in millesimi, positivi, nella sua valuta). Usata anche dalla rata sostituita (caso 187). */
export async function splitTransaction(db: D1Database, userId: string, row: TxRow, parts: Array<{ amount: number; category_id: string | null }>): Promise<string[]> {
  const { ids, stmts } = await splitStatements(db, userId, row, parts);
  try {
    await db.batch(stmts);
  } catch (e) {
    if (/overflow/i.test(String(e))) throw new HttpError(409, 'La spesa è cambiata nel frattempo: riaprila e riprova');
    throw e;
  }
  return ids;
}

/** Le istruzioni di una divisione, da mandare in un batch (anche insieme ad altre: la rata sostituita, caso 213). */
export async function splitStatements(db: D1Database, userId: string, row: TxRow, parts: Array<{ amount: number; category_id: string | null }>): Promise<{ ids: string[]; stmts: D1PreparedStatement[] }> {
  const id = row.id;
  if (row.type === 'transfer') bad('Gli spostamenti tra conti non si dividono');
  // Un possibile doppione si decide prima: dividerlo ne conterebbe le parti (caso 54).
  if (row.duplicate_of) bad('Prima decidi in Da rivedere se è un doppione, poi dividila');
  // Un importo letto con un separatore ambiguo (1.234 EUR) si decide prima: dividerlo confermerebbe le parti (caso 346).
  if (reasonList(row.review_reason).includes(AMBIGUOUS)) bad('Prima controlla l’importo (separatore ambiguo), poi dividila');
  if (parts.length < 2 || parts.length > 10) bad('Servono da 2 a 10 parti');
  const sign = row.amount < 0 ? -1 : 1;
  const amounts = parts.map((p) => p.amount);
  if (amounts.some((a) => !Number.isFinite(a) || a <= 0)) bad('Ogni parte deve avere un importo');
  if (amounts.reduce((a, x) => a + x, 0) !== Math.abs(row.amount)) bad('La somma delle parti deve essere uguale alla spesa');
  const natureOf = new Map<string | null, Promise<string | null>>();
  const natures = await Promise.all(parts.map((p) => {
    const cat = p.category_id ?? null;
    if (!natureOf.has(cat)) natureOf.set(cat, defaultNature(db, userId, cat));
    return natureOf.get(cat)!;
  }));
  // Euro in proporzione, in centesimi interi che sommano al totale e non cambiano mai segno (caso 56).
  const eurs = shareCents(row.amount_eur, amounts);
  const group = row.split_group ?? row.id;
  const now = nowIso();
  // Senza cambio le parti restano da rivedere: scegliere le categorie non dà il controvalore in euro (caso 172).
  const noFx = fxMissing(row) ? 1 : 0;
  // Il conto di ripiego da controllare resta da controllare su ogni parte (caso 341).
  const held = reasonList(row.review_reason).filter((r) => r === ARCHIVED_TARGET);
  const heldReason = [...(noFx ? [FX_MISSING] : []), ...held].join(' · ') || null;
  const hold = noFx || held.length ? 1 : 0;
  const stmts: D1PreparedStatement[] = [
    db.prepare(`UPDATE transactions SET amount = ?, amount_eur = ?, category_id = ?, nature = ?, split_group = ?,
                status = CASE WHEN ? THEN 'review' WHEN ? IS NOT NULL AND duplicate_of IS NULL THEN 'confirmed' ELSE status END,
                review_reason = CASE WHEN ? THEN ? WHEN ? IS NOT NULL AND duplicate_of IS NULL THEN NULL ELSE review_reason END, updated_at = ?
                WHERE id = ? AND user_id = ? AND deleted_at IS NULL AND amount = ? AND split_group IS ? AND updated_at = ?`)
      .bind(amounts[0] * sign, eurs[0], parts[0].category_id ?? null, natures[0], group, hold, parts[0].category_id ?? null, hold, heldReason, parts[0].category_id ?? null, now, id, userId,
        row.amount, row.split_group, row.updated_at),
    // Due divisioni simultanee: se la riga è già cambiata, l'intero gruppo si annulla (caso 55).
    abortUnlessChanged(db),
  ];
  const ids: string[] = [id];
  for (let i = 1; i < parts.length; i++) {
    const nid = newId('tx');
    ids.push(nid);
    stmts.push(
      db.prepare(`INSERT INTO transactions (id, user_id, type, account_id, amount, currency, amount_eur, fx_rate, fx_date, occurred_at, occurred_utc, merchant_raw, merchant,
                  note, category_id, nature, card, source, status, review_reason, place, lat, lng, split_group, capture_id, created_at, updated_at, country, phone_tz)
                  SELECT ?, user_id, type, account_id, ?, currency, ?, fx_rate, fx_date, occurred_at, occurred_utc, merchant_raw, merchant,
                  note, ?, ?, card, source, CASE WHEN ? OR ? IS NULL THEN 'review' ELSE 'confirmed' END, CASE WHEN ? THEN ? END, place, lat, lng, ?, capture_id, ?, ?, country, phone_tz
                  FROM transactions WHERE id = ? AND user_id = ?`)
        .bind(nid, amounts[i] * sign, eurs[i], parts[i].category_id ?? null, natures[i], hold, parts[i].category_id ?? null, hold, heldReason, group, now, now, id, userId),
      db.prepare('INSERT OR IGNORE INTO transaction_labels (transaction_id, label_id) SELECT ?, label_id FROM transaction_labels WHERE transaction_id = ?').bind(nid, id),
      db.prepare('INSERT OR IGNORE INTO trip_items (user_id, trip_id, transaction_id, mode) SELECT user_id, trip_id, ?, mode FROM trip_items WHERE transaction_id = ? AND user_id = ?').bind(nid, id, userId),
    );
  }
  stmts.push(db.prepare('UPDATE card_settings SET sample_tx_id = NULL WHERE user_id = ? AND sample_tx_id = ?').bind(userId, id));
  return { ids, stmts };
}

/** Riunisce una spesa divisa: torna un movimento solo, con la categoria della prima parte. */
transactionsApi.post('/:id/unsplit', async (c) => {
  const db = c.env.DB;
  const userId = uid(c);
  const row = await db.prepare('SELECT split_group FROM transactions WHERE id = ? AND user_id = ? AND deleted_at IS NULL').bind(c.req.param('id'), userId).first<{ split_group: string | null }>();
  if (!row?.split_group) bad('Questa spesa non è divisa');
  const parts = (await db.prepare(`SELECT id, amount, amount_eur, account_id, type, currency, fx_rate, fx_date, occurred_at, occurred_utc, updated_at FROM transactions
      WHERE user_id = ? AND split_group = ? AND deleted_at IS NULL ORDER BY created_at, id`)
    .bind(userId, row.split_group).all<{ id: string; amount: number; amount_eur: number; account_id: string | null; type: string; currency: string; fx_rate: number | null;
      fx_date: string | null; occurred_at: string; occurred_utc: string; updated_at: string }>()).results;
  // Riunita o svuotata da un altro dispositivo dopo la lettura qui sopra.
  if (!parts.length) throw new HttpError(409, 'La spesa è cambiata nel frattempo: riaprila e riprova');
  // Parti su conti o di tipi diversi: riunirle sposterebbe soldi tra i saldi o cambierebbe spese in entrate (caso 16).
  if (new Set(parts.map((p) => p.account_id ?? '')).size > 1) bad('Le parti sono su conti diversi: riportale sullo stesso conto prima di riunirle');
  if (new Set(parts.map((p) => p.type)).size > 1 || new Set(parts.map((p) => p.currency)).size > 1) bad('Le parti hanno tipi o valute diverse: correggile prima di riunirle');
  // Parti in giorni diversi: riunirle sposterebbe una spesa in un altro mese (caso 171).
  if (new Set(parts.map((p) => p.occurred_at.slice(0, 10))).size > 1) bad('Le parti hanno date diverse: riportale allo stesso giorno prima di riunirle');
  // Stesso giorno ma a cavallo di adesso (una quota alle 9, una alle 19, sono le 12): la spesa riunita prende l'ora di una
  // sola e il saldo di adesso, che non conta i movimenti futuri, cambierebbe (O3).
  const nowUtc = new Date().toISOString();
  if (new Set(parts.map((p) => p.occurred_utc > nowUtc)).size > 1) bad('Una parte ha un’ora futura e un’altra no: dai loro la stessa ora prima di riunirle');
  // Parti messe in viaggi diversi (o una sì e una no): riunirle cambierebbe la spesa del viaggio (caso 220).
  // Le parti si cercano con una sottoquery, non con l'elenco dei loro id: dividendo più volte una parte il gruppo cresce
  // oltre i 100 valori che D1 accetta per istruzione e «Riunisci» rispondeva 500 (audit del 12 dic 2026, secondo giro).
  const inGroup = 'SELECT id FROM transactions WHERE user_id = ? AND split_group = ? AND deleted_at IS NULL';
  const trips = (await db.prepare(`SELECT transaction_id, group_concat(trip_id || ':' || mode) AS t FROM (SELECT * FROM trip_items WHERE user_id = ? AND transaction_id IN (${inGroup}) ORDER BY trip_id) GROUP BY transaction_id`)
    .bind(userId, userId, row.split_group).all<{ transaction_id: string; t: string }>()).results;
  const tripOf = new Map(trips.map((r) => [r.transaction_id, r.t]));
  if (new Set(parts.map((p) => tripOf.get(p.id) ?? '')).size > 1) bad('Le parti sono in viaggi diversi: mettile nello stesso viaggio (o toglile) prima di riunirle');
  // Note o etichette diverse fra le parti: riunendo si perderebbero quelle delle altre (caso 249: «Rimborsabile» su €40).
  const extra = (await db.prepare(`SELECT t.id, COALESCE(t.note, '') AS note, COALESCE(t.country, '') AS country, (SELECT group_concat(label_id) FROM (SELECT label_id FROM transaction_labels WHERE transaction_id = t.id ORDER BY label_id)) AS labels
      , COALESCE(t.card, '') AS card, COALESCE(t.merchant, '') AS merchant FROM transactions t WHERE t.user_id = ? AND t.split_group = ? AND t.deleted_at IS NULL`).bind(userId, row.split_group)
    .all<{ id: string; note: string; country: string; card: string; merchant: string; labels: string | null }>()).results;
  if (new Set(extra.map((p) => p.note)).size > 1 || new Set(extra.map((p) => p.labels ?? '')).size > 1) {
    bad('Le parti hanno note o etichette diverse: rendile uguali (o toglile) prima di riunirle');
  }
  // Paesi scelti a mano diversi (Thailandia e Malesia): riunendo tutto andrebbe al primo (caso 322).
  if (new Set(extra.map((p) => p.country)).size > 1) bad('Le parti hanno paesi diversi: scegli lo stesso paese (o «Decide Ledgy») prima di riunirle');
  // Carte diverse (60 € con la A, 40 € con la B): riunendo tutto andava alla prima e la B spariva da Carte (audit del 10 dic, D12).
  if (new Set(extra.map((p) => p.card)).size > 1) bad('Le parti sono su carte diverse: scegli la stessa carta prima di riunirle');
  // Negozi diversi (una quota rinominata «Libreria»): riunendo tutto tornava al primo nome senza dirlo (audit del 19 dic 2026, C249).
  if (new Set(extra.map((p) => p.merchant.trim().toLowerCase())).size > 1) bad('Le parti hanno negozi diversi: dai loro lo stesso nome prima di riunirle');
  const keep = parts.find((p) => p.id === row.split_group) ?? parts[0];
  const amount = parts.reduce((a, p) => a + p.amount, 0);
  // Una parte senza cambio: il totale in euro non si conosce, resta da rivedere (caso 171: −100 CHF confermati a −63 €).
  const unknown = parts.some((p) => fxMissing(p));
  const eur = unknown ? 0 : parts.reduce((a, p) => a + p.amount_eur, 0);
  const rate = unknown ? null : keep.currency === 'EUR' ? 1 : new Set(parts.map((p) => p.fx_rate)).size === 1 ? keep.fx_rate : amount ? eur / amount : keep.fx_rate;
  const now = nowIso();
  // Una parte cambiata nel frattempo da un altro dispositivo: la riunione si annulla intera (caso 177: 110 diventava 100).
  const abort = abortUnlessChanged(db);
  // L'addebito della carta scritto su una parte valeva per quella parte: sulla spesa riunita (o su una parte tolta) non è
  // più un campione valido, come quando si cambia l'importo (caso 347). Il ricarico stimato resta.
  // Una quota messa in un viaggio (o tolta) da un altro dispositivo dopo il controllo sopra: le voci di viaggio del gruppo
  // non sono più quelle lette e la riunione si annulla, come per una parte cambiata (O2).
  const tripRows = trips.reduce((n, r) => n + r.t.split(',').length, 0);
  const stmts = [
    db.prepare(`SELECT CASE WHEN (SELECT COUNT(*) FROM trip_items WHERE user_id = ? AND transaction_id IN (${inGroup})) = ? THEN 1 ELSE abs(-9223372036854775808) END`)
      .bind(userId, userId, row.split_group, tripRows),
    // Prima delle modifiche: dopo, nessuna riga ha più questo `split_group` e la sottoquery non troverebbe niente.
    db.prepare(`UPDATE card_settings SET sample_tx_id = NULL WHERE user_id = ? AND sample_tx_id IN (${inGroup})`).bind(userId, userId, row.split_group),
    // La copia di una ricevuta (possibile doppione) legata a una quota che ora sparisce passa alla spesa riunita:
    // restava appesa a un movimento eliminato, senza originale da unire, e togliendo la spesa riunita il pagamento
    // usciva dai totali (audit del 19 dic 2026, C339).
    db.prepare(`UPDATE transactions SET duplicate_of = ?, updated_at = ? WHERE user_id = ? AND deleted_at IS NULL AND duplicate_of IN (${inGroup}) AND duplicate_of <> ?`)
      .bind(keep.id, now, userId, userId, row.split_group, keep.id),
    db.prepare(`UPDATE transactions SET amount = ?, amount_eur = ?, fx_rate = ?, split_group = NULL, updated_at = ?,
        status = CASE WHEN ? THEN 'review' ELSE status END, review_reason = CASE WHEN ? THEN '${FX_MISSING}' ELSE review_reason END
        WHERE id = ? AND user_id = ? AND deleted_at IS NULL AND amount = ? AND updated_at = ?`)
      .bind(amount, eur, rate, now, unknown ? 1 : 0, unknown ? 1 : 0, keep.id, userId, keep.amount, keep.updated_at),
    abort,
    ...parts.filter((p) => p.id !== keep.id).flatMap((p) => [
      db.prepare('UPDATE transactions SET deleted_at = ?, split_group = NULL, updated_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL AND amount = ? AND updated_at = ?')
        .bind(now, now, p.id, userId, p.amount, p.updated_at),
      abort,
    ]),
  ];
  try {
    await db.batch(stmts);
  } catch (e) {
    if (/overflow/i.test(String(e))) throw new HttpError(409, 'Una parte è cambiata nel frattempo: riaprila e riprova');
    throw e;
  }
  return c.json({ id: keep.id });
});

/**
 * Conferma un movimento da rivedere, con la categoria scelta. Risolve solo i motivi che la scelta risolve: un cambio
 * mancante resta (si ricalcola se ora c'è) e un possibile doppione resta finché non si sceglie unisci o tieni (caso 39).
 */
transactionsApi.post('/:id/confirm', async (c) => {
  const id = c.req.param('id');
  const db = c.env.DB;
  const u = uid(c);
  type Confirmation = { category_id?: string | null; review?: { amount: number; currency: string; occurred_at: string } };
  const b = await body<Confirmation>(c).catch(() => ({}) as Confirmation);
  b.category_id = optText(b.category_id, 120, 'Categoria');
  const row = await liveTx(db, u, id);
  if (!row) notFound();
  if (b.review) {
    if (
      row.amount !== b.review.amount ||
      row.currency !== b.review.currency ||
      row.occurred_at !== b.review.occurred_at ||
      row.duplicate_of ||
      row.split_group ||
      row.type !== 'expense' ||
      !b.category_id
    )
      throw new HttpError(409, 'Spesa cambiata. Ricontrolla la giornata.');
    if (row.category_id === b.category_id) return c.json({ ok: true, status: row.status });
    if (row.category_id || row.status !== 'review') throw new HttpError(409, 'Spesa già classificata.');
  }
  await checkOwned(db, 'categories', b.category_id, u);
  // Un prelievo o un giroconto non ha categoria: quella mandata da un'app di prima si ignora.
  if (row.type === 'transfer') b.category_id = undefined;
  const category = b.category_id ?? row.category_id;
  // Un'entrata prende solo categorie di entrata e una spesa solo di spesa (caso 107).
  await checkKind(db, u, b.category_id, row.type);
  const nature = row.nature ?? (await defaultNature(db, u, category));
  // «La riga è cambiata in Wallet: controlla la divisione» si chiude qui, e solo qui: confermare questo movimento è
  // dire «ho controllato». Prima la conferma rispondeva 200 e il motivo restava per sempre, con il conto fuori
  // dall'allineamento dei saldi (audit del 19 dic 2026). La conferma in blocco non lo chiude (sotto).
  let reasons = reasonList(row.review_reason).filter((r) => !SOLVED_BY_CATEGORY(r) && r !== WALLET_CHANGED);
  // Un prelievo senza il conto da cui esce non si conferma scegliendo una categoria (caso 170).
  if (row.type === 'transfer' && row.transfer_group && !reasons.includes(PICK_SOURCE)
    && await db.prepare('SELECT 1 FROM transactions WHERE user_id = ? AND transfer_group = ? AND amount < 0 AND account_id IS NULL AND deleted_at IS NULL').bind(u, row.transfer_group).first()) {
    reasons.push(PICK_SOURCE);
  }
  let fx: { amount_eur: number; fx_rate: number | null; fx_date: string | null } | null = null;
  if (fxMissing(row)) {
    fx = await convertToEur(db, row.amount, row.currency, row.occurred_at);
    if (fx) reasons = reasons.filter((r) => !r.startsWith(FX_MISSING));
    else if (!reasons.some((r) => r.startsWith(FX_MISSING))) reasons.push(FX_MISSING);
  } else reasons = reasons.filter((r) => !r.startsWith(FX_MISSING));
  if (row.duplicate_of && !reasons.includes(DUPLICATE)) reasons.push(DUPLICATE);
  const status = reasons.length ? 'review' : 'confirmed';
  // Solo se importo, valuta, tipo e data sono ancora quelli letti: un'altra scheda che li cambia nel frattempo non si
  // ritrova un controvalore calcolato sui dati vecchi (caso 269: −200 CHF confermati a −€100).
  const done = await db
    .prepare(`UPDATE transactions SET status = ?, category_id = ?, nature = ?, review_reason = ?, review_choices = NULL,
              amount_eur = COALESCE(?, amount_eur), fx_rate = COALESCE(?, fx_rate), fx_date = COALESCE(?, fx_date), updated_at = ? WHERE id = ? AND user_id = ?
              AND deleted_at IS NULL AND amount = ? AND currency = ? AND type = ? AND occurred_at = ? AND updated_at = ? RETURNING 1`)
    .bind(status, category, nature, reasons.join(' · ') || null, fx?.amount_eur ?? null, fx?.fx_rate ?? null, fx?.fx_date ?? null, nowIso(), id, u,
      row.amount, row.currency, row.type, row.occurred_at, row.updated_at)
    .all();
  if (!done.results.length) throw new HttpError(409, 'Il movimento è cambiato nel frattempo: riaprilo e riprova');
  return c.json({ ok: true, status, review_reason: reasons.join(' · ') || null });
});

/**
 * «Unisci» e «Sono due» valgono per tutto il gruppo: i due lati di un prelievo (caso 51) e le quote di una spesa già
 * divisa, che la stessa ricevuta registrata due volte marca per intero (G2, audit del 12 dic di Codex).
 */
const groupCol = (row: { transfer_group: string | null; split_group: string | null }) =>
  row.transfer_group ? 'transfer_group = ?' : row.split_group ? 'split_group = ?' : 'id = ?';
const groupKey = (row: { transfer_group: string | null; split_group: string | null }, id: string) => row.transfer_group ?? row.split_group ?? id;

/** Doppione: elimina questo movimento e tiene l'originale (solo se l'originale c'è ancora, caso 105). */
transactionsApi.post('/:id/merge', async (c) => {
  const id = c.req.param('id');
  const db = c.env.DB;
  const u = uid(c);
  const row = await db.prepare('SELECT duplicate_of, transfer_group, split_group FROM transactions WHERE id = ? AND user_id = ? AND deleted_at IS NULL').bind(id, u).first<{ duplicate_of: string | null; transfer_group: string | null; split_group: string | null }>();
  if (!row?.duplicate_of) bad('Questo movimento non è segnato come doppione');
  const now = nowIso();
  // Copia di una copia già unita: l'originale è quello a cui era stata unita (caso 208: tre copie, la terza dava 409).
  let original = row.duplicate_of;
  for (let i = 0; i < 5; i++) {
    const o = await db.prepare('SELECT deleted_at, duplicate_of FROM transactions WHERE id = ? AND user_id = ?').bind(original, u).first<{ deleted_at: string | null; duplicate_of: string | null }>();
    if (!o?.deleted_at || !o.duplicate_of) break;
    original = o.duplicate_of;
  }
  // L'originale deve esserci ancora nell'istante della cancellazione: si controlla nella stessa istruzione.
  const [done] = await db.batch([
    db.prepare(`UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE user_id = ? AND deleted_at IS NULL AND duplicate_of IS NOT NULL
      AND ${groupCol(row)}
      AND EXISTS (SELECT 1 FROM transactions o WHERE o.id = ? AND o.user_id = ? AND o.deleted_at IS NULL) RETURNING 1`)
      .bind(now, now, u, groupKey(row, id), original, u),
    // Le altre copie che puntavano a questa passano all'originale.
    db.prepare(`UPDATE transactions SET duplicate_of = ?, updated_at = ? WHERE user_id = ? AND deleted_at IS NULL AND duplicate_of = ?
      AND EXISTS (SELECT 1 FROM transactions o WHERE o.id = ? AND o.user_id = ? AND o.deleted_at IS NULL)`).bind(original, now, u, id, original, u),
  ]);
  if (!done.results.length) throw new HttpError(409, "L'originale non c'è più: tieni questo movimento come spesa a sé");
  return c.json({ ok: true, kept: original });
});

/** Non è un doppione: resta come movimento a sé, da rivedere solo se manca ancora qualcosa. */
transactionsApi.post('/:id/not-duplicate', async (c) => {
  const id = c.req.param('id');
  const db = c.env.DB;
  const u = uid(c);
  const row = await liveTx(db, u, id);
  if (!row) notFound();
  const reasons = reasonList(row.review_reason).filter((r) => r !== DUPLICATE && !r.startsWith('Il movimento di cui'));
  if (fxMissing(row) && !reasons.some((r) => r.startsWith(FX_MISSING))) reasons.push(FX_MISSING);
  if (row.type !== 'transfer' && !row.category_id && !reasons.length) reasons.push(hasChoices(row.review_choices) ? ASK_CATEGORY : NO_CATEGORY);
  const ready = !reasons.length;
  // Un prelievo resta un prelievo: si libera tutta la coppia (caso 51).
  // Solo se è ancora un possibile doppione: «Sono due» e «Unisci» scelti insieme su due dispositivi non riescono entrambi
  // (caso 284: l'utente vedeva €80 mai contati).
  const kept = await db
    .prepare(`UPDATE transactions SET duplicate_of = NULL, status = ?, review_reason = ?, updated_at = ? WHERE user_id = ? AND ${groupCol(row)}
              AND deleted_at IS NULL AND (duplicate_of IS NOT NULL OR id = ?) RETURNING 1`)
    .bind(ready ? 'confirmed' : 'review', reasons.join(' · ') || null, nowIso(), u, groupKey(row, id), row.duplicate_of ? '' : id)
    .all();
  if (!kept.results.length) throw new HttpError(409, 'Questo movimento è già stato deciso su un altro dispositivo: ricarica Da rivedere');
  return c.json({ ok: true, status: ready ? 'confirmed' : 'review' });
});

/**
 * Conferma in blocco i movimenti da rivedere che hanno già una categoria. Con `ids` solo quelli mostrati (caso 38);
 * un cambio mancante non si conferma così (caso 39).
 */
transactionsApi.post('/confirm-ready', async (c) => {
  const b = await body<{ ids?: unknown[] }>(c).catch(() => ({} as { ids?: unknown[] }));
  const ids = Array.isArray(b.ids) ? b.ids.filter((x): x is string => typeof x === 'string').slice(0, 1000) : null;
  const base = `UPDATE transactions SET status = 'confirmed', review_reason = NULL, updated_at = ? WHERE user_id = ? AND status = 'review' AND category_id IS NOT NULL
    AND duplicate_of IS NULL AND ${noChoicesSql()} AND deleted_at IS NULL AND NOT (${fxMissingSql()})
    AND instr(COALESCE(review_reason, ''), '${AMBIGUOUS}') = 0 AND instr(COALESCE(review_reason, ''), '${ARCHIVED_TARGET}') = 0
    AND instr(COALESCE(review_reason, ''), '${WALLET_CHANGED}') = 0
    AND NOT (transfer_group IS NOT NULL AND EXISTS (SELECT 1 FROM transactions o WHERE o.user_id = transactions.user_id AND o.transfer_group = transactions.transfer_group
      AND o.amount < 0 AND o.account_id IS NULL AND o.deleted_at IS NULL))`;
  let confirmed = 0;
  if (ids) {
    for (const part of groupsOf(ids)) {
      confirmed += (await c.env.DB.prepare(`${base} AND id IN (${placeholders(part)}) RETURNING 1`).bind(nowIso(), uid(c), ...part).all()).results.length;
    }
  } else confirmed = (await c.env.DB.prepare(`${base} RETURNING 1`).bind(nowIso(), uid(c)).all()).results.length;
  return c.json({ confirmed });
});
