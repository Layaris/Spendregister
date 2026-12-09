// Motivi per cui un movimento resta «da rivedere» (`transactions.review_reason`, separati da « · »). Gli stessi testi
// per il server e per le modifiche mostrate subito dall'app (src/optimistic.ts): decidono se un movimento si conferma.

/** Motivi indipendenti (caso 39): si tolgono solo quelli risolti, gli altri restano. */
export const FX_MISSING = 'Cambio non disponibile';
export const DUPLICATE = 'Possibile doppione';
export const PICK_SOURCE = 'Scegli il conto da cui hai prelevato';
/** Motivo che resta alla copia quando si elimina l'originale di un possibile doppione. */
export const ORPHAN = 'Il movimento di cui sembrava un doppione è stato eliminato';
// Il dubbio sull'importo («1.234» mille o uno virgola due?) non lo risolve la categoria (caso 273).
export const AMBIGUOUS = 'Separatore ambiguo';
export const ARCHIVED_TARGET = 'Il conto scelto per questa fonte è archiviato: controlla il conto';
/** Senza categoria; con le scelte proposte da una regola «Chiedimi». */
export const NO_CATEGORY = 'Categoria da scegliere';
export const ASK_CATEGORY = 'Scegli la categoria';

export const reasonList = (r: unknown): string[] => String(r ?? '').split(' · ').map((x) => x.trim()).filter(Boolean);

/** Motivi che la scelta della categoria (o la conferma dell'utente) risolve. */
export const solvedByCategory = (r: string) => !r.startsWith(FX_MISSING) && r !== DUPLICATE && r !== PICK_SOURCE && r !== AMBIGUOUS && r !== ARCHIVED_TARGET;
