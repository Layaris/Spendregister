import type { Context } from 'hono';
import { DEFAULT_TIMEZONE, isDay, zonedIso } from '../shared/time';

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  /** Solo per i test: tassi fissi, es. "IDR:0.00005,SGD:0.7". */
  FX_FIXED?: string;
  /** Solo per i test: indirizzi finti delle API dell'AI, JSON {"gemini": "…", "nanogpt": "…"}. */
  AI_ENDPOINTS?: string;
  /** Solo per i test: indirizzo finto dell'API di Wallet (es. http://127.0.0.1:8798/wallet/v1/api). */
  WALLET_API?: string;
  /** Solo per le prove: conta le righe lette da D1 (intestazione x-d1-rows). */
  D1_ROWS?: string;
  /** Solo per i test: una notifica con questo testo fa finta che il database non risponda. */
  TEST_DB_DOWN?: string;
  /** Solo per i test: accetta iscrizioni alle notifiche su http (servizio di push finto). */
  PUSH_HTTP?: string;
  /** Solo per i test: limiti agli ospiti nuovi "per rete all'ora,al giorno in tutto" (es. "1000,100000"). */
  GUEST_LIMITS?: string;
  /** Solo per i test: righe che le operazioni grandi possono scrivere al giorno (di base 60.000). */
  WRITE_BUDGET?: string;
}

export async function getSetting(db: D1Database, key: string): Promise<string | null> {
  const row = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>();
  return row?.value ?? null;
}

/** Fuso orario dell'account. */
export async function getTimeZone(db: D1Database, userId: string): Promise<string> {
  const row = await db.prepare('SELECT timezone FROM users WHERE id = ?').bind(userId).first<{ timezone: string }>();
  return row?.timezone ?? DEFAULT_TIMEZONE;
}

export type AppEnv = { Bindings: Env; Variables: { userId: string } };
export type AppContext = Context<AppEnv>;

/** L'account della richiesta (impostato dal controllo della sessione). */
export const uid = (c: AppContext): string => c.get('userId');

/** Il giorno di «oggi» per la richiesta: quello mandato dall'app (`today`), altrimenti il giorno nel fuso del bilancio. */
export async function requestDay(c: AppContext): Promise<string> {
  const day = c.req.query('today');
  return isDay(day) ? day : zonedIso(new Date(), await getTimeZone(c.env.DB, uid(c))).slice(0, 10);
}

export const nowIso = (): string => new Date().toISOString();

/** Il giorno di adesso in UTC (YYYY-MM-DD): cambi di oggi, limiti giornalieri, registro. */
export const utcToday = (): string => new Date().toISOString().slice(0, 10);

/** L'istante fra `days` giorni (prima di adesso se negativo), in ISO: scadenze e soglie delle pulizie. */
export const isoInDays = (days: number): string => new Date(Date.now() + days * 86400_000).toISOString();

/** I segnaposto «?,?,?» per un elenco in `IN (…)`. */
export const placeholders = (list: readonly unknown[]): string => list.map(() => '?').join(',');

export function newId(prefix = ''): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const s = [...bytes].map((b) => b.toString(36).padStart(2, '0')).join('').slice(0, 16);
  return prefix ? `${prefix}_${s}` : s;
}

export function randomToken(bytes = 24): string {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function bad(message: string): never {
  throw new HttpError(400, message);
}

export function notFound(message = 'Non trovato'): never {
  throw new HttpError(404, message);
}

export async function body<T>(c: AppContext): Promise<T> {
  let v: unknown;
  try {
    v = await c.req.json();
  } catch {
    bad('Il corpo della richiesta deve essere JSON');
  }
  // Ogni richiesta manda un oggetto: «null», un elenco o un numero davano un errore interno al primo campo letto.
  if (!v || typeof v !== 'object' || Array.isArray(v)) bad('Il corpo della richiesta deve essere un oggetto JSON');
  return v as T;
}

/** Testo obbligatorio scritto dal browser, senza spazi ai bordi e tagliato a `max`: vuoto o di un altro tipo è un errore chiaro (400). */
export function text(v: unknown, max: number, missing: string): string {
  if (typeof v !== 'string' || !v.trim()) bad(missing);
  return v.trim().slice(0, max);
}

/** Testo facoltativo: non indicato resta `undefined`, vuoto o null diventa null; un valore di un altro tipo è un errore (400). */
export function optText(v: unknown, max: number, what: string): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== 'string') bad(`${what} non valido`);
  return v.trim().slice(0, max) || null;
}

