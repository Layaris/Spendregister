// «Elimina» con «Annulla» (22 dic 2026): il movimento sparisce subito dagli elenchi e dai saldi, e la DELETE parte solo
// quando il tempo per ripensarci è finito. L'intenzione sta nel browser: chiudendo l'app o senza rete parte alla prossima
// occasione. La copia sul telefono la applica sopra le sue righe (`withPending` in src/localcopy.ts), quindi annullare
// vuol dire toglierla da qui: il server non ha mai saputo niente.
import { api, ApiError, isUnreachable } from './api';
import { hasCopy, localChanged, sync } from './localcopy';
import { deleteTx } from './optimistic';
import { dropEdits, outboxOwner } from './outbox';
import { countOf } from './util';

export const DELETIONS_KEY = 'ledgy-deletions';
/** Per quanto resta «Annulla». */
export const UNDO_MS = 7_000;

export interface Deletion { id: string; at: number; owner: string | null }

function read(): Deletion[] {
  try {
    const v = JSON.parse(localStorage.getItem(DELETIONS_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((d) => d && typeof d.id === 'string' && typeof d.at === 'number') : [];
  } catch { return []; }
}
function write(list: Deletion[]): boolean {
  try {
    if (list.length) localStorage.setItem(DELETIONS_KEY, JSON.stringify(list));
    else localStorage.removeItem(DELETIONS_KEY);
    return true;
  } catch { return false; }
}

/** Le eliminazioni di questo account non ancora mandate: la copia le mostra già tolte. */
export const deletionsHere = (): Deletion[] => read().filter((d) => d.owner === outboxOwner());

const forget = (ids: Set<string>) => { write(read().filter((d) => !ids.has(d.id))); };

let sending: Promise<number> | null = null;
/** La DELETE in viaggio adesso: quella non si annulla più, le altre dello stesso giro sì. */
let inFlight: string | null = null;
/**
 * Manda le eliminazioni il cui tempo è finito (`now`: tutte, senza aspettare). Una rifiutata torna visibile e si dice;
 * senza rete restano qui e ripartono da sole. Restituisce quante sono arrivate al server.
 */
export function flushDeletions(now = false, onRefused?: (msg: string) => void): Promise<number> {
  // Un giro alla volta: chi arriva durante un invio aspetta quello e poi guarda cosa resta.
  if (sending) return sending.then(() => flushDeletions(now, onRefused));
  const due = deletionsHere().filter((d) => now || Date.now() - d.at >= UNDO_MS);
  if (!due.length) return Promise.resolve(0);
  sending = (async () => {
    let done = 0;
    let refused: string | null = null;
    for (const d of due) {
      // Annullata mentre partivano le altre.
      if (!read().some((x) => x.id === d.id)) continue;
      inFlight = d.id;
      let refusedNow = false;
      try {
        await api(`/transactions/${encodeURIComponent(d.id)}`, { method: 'DELETE', optimistic: deleteTx(d.id), background: true });
        done++;
      } catch (e) {
        // Già tolto da un altro dispositivo, da un'altra scheda o con l'altro lato del giroconto: è quello che si voleva.
        if (e instanceof ApiError && e.status === 404) done++;
        else if (isUnreachable(e) || (e instanceof ApiError && [401, 403, 408, 429].includes(e.status))) break;
        else { refused = (e as Error).message; refusedNow = true; }
      }
      forget(new Set([d.id]));
      // Una modifica fatta senza rete prima di eliminarlo partiva dopo, e l'app diceva «non è stata accettata: Non
      // trovato» per un movimento che non c'è più (24 dic 2026).
      if (!refusedNow) await dropEdits(d.id);
    }
    if (done) await sync().catch(() => {});
    localChanged();
    if (refused) onRefused?.(`Non riuscito: ${refused}`);
    return done;
  })().finally(() => { sending = null; inFlight = null; });
  return sending;
}

type Toast = (msg: string, action?: { label: string; run: () => void }) => void;

/** Elimina uno o più movimenti: spariscono subito, con «Annulla» per qualche secondo. */
export function removeLater(ids: string[], toast: Toast, text = ids.length === 1 ? 'Movimento eliminato' : countOf(ids.length, 'movimento eliminato', 'movimenti eliminati')) {
  const at = Date.now();
  const saved = hasCopy() && write([...read().filter((d) => !ids.includes(d.id)), ...ids.map((id) => ({ id, at, owner: outboxOwner() }))]);
  if (!saved) {
    // Senza la copia sul telefono (o con la memoria piena) l'elenco viene dal server: si elimina subito, come prima.
    void (async () => {
      for (const id of ids) await api(`/transactions/${encodeURIComponent(id)}`, { method: 'DELETE', optimistic: deleteTx(id) });
      toast(text);
    })();
    return;
  }
  localChanged();
  const send = () => { void flushDeletions(false, toast); };
  setTimeout(send, UNDO_MS + 50);
  toast(text, {
    label: 'Annulla',
    run() {
      const left = new Set(deletionsHere().map((d) => d.id));
      const back = ids.filter((id) => left.has(id) && id !== inFlight);
      // Partite prima del tempo (per esempio correggendo il saldo di un conto): non si torna indietro.
      if (!back.length) { toast(ids.length === 1 ? 'Ormai è eliminato' : 'Ormai sono eliminati'); return; }
      forget(new Set(back));
      localChanged();
      toast(back.length === 1 ? 'Movimento ripristinato' : `${back.length} movimenti ripristinati`);
    },
  });
}
