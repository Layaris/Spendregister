// Spese inserite quando il server non risponde: restano sul telefono e partono da sole appena torna.
// Ogni spesa ha un client_id: se la risposta si perde ma il server l'aveva salvata, al nuovo invio non si duplica.
import { api, ApiError, isUnreachable } from './api';

const KEY = 'ledgy-outbox';
/**
 * Una spesa in attesa. `owner` è l'account che l'ha scritta: parte solo verso quell'account (caso 01: con la sessione
 * scaduta l'app non la manda all'ospite nuovo). `rejected`: il server l'ha rifiutata (es. categoria tolta, caso 02):
 * resta sul telefono, non riparte da sola e si corregge da «Correggi» con lo stesso client_id. `rate`: euro per unità
 * della valuta noti al momento del salvataggio, per mostrarla subito col cambio giusto (caso 09).
 */
export interface Pending { client_id: string; json: Record<string, unknown>; at: string; owner?: string; rejected?: string; rate?: number | null }

const listeners = new Set<(n: number) => void>();

function read(): Pending[] {
  const list: Pending[] = JSON.parse(localStorage.getItem(KEY) ?? '[]');
  // Le versioni precedenti salvavano un secondo gruppo di secondi nella data scelta a mano.
  return list.map((item) => {
    const stamp = item.json.occurred_at;
    if (typeof stamp !== 'string') return item;
    const corrected = stamp.replace(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00):\d{2}([+-]\d{2}:\d{2})$/, '$1$2');
    return corrected === stamp ? item : { ...item, json: { ...item.json, occurred_at: corrected } };
  });
}

export function pending(): Pending[] {
  try { return read(); } catch { return []; }
}

async function change(update: (list: Pending[]) => Pending[]): Promise<boolean> {
  const write = () => {
    const list = update(read());
    if (list.length) localStorage.setItem(KEY, JSON.stringify(list));
    else localStorage.removeItem(KEY);
    for (const notify of listeners) notify(list.length);
  };
  try {
    // Due schede possono aggiungere o rimuovere una voce mentre una richiesta è in viaggio.
    if (navigator.locks) await navigator.locks.request(KEY, write);
    else write();
    return true;
  } catch { return false; }
}

export function onOutbox(fn: (n: number) => void) {
  const onStorage = (event: StorageEvent) => { if (event.key === KEY || event.key === null) fn(pending().length); };
  listeners.add(fn);
  window.addEventListener('storage', onStorage);
  return () => { listeners.delete(fn); window.removeEventListener('storage', onStorage); };
}

