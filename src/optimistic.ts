// Modifiche mostrate subito, prima che il server risponda (8 dic 2026: ogni tocco aspettava 2-3 giri di rete).
// Ogni funzione dice come cambia la copia sul telefono per una richiesta di scrittura, con le stesse regole del
// server (worker/transactions.ts) per i casi semplici. La copia vera non si tocca: il ritocco sta sopra
// (src/localcopy.ts, `optimistic`) finché la sincronizzazione porta la riga del server, che vale sempre; se il
// server rifiuta, il ritocco si toglie e la schermata torna com'era. Dove il risultato dipende da dati che il
// telefono non ha (cambio di un altro giorno, etichette nuove, lati di un giroconto) non si anticipa niente.
import { roundMilli, toMilli } from '../shared/money';
import type { Row } from '../shared/local';

/** Ritocco: riceve i movimenti (mappa già copiata, le righe no: si sostituiscono, mai cambiate sul posto) e le categorie. */
export type Change = { ids: string[]; apply: (txs: Map<string, Row>, categories: Map<string, Row>) => void };

// Gli stessi testi del server (worker/transactions.ts): decidono se un movimento resta da rivedere.
const FX_MISSING = 'Cambio non disponibile';
const DUPLICATE = 'Possibile doppione';
const PICK_SOURCE = 'Scegli il conto da cui hai prelevato';
const AMBIGUOUS = 'Separatore ambiguo';
const ARCHIVED_TARGET = 'Il conto scelto per questa fonte è archiviato: controlla il conto';
const ORPHAN = 'Il movimento di cui sembrava un doppione è stato eliminato';
const reasonList = (r: unknown) => String(r ?? '').split(' · ').map((x) => x.trim()).filter(Boolean);
const solvedByCategory = (r: string) => !r.startsWith(FX_MISSING) && r !== DUPLICATE && r !== PICK_SOURCE && r !== AMBIGUOUS && r !== ARCHIVED_TARGET;
const fxMissing = (t: Row) => t.currency !== 'EUR' && t.fx_rate == null && t.amount !== 0 && !t.amount_eur;
const alive = (txs: Map<string, Row>, id: string) => { const t = txs.get(id); return t && t.deleted_at == null ? t : null; };

function defaultNature(categories: Map<string, Row>, id: string | null | undefined): string | null {
  for (let c = id ? categories.get(id) : undefined, i = 0; c && i < 5; c = c.parent_id ? categories.get(c.parent_id) : undefined, i++) if (c.nature) return c.nature;
  return null;
}

const SIMPLE = ['merchant', 'note', 'place', 'country', 'account_id'] as const;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/;

/**
 * PUT /transactions/:id. `confirm`: il dettaglio di un movimento da rivedere manda subito dopo anche la conferma.
 * Restituisce `null` se niente di ciò che si manda si può anticipare (es. solo etichette).
 */
export function editTx(id: string, body: Record<string, unknown>, confirm = false): Change | null {
  const known = [...SIMPLE, 'category_id', 'nature', 'card', 'amount', 'type', 'occurred_at'];
  if (!Object.keys(body).some((k) => known.includes(k))) return null;
  return {
    ids: [id],
    apply(txs, categories) {
      const row = alive(txs, id);
      if (!row) return;
      const next: Row = { ...row };
      for (const k of SIMPLE) if (body[k] !== undefined) next[k] = body[k];
      if (body.card !== undefined) next.card = (typeof body.card === 'string' && body.card.trim().slice(0, 60)) || null;
      if (body.category_id !== undefined) next.category_id = body.category_id;
      if (body.nature !== undefined) next.nature = body.nature;
      else if (next.category_id !== row.category_id) next.nature = defaultNature(categories, next.category_id);
      // Importo, tipo e data: solo per spese ed entrate (in un giroconto l'altro lato segue con regole sue) e solo
      // quando il controvalore si ricava dal cambio già salvato sul movimento, come fa il server nello stesso giorno.
      if (row.type !== 'transfer' && !row.transfer_group) {
        const type = body.type === 'income' || body.type === 'expense' ? body.type : row.type;
        const sign = type === 'income' ? 1 : -1;
        let amount = row.amount as number;
        if (body.amount != null && Number.isFinite(Number(body.amount))) amount = roundMilli(toMilli(Math.abs(Number(body.amount))), row.currency) * sign;
        else if (type !== row.type) amount = Math.abs(row.amount) * sign;
        const when = typeof body.occurred_at === 'string' && ISO.test(body.occurred_at) ? body.occurred_at : row.occurred_at as string;
        const sameDay = when.slice(0, 10) === String(row.occurred_at).slice(0, 10);
        const rate = row.currency === 'EUR' ? 1 : row.fx_rate ?? (row.amount && row.amount_eur ? row.amount_eur / row.amount : null);
        if (amount !== row.amount && rate && sameDay) {
          next.amount = amount;
          next.amount_eur = row.currency === 'EUR' ? amount : roundMilli(amount * rate, 'EUR');
          next.type = type;
        } else if (amount === row.amount) next.type = type;
        // La data si sposta subito; se cambia giorno il controvalore di una valuta estera lo ricalcola il server.
        if (when !== row.occurred_at && (amount === row.amount || next.amount === amount)) {
          next.occurred_at = when;
          next.occurred_utc = new Date(Date.parse(when)).toISOString();
        }
      }
      txs.set(id, confirm ? confirmed(next, categories, body.category_id as string | null | undefined) : next);
    },
  };
}

