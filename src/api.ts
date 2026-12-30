// Accesso all'API del Worker. In caso di 401 (sessione persa) l'app riparte, come ospite se serve.
// Le letture che la copia completa sul telefono sa fare (src/localcopy.ts) non vanno al server.
import { forgetChat } from './chat';
import type { Theme } from '../shared/themes';
import { clearLocal, confirmedIdFor, copyCursor, copyOwner, localGet, onSyncStatus, optimistic, readSignal, realigned, sync, touched } from './localcopy';
// outbox.ts importa a sua volta questo file (come localcopy.ts): la sua funzione si usa solo dentro `api()`, mai al caricamento.
import { supersededEdits } from './outbox';
import { flushDeletions } from './deletions';
import { choicesHere, flushChoices, settleChoices, supersedeChoice } from './choices';
import type { Change } from './optimistic';
import type { CardFx } from '../shared/cardfx';
import type { IncomePlan } from '../shared/income';

export class ApiError extends Error {
  /** `write`: era una modifica (non una lettura). */
  constructor(public status: number, message: string, public data?: unknown, public write = false) {
    super(message);
  }
}

/**
 * Messaggio per una modifica fallita che nessuna schermata ha gestito (interruttori, elimina, rinomina…): prima il tocco
 * non faceva niente e non diceva niente. Le letture hanno già il loro avviso; con 401 l'app porta all'accesso.
 */
export function unhandledMessage(reason: unknown): string | null {
  return reason instanceof ApiError && reason.write && reason.status !== 401 ? `Non riuscito: ${reason.message}` : null;
}

/** L'iscrizione alle notifiche di questo browser, se c'è: l'indirizzo è la chiave sul server. */
export async function pushEndpoint(): Promise<string | null> {
  try {
    const reg = typeof navigator !== 'undefined' && navigator.serviceWorker ? await navigator.serviceWorker.getRegistration() : undefined;
    return (await reg?.pushManager.getSubscription())?.endpoint ?? null;
  } catch {
    return null;
  }
}
/** Dopo un accesso l'iscrizione già presente nel browser passa all'account di adesso (`/push/subscribe` la riassegna). */
export async function reattachPush(): Promise<void> {
  const endpoint = await pushEndpoint();
  if (endpoint) await api('/push/subscribe', { method: 'POST', json: { endpoint } }).catch(() => {});
}
const AUTH_PATHS = ['/me', '/guest', '/login', '/register', '/password/recover'];

let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn;
}

// ---- Copia locale delle letture: se il server non risponde, l'app si apre con gli ultimi dati visti ----
const CACHE = 'ledgy-c:';
/** La data di oggi cambia la chiave ogni giorno: per la copia locale non conta. */
const cacheKey = (path: string) => CACHE + path.replace(/([?&])today=[^&]*&?/, '$1').replace(/[?&]$/, '');

function cacheWrite(path: string, data: unknown) {
  try {
    const text = JSON.stringify({ at: new Date().toISOString(), data });
    if (text.length > 400_000) return;
    try { localStorage.setItem(cacheKey(path), text); } catch {
      clearReads(); // spazio pieno: si ricomincia da capo
      localStorage.setItem(cacheKey(path), text);
    }
  } catch { /* senza copia locale si va avanti lo stesso */ }
}

function cacheRead<T>(path: string): { at: string; data: T } | null {
  try {
    const t = localStorage.getItem(cacheKey(path));
    return t ? JSON.parse(t) : null;
  } catch { return null; }
}

/** Ultima scrittura per ogni parte dell'API («rules», «capture»…): una lettura salvata prima di allora è superata. */
const written = new Map<string, string>();
const partOf = (path: string) => path.split(/[/?]/)[1] ?? '';
/**
 * L'ultima risposta vista di un elenco che sa solo il server (Regole, Cattura, Negozi): la pagina si apre con questa e si
 * corregge appena arriva quella nuova (`useList` in src/store.tsx). Mai dopo una modifica fatta qui: tornerebbe per un
 * attimo l'elenco di prima.
 */
export function lastSeen(path: string): unknown | undefined {
  const seen = cacheRead<unknown>(path);
  return seen && seen.at > (written.get(partOf(path)) ?? '') ? seen.data : undefined;
}