export function parseJson<T>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

/** «Nessuna scelta Chiedimi» in SQL: un backup può aver scritto «[]» dove la colonna vuole NULL (audit del 18 dic 2026). */
export const noChoicesSql = (alias = ''): string => {
  const p = alias ? `${alias}.` : '';
  return `(${p}review_choices IS NULL OR ${p}review_choices IN ('[]', 'null', ''))`;
};

/**
 * In SQL: movimento senza cambio (né tasso né controvalore), la stessa condizione di `fxMissing` in shared/review.ts.
 * `alias` è il nome della tabella nella query («t», «x»), se serve.
 */
export const fxMissingSql = (alias = ''): string => {
  const p = alias ? `${alias}.` : '';
  return `${p}currency <> 'EUR' AND ${p}fx_rate IS NULL AND ${p}amount <> 0 AND ${p}amount_eur = 0`;
};

/** Esegue più istruzioni in blocchi, nel limite di D1 per batch. */
export async function runBatch(db: D1Database, stmts: D1PreparedStatement[], size = 50): Promise<void> {
  for (let i = 0; i < stmts.length; i += size) await db.batch(stmts.slice(i, i + size));
}

/** Come `runBatch`, e conta le righe restituite (istruzioni con `RETURNING 1`: con i trigger `meta.changes` conta anche il registro). */
export async function runBatchCount(db: D1Database, stmts: D1PreparedStatement[], size = 50): Promise<number> {
  let n = 0;
  for (let i = 0; i < stmts.length; i += size) for (const res of await db.batch(stmts.slice(i, i + size))) n += res.results?.length ?? 0;
  return n;
}

/** Una lista a gruppi: D1 accetta al massimo 100 parametri per query, quindi gli elenchi lunghi si passano 90 per volta. */
export function groupsOf<T>(list: T[], size = 90): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/**
 * Numero intero di una richiesta (`limit`, `months`…) fra `min` e `max`; assente, zero o illeggibile vale `fallback`.
 * Sempre intero e mai negativo: SQLite rifiuta «LIMIT 1.5» e per lui «LIMIT -1» vuol dire tutte le righe.
 */
export { intBetween } from '../shared/money';

/** Codici esterni di un conto: quelli veri (`wallet:…`, `app:…`) e i segni delle aperture assorbite (`bk:…`). */
export const codesOf = (externalId: unknown) => String(externalId ?? '').split(' ').filter(Boolean);

/** Segno «l'apertura di questo conto comprende quella del conto <id> di un altro profilo, che valeva <amount>». */
export const openMark = (id: string, amount: number) => `bk:${id}:${amount}`;

/**
 * Il conto da cui vengono tutte le copie di `id`: passando da un profilo all'altro con un backup l'id prende un suffisso
 * per profilo (`acc_x` → `acc_x~usr_b` → `acc_x~usr_b~usr_c`). Il conto iniziale nasce già con quello del suo profilo.
 * I segni si confrontano così: cercando l'id esatto, la copia di un conto già assorbito sembrava un conto nuovo e la
 * sua apertura si sommava un'altra volta (22 dic 2026: 1.304 $ diventavano 2.260).
 */
export const originId = (id: string) => id.split('~').slice(0, id.startsWith('acc_cash~') ? 2 : 1).join('~');

