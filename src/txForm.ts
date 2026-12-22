// Valori dei campi del dettaglio di un movimento, con le modifiche fatte senza rete e non ancora partite (casi 96, 194).

import { foldSearch } from '../shared/text';

export interface DetailLike { merchant: string | null; note: string | null; labels: string[]; occurred_at: string; card: string | null; amount: number }
export interface DetailForm { merchant: string; note: string; labels: string; when: string; card: string; amount: string }

// Importo senza separatore delle migliaia: «12.345» in KWD non si rilegge come 12,345 (caso 12).
const plain = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 3, useGrouping: false });
const formatAmount = (units: number) => plain.format(Math.abs(units));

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
    amount: formatAmount(has('amount') && h.amount != null ? Number(h.amount) : t.amount / 1000),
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

interface PastTx { type: string; currency: string; account_id: string | null; merchant: string | null; category_id: string | null; amount: number; source?: string }

/**
 * Conto proposto per una valuta (F5): l'ultimo usato scrivendo a mano una spesa in quella valuta (i contanti), poi
 * l'ultimo usato in qualunque modo, poi il primo conto in quella valuta. `null` = nessuna indicazione.
 */
export function accountFor(currency: string, recent: PastTx[], accounts: Array<{ id: string; currency: string }>): string | null {
  const active = new Set(accounts.map((a) => a.id));
  const used = recent.filter((t) => t.type !== 'transfer' && t.currency === currency && t.account_id && active.has(t.account_id));
  return (used.find((t) => t.source === 'manual') ?? used[0])?.account_id ?? accounts.find((a) => a.currency === currency)?.id ?? null;
}

/**
 * Conto dell'ultima volta in quel negozio, solo se va bene per la valuta che si sta scrivendo: i contanti in rupie usati
 * ieri non sono il conto di una spesa di oggi in euro.
 */
export function hintAccount(h: Pick<MerchantHint, 'account_id' | 'currency'>, currency: string, accounts: Array<{ id: string; currency: string }>): string | null {
  const a = accounts.find((x) => x.id === h.account_id);
  return a && (h.currency === currency || a.currency === currency) ? a.id : null;
}

export interface MerchantHint { merchant: string; category_id: string | null; account_id: string | null; amount: number; currency: string }
/** Negozi già usati che contengono il testo scritto (F6): prima quelli che iniziano così, poi i più recenti. Al massimo 3. */
export function merchantHints(typed: string, recent: PastTx[]): MerchantHint[] {
  const q = foldSearch(typed.trim());
  if (q.length < 2) return [];
  const seen = new Map<string, MerchantHint>();
  for (const t of recent) {
    const key = foldSearch(t.merchant?.trim() ?? '');
    if (!key.includes(q)) continue;
    const old = seen.get(key);
    if (!old) seen.set(key, { merchant: t.merchant!.trim(), category_id: t.category_id, account_id: t.account_id, amount: t.amount, currency: t.currency });
    // L'ultima volta poteva essere ancora da rivedere: vale la categoria dell'ultima che ne ha una.
    else if (!old.category_id) old.category_id = t.category_id;
  }
  const starts = (h: MerchantHint) => (foldSearch(h.merchant).startsWith(q) ? 0 : 1);
  return [...seen.values()].sort((a, b) => starts(a) - starts(b)).slice(0, 3);
}
