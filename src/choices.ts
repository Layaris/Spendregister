// Categoria scelta con «Annulla» (quarto giro, proposte 14 e 16, 24 dic 2026): toccando l'icona in Movimenti o rispondendo in
// Da rivedere la scelta si vede subito, e la richiesta parte solo quando il tempo per ripensarci è finito. Come per le
// eliminazioni (src/deletions.ts) l'intenzione sta nel browser: chiudendo l'app o senza rete parte alla prossima occasione.
// La copia sul telefono la applica sopra le sue righe (`withPending` in src/localcopy.ts), quindi annullare vuol dire toglierla
// da qui: una spesa da rivedere torna com'era, cosa che il server da solo non sa fare.
import { api, ApiError, isUnreachable, type Tx } from './api';
import { hasCopy, localChanged, statusHere, sync } from './localcopy';
import { confirmTx, editTx, type Change } from './optimistic';
import { outboxOwner } from './outbox';
import { UNDO_MS } from './deletions';

export const CHOICES_KEY = 'ledgy-choices';
/** `confirm`: era da rivedere, la categoria la conferma. Vale solo dove non c'è la copia: dove c'è, lo dice la sua riga. */
export interface Choice { id: string; category_id: string | null; confirm: boolean; at: number; owner: string | null }

function read(): Choice[] {
  try {
    const v = JSON.parse(localStorage.getItem(CHOICES_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((c) => c && typeof c.id === 'string' && typeof c.at === 'number') : [];
  } catch { return []; }
}
function write(list: Choice[]): boolean {
  try {
    if (list.length) localStorage.setItem(CHOICES_KEY, JSON.stringify(list));
    else localStorage.removeItem(CHOICES_KEY);
    return true;
  } catch { return false; }
}

/** Le scelte di questo account non ancora mandate: la copia le mostra già. */
export const choicesHere = (): Choice[] => read().filter((c) => c.owner === outboxOwner());
/** Come cambia la copia per una scelta: la stessa cosa che si vede quando la richiesta parte. */
export const choiceChange = (c: Choice): Change => ({
  ids: [c.id],
  apply(txs, categories) {
    const review = c.category_id != null && txs.get(c.id)?.status === 'review';
    (review ? confirmTx(c.id, c.category_id) : editTx(c.id, { category_id: c.category_id })!).apply(txs, categories);
  },
});

const same = (a: Choice, b: Choice) => a.id === b.id && a.at === b.at;
const forget = (c: Choice) => { write(read().filter((x) => !same(x, c))); };

const send = (c: Choice) => {
  const rest = { json: { category_id: c.category_id }, optimistic: choiceChange(c), background: true, choice: c.at };
  const path = `/transactions/${encodeURIComponent(c.id)}`;
  // Si guarda adesso com'è la spesa sul server: cambiando idea entro i sette secondi l'elenco la mostrava già confermata, e
  // la seconda scelta le dava la categoria senza confermarla (tornava fra quelle da rivedere).
  const status = statusHere(c.id);
  const review = c.category_id != null && (status ? status === 'review' : c.confirm);
  return review ? api(`${path}/confirm`, { method: 'POST', ...rest }) : api(path, { method: 'PUT', ...rest });
};

/** La scelta in viaggio: quella non si annulla più, e il suo avviso con «Annulla» se ne va. */
let inFlight: Choice | null = null;
let notice: { at: number; close: () => void } | null = null;
let sending: Promise<number> | null = null;
/**
 * Manda le scelte il cui tempo è finito (`now`: tutte, o solo quella di `only`, senza aspettare). Una rifiutata torna com'era
 * e si dice; senza rete restano qui e ripartono da sole. Restituisce quante sono arrivate al server.
 */
export function flushChoices(now = false, onRefused?: (msg: string) => void, only?: string): Promise<number> {
  if (sending) return sending.then(() => flushChoices(now, onRefused, only));
  const due = choicesHere().filter((c) => (only === undefined || c.id === only) && (now || Date.now() - c.at >= UNDO_MS));
  if (!due.length) return Promise.resolve(0);
  sending = (async () => {
    let done = 0;
    let refused: string | null = null;
    for (const c of due) {
      // Annullata, o cambiata di nuovo, mentre partivano le altre.
      if (!read().some((x) => same(x, c))) continue;
      inFlight = c;
      if (notice?.at === c.at) { notice.close(); notice = null; }
      try { await send(c); done++; } catch (e) {
        if (isUnreachable(e) || (e instanceof ApiError && [401, 403, 408, 429].includes(e.status))) break;
        // Eliminato da un altro dispositivo (qui l'eliminazione toglie prima la scelta): vale l'eliminazione, e si dice.
        refused = e instanceof ApiError && e.status === 404 ? 'il movimento a cui davi una categoria è stato eliminato da un altro dispositivo' : (e as Error).message;
      }
      forget(c);
    }
    if (done) await sync().catch(() => {});
    localChanged();
    if (refused) onRefused?.(`Non riuscito: ${refused}`);
    return done;
  })().finally(() => { sending = null; inFlight = null; });
  return sending;
}
const ONE = /^\/transactions\/([^/?]+)/;
/** Scritture che guardano le categorie di tutti i movimenti. */
const MANY = /^\/(transactions\/(confirm-ready|recategorize)|rules\/[^/]+\/apply|categories|merchants\/merge)(\/|$)/;
/**
 * Prima di un'altra scrittura (`api()` la chiama per tutte): una scelta dello stesso movimento parte adesso, se no partendo
 * dopo riscriverebbe quella nuova. Per un'eliminazione non serve più.
 */
export async function settleChoices(path: string, method: string | undefined): Promise<void> {
  if (!choicesHere().length) return;
  if (MANY.test(path)) { await flushChoices(true); return; }
  const id = ONE.exec(path)?.[1];
  const mine = id && choicesHere().find((c) => c.id === decodeURIComponent(id));
  if (!mine) return;
  if (method === 'DELETE' && !(inFlight && same(inFlight, mine))) forget(mine);
  else await flushChoices(true, undefined, mine.id);
}
/** Il server ha accettato una categoria scritta altrove: la scelta rimasta indietro (senza rete) è superata. */
export function supersedeChoice(path: string, json: unknown) {
  const id = ONE.exec(path)?.[1];
  if (!id || (json as { category_id?: unknown } | undefined)?.category_id === undefined) return;
  const mine = choicesHere().find((c) => c.id === decodeURIComponent(id));
  if (mine) forget(mine);
}

type Toast = (msg: string, action?: { label: string; run: () => void }) => (() => void) | void;

/** Dà una categoria a un movimento: si vede subito, con «Annulla» per qualche secondo. */
export function chooseLater(t: Pick<Tx, 'id' | 'status' | 'merchant'>, category: string | null, name: string, toast: Toast) {
  const c: Choice = { id: t.id, category_id: category, confirm: t.status === 'review' && category != null, at: Date.now(), owner: outboxOwner() };
  const text = `${t.merchant ?? 'Movimento'} · ${name}`;
  const saved = hasCopy() && write([...read().filter((x) => x.id !== t.id), c]);
  if (!saved) {
    // Senza la copia sul telefono (o con la memoria piena) l'elenco viene dal server: parte subito, senza «Annulla».
    void send(c).then(() => toast(text));
    return;
  }
  localChanged();
  setTimeout(() => { void flushChoices(false, toast); }, UNDO_MS + 50);
  const close = toast(text, {
    label: 'Annulla',
    run() {
      if (inFlight && same(inFlight, c) || !read().some((x) => same(x, c))) { toast('Ormai è salvato'); return; }
      forget(c);
      localChanged();
      toast('Rimesso com’era');
    },
  });
  if (close) notice = { at: c.at, close };
}