/** La parte di segno che individua il conto d'origine, senza l'importo: due importazioni dello stesso file si riconoscono. */
export const markKey = (code: string) => code.split(':').slice(0, 2).join(':');

/**
 * Quanto dell'apertura di `row` va sommata al conto `target` che se lo prende. Normalmente tutta; niente se i due sono
 * lo stesso conto reale (un codice esterno in comune, per esempio lo stesso conto Wallet importato nei due profili);
 * solo la parte nuova se l'apertura di `row` comprende già quella di `target`, che è il caso del backup che torna al
 * profilo da cui era partito (audit del 13 dic: 100 € di apertura diventavano 200 € a ogni giro).
 * Un segno vecchio senza importo non dice quanto valesse: si considera tutta derivata, per non sommare due volte.
 * Vale anche al contrario (`row.id`): se e' `target` ad aver gia' preso l'apertura di `row` in un «Aggiungi» di prima,
 * quella parte e' gia' li' (audit del 19 dic 2026: il conto rinominato e poi riunito contava l'apertura due volte).
 */
export function openingToAdd(row: { id?: string; initial_balance?: unknown; external_id?: unknown }, target: { id: string; external_id?: unknown }): number {
  const total = Number(row.initial_balance) || 0;
  if (!total) return 0;
  const his = new Set(codesOf(target.external_id).filter((c) => !c.startsWith('bk:')));
  if (codesOf(row.external_id).some((c) => !c.startsWith('bk:') && his.has(c))) return 0;
  const theirs = openMarks(target.external_id), mine = openMarks(row.external_id);
  // `target` ha gia' assorbito `row`: di lui c'e' gia' tutto quello che valeva allora, comprese le aperture che a sua
  // volta aveva preso da altri (anche da `target` stesso). Resta solo quello che e' cresciuto dopo.
  const rowId = row.id && originId(row.id);
  if (rowId && theirs.has(rowId)) return total - (theirs.get(rowId) ?? total);
  // Altrimenti si tolgono le aperture che `row` ha preso da `target` o da un conto che anche `target` ha gia' preso:
  // due profili che hanno aggiunto lo stesso backup e poi si uniscono contano quell'apertura una volta sola (audit del
  // 19 dic 2026, S01/S08: 590 € diventavano 690 €).
  let derived = 0;
  for (const [id, amount] of mine) if (id === originId(target.id) || theirs.has(id)) derived += amount ?? total;
  return total - derived;
}

/**
 * I segni `bk:` di un conto: conto d'origine (`originId`) → importo assorbito (`null` per un segno vecchio, senza
 * importo). Due copie dello stesso conto sono la stessa apertura: vale la più grande, non la somma.
 */
export function openMarks(externalId: unknown): Map<string, number | null> {
  const byId = new Map<string, number | null>();
  for (const c of codesOf(externalId)) {
    if (!c.startsWith('bk:')) continue;
    // L'id del conto puo' contenere «:»? No: gli id sono `acc_…`, con eventuali suffissi `~usr_…`.
    const [, id, amount] = c.split(':');
    const n = amount === undefined ? NaN : Number(amount);
    const before = byId.get(id);
    byId.set(id, Number.isFinite(n) && before !== null ? (before ?? 0) + n : null);
  }
  const out = new Map<string, number | null>();
  for (const [id, n] of byId) {
    const o = originId(id), before = out.get(o);
    out.set(o, n === null || before === null ? null : Math.max(before ?? n, n));
  }
  return out;
}

/**
 * I segni da scrivere sul conto che assorbe `row`: il suo (con tutta l'apertura di adesso) e quelli che `row` porta,
 * cosi' il conto sa di contenere anche le aperture arrivate di seconda mano. Solo quelli che non ha gia'.
 */
