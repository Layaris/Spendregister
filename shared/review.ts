import { stringList } from './text';

// Motivi per cui un movimento resta «da rivedere». Gli stessi testi e le stesse regole per il server
// (worker/transactions.ts) e per le modifiche mostrate subito sul telefono (src/optimistic.ts): stavano scritti due volte.

/** Motivi di revisione indipendenti (caso 39): si tolgono solo quelli risolti, gli altri restano. */
export const FX_MISSING = 'Cambio non disponibile';
export const DUPLICATE = 'Possibile doppione';
export const PICK_SOURCE = 'Scegli il conto da cui hai prelevato';
/** Motivo che resta alla copia quando si elimina l'originale di un possibile doppione. */
export const ORPHAN = 'Il movimento di cui sembrava un doppione è stato eliminato';
export const AMBIGUOUS = 'Separatore ambiguo';
/** Manca la categoria: con le scelte di una regola «Chiedimi» (`review_choices`), oppure senza proposte. */
export const ASK_CATEGORY = 'Scegli la categoria';
export const NO_CATEGORY = 'Categoria da scegliere';
export const ARCHIVED_TARGET = 'Il conto scelto per questa fonte è archiviato: controlla il conto';
/** Lettura della notifica poco sicura: manca il nome del negozio. */
export const LOW_CONFIDENCE = 'Lettura incerta';
/** Una regola dell'utente chiede di controllare il movimento. */
export const RULE_REVIEW = 'Da controllare per regola';
/**
 * Riga importata da Wallet e poi divisa a mano qui, che in Wallet e' cambiata: la divisione non si tocca (e' lavoro
 * dell'utente) e la modifica non si applica da sola, quindi il movimento si segnala invece di restare diverso in
 * silenzio (audit del 18 dic 2026: la differenza finiva poi nel saldo iniziale del conto).
 */
export const WALLET_CHANGED = 'La riga \u00e8 cambiata in Wallet: controlla la divisione';

export const reasonList = (r: string | null | undefined) => (r ?? '').split(' · ').map((x) => x.trim()).filter(Boolean);

/**
 * Scelte «Chiedimi» di un movimento: la colonna arriva come lista gia' letta (server e copia sul telefono) o come testo
 * JSON (riga del database, backup). Una lista vuota («[]» scritto in un backup) e' «nessuna scelta»: letta diventava
 * una lista vuota, quindi l'elenco diceva «pronto», ma le query la trattavano come una scelta aperta e «Conferma i
 * pronti» non confermava niente (audit del 18 dic 2026).
 */
export const hasChoices = (v: unknown): boolean => (Array.isArray(v) ? v.length > 0 : stringList(typeof v === 'string' ? v : null).length > 0);

// Motivi che la scelta della categoria (o la conferma dell'utente) risolve.
// Il dubbio sull'importo («1.234» mille o uno virgola due?) non lo risolve la categoria (caso 273).
// Motivi che una categoria non risolve: il cambio, il doppione, il conto da scegliere, l'importo letto in modo ambiguo e
// il conto archiviato di ripiego (caso 341: confermare la categoria approvava anche il conto).
export const SOLVED_BY_CATEGORY = (r: string) => !r.startsWith(FX_MISSING) && r !== DUPLICATE && r !== PICK_SOURCE && r !== AMBIGUOUS && r !== ARCHIVED_TARGET && r !== WALLET_CHANGED;

/**
 * Controvalore in euro mancante: valuta diversa dall'euro, né tasso né controvalore (il controvalore 0 non è uno zero
 * vero; un movimento importato da Wallet ha il controvalore senza tasso, caso 175).
 */
type FxFields = { currency: string; fx_rate?: number | null; amount: number; amount_eur?: number | null };
export const fxMissing = (t: FxFields) => t.currency !== 'EUR' && t.fx_rate == null && t.amount !== 0 && !t.amount_eur;
/** Lo stesso per una riga della copia sul telefono, che non ha i tipi delle colonne. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const fxMissingRow = (t: Record<string, any>) => fxMissing(t as FxFields);

/**
 * Pronto per «Conferma i pronti»: categoria scelta, niente doppione né scelta «Chiedimi», cambio presente e nessun motivo
 * che la categoria non risolve (importo ambiguo, conto da scegliere, conto archiviato). Le stesse condizioni di
 * `POST /transactions/confirm-ready`: prima il pulsante contava anche l'importo ambiguo che il server non confermava
 * (audit del 10 dic, D23).
 */
export function readyToConfirm(t: FxFields & { category_id: string | null; duplicate_of: string | null; review_choices?: unknown[] | string | null; review_reason: string | null }): boolean {
  return !!t.category_id && !t.duplicate_of && !hasChoices(t.review_choices) && !fxMissing(t) && reasonList(t.review_reason).every(SOLVED_BY_CATEGORY);
}
