// Copia completa dei dati sul telefono (IndexedDB). Le schermate leggono da qui (shared/local.ts calcola le stesse
// risposte del server), così si aprono subito e funzionano anche senza rete; il server resta l'archivio vero.
// Aggiornamento: GET /api/sync?since=<cursore> porta solo le righe cambiate (all'apertura, quando l'app torna in primo
// piano, ogni minuto e dopo ogni modifica). La prima volta, o se la copia è troppo vecchia, si riscarica tutto a pagine.
import { LOCAL_TABLES, LocalDb, type LocalSnapshot, type Row, type SyncResponse } from '../shared/local';
import { pending } from './outbox';
import { provisionalRows } from './pendingRows';
import { missingRefs } from '../shared/restore';
import type { HomeAppearance } from './api';
import type { Change } from './optimistic';

const IDB = 'ledgy-copy';
const STORE = 'copy';
const KEY = 'v1';

let db: LocalDb | null = null;
/** Cresce a ogni cambio della copia (anche senza cambio di cursore, es. dopo un riscaricamento). */
let version = 0;
let running: Promise<void> | null = null;
let again = false;
let lastSync = 0;
let lastOk: string | null = null;
let gen = 0;
let appearanceVersion = 0;
const confirmedAppearance = new Map<string, { value: unknown; version: number }>();
let started = false;
const listeners = new Set<() => void>();
const statusListeners = new Set<(ok: boolean, since: string | null) => void>();

/** Avvisa le schermate che i dati sono cambiati (le letture si rifanno dalla copia). */
export function onLocalChange(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; }
/** Rete: `ok` false se l'ultima sincronizzazione non ha raggiunto il server (`since` = ora dei dati mostrati). */
export function onSyncStatus(fn: (ok: boolean, since: string | null) => void) { statusListeners.add(fn); return () => { statusListeners.delete(fn); }; }
const emit = () => { version++; for (const l of listeners) l(); };
/** Le spese in coda sono cambiate (src/outbox.ts, `saveNow`): le schermate rileggono, con la riga provvisoria o senza. */
export const localChanged = () => emit();
const status = (ok: boolean) => { for (const l of statusListeners) l(ok, ok ? null : lastOk); };

// ---- IndexedDB (in una finestra privata può mancare: allora la copia vive solo in memoria) ----
function open(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      const r = indexedDB.open(IDB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}
async function idbGet(): Promise<(LocalSnapshot & { at?: string }) | null> {
  const d = await open();
  if (!d) return null;
  return new Promise((resolve) => {
    try {
      const r = d.transaction(STORE).objectStore(STORE).get(KEY);
      r.onsuccess = () => resolve((r.result as LocalSnapshot) ?? null);
      r.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}
let saveTimer: ReturnType<typeof setTimeout> | null = null;
function save() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    if (!db) return;
    const d = await open();
    if (!d) return;
    try { d.transaction(STORE, 'readwrite').objectStore(STORE).put({ ...db.snapshot(), at: lastOk }, KEY); } catch { /* spazio pieno: resta in memoria */ }
  }, 300);
}

/** All'uscita o al cambio di account: la copia si cancella. */
export async function clearLocal() {
  gen++;
  touches.length = 0;
  confirmedAppearance.clear();
  db = null;
  lastSync = 0;
  const d = await open();
  try { d?.transaction(STORE, 'readwrite').objectStore(STORE).delete(KEY); } catch { /* niente */ }
}

export const localSession = () => gen;

/** Protegge i PUT confermati anche se un download della copia, partito prima, arriva in ritardo. */
export function rememberHomeAppearance(session: number, patch: HomeAppearance) {
  if (session !== gen) return false;
  const version = ++appearanceVersion;
  for (const [key, value] of Object.entries(patch)) confirmedAppearance.set(key, { value, version });
  if (db) {
    db.extras.settings = { ...db.extras.settings, ...patch };
    save();
    emit();
  }
  return true;
}

// ---- Spese aggiunte senza rete: compaiono subito nella copia, finché il server non le registra ----
function provisional(): Row[] {
  if (!db) return [];
  // Solo le spese dell'account di questa copia: la coda del telefono tiene anche quelle di un altro account (sessione
  // scaduta, poi è entrato un altro) e finivano nell'elenco e nel saldo di chi non le aveva scritte. Quelle senza
  // proprietario (versioni precedenti) sono dell'account attivo, come in flushOutbox.
  const me = db.extras.user_id;
  return provisionalRows(pending().filter((p) => !p.owner || p.owner === me), db.extras.rates, db.tables.transactions.values());
}
// ---- Modifiche mostrate subito (src/optimistic.ts) ----
// Un ritocco sta sopra la copia finché il server non ha risposto e una sincronizzazione partita dopo la risposta ha
// portato la riga vera. La copia salvata e il cursore non cambiano mai per un ritocco.
interface Touch { change: Change; /** Numero dell'ultima sincronizzazione partita quando il server ha risposto. */ settled: number | null }
const touches: Touch[] = [];
let syncSeq = 0;

/** Mostra subito una modifica. `commit`: il server l'ha accettata (resta finché arriva la riga vera); `rollback`: rifiutata. */
export function optimistic(change: Change): { commit: () => void; rollback: () => void } {
  const touch: Touch = { change, settled: null };
  if (!db) return { commit() {}, rollback() {} };
  touches.push(touch);
  emit();
  return {
    commit() { touch.settled = syncSeq; },
    rollback() {
      const i = touches.indexOf(touch);
      if (i < 0) return;
      touches.splice(i, 1);
      emit();
    },
  };
}
/** Il movimento ha una modifica mostrata e non ancora arrivata dal server: il dettaglio si legge dalla copia. */
export const touched = (id: string) => touches.some((t) => t.change.ids.includes(id));

// La copia con le spese in attesa si ricostruisce solo quando cambiano copia o spese in attesa (prima a ogni lettura:
// con qualche spesa offline e 8 riquadri nella Home erano 8 copie da migliaia di righe a ogni disegno).
let pendingKey = '';
let pendingDb: LocalDb | null = null;
function withPending(): LocalDb | null {
  if (!db) return null;
  const extra = provisional();
  if (!extra.length && !touches.length) return db;
  const key = `${db.cursor}|${version}|${JSON.stringify(extra.map((r) => [r.id, r.amount, r.occurred_at]))}`;
  if (key !== pendingKey || !pendingDb) {
    const snap = db.snapshot();
    snap.tables.transactions = [...snap.tables.transactions, ...extra];
    pendingDb = new LocalDb(snap);
    // Ogni ritocco nell'ordine in cui è stato fatto: un errore in uno non ferma le letture.
    for (const t of touches) { try { t.change.apply(pendingDb.tables.transactions, pendingDb.tables.categories); } catch { /* resta la riga della copia */ } }
    pendingKey = key;
  }
  return pendingDb;
}

/** Id del movimento confermato di una spesa partita dal telefono (`external_id = app:<client_id>`), se la copia lo ha. */
export function confirmedIdFor(clientId: string): string | null {
  if (!db) return null;
  for (const t of db.tables.transactions.values()) if (t.external_id === `app:${clientId}` && !t.deleted_at) return String(t.id);
  return null;
}

/** Risposta dalla copia per un GET dell'API, o `undefined` (allora si chiede al server). */
export function localGet(path: string): unknown | undefined {
  const d = withPending();
  if (!d) return undefined;
  let r: unknown;
  try { r = d.get(path); } catch { return undefined; }
  // Cambiando schermata la copia chiede i cambi al server, al massimo ogni 10 secondi.
  if (r !== undefined && Date.now() - lastSync > 10_000) void sync();
  return r;
}

// ---- Sincronizzazione ----
async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`/api${path}`, { credentials: 'same-origin' });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  return (await res.json()) as T;
}