/** L'account con cui aprire l'app senza aspettare il server: l'ultimo `/me` letto, se la copia sul telefono è la sua. */
export function knownAccount(): string | null {
  const id = cacheRead<{ id: string | null }>('/me')?.data?.id;
  return id && id === copyOwner() ? id : null;
}

function clearReads() {
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith(CACHE)) localStorage.removeItem(k);
  } catch { /* niente */ }
}

/** Da chiamare all'uscita e al cambio di account: i dati di un account non restano sul telefono. */
export function clearCache() {
  clearReads();
  // La conversazione con l'Assistente e le sue bozze sono del profilo che esce (caso 160), come i filtri dei
  // Movimenti: col viaggio o la carta dell'altro profilo il nuovo elenco restava vuoto (22 dic 2026).
  forgetChat();
  try { for (const k of ['ledgy-review-text', 'ledgy-filters']) sessionStorage.removeItem(k); } catch { /* niente */ }
}

/** Stato della connessione col server: `since` è l'ora dei dati mostrati quando il server non risponde. */
type Offline = { offline: boolean; since: string | null };
let offline: Offline = { offline: false, since: null };
const listeners = new Set<(o: Offline) => void>();
function setOffline(next: Offline) {
  if (next.offline === offline.offline && next.since === offline.since) return;
  offline = next;
  for (const l of listeners) l(offline);
}
export function getOffline() { return offline; }
export function onOffline(fn: (o: Offline) => void) { listeners.add(fn); return () => { listeners.delete(fn); }; }
/**
 * Chiama `again` quando il server torna raggiungibile, se `failed()` dice che l'ultima lettura era fallita. Serve alle
 * schermate aperte senza rete e mai viste prima (Negozi, Regole, Cattura: nessuna copia da mostrare): restavano in
 * «Caricamento…» o con «server non raggiungibile» finché non si ricaricava la pagina a mano, anche dopo che la
 * sincronizzazione era tornata a rispondere (audit del 13 dic 2026, blocco 15). Una lettura sola per ritorno: il segnale
 * arriva solo al passaggio da «non raggiungibile» a «raggiungibile».
 */
export function retryWhenOnline(failed: () => boolean, again: () => void) {
  return onOffline((o) => { if (!o.offline && failed()) again(); });
}

/** Il server chiede di riallineare la copia prima di scrivere (`requireAligned` in worker/sync.ts). */
const wantsResync = async (res: Response) => res.status === 409 && !!((await res.clone().json().catch(() => null)) as { resync?: boolean } | null)?.resync;

/** Il server non ha risposto (rete assente o errore suo): la richiesta si può riprovare più tardi. */
export const isUnreachable = (e: unknown) => e instanceof ApiError && e.status >= 500;

/** Dettaglio di un movimento: prima il server (testo della notifica, regole), la copia solo senza rete. */
const SERVER_FIRST = /^\/transactions\/[^/?]+(\?|$)/;
/** Operazioni a pagine (import, regole sullo storico): la copia si aggiorna dopo, senza aspettarla a ogni pagina. */
const BULK = /^\/(backup\/import|import\/wallet|rules\/[^/]+\/apply)/;

// Quello che del dettaglio sa solo il server (testo della notifica, regole applicate): si ricorda dall'ultima risposta,
// così il dettaglio letto dalla copia non lo perde.
const serverOnly = new Map<string, { capture: unknown; rules: unknown }>();
function rememberDetail(data: unknown) {
  const d = data as { id?: unknown; capture?: unknown; rules?: unknown } | null;
  if (!d || typeof d.id !== 'string') return;
  if (serverOnly.size > 200) serverOnly.clear();
  serverOnly.set(d.id, { capture: d.capture ?? null, rules: d.rules ?? [] });
}
/**
 * Dettaglio di un movimento dalla copia sul telefono, o `undefined`. Si apre subito con questo e poi arriva quello del
 * server (`useDetail` in src/store.tsx). `onlyTouched`: solo se ha una modifica mostrata e non ancora sincronizzata.
 */
