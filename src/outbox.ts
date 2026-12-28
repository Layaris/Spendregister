// Spese inserite quando il server non risponde: restano sul telefono e partono da sole appena torna.
// Ogni spesa ha un client_id: se la risposta si perde ma il server l'aveva salvata, al nuovo invio non si duplica.
import { api, ApiError, isUnreachable } from './api';
import { confirmedIdFor, copyCursor, describeHere, localChanged, realigned, sync } from './localcopy';
import type { SaveResult } from './txForm';

/** Chiave della coda nel browser (la leggono tutte le schede). */
export const OUTBOX_KEY = 'ledgy-outbox';
const KEY = OUTBOX_KEY;
/**
 * Una spesa in attesa. `owner` è l'account che l'ha scritta: parte solo verso quell'account (caso 01: con la sessione
 * scaduta l'app non la manda all'ospite nuovo). `rejected`: il server l'ha rifiutata (es. categoria tolta, caso 02):
 * resta sul telefono, non riparte da sola e si corregge da «Correggi» con lo stesso client_id. `rate`: euro per unità
 * della valuta noti al momento del salvataggio, per mostrarla subito col cambio giusto (caso 09).
 */
export interface Pending {
  client_id: string; json: Record<string, unknown>; at: string; owner?: string; rejected?: string; rate?: number | null;
  /** Eliminata dalla riga provvisoria senza sapere se il server l'aveva registrata: parte una DELETE, non il POST (D03). */
  drop?: boolean;
  /**
   * A che punto era la copia quando la spesa è partita la prima volta: da lì in poi il server può averla registrata, e
   * un altro dispositivo eliminata. Se intanto il server ha tolto le tracce di allora non lo sa più dire, e chiede
   * (27 dic 2026). `null`: mai partita. Manca nelle voci scritte da una versione di prima: non si sa.
   */
  tried?: number | null;
  /** Solo nell'elenco delle spese registrate ma non ancora nella copia (`SENT`): id del movimento e quando il server ha risposto. */
  done?: string; doneAt?: number;
}

const listeners = new Set<(n: number) => void>();

/**
 * Il server ha rifiutato la richiesta (400, 404, 409…): riprovare non cambierebbe niente. Negli altri casi (server non
 * raggiunto, sessione scaduta, troppe richieste) la voce resta in coda e si riprova più tardi.
 */
const refused = (e: unknown): e is ApiError => e instanceof ApiError && !isUnreachable(e) && ![401, 403, 408, 429].includes(e.status);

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
    // Le righe provvisorie della copia vengono dalla coda: chi la cambia fa ridisegnare anche le schermate, non solo
    // l'avviso in alto. «Scarta» svuotava la coda e la Home restava col saldo di prima fino alla ricarica (B2).
    localChanged();
    return true;
  } catch { return false; }
}

