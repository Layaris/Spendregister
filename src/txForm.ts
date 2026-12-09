// Valori dei campi del dettaglio di un movimento, con le modifiche fatte senza rete e non ancora partite (casi 96, 194).

export interface DetailLike { merchant: string | null; note: string | null; labels: string[]; occurred_at: string; card: string | null; amount: number }
export interface DetailForm { merchant: string; note: string; labels: string; when: string; card: string; amount: string }

const formatAmount = (milli: number) => new Intl.NumberFormat('it-IT', { maximumFractionDigits: 3, useGrouping: false }).format(Math.abs(milli) / 1000);

/**
 * I campi come li vede l'utente: per ogni campo cambiato senza rete vale la modifica in attesa, non il valore del server.
 * Caso 194: riaprendo il movimento le etichette aggiunte offline sparivano e la modifica successiva le cancellava.
 */
export function detailForm(t: DetailLike, held: Record<string, unknown> | null): DetailForm {
  const h = held ?? {};
  const has = (k: string) => Object.prototype.hasOwnProperty.call(h, k);
  return {
    merchant: has('merchant') ? String(h.merchant ?? '') : t.merchant ?? '',
    note: has('note') ? String(h.note ?? '') : t.note ?? '',
    labels: has('labels') && Array.isArray(h.labels) ? (h.labels as string[]).join(', ') : t.labels.join(', '),
    when: has('occurred_at') && h.occurred_at ? String(h.occurred_at).slice(0, 16) : t.occurred_at.slice(0, 16),
    card: has('card') ? String(h.card ?? '') : t.card ?? '',
    // Importo senza separatore delle migliaia: «12.345» in KWD non si rilegge come 12,345 (caso 12).
    amount: has('amount') && h.amount != null ? new Intl.NumberFormat('it-IT', { maximumFractionDigits: 3, useGrouping: false }).format(Math.abs(Number(h.amount))) : formatAmount(t.amount),
  };
}

/** Risposta di POST /transactions. `discarded`: era in coda quando il bilancio è stato svuotato, non si registra (caso 314). */
export interface SaveResult { id?: string; repeated?: boolean; replaced_auto?: boolean; discarded?: boolean }

/**
 * Cosa dire e dove andare dopo «Salva» in Aggiungi. Una spesa scartata non ha un id: si diceva «Spesa salvata» e si
 * apriva `#/m/undefined` (U36); ora si dice perché e si torna alla Home.
 */
export function afterSave(result: SaveResult, kind: 'expense' | 'income'): { saved: boolean; message: string; path: string } {
  if (result.discarded || !result.id) {
    return { saved: false, message: 'Questo movimento era in attesa quando hai svuotato il bilancio: non è stato registrato.', path: '/' };
  }
  let message = result.repeated ? 'Movimento già registrato. Puoi verificarlo nel dettaglio.' : (kind === 'expense' ? 'Spesa salvata' : 'Entrata salvata');
  // Era il pagamento di un abbonamento che Ledgy aveva già registrato da solo: la sua copia è stata tolta.
  if (result.replaced_auto) message = 'Spesa salvata: era l’abbonamento che Ledgy aveva già registrato, la sua copia è stata tolta';
  return { saved: true, message, path: `/m/${result.id}` };
}