export function marksToKeep(row: { id: string; initial_balance?: unknown; external_id?: unknown }, target: { id: string; external_id?: unknown }): string[] {
  const has = openMarks(target.external_id);
  const out = has.has(originId(row.id)) ? [] : [openMark(row.id, Number(row.initial_balance) || 0)];
  for (const c of codesOf(row.external_id)) {
    const id = c.startsWith('bk:') ? originId(c.split(':')[1]) : '';
    if (id && id !== originId(target.id) && !has.has(id) && !out.some((x) => originId(x.split(':')[1]) === id)) out.push(c);
  }
  return out;
}

/**
 * Il conto di `rows` che e' lo stesso conto reale di `row`, qualunque nome abbiano adesso: hanno un codice esterno in
 * comune (lo stesso conto Wallet, lo stesso `app:<codice>`), oppure uno dei due porta il segno `bk:` di aver gia'
 * assorbito l'altro. Prima i conti si ritrovavano solo per nome: bastava rinominarne uno perche' diventassero due, con
 * l'apertura contata due volte (audit del 19 dic 2026: 420 € diventavano 920 €, 290 € diventavano 390 €).
 */
export function sameAccountAs<T extends { id: string; external_id?: unknown }>(row: { id: string; external_id?: unknown }, rows: T[]): T | undefined {
  const mine = codesOf(row.external_id);
  const codes = new Set(mine.filter((c) => !c.startsWith('bk:')));
  const marks = openMarks(row.external_id);
  const from = originId(row.id);
  return rows.find((x) => x.id !== row.id && (marks.has(originId(x.id)) || openMarks(x.external_id).has(from)
    || codesOf(x.external_id).some((c) => !c.startsWith('bk:') && codes.has(c))));
}

/**
 * Due conti che vengono da due conti di Wallet diversi (ognuno ha un codice `wallet:`, nessuno in comune): non sono lo
 * stesso conto nemmeno con lo stesso nome e la stessa valuta. Per nome si univano in uno solo, che prendeva tutti e due
 * i codici e le due aperture (20 dic 2026: due «Contanti viaggio» da 100 € e 300 € diventavano un conto da 400 €).
 */
export function otherWallet(a: { external_id?: unknown }, b: { external_id?: unknown } | undefined): boolean {
  const wa = codesOf(a.external_id).filter((c) => c.startsWith('wallet:'));
  const wb = new Set(codesOf(b?.external_id).filter((c) => c.startsWith('wallet:')));
  return wa.length > 0 && wb.size > 0 && !wa.some((c) => wb.has(c));
}

/**
 * Pagine dei movimenti lungo l'indice per utente e data (`tx_user_occurred`), riprendendo da (data, rowid): la lettura
 * tocca solo le righe della pagina, senza bisogno di un indice nuovo (quindi senza righe scritte in più per movimento).
 * Il segno di pagina è «<rowid>.<data in esadecimale>» e l'app lo rimanda com'è; un numero semplice vale «da capo»
 * (i segni delle altre tabelle), qualunque altra cosa è 400. Usato da `/api/sync/full` e dall'esportazione del backup.
 */
export const hexDay = (s: string): string => Array.from(new TextEncoder().encode(s), (b) => b.toString(16).padStart(2, '0')).join('');
const unhexDay = (h: string) => new TextDecoder().decode(new Uint8Array((h.match(/../g) ?? []).map((x) => parseInt(x, 16))));

export function txAfter(raw: string | undefined): { day: string; rowid: number } | null {
  const at = /^(\d{1,15})\.((?:[0-9a-f]{2}){0,200})$/.exec(raw ?? '');
  // Un segno che non è né un numero né il nostro: 400, non «da capo» (l'app richiederebbe la prima pagina all'infinito).
  if (!at && raw && !/^\d+$/.test(raw)) bad('Segno di pagina non valido');
  return at ? { day: unhexDay(at[2]), rowid: Number(at[1]) } : null;
}

export const txNext = (row: { _r: number; occurred_at: string }): string => `${row._r}.${hexDay(row.occurred_at)}`;
