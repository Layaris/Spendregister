// Spese inserite quando il server non risponde: restano sul telefono e partono da sole appena torna.
// Ogni spesa ha un client_id: se la risposta si perde ma il server l'aveva salvata, al nuovo invio non si duplica.
import { api, ApiError, isUnreachable } from './api';

const KEY = 'ledgy-outbox';
export interface Pending { client_id: string; json: Record<string, unknown>; at: string }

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

export function enqueue(item: Pending) {
  return change((list) => [...list.filter((p) => p.client_id !== item.client_id), item]);
}

let flushing = false;
/** Invia le spese in attesa, le più vecchie prima. Si ferma al primo segno che il server non risponde ancora. */
export async function flushOutbox(onRejected?: (msg: string) => void): Promise<number> {
  if (flushing) return 0;
  flushing = true;
  let sent = 0;
  try {
    for (const item of pending()) {
      let rejection: string | undefined;
      try {
        await api('/transactions', { method: 'POST', json: { ...item.json, client_id: item.client_id } });
      } catch (e) {
        if (!(e instanceof ApiError) || isUnreachable(e) || e.status === 408 || e.status === 429) break;
        rejection = e.message;
      }
      if (!await change((list) => list.filter((p) => p.client_id !== item.client_id))) break;
      if (rejection !== undefined) onRejected?.(`Una spesa in attesa non è stata accettata: ${rejection}`);
      else sent++;
    }
  } finally {
    flushing = false;
  }
  return sent;
}