function confirmed(row: Row, categories: Map<string, Row>, category: string | null | undefined): Row {
  const next: Row = { ...row, category_id: category ?? row.category_id };
  next.nature = row.nature ?? defaultNature(categories, next.category_id);
  const reasons = reasonList(row.review_reason).filter((r) => !solvedByCategory(r));
  // Cambio mancante, doppione, prelievo: se resta da rivedere lo decide il server (servono dati che qui non ci sono).
  if (reasons.length || fxMissing(row) || row.duplicate_of || row.transfer_group) return next;
  return { ...next, status: 'confirmed', review_reason: null, review_choices: null };
}

/** POST /transactions/:id/confirm. */
export function confirmTx(id: string, category?: string | null): Change {
  return { ids: [id], apply(txs, categories) { const row = alive(txs, id); if (row) txs.set(id, confirmed(row, categories, category)); } };
}

const groupOf = (txs: Map<string, Row>, row: Row) => (row.transfer_group ? [...txs.values()].filter((t) => t.transfer_group === row.transfer_group && t.deleted_at == null) : [row]);

/** DELETE /transactions/:id: un giroconto sparisce con i due lati; chi era segnato come suo doppione torna una spesa a sé. */
export function deleteTx(id: string): Change {
  return {
    ids: [id],
    apply(txs) {
      const row = alive(txs, id);
      if (!row) return;
      const now = new Date().toISOString();
      // Quota di una spesa divisa: le copie della ricevuta passano a un'altra quota, lo decide il server.
      const gone = row.split_group && !row.transfer_group ? [row] : groupOf(txs, row);
      const ids = new Set(gone.map((t) => t.id));
      for (const t of gone) txs.set(t.id, { ...t, deleted_at: now });
      if (row.split_group && !row.transfer_group) return;
      // Come il server: si toglie solo «Possibile doppione», gli altri motivi restano (audit dell'8 dic sera, A10).
      for (const t of [...txs.values()]) if (t.duplicate_of && ids.has(t.duplicate_of) && t.deleted_at == null) txs.set(t.id, { ...t, duplicate_of: null, review_reason: [...reasonList(t.review_reason).filter((r) => r !== DUPLICATE && r !== ORPHAN), ORPHAN].join(' · ') });
    },
  };
}

/** POST /transactions/:id/merge: la copia si toglie, l'originale resta. */
export function mergeTx(id: string): Change {
  return {
    ids: [id],
    apply(txs) {
      const row = alive(txs, id);
      if (!row?.duplicate_of || !alive(txs, row.duplicate_of)) return;
      const now = new Date().toISOString();
      for (const t of groupOf(txs, row)) if (t.duplicate_of) txs.set(t.id, { ...t, deleted_at: now });
    },
  };
}

/** POST /transactions/:id/not-duplicate: resta come movimento a sé. */
export function keepTx(id: string): Change {
  return {
    ids: [id],
    apply(txs) {
      const row = alive(txs, id);
      if (!row?.duplicate_of) return;
      const reasons = reasonList(row.review_reason).filter((r) => r !== DUPLICATE && !r.startsWith('Il movimento di cui'));
      if (fxMissing(row) && !reasons.some((r) => r.startsWith(FX_MISSING))) reasons.push(FX_MISSING);
      if (row.type !== 'transfer' && !row.category_id && !reasons.length) reasons.push(row.review_choices ? 'Scegli la categoria' : 'Categoria da scegliere');
      for (const t of groupOf(txs, row)) txs.set(t.id, { ...t, duplicate_of: null, status: reasons.length ? 'review' : 'confirmed', review_reason: reasons.join(' · ') || null });
    },
  };
}
