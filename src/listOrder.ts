// L'ordine dell'ultimo elenco di Movimenti: dal dettaglio si passa al movimento prima o dopo (quarto giro, proposta 22).
import { api, type Tx } from './api';

interface Order { /** La richiesta dell'elenco, senza pagina. */ query: string; ids: string[]; /** Ce ne sono altri dopo questi. */ more: boolean }
let order: Order | null = null;

export const setOrder = (next: Order) => { order = next; };
/** L'elenco da cui viene questo movimento, con il suo posto. */
export function placeOf(id: string): { order: Order; index: number } | null {
  const index = order ? order.ids.indexOf(id) : -1;
  return index < 0 ? null : { order: order!, index };
}

const PAGE = 100;
/** Verso la fine delle righe già viste si chiedono le successive: l'elenco si percorre tutto anche dal dettaglio. */
export async function fetchNext(from: Order): Promise<void> {
  if (!from.more) return;
  const r = await api<{ items: Tx[] }>(`/transactions?${from.query}&limit=${PAGE}&offset=${from.ids.length}`);
  const known = new Set(from.ids);
  from.more = r.items.length === PAGE;
  from.ids.push(...r.items.map((t) => t.id).filter((id) => !known.has(id)));
}
