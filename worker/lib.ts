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
export const intBetween = (v: unknown, fallback: number, min: number, max: number): number => Math.min(Math.max(Math.floor(Number(v)) || fallback, min), max);