async function downloadAll(first: SyncResponse): Promise<LocalDb> {
  const tables: Record<string, Row[]> = {};
  for (const t of LOCAL_TABLES) {
    tables[t] = [];
    let after = 0;
    for (;;) {
      const r = await getJson<{ rows: Row[]; next: number | null }>(`/sync/full?table=${t}&after=${after}&limit=1000`);
      tables[t].push(...r.rows);
      if (r.next == null) break;
      after = r.next;
    }
  }
  const { cursor, reset, changes, removed, ...extras } = first;
  void reset; void changes; void removed;
  return new LocalDb({ cursor, extras, tables });
}

async function runSync(): Promise<void> {
  lastSync = Date.now();
  const mine = gen;
  const seq = ++syncSeq;
  const appearanceAtStart = appearanceVersion;
  try {
    const r = await getJson<SyncResponse>(`/sync?since=${db?.cursor ?? 0}`);
    if (mine !== gen) return; // nel frattempo si è usciti o cambiato account
    let changed: boolean;
    if (r.reset || !db || r.user_id !== db.extras.user_id) {
      let fresh = await downloadAll(r);
      if (mine !== gen) return;
      // Un altro dispositivo ha scritto durante il primo scaricamento (caso 88): i cambi dopo il cursore iniziale si
      // applicano subito, così la copia non resta con una spesa senza il suo conto.
      // Sempre almeno un giro: anche righe valide possono essere di due momenti diversi (caso 234: spesa riunita fra
      // due pagine, restava la quota da €60 senza quella da €40 e il saldo era €940 invece di €900).
      for (let i = 0; i < 3 && (i === 0 || missingRefs(fresh.snapshot().tables).length); i++) {
        const more = await getJson<SyncResponse>(`/sync?since=${fresh.cursor}`);
        if (mine !== gen) return;
        if (more.reset) fresh = await downloadAll(more);
        else fresh.apply(more);
      }
      db = fresh;
      changed = true;
    } else changed = db.apply(r);
    for (const [key, saved] of confirmedAppearance) {
      if (saved.version <= appearanceAtStart) confirmedAppearance.delete(key);
      else {
        db.extras.settings[key] = saved.value;
        changed = true;
      }
    }
    // Questa sincronizzazione è partita dopo la risposta del server a quelle modifiche: la copia ha le righe vere.
    for (let i = touches.length - 1; i >= 0; i--) if (touches[i].settled != null && touches[i].settled! < seq) { touches.splice(i, 1); changed = true; }
    lastOk = new Date().toISOString();
    status(true);
    if (changed) { save(); emit(); }
  } catch (e) {
    // 401: sessione finita, ci pensa api() (l'app riparte). Rete o server giù: si resta sulla copia.
    if ((e as { status?: number }).status !== 401) status(false);
  }
}

/** Chiede i cambi al server. Se è già in corso, ne fa un'altra subito dopo (per le modifiche appena fatte). */
export function sync(): Promise<void> {
  if (running) { again = true; return running; }
  running = runSync().finally(async () => {
    running = null;
    if (again) { again = false; await sync(); }
  });
  return running;
}

/** All'avvio: copia salvata subito disponibile, poi i cambi dal server. */
export async function startLocal(): Promise<void> {
  if (started) return;
  started = true;
  const mine = gen;
  const snap = await idbGet();
  if (mine !== gen) return;
  if (snap && snap.tables && snap.extras) {
    db = new LocalDb(snap);
    lastOk = snap.at ?? null;
    emit();
  }
  void sync();
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void sync(); });
    setInterval(() => { if (document.visibilityState === 'visible') void sync(); }, 60_000);
  }
}
