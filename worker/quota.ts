// Freno sulle operazioni grandi (revisione del 28 nov 2026). Il piano gratuito di D1 concede 100.000 righe scritte al
// giorno per tutto l'account Cloudflare (anche Multifolio e PackSnap): superate, il database smette di scrivere fino a
// mezzanotte UTC (le 8 di mattina a Bali). Con 4.800 movimenti, "svuota" + nuovo import da Wallet nello stesso giorno, o
// un ripristino "sostituisci", ne scriverebbero circa 130.000. Le operazioni grandi stimano prima le righe che
// scriveranno e si fermano con un messaggio chiaro se oggi Ledgy ne ha già usate troppe; il resto della giornata
// (spese nuove, modifiche) non passa da qui.
import { HttpError, type Env } from './lib';

// Righe scritte misurate su D1 (28 nov 2026, `rows_written` delle risposte): un INSERT conta la riga, ogni indice e il
// contatore di AUTOINCREMENT; un UPDATE la riga e gli indici delle colonne cambiate; un DELETE solo la riga. I trigger
// (totali dei conti, registro della copia sul telefono: riga + contatore) contano a parte.
/** Movimento nuovo: riga, id, 6 indici, totale del conto, registro (2). Con un po' di margine. */
export const ROWS_PER_TX = 12;
/** Movimento cambiato: riga, qualche indice, totale del conto, registro. */
export const ROWS_PER_TX_UPDATE = 6;
/** Movimento tolto: riga, totale del conto, registro (2). */
export const ROWS_PER_TX_DELETE = 4;
/** Riga nuova delle altre tabelle (riga, indici, registro della copia). */
export const ROWS_PER_ROW = 5;
/** Riga cambiata o tolta delle altre tabelle. */
export const ROWS_PER_ROW_CHANGE = 3;
/** Quanto possono scrivere al giorno le operazioni grandi di Ledgy: il resto resta per l'uso normale e le altre app. */
const DEFAULT_BUDGET = 60_000;

export class QuotaError extends HttpError {
  constructor(message: string) {
    super(429, message);
  }
}

const today = () => new Date().toISOString().slice(0, 10);
/** Tetto giornaliero delle operazioni grandi. */
export const dailyBudget = (env: Env) => Number(env.WRITE_BUDGET) || DEFAULT_BUDGET;
const budget = dailyBudget;

/** Righe già usate oggi dalle operazioni grandi. */
export async function writesToday(env: Env): Promise<number> {
  const r = await env.DB.prepare('SELECT rows FROM write_quota WHERE day = ?').bind(today()).first<{ rows: number }>();
  return r?.rows ?? 0;
}

/** Si ferma (429) se l'operazione supererebbe il tetto di oggi. `what` dice all'utente cosa stava facendo. */
export async function checkWrites(env: Env, estimate: number, what: string): Promise<void> {
  const used = await writesToday(env);
  if (used + estimate <= budget(env)) return;
  throw new QuotaError(
    `${what}: per oggi Ledgy ha già scritto quasi tutte le righe concesse gratis da Cloudflare (servono circa ${Math.round(estimate / 1000)} mila righe, `
    + `ne restano ${Math.max(0, Math.round((budget(env) - used) / 1000))} mila). Riprova domani dopo le 8 di mattina (ora di Bali): `
    + 'riparte da dove si era fermato e non crea doppioni. Così il database non si blocca, nemmeno per le altre app.',
  );
}

/** Annota le righe scritte (o prenotate) da un'operazione grande. */
export async function addWrites(env: Env, rows: number): Promise<void> {
  if (rows <= 0) return;
  await env.DB.prepare('INSERT INTO write_quota (day, rows) VALUES (?, ?) ON CONFLICT (day) DO UPDATE SET rows = rows + excluded.rows')
    .bind(today(), Math.round(rows)).run();
}