export function localDetail(path: string, onlyTouched = false): unknown | undefined {
  const m = SERVER_FIRST.exec(path);
  if (!m || path.includes('?')) return undefined;
  const id = decodeURIComponent(path.slice('/transactions/'.length));
  if (onlyTouched && !touched(id)) return undefined;
  const local = localGet(path) as Record<string, unknown> | undefined;
  return local === undefined ? undefined : { ...local, ...(serverOnly.get(id) ?? {}) };
}

/** Ciò che la copia sul telefono sa già dire di una lettura, senza aspettare (`useApi` ci fa il primo disegno). */
export const localNow = (path: string): unknown | undefined => (SERVER_FIRST.test(path) ? localDetail(path) : localGet(path));

// Se la copia non riesce ad aggiornarsi, l'avviso in alto dice da quando sono i dati mostrati.
onSyncStatus((ok, since) => {
  if (ok) { if (offline.offline) setOffline({ offline: false, since: null }); }
  else setOffline({ offline: true, since: since ?? offline.since });
});

/** Scritture su tutto il bilancio o sull'account (vedi `flushDeletions`). */
const SETTLES = /^\/(accounts|account|backup|import|login|logout|register|guest|transactions\/[^/]+\/(split|unsplit))(\/|$)/;

/**
 * `fresh`: solo il server, mai la copia sul telefono né l'ultima risposta salvata. Per backup e ripristino: una pagina
 * vecchia farebbe un file incompleto dichiarato riuscito o un ripristino su dati sbagliati (casi 06 e 07); se il server
 * non risponde l'operazione si ferma con l'errore.
 */
