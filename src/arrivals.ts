// Cosa è arrivato da solo dall'ultima volta che hai guardato l'elenco (quarto giro, proposta 15). Solo su questo dispositivo.
import type { Tx } from './api';
import { outboxOwner } from './outbox';

/** Registrati senza di te: letti da una notifica, o la rata che Ledgy segna alla scadenza. */
const BY_ITSELF = new Set(['capture', 'recurring']);
const key = () => `ledgy-seen:${outboxOwner() ?? 'ospite'}`;
type Row = Pick<Tx, 'source' | 'created_at'>;

/**
 * Fin dove si era visto: l'ora in cui il server ha registrato il movimento più nuovo di allora. L'ora del telefono può essere
 * indietro, e la data di una spesa arrivata tardi è vecchia: quella di registrazione no. `null`: mai guardato.
 */
export function lastLook(): string | null {
  try { return localStorage.getItem(key()); } catch { return null; }
}
/** L'elenco è stato guardato fin qui. */
export function looked(rows: Row[]) {
  const newest = rows.reduce((max, t) => ((t.created_at ?? '') > max ? t.created_at! : max), lastLook() ?? '');
  try { if (newest) localStorage.setItem(key(), newest); } catch { /* memoria piena: la prossima volta sono ancora nuovi */ }
}
export const arrivedSince = <T extends Row>(rows: T[], look: string | null): T[] =>
  (look ? rows.filter((t) => BY_ITSELF.has(t.source) && (t.created_at ?? '') > look) : []);
