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