export async function api<T = unknown>(path: string, init: RequestInit & { json?: unknown; fresh?: boolean; optimistic?: Change | null; background?: boolean; /** Lo dice solo src/choices.ts: è la scelta che stava aspettando, fatta in quel momento. */ choice?: number } = {}): Promise<T> {
  const { json, fresh, optimistic: change, background, choice, ...rest } = init;
  const isGet = !rest.method || rest.method === 'GET';
  // Prima di un'operazione che guarda tutto il bilancio partono le eliminazioni ancora annullabili: correggendo il saldo
  // col movimento già nascosto qui ma ancora vivo sul server, la differenza sarebbe sbagliata.
  if (isGet ? fresh && path.startsWith('/backup') : SETTLES.test(path)) { await flushChoices(true); await flushDeletions(true); }
  // `optimistic`: la modifica si vede subito nella copia e si toglie se il server la rifiuta (src/optimistic.ts).
  const shown = !isGet && change ? optimistic(change, choice) : null;
  // Una categoria scelta poco fa sullo stesso movimento, ancora annullabile, parte prima di questa scrittura.
  if (!isGet && !choice && choicesHere().length) await settleChoices(path, rest.method);
  // Riga provvisoria di una spesa in attesa: esiste solo sul telefono. Appena il server la registra, il dettaglio
  // passa al movimento confermato (caso 03: prima il server rispondeva «Non trovato»).
  const held = isGet ? path.match(/^\/transactions\/attesa-([^/?]+)$/) : null;
  if (held && !fresh) {
    const local = localGet(path);
    if (local !== undefined) return local as T;
    const real = confirmedIdFor(decodeURIComponent(held[1]));
    // Registrata: il movimento vero è già nella copia, si apre da lì (il dettaglio passa al suo indirizzo e chiede poi
    // al server il testo della notifica e le regole).
    if (real) return (localDetail(`/transactions/${encodeURIComponent(real)}`) as T | undefined) ?? api<T>(`/transactions/${encodeURIComponent(real)}`, init);
  }
  if (isGet && !fresh && !SERVER_FIRST.test(path)) {
    const local = localGet(path);
    if (local !== undefined) return local as T;
  }
  // Una modifica appena fatta e non ancora arrivata dal server: il dettaglio viene dalla copia, che la mostra già
  // (il server risponderebbe ancora col valore di prima).
  if (isGet && !fresh) {
    const shownNow = localDetail(path, true);
    if (shownNow !== undefined) return shownNow as T;
  }
  // Un PUT di un movimento supera le modifiche più vecchie degli stessi campi fatte senza rete e ancora in coda: si
  // guardano prima della richiesta e si tolgono se il server la accetta (audit del 10 dic, secondo giro).
  const superseded = rest.method === 'PUT' ? supersededEdits(path, json) : null;
  const unreachable = () => new Response(JSON.stringify({ error: 'Server non raggiungibile' }), { status: 599, headers: { 'content-type': 'application/json' } });
  const ask = async () => {
    try {
      return await fetch(`/api${path}`, {
        credentials: 'same-origin',
        ...(fresh ? { cache: 'no-store' as RequestCache } : {}),
        ...(isGet ? { signal: readSignal() } : {}),
        ...rest,
        // A che punto è la copia: il server ferma una scrittura da una copia più vecchia delle tracce che ha tolto.
        headers: { ...(json !== undefined ? { 'content-type': 'application/json' } : {}), ...(isGet ? {} : { 'x-ledgy-sync': String(copyCursor()) }), ...(rest.headers ?? {}) },
        body: json !== undefined ? JSON.stringify(json) : rest.body,
      });
    } catch {
      return unreachable();
    }
  };
  // Copia ferma da più di un giorno: prima si riallinea. Senza copia (primo avvio, accesso) non c'è niente da riallineare.
  if (!isGet && !AUTH_PATHS.includes(path) && copyCursor()) await realigned();
  let res = await ask();
  if (!isGet && await wantsResync(res)) {
    await sync().catch(() => {});
    res = await ask();
    // Ancora indietro: come se il server non rispondesse, così ogni coda tiene ciò che ha e riprova.
    if (await wantsResync(res)) res = unreachable();
  }
  if (res.status === 401 && !AUTH_PATHS.includes(path)) { clearCache(); void clearLocal(); onUnauthorized(); }
  const isJson = () => !!res.headers.get('content-type')?.includes('json');
  let data: any; // risposta del server, forma diversa per ogni indirizzo
  try {
    data = isJson() ? await res.json() : await res.text();
  } catch {
    // La connessione è caduta a metà risposta. Una lettura vale come server non raggiungibile (la copia sul telefono la
    // sostituisce): prima diventava un oggetto vuoto, che la schermata mostrava e la copia si teneva (22 dic 2026).
    if (isGet && res.ok) res = unreachable();
    data = isGet && res.status === 599 ? { error: 'Server non raggiungibile' } : {};
  }
  if (!res.ok) {
    shown?.rollback();
    if (isGet && !fresh && res.status >= 500) {
      const local = localGet(path);
      if (local !== undefined) { setOffline({ offline: true, since: offline.since }); return local as T; }
      const cached = cacheRead<T>(path);
      if (cached) {
        setOffline({ offline: true, since: offline.since && offline.since < cached.at ? offline.since : cached.at });
        return cached.data;
      }
    }
    if (res.status >= 500) setOffline({ offline: true, since: offline.since });
    throw new ApiError(res.status, (data as { error?: string })?.error ?? `Errore ${res.status}`, data, !isGet);
  }
  if (isGet && !fresh) cacheWrite(path, data);
  if (isGet && SERVER_FIRST.test(path)) rememberDetail(data);
  if (offline.offline) setOffline({ offline: false, since: null });
  shown?.commit();
  if (!isGet) {
    written.set(partOf(path), new Date().toISOString());
    if (!choice) supersedeChoice(path, json);
    if (superseded && !data?.conflicts) await superseded();
    // Accesso, uscita, cambio di account: la copia ricomincia da capo. Ogni altra modifica: la copia si aggiorna
    // prima di rispondere, così la schermata che si ridisegna subito dopo vede già il cambiamento.
    if (AUTH_PATHS.includes(path) || path === '/logout') {
      await clearLocal();
      void sync();
      // Le notifiche di questo telefono vanno all'account in cui si è appena entrati (audit Fable del 9 dic: dopo «Esci»
      // restavano legate all'account di prima, che continuava a mandargli i suoi avvisi).
      if (path !== '/logout') void reattachPush();
    } else if (BULK.test(path) || background) void sync();
    // Al massimo 4 secondi: con la rete lenta la modifica è già salvata sul server, la copia si aggiorna dopo.
    else await Promise.race([sync().catch(() => {}), new Promise((ok) => setTimeout(ok, 4000))]);
  }
  return data as T;
}

