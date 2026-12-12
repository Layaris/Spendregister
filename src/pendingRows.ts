// Righe provvisorie della copia locale per le spese in attesa sul telefono (src/outbox.ts).
import { roundMilli, toMilli } from '../shared/money';
import type { Row } from '../shared/local';
import type { Pending } from './outbox';

/**
 * Una riga per ogni spesa in attesa, finché il server non la registra.
 * - Se la copia ha già il movimento confermato (`external_id = app:<client_id>`), la riga provvisoria non si aggiunge:
 *   durante il reinvio la stessa spesa non si conta due volte (caso 04).
 * - Il cambio è quello della copia o, se manca, quello visto al salvataggio (caso 09), con lo stesso arrotondamento
 *   del server (`roundMilli(importo × cambio, 'EUR')`, al centesimo come `convertToEur`).
 */
export function provisionalRows(list: Pending[], rates: Record<string, number | null | undefined>, transactions: Iterable<Row>): Row[] {
  if (!list.length) return [];
  const confirmed = new Set<string>();
  // Anche un movimento cancellato conta come «arrivato al server»: eliminandolo la riga provvisoria tornava a vivere e
  // continuava a pesare su saldo, statistiche e budget finché la coda non ripartiva (audit del 12 dic 2026). Il
  // controllo dei doppioni del server guarda `external_id` senza il filtro sui cancellati, quindi non si duplica nulla.
  for (const t of transactions) if (typeof t.external_id === 'string' && t.external_id.startsWith('app:')) confirmed.add(t.external_id.slice(4));
  return list.filter((p) => !p.drop && !confirmed.has(p.client_id)).map((p) => {
    const j = p.json as Record<string, unknown>;
    const currency = String(j.currency ?? 'EUR').toUpperCase();
    const sign = j.type === 'income' ? 1 : -1;
    const amount = roundMilli(toMilli(Number(j.amount) || 0), currency) * sign;
    const rate = currency === 'EUR' ? 1 : rates[currency] ?? p.rate ?? null;
    const at = String(j.occurred_at ?? p.at);
    return {
      id: `attesa-${p.client_id}`, type: j.type ?? 'expense', account_id: j.account_id ?? null, amount, currency, amount_eur: rate ? roundMilli(amount * rate, 'EUR') : 0, fx_rate: rate,
      occurred_at: at, occurred_utc: new Date(Date.parse(at) || Date.now()).toISOString(), merchant: j.merchant ?? null, merchant_raw: j.merchant ?? null,
      note: j.note ?? null, category_id: j.category_id ?? null, nature: null, card: null, source: 'manual', status: 'confirmed', created_at: p.at, updated_at: p.at,
      deleted_at: null, duplicate_of: null, label_ids: null, review_choices: null, rule_ids: null, split_group: null, pending: true, external_id: `app:${p.client_id}`,
    };
  });
}