// ---- Spese registrate dal server e non ancora nella copia (B1, 20 dic 2026) ----
// Il server ha risposto con l'id, ma la sincronizzazione che porta la riga vera non è riuscita (rete caduta subito
// dopo): la voce esce dalla coda (non deve ripartire né bloccare niente) e passa qui, così la riga provvisoria resta e
// saldo ed elenco non tornano indietro, anche riaprendo l'app senza rete. Si toglie quando una sincronizzazione partita
// dopo la risposta è riuscita: la riga vera è arrivata, oppure non esiste più (svuotamento).
const SENT = 'ledgy-sent';
export const SENT_KEY = SENT;
function readSent(): Pending[] {
  try { const v = JSON.parse(localStorage.getItem(SENT) ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}
function writeSent(list: Pending[]) {
  try { if (list.length) localStorage.setItem(SENT, JSON.stringify(list)); else localStorage.removeItem(SENT); } catch { /* spazio pieno: resta il comportamento di prima */ }
}
/** Le spese di questo account registrate dal server che la copia non ha ancora. */
export const sentHere = (me = owner): Pending[] => readSent().filter((p) => !p.owner || p.owner === me);
/** Id vero di una di quelle spese (la copia non lo sa ancora). */
const sentIds = new Map<string, string>();
function keepSent(clientId: string, realId: string) {
  const item = pending().find((p) => p.client_id === clientId);
  if (!item || item.drop) return;
  sentIds.set(clientId, realId);
  writeSent([...readSent().filter((p) => p.client_id !== clientId), { ...item, done: realId, doneAt: Date.now() }]);
}
/** Una sincronizzazione cominciata a `startedAt` è riuscita: le spese registrate prima sono nella copia (o non esistono più). */
export function settleSent(startedAt: number): boolean {
  const all = readSent();
  if (!all.length) return false;
  // Resta solo ciò che il server ha registrato da quando questa sincronizzazione è partita e che la copia ancora non ha.
  const left = all.filter((p) => (!p.owner || p.owner === owner) && (p.doneAt ?? 0) >= startedAt && !confirmedIdFor(p.client_id));
  if (left.length === all.length) return false;
  writeSent(left);
  return true;
}
/** Id del movimento registrato per una spesa di quell'elenco, o null. */
export const sentIdFor = (clientId: string): string | null => {
  const id = sentIds.get(clientId) ?? readSent().find((p) => p.client_id === clientId)?.done;
  return typeof id === 'string' && id ? id : null;
};
/**
 * La risposta di `POST /transactions` dice qualcosa solo con un id o con `discarded`: un 200 col corpo tagliato o con una
 * pagina al posto del JSON non è né un salvataggio né uno scarto. Prima valeva come «bilancio svuotato» e la voce usciva
 * dalla coda, anche con la spesa registrata (B3); ora resta in coda e riparte con lo stesso codice (il server non duplica).
 */
function understood(result: SaveResult | null | undefined): SaveResult {
  if (result && typeof result === 'object' && ((typeof result.id === 'string' && result.id) || result.discarded === true)) return result;
  throw new ApiError(599, 'Risposta del server non leggibile');
}

export function onOutbox(fn: (n: number) => void) {
  const onStorage = (event: StorageEvent) => { if (event.key === KEY || event.key === EDITS || event.key === null) fn(pending().length); };
  listeners.add(fn);
  window.addEventListener('storage', onStorage);
  return () => { listeners.delete(fn); window.removeEventListener('storage', onStorage); };
}

export function newClientId(): string {
  try { return crypto.randomUUID(); } catch { return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`; }
}

let owner: string | null = null;
// Ricevute temporanee per questa sessione. Alla disconnessione si svuotano anche i nomi.
const receipts: Array<{ id: string; name: string; at: string }> = [];
export const recentReceipts = () => receipts.slice();
function receipt(id: string, name: string, profile: string | null) {
  if (!profile || profile !== owner) return;
  receipts.unshift({ id, name, at: new Date().toISOString() });
  if (receipts.length > 20) receipts.pop();
  for (const notify of listeners) notify(pending().length);
}

/** L'account attivo (da /me): le spese in attesa senza proprietario (versioni precedenti) diventano sue. */
export function setOutboxOwner(id: string | null) {
  if (id !== owner) receipts.length = 0;
  owner = id;
}
export const outboxOwner = () => owner;

export function enqueue(item: Pending) {
  // Salvata a mano, adesso: è una spesa voluta, anche se era già partita una volta.
  const stamped: Pending = { ...item, owner: item.owner ?? owner ?? undefined, tried: null };
  delete stamped.rejected;
  delete stamped.drop;
  return change((list) => [...list.filter((p) => p.client_id !== item.client_id), stamped]);
}

export function dropPending(clientId: string) {
  return dropMany([clientId]);
}
/**
 * Voce arrivata al server: esce dalla coda, a meno che nel frattempo qualcuno l'abbia segnata da eliminare (un'altra
 * scheda, o il dettaglio provvisorio di questa). Quel segno deve restare, altrimenti la DELETE non parte più e la spesa
 * eliminata resta sul server (S8, audit del 12 dic di Codex: 42 € e nessun reinvio).
 */
const settleEntry = (clientId: string) => change((list) => list.filter((p) => p.client_id !== clientId || p.drop));
/** Toglie più voci con una sola scrittura della coda (svuotamento: una per voce riscriveva tutta la coda ogni volta, P06). */
export function dropMany(ids: Iterable<string>) {
  const gone = new Set(ids);
  return change((list) => list.filter((p) => !gone.has(p.client_id)));
}

/** Spese di questo account che partono da sole; in viaggio adesso; rifiutate da correggere; di un altro account. */
export function outboxState(list = pending(), me = owner) {
  const all = list.filter((p) => !p.owner || p.owner === me);
  const mine = all.filter((p) => !p.drop);
  return {
    // Eliminate sul telefono, da togliere anche dal server appena risponde (audit del 10 dic, D03).
    dropping: all.filter((p) => p.drop),
    // Una spesa appena salvata e in viaggio verso il server non è «in attesa» e non riparte da qui (`saveNow`).
    waiting: mine.filter((p) => !p.rejected && !sending.has(p.client_id)),
    // Partita ma senza risposta: il server può averla già scritta o riceverla dopo. Correzione del saldo, svuotamento e
    // ripristino la contano come ancora sul telefono (audit del 10 dic, D24 e D26).
    sending: mine.filter((p) => !p.rejected && sending.has(p.client_id)),
    rejected: mine.filter((p) => p.rejected),
    others: list.filter((p) => p.owner && p.owner !== me),
  };
}
/** Tutte le spese di questo account ancora sul telefono: in attesa, in viaggio e rifiutate. */
export function heldHere(list = pending(), me = owner) {
  const st = outboxState(list, me);
  return [...st.waiting, ...st.sending, ...st.rejected, ...st.dropping];
}
/**
 * «Elimina» su una spesa che il server forse ha già registrato (la risposta non è arrivata): resta sul telefono, nascosta,
 * finché la DELETE non arriva al server. Se il server l'aveva rifiutata non l'ha: basta toglierla dalla coda.
 */
export async function markDropped(clientId: string) {
  // Registrata dal server ma non ancora nella copia (B1): torna in coda come eliminazione, così la riga provvisoria
  // sparisce subito e la DELETE parte anche se adesso il server non risponde.
  const sent = readSent().find((p) => p.client_id === clientId);
  if (sent) {
    if (sent.done) sentIds.set(clientId, sent.done);
    writeSent(readSent().filter((p) => p.client_id !== clientId));
    const { done: _d, doneAt: _a, ...item } = sent;
    return change((list) => [...list.filter((p) => p.client_id !== clientId), { ...item, drop: true }]);
  }
  if (await change((list) => list.flatMap((p) => (p.client_id !== clientId ? [p] : p.rejected ? [] : [{ ...p, drop: true }])))) return true;
  // Memoria piena: segnare la voce la allunga e non si scrive, toglierla la accorcia. Lasciata com'era ripartirebbe col
  // prossimo invio della coda: la spesa appena eliminata arriverebbe al server (audit del 10 dic, secondo giro).
  return dropPending(clientId);
}
/** Aspetta (al massimo `ms`) le risposte delle spese in viaggio: registrate escono dalla coda, le altre restano in attesa. */
export async function settleSending(ms = 4_000) {
  const runs = [...sending.values()].map((p) => p.catch(() => null));
  if (!runs.length) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([Promise.all(runs), new Promise((ok) => { timer = setTimeout(ok, ms); })]);
  clearTimeout(timer);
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

// ---- Spesa nuova da Aggiungi, mostrata subito (8 dic 2026) ----
// Prima «Salva spesa» aspettava la risposta del server (molte query in fila, da Bali ognuna un viaggio) e poi il dettaglio
// chiedeva di nuovo al server. Ora la spesa entra nella coda (la riga provvisoria `attesa-<client_id>` compare subito nella
// copia, src/pendingRows.ts), la schermata cambia e la richiesta parte in sottofondo. È lo stesso percorso delle spese
// senza rete: se il server non risponde la spesa resta in coda; se la rifiuta resta da correggere (`rejected`).
const sending = new Map<string, Promise<string | null>>();

/** Cosa è successo alla spesa mandata in sottofondo. */
export interface SaveHooks {
  /** Il server ha risposto (anche `repeated` o `discarded`): la riga vera, se c'è, è già nella copia. */
  saved?: (result: SaveResult) => void;
  /** Rifiutata (400…): resta sul telefono da correggere, come una spesa in attesa rifiutata. */
  rejected?: (message: string) => void;
  /** Server non raggiungibile o sessione scaduta (`expired`): resta in coda e parte da sola. */
  waiting?: (expired: boolean) => void;
}

/**
 * Mette la spesa in coda e la manda subito, senza farla aspettare a chi chiama. `false`: il telefono non riesce a
 * conservarla (spazio pieno), allora chi chiama la manda e aspetta la risposta come prima.
 */
export async function saveNow(item: Pending, hooks: SaveHooks = {}): Promise<boolean> {
  const id = item.client_id;
  // Già «in viaggio» prima di entrare in coda: l'avviso in alto non la mostra come in attesa e il reinvio della coda
  // non la manda una seconda volta.
  let queued!: (ok: boolean) => void;
  const gate = new Promise<boolean>((ok) => { queued = ok; });
  const run = (async (): Promise<string | null> => {
    if (!await gate) return null;
    try {
      // Non `background`: la risposta arriva solo dopo la sincronizzazione (al massimo 4 s), così la riga vera è già
      // nella copia quando quella provvisoria si toglie (provisionalRows la nasconde da quel momento: niente doppioni).
      const result = await post(id, item.json);
      // Sincronizzazione più lenta di 4 secondi: si aspetta ancora, altrimenti la spesa sparirebbe per un momento.
      if (result.id && !result.discarded && !confirmedIdFor(id)) await sync().catch(() => {});
      // Ancora niente (rete caduta dopo la risposta): la riga provvisoria resta finché la copia non ha quella vera.
      if (result.id && !result.discarded && !confirmedIdFor(id)) keepSent(id, result.id);
      await settleEntry(id);
      localChanged();
      hooks.saved?.(result);
      return result.id && !result.discarded ? result.id : null;
    } catch (e) {
      const expired = e instanceof ApiError && e.status === 401;
      // Gli stessi casi di flushOutbox: questi si riprovano più tardi, gli altri sono un rifiuto del server.
      if (!refused(e)) hooks.waiting?.(expired);
      else {
        await change((list) => list.map((p) => (p.client_id === id ? { ...p, rejected: e.message } : p)));
        hooks.rejected?.(e.message);
      }
      return null;
    } finally {
      sending.delete(id);
      // L'avviso in alto si ridisegna: ora la spesa, se è rimasta, è davvero in attesa.
      for (const notify of listeners) notify(pending().length);
    }
  })();
  sending.set(id, run);
  const ok = await enqueue(item);
  if (!ok) sending.delete(id);
  queued(ok);
  if (ok) localChanged();
  return ok;
}

/** La spesa è ancora in viaggio verso il server (salvata da Aggiungi un attimo fa). */
export const isSending = (clientId: string) => sending.has(clientId);
/** Aspetta la risposta del server per una spesa in viaggio: id del movimento registrato, o null. */
export const whenSent = (clientId: string) => sending.get(clientId) ?? Promise.resolve(confirmedIdFor(clientId) ?? sentIdFor(clientId));

/**
 * L'id con cui il server conosce un movimento. Una spesa appena salvata ha ancora l'id provvisorio (`attesa-<codice>`):
 * dividere, confermare o chiedere all'AI aspettano la sua risposta, se no il server rispondeva «Non trovato» (24 dic 2026).
 */
export async function serverId(txId: string): Promise<string> {
  const held = /^attesa-(.+)$/.exec(txId);
  const id = held ? await whenSent(held[1]) : txId;
  if (id) return id;
  throw new Error('Il movimento è ancora solo sul telefono: riprova quando è arrivato al server');
}

/**
 * Manda una spesa in coda, dopo aver riallineato una copia ferma da tempo. Prima di partire segna nella coda a che punto
 * è la copia (il segno del primo invio resta), e al server dice il segno degli invii di PRIMA di questo. Senza rete non
 * parte niente, quindi non si segna: una spesa scritta in aereo e mandata mesi dopo non lascia dubbi.
 */
async function post(id: string, json: Record<string, unknown>): Promise<SaveResult> {
  if (!await realigned()) throw new ApiError(599, 'Server non raggiungibile');
  const item = pending().find((p) => p.client_id === id);
  const before = item && item.tried === undefined ? 0 : item?.tried ?? null;
  const mark = (tried: number | null) => change((list) => list.map((p) => (p.client_id === id ? { ...p, tried } : p)));
  if (item && item.tried == null && (typeof navigator === 'undefined' || navigator.onLine !== false)) await mark(before ?? copyCursor());
  return understood(await api<SaveResult>('/transactions', { method: 'POST', json: { ...json, client_id: id, ...(before != null ? { tried: before } : {}) } }));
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
    if (!await realigned()) return 0;
    // Le voci delle versioni precedenti non hanno il proprietario: sono dell'account attivo (l'uscita era bloccata).
    await change((list) => list.map((p) => (p.owner ? p : { ...p, owner: owner! })));
    // Prima le eliminazioni rimaste in sospeso: il server toglie la spesa se l'aveva e la segna come scartata.
    for (const item of outboxState().dropping) {
      try {
        await api(`/transactions/attesa-${encodeURIComponent(item.client_id)}`, { method: 'DELETE' });
      } catch (e) {
        if (!refused(e)) break;
      }
      if (!await change((list) => list.filter((p) => p.client_id !== item.client_id))) break;
    }
    for (const first of outboxState().waiting) {
      // La coda si rilegge a ogni voce: una spesa eliminata o corretta mentre partivano le altre non parte com'era
      // (audit Fable del 9 dic: eliminata dal dettaglio provvisorio, arrivava lo stesso al server e tornava).
      const item = outboxState().waiting.find((p) => p.client_id === first.client_id);
      if (!item) continue;
      // In viaggio come quelle di saveNow: «Elimina» nel dettaglio provvisorio aspetta la risposta ed elimina il movimento
      // registrato. Prima toglieva solo la voce dalla coda, il POST arrivava lo stesso e la spesa tornava (audit dell'8 dic sera, A11).
      let settle!: (id: string | null) => void;
      sending.set(item.client_id, new Promise<string | null>((ok) => { settle = ok; }));
      let registered: string | null = null;
      try {
        const profile = owner;
        const result = await post(item.client_id, item.json);
        registered = result.id && !result.discarded ? result.id : null;
        if (registered && !confirmedIdFor(item.client_id)) keepSent(item.client_id, registered);
        // La voce esce dalla coda mentre è ancora «in viaggio», e solo dopo si avvisa chi aspetta la risposta
        // (`settleSending`). Prima l'ordine era al contrario: col blocco fra schede la coda si riscrive un giro dopo, e la
        // correzione del saldo trovava la spesa fuori da `sending` ma ancora in coda: la contava come ancora sul telefono
        // e rifiutava, anche se il server l'aveva registrata (audit del 10 dic, secondo giro).
        if (!await settleEntry(item.client_id)) break;
        if (registered) receipt(registered, String(item.json.merchant || 'Movimento'), profile);
        sent++;
      } catch (e) {
        if (!refused(e)) break;
        if (!await change((list) => list.map((p) => (p.client_id === item.client_id ? { ...p, rejected: e.message } : p)))) break;
        onRejected?.(`Una spesa in attesa non è stata accettata: ${e.message}. È ancora sul telefono: toccala nell’avviso in alto per correggerla.`);
      } finally {
        // In ogni ramo (registrata, rifiutata, server giù, coda non scritta) chi aspetta riparte e la spesa non resta
        // «in viaggio»: a questo punto la coda dice già com'è andata.
        settle(registered);
        sending.delete(item.client_id);
      }
    }
  } finally {
    flushing = false;
  }
  return sent;
}

// ---- Modifiche fatte senza rete nel dettaglio di un movimento (caso 96) ----
// Restano sul telefono, si vedono riaprendo il movimento e partono una volta sola appena il server risponde.
const EDITS = 'ledgy-edits';
export interface PendingEdit { conflicts?: Record<string, unknown>; id: string; patch: Record<string, unknown>; owner?: string; at: string;
  /** Valore che il campo aveva quando la modifica è stata scritta: il server non la applica se nel frattempo è cambiato. */
  base?: Record<string, unknown>;
  /** Di quale movimento si parla: se viene eliminato altrove la copia non lo sa più dire. */
  about?: string;
  /** Il movimento è stato eliminato da un altro dispositivo: l'eliminazione vale, ma ciò che era scritto qui resta leggibile finché non si toglie. */
  gone?: boolean }

export function pendingEdits(): PendingEdit[] {
  try { return JSON.parse(localStorage.getItem(EDITS) ?? '[]') as PendingEdit[]; } catch { return []; }
}
/**
 * Legge, cambia e riscrive la lista con lo stesso blocco fra schede della coda delle spese: due schede che salvano
 * insieme senza rete leggevano la stessa lista e l'ultima cancellava la modifica dell'altra (audit del 10 dic, D25).
 * `update` risponde null se non c'è niente da scrivere.
 */
async function changeEdits(update: (list: PendingEdit[]) => PendingEdit[] | null): Promise<boolean> {
  const write = () => {
    const list = update(pendingEdits());
    if (!list) return false;
    if (list.length) localStorage.setItem(EDITS, JSON.stringify(list)); else localStorage.removeItem(EDITS);
    for (const notify of listeners) notify(pending().length);
    return true;
  };
  try {
    return navigator.locks ? await navigator.locks.request(EDITS, write) : write();
  } catch { return false; }
}
/** Unisce la modifica a quelle già in attesa per lo stesso movimento (l'ultima vince campo per campo). */
export function queueEdit(id: string, patch: Record<string, unknown>, base?: Record<string, unknown>) {
  return changeEdits((list) => {
    const old = list.find((e) => e.id === id && (!e.owner || e.owner === owner));
    // Il valore di partenza resta quello della prima modifica: due correzioni di fila senza rete partono dallo stesso
    // testo che c'era sul server.
    const next = { id, conflicts: old?.conflicts, patch: { ...(old?.patch ?? {}), ...patch }, base: { ...(base ?? {}), ...(old?.base ?? {}) }, about: describeHere(id) ?? old?.about, owner: old?.owner ?? owner ?? undefined, at: new Date().toISOString() };
    return [...list.filter((e) => e !== old), next];
  });
}
/** Toglie un campo dalla modifica in attesa: il testo è tornato quello del server, non deve partire niente (caso 350). */
export function dropEditField(id: string, key: string) {
  return changeEdits((list) => {
    const old = list.find((e) => e.id === id && (!e.owner || e.owner === owner));
    if (!old || !(key in old.patch)) return null;
    const patch = { ...old.patch };
    delete patch[key];
    const rest = list.filter((e) => e !== old);
    const conflicts = { ...old.conflicts };
    delete conflicts[key];
    return Object.keys(patch).length ? [...rest, { ...old, conflicts: Object.keys(conflicts).length ? conflicts : undefined, patch, at: new Date().toISOString() }] : rest;
  });
}
/** Movimento eliminato: le modifiche fatte senza rete e non ancora partite non servono più. */
export const dropEdits = (id: string) => changeEdits((list) => {
  const rest = list.filter((e) => e.id !== id || (!!e.owner && e.owner !== owner));
  return rest.length < list.length ? rest : null;
});
export const editFor = (id: string) => pendingEdits().find((e) => e.id === id && (!e.owner || e.owner === owner))?.patch ?? null;

/**
 * Un PUT riuscito porta al server il valore nuovo dei campi mandati: quello più vecchio rimasto in coda per gli stessi
 * campi non deve partire dopo. Con la rete instabile la nota «A» finiva in coda, la correzione «AB» si salvava, e poi
 * `flushEdits` rimandava «A» (audit del 10 dic, secondo giro). `api()` chiama questa funzione prima di ogni PUT, per
 * chiunque salvi un movimento (dettaglio, Abbonamenti, `flushEdits` stesso), e la funzione che riceve quando il server
 * lo accetta. Si toglie solo ciò che era in coda prima della richiesta ed è rimasto uguale: un valore messo in coda
 * mentre la richiesta era in viaggio è più nuovo e resta.
 */
export function supersededEdits(path: string, json: unknown): (() => Promise<void>) | null {
  const m = json && typeof json === 'object' ? /^\/transactions\/([^/?]+)$/.exec(path) : null;
  // Anche una modifica messa in coda sulla riga provvisoria (`attesa-<codice>`) quando il PUT va all'id vero: è la stessa
  // spesa, e senza questo il valore vecchio ripartiva dopo il salvataggio nuovo (audit dell'11 dic 2026).
  const sameTx = (id: string) => {
    if (id === m![1] || encodeURIComponent(id) === m![1]) return true;
    const held = /^attesa-(.+)$/.exec(id);
    return !!held && confirmedIdFor(held[1]) === m![1];
  };
  const old = m && pendingEdits().find((e) => (!e.owner || e.owner === owner) && sameTx(e.id));
  const keys = old ? Object.keys(json as object).filter((k) => k in old.patch) : [];
  if (!old || !keys.length) return null;
  const profile = owner;
  return async () => {
    for (const k of keys) {
      if (owner !== profile) break;
      const now = editFor(old.id);
      if (now && k in now && JSON.stringify(now[k]) === JSON.stringify(old.patch[k])) await dropEditField(old.id, k);
    }
  };
}

/** Manda le modifiche in attesa di questo account. Rifiutate: si scartano dicendolo; con il movimento eliminato altrove restano da leggere. */
export async function flushEdits(onRejected?: (msg: string) => void): Promise<number> {
  if (!owner) return 0;
  let sent = 0;
  const all = pending();
  const waiting = new Set(all.filter((p) => !p.drop).map((p) => `attesa-${p.client_id}`));
  // Spesa segnata come eliminata: la sua modifica non serve più. Restava in coda per sempre e, tolta la spesa, partiva
  // un PUT su un movimento cancellato che il server rifiutava con un avviso inutile (audit del 12 dic 2026).
  const dropped = new Set(all.filter((p) => p.drop).map((p) => `attesa-${p.client_id}`));
  // La coda si rilegge a ogni voce, come in `flushOutbox`: mentre una modifica è in viaggio il proprietario può salvare
  // online il valore giusto dello stesso campo, e `supersededEdits` toglie quello vecchio dalla coda. Con l'elenco letto
  // una volta sola il vecchio partiva lo stesso e riscriveva il nome appena corretto (S9, audit del 12 dic di Codex:
  // il cron aggiungeva poi una seconda rata da 45 €).
  const profile = owner;
  for (const ref of editsHere()) {
    if (owner !== profile) break;
    const e = pendingEdits().find((x) => x.id === ref.id && x.at === ref.at && x.owner === ref.owner);
    if (!e || e.conflicts || e.gone || !Object.keys(e.patch).length) continue;
    if (dropped.has(e.id)) { await changeEdits((list) => list.filter((x) => x.id !== e.id || x.at !== e.at || x.owner !== e.owner)); continue; }
    // La spesa non è ancora partita: la modifica aspetta lei (caso 235), poi il server la trova dal codice.
    if (waiting.has(e.id)) continue;
    try {
      const result = await api<{ conflicts?: Record<string, unknown> }>(`/transactions/${encodeURIComponent(e.id)}`, { method: 'PUT', json: { ...e.patch, ...(e.base && Object.keys(e.base).length ? { if_unchanged: e.base } : {}) } });
      if (result?.conflicts) {
        const conflicts = result.conflicts;
        const patch = Object.fromEntries(Object.keys(conflicts).map(key => [key, e.patch[key]]));
        await changeEdits(list => list.map(x => x.id === e.id && x.owner === e.owner && x.at === e.at
          ? { ...x, conflicts, patch, base: conflicts, at: new Date().toISOString() } : x));
        onRejected?.('Modifica da confrontare in Altro › Questo dispositivo');
        continue;
      }
      receipt(e.id, 'Modifica', profile);
    } catch (err) {
      if (!refused(err)) break;
      if (err.status === 404) {
        // Prima il testo scritto qui si perdeva con l'avviso di un momento (27 dic 2026).
        await changeEdits((list) => list.map((x) => (x.id === e.id && x.at === e.at && x.owner === e.owner ? { ...x, gone: true } : x)));
        onRejected?.('Avevi modificato un movimento che è stato eliminato da un altro dispositivo: quello che avevi scritto è in Altro › Questo dispositivo');
        continue;
      }
      onRejected?.(`Una modifica fatta senza rete non è stata accettata: ${err.message}`);
    }
    await changeEdits((list) => list.filter((x) => x.id !== e.id || x.at !== e.at || x.owner !== e.owner));
    sent++;
  }
  return sent;
}

export const editsHere = () => pendingEdits().filter(e => !e.owner || e.owner === owner);

/** Conferma campo per campo, senza scartare una modifica arrivata da un'altra scheda. */
export function resolveField(edit: PendingEdit, key: string, local: boolean) {
  return changeEdits(list => {
    const old = list.find(x => x.id === edit.id && x.at === edit.at && x.owner === edit.owner && (!x.owner || x.owner === owner));
    if (!old?.conflicts || !(key in old.conflicts)) return null;
    const conflicts = { ...old.conflicts }, patch = { ...old.patch };
    delete conflicts[key];
    if (!local) delete patch[key];
    const rest = list.filter(x => x !== old);
    if (Object.keys(patch).length) rest.push({ ...old, at: new Date().toISOString(), patch,
      conflicts: Object.keys(conflicts).length ? conflicts : undefined });
    return rest;
  });
}