export function newClientId(): string {
  try { return crypto.randomUUID(); } catch { return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`; }
}

let owner: string | null = null;
/** L'account attivo (da /me): le spese in attesa senza proprietario (versioni precedenti) diventano sue. */
export function setOutboxOwner(id: string | null) { owner = id; }
export const outboxOwner = () => owner;

export function enqueue(item: Pending) {
  const stamped: Pending = { ...item, owner: item.owner ?? owner ?? undefined };
  delete stamped.rejected;
  return change((list) => [...list.filter((p) => p.client_id !== item.client_id), stamped]);
}

export function dropPending(clientId: string) {
  return change((list) => list.filter((p) => p.client_id !== clientId));
}

/** Spese di questo account che partono da sole; rifiutate da correggere; di un altro account (non si mandano). */
export function outboxState(list = pending(), me = owner) {
  const mine = list.filter((p) => !p.owner || p.owner === me);
  return {
    waiting: mine.filter((p) => !p.rejected),
    rejected: mine.filter((p) => p.rejected),
    others: list.filter((p) => p.owner && p.owner !== me),
  };
}

/** Testo dell'avviso: «spesa», «entrata» o «movimento» secondo cosa c'è in coda (caso 10). */
export function waitingLabel(list: Pending[]): string {
  const n = list.length;
  const types = new Set(list.map((p) => (p.json.type === 'income' ? 'income' : 'expense')));
  const word = types.size > 1 ? ['movimento', 'movimenti'] : types.has('income') ? ['entrata', 'entrate'] : ['spesa', 'spese'];
  return n === 1 ? `1 ${word[0]} in attesa` : `${n} ${word[1]} in attesa`;
}

/** Le spese senza proprietario (versioni precedenti) o di un altro account si assegnano a quello attivo, a richiesta. */
export function adoptPending(ids?: string[]) {
  const me = owner;
  if (!me) return Promise.resolve(false);
  return change((list) => list.map((p) => (!ids || ids.includes(p.client_id) ? { ...p, owner: me } : p)));
}

let flushing = false;
/**
 * Invia le spese in attesa di questo account, le più vecchie prima. Si ferma al primo segno che il server non risponde
 * ancora o che la sessione non c'è più (401: la voce resta, caso 01). Una spesa rifiutata resta da correggere (caso 02).
 */
export async function flushOutbox(onRejected?: (msg: string) => void): Promise<number> {
  if (flushing || !owner) return 0;
  flushing = true;
  let sent = 0;
  try {
    // Le voci delle versioni precedenti non hanno il proprietario: sono dell'account attivo (l'uscita era bloccata).
    await change((list) => list.map((p) => (p.owner ? p : { ...p, owner: owner! })));
    for (const item of outboxState().waiting) {
      try {
        await api('/transactions', { method: 'POST', json: { ...item.json, client_id: item.client_id } });
      } catch (e) {
        if (!(e instanceof ApiError) || isUnreachable(e) || [401, 403, 408, 429].includes(e.status)) break;
        if (!await change((list) => list.map((p) => (p.client_id === item.client_id ? { ...p, rejected: e.message } : p)))) break;
        onRejected?.(`Una spesa in attesa non è stata accettata: ${e.message}. È ancora sul telefono: toccala nell’avviso in alto per correggerla.`);
        continue;
      }
      if (!await change((list) => list.filter((p) => p.client_id !== item.client_id))) break;
      sent++;
    }
  } finally {
    flushing = false;
  }
  return sent;
}

// ---- Modifiche fatte senza rete nel dettaglio di un movimento (caso 96) ----
// Restano sul telefono, si vedono riaprendo il movimento e partono una volta sola appena il server risponde.
const EDITS = 'ledgy-edits';
export interface PendingEdit { id: string; patch: Record<string, unknown>; owner?: string; at: string }

export function pendingEdits(): PendingEdit[] {
  try { return JSON.parse(localStorage.getItem(EDITS) ?? '[]') as PendingEdit[]; } catch { return []; }
}
function writeEdits(list: PendingEdit[]) {
  try {
    if (list.length) localStorage.setItem(EDITS, JSON.stringify(list)); else localStorage.removeItem(EDITS);
    for (const notify of listeners) notify(pending().length);
    return true;
  } catch { return false; }
}
/** Unisce la modifica a quelle già in attesa per lo stesso movimento (l'ultima vince campo per campo). */
export function queueEdit(id: string, patch: Record<string, unknown>) {
  const list = pendingEdits();
  const old = list.find((e) => e.id === id);
  const next = { id, patch: { ...(old?.patch ?? {}), ...patch }, owner: old?.owner ?? owner ?? undefined, at: new Date().toISOString() };
  return writeEdits([...list.filter((e) => e.id !== id), next]);
}
/** Toglie un campo dalla modifica in attesa: il testo è tornato quello del server, non deve partire niente (caso 350). */
export function dropEditField(id: string, key: string) {
  const list = pendingEdits();
  const old = list.find((e) => e.id === id && (!e.owner || e.owner === owner));
  if (!old || !(key in old.patch)) return false;
  const patch = { ...old.patch };
  delete patch[key];
  const rest = list.filter((e) => e !== old);
  return writeEdits(Object.keys(patch).length ? [...rest, { ...old, patch, at: new Date().toISOString() }] : rest);
}
export const editFor = (id: string) => pendingEdits().find((e) => e.id === id && (!e.owner || e.owner === owner))?.patch ?? null;

/** Manda le modifiche in attesa di questo account. Rifiutate (es. movimento tolto): si scartano dicendolo. */
export async function flushEdits(onRejected?: (msg: string) => void): Promise<number> {
  if (!owner) return 0;
  let sent = 0;
  const waiting = new Set(pending().map((p) => `attesa-${p.client_id}`));
  for (const e of pendingEdits().filter((x) => !x.owner || x.owner === owner)) {
    // La spesa non è ancora partita: la modifica aspetta lei (caso 235), poi il server la trova dal codice.
    if (waiting.has(e.id)) continue;
    try {
      await api(`/transactions/${encodeURIComponent(e.id)}`, { method: 'PUT', json: e.patch });
    } catch (err) {
      if (!(err instanceof ApiError) || isUnreachable(err) || [401, 403, 408, 429].includes(err.status)) break;
      onRejected?.(`Una modifica fatta senza rete non è stata accettata: ${err.message}`);
    }
    writeEdits(pendingEdits().filter((x) => x.id !== e.id || x.at !== e.at));
    sent++;
  }
  return sent;
}