export interface Account { id: string; name: string; type: string; currency: string; initial_balance: number; balance: number; balance_eur: number | null; color: string | null }
export interface Category { id: string; name: string; parent_id: string | null; kind: 'expense' | 'income'; nature: string | null; color: string | null; icon: string | null }
export interface Label { id: string; name: string }
export type { Theme } from '../shared/themes';
export interface Settings { timezone: string; recovery_created_at: string | null; display_currency: string; theme: Theme; home_layout: string[] | null; home_layout_v?: number | null; features?: Record<string, boolean>; dismissed_alerts?: string[]; income_plan?: IncomePlan | null }
export type HomeAppearance = Partial<Pick<Settings, 'theme' | 'home_layout'>>;
export interface Bootstrap {
  accounts: Account[]; categories: Category[]; labels: Label[]; review_count: number; settings: Settings; account: { email: string | null };
  /** Spente o archiviate: solo per mostrare il nome nello storico (caso 124). */
  archived_categories?: Array<Pick<Category, 'id' | 'name' | 'parent_id' | 'kind' | 'color' | 'icon'>>;
  archived_accounts?: Array<{ id: string; name: string; currency: string }>;
}

export interface Tx {
  id: string;
  type: 'expense' | 'income' | 'transfer';
  account_id: string | null;
  amount: number;
  currency: string;
  amount_eur: number;
  fx_rate: number | null;
  fx_date: string | null;
  occurred_at: string;
  merchant_raw: string | null;
  merchant: string | null;
  note: string | null;
  category_id: string | null;
  nature: 'must' | 'need' | 'want' | null;
  card: string | null;
  source: string;
  status: 'confirmed' | 'review';
  review_reason: string | null;
  review_choices: string[];
  duplicate_of: string | null;
  labels: string[];
  rule_ids: string[];
  place: string | null;
  /** Paese scelto a mano (vale per tutto il giorno); null = dove eri quel giorno, deciso da Ledgy. */
  country?: string | null;
  /** Quote di una spesa divisa: lo stesso codice (id della prima). */
  split_group?: string | null;
  /** I due lati di un giroconto o di un prelievo: lo stesso codice. */
  transfer_group?: string | null;
  /** Quando il server l'ha registrato. Una spesa ancora solo sul telefono non ce l'ha. */
  created_at?: string;
}

export type { CardFx };
export interface TxDetail extends Tx {
  capture: { id: string; app: string | null; title: string | null; text: string; received_at: string; detail: string | null } | null;
  rules: Array<{ id: string; name: string }>;
  /** Ricarico sul cambio della carta di questa spesa, se calcolato. */
  card_fx: CardFx | null;
  /** Costo del cambio stimato, millesimi di euro. */
  fx_fee: number | null;
  split_group: string | null;
  /** Le parti, se la spesa è divisa in più categorie. */
  split: Array<{ id: string; amount: number; currency: string; amount_eur: number; fx_rate: number | null; category_id: string | null }> | null;
}

export interface Stats {
  from: string;
  to: string;
  spent: number;
  income: number;
  count: number;
  previous: { from: string; to: string; spent: number; income: number };
  /** Gli stessi giorni del periodo prima, solo con un periodo in corso (una risposta salvata prima non ce l'ha). */
  previous_same?: { from: string; to: string; spent: number; income: number } | null;
  forecast: number;
  /** Spesa con data fino a oggi e spese con data futura del periodo (caso 28). */
  spent_to_date: number;
  planned: number;
  /** Movimenti del periodo senza cambio: valgono 0 € nei totali (caso 23). */
  missing_fx: number;
  /** Senza cambio per tipo (caso 258). */
  missing_fx_by_type?: { expense: number; income: number };
  days: { total: number; elapsed: number };
  by_category: Array<{ category_id: string | null; total: number; count: number }>;
  by_subcategory: Array<{ category_id: string | null; parent_id: string | null; total: number; count: number }>;
  income_by_category: Array<{ category_id: string | null; total: number; count: number }>;
  links?: Array<{category_id:string|null;card:string|null;total:number;count:number}>;
  by_card: Array<{ card: string | null; total: number; count: number }>;
  by_nature: Array<{ nature: string | null; total: number }>;
  by_merchant: Array<{ merchant: string; total: number; count: number }>;
  daily: Array<{ day: string; spent: number; income: number; must: number; need: number; want: number }>;
}
