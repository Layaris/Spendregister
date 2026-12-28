// Copia completa dei dati sul telefono (IndexedDB). Le schermate leggono da qui (shared/local.ts calcola le stesse
// risposte del server), così si aprono subito e funzionano anche senza rete; il server resta l'archivio vero.
// Aggiornamento: GET /api/sync?since=<cursore> porta solo le righe cambiate (all'apertura, quando l'app torna in primo
// piano, ogni minuto e dopo ogni modifica). La prima volta, o se la copia è troppo vecchia, si riscarica tutto a pagine.
import { readStages, stageFor, type Stage } from '../shared/stages';
import { LOCAL_TABLES, LocalDb, type LocalSnapshot, type Row, type SyncExtras, type SyncResponse } from '../shared/local';
import { heldHere, OUTBOX_KEY, SENT_KEY, sentHere, settleSent } from './outbox';
import { provisionalRows } from './pendingRows';
import { missingRefs } from '../shared/refs';
import type { HomeAppearance } from './api';
import { deleteTx, type Change } from './optimistic';
import { deletionsHere, DELETIONS_KEY } from './deletions';
import { choiceChange, choicesHere, CHOICES_KEY } from './choices';
import { formatDayShort, localDay } from './util';

const IDB = 'ledgy-copy';
const STORE = 'copy';
// Su IndexedDB la copia è una base (tutte le righe a un certo momento, il formato di sempre) più un diario dei cambi
// arrivati dopo, una voce per salvataggio. Prima ogni salvataggio riscriveva tutta la base: con 20.000 movimenti una
// nota cambiata bloccava la pagina 50 ms, 200 su un telefono lento (audit del 10 dic, P03). Una riga per chiave rendeva
// minime le scritture ma più lenta ogni apertura (20.000 valori da leggere invece di uno: 180 ms contro 66), per questo
// la base resta un valore solo e il diario si richiude nella base ogni tanto.
/** La base: `LocalSnapshot`, l'ora dei dati (`at`) e `stamp`, il codice a cui si lega il diario. */
const KEY = 'v1';
/** A quale base appartiene il diario, quante voci ha e quante righe porta. */
const HEAD = 'head';
/** Voci del diario: chiave `[J, n]`, n da 1. */
const J = 'j';
/** Oltre queste misure il diario si richiude nella base (la scrittura grande di prima, una volta ogni tanto). */
const JOURNAL_MAX = { entries: 100, rows: 1000 };
/** Con l'app in secondo piano si richiude già da qui: la scrittura grande capita quando non la si guarda. */
const JOURNAL_IDLE = { entries: 20, rows: 200 };
type Delta = Pick<SyncResponse, 'changes' | 'removed'>;
interface Head { stamp: string; n: number; rows: number }
interface Entry { stamp: string; n: number; cursor: number; extras: SyncExtras; at: string | null; deltas: Delta[] }
type Base = LocalSnapshot & { at?: string | null; stamp?: string };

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
/** Finita l'apertura della copia salvata (`startLocal`). */
let opening: Promise<void> | null = null;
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
const journal = () => IDBKeyRange.bound([J, 0], [J, Number.MAX_SAFE_INTEGER]);
/** Base, testa e voci del diario lette insieme (una transazione: sono dello stesso momento). */
async function idbLoad(): Promise<{ base: Base | null; head: Head | null; entries: Entry[] } | null> {
  const d = await open();
  if (!d) return null;
  return new Promise((resolve) => {
    try {
      const st = d.transaction(STORE).objectStore(STORE);
      const base = st.get(KEY);
      const head = st.get(HEAD);
      const entries = st.getAll(journal());
      // Le richieste di una transazione finiscono in ordine: all'ultima le prime due hanno già il risultato.
      entries.onsuccess = () => resolve({ base: (base.result as Base) ?? null, head: (head.result as Head) ?? null, entries: (entries.result as Entry[]) ?? [] });
      base.onerror = head.onerror = entries.onerror = () => resolve(null);
    } catch { resolve(null); }
    d.close(); // si chiude da sola quando la transazione è finita
  });
}
/**
 * La copia com'era all'ultimo salvataggio: la base e sopra le voci del diario, in ordine, finché sono della stessa base
 * e senza buchi. `disk` dice se questa scheda può continuare il diario (altrimenti la prossima scrittura rifà la base).
 */
function restore(saved: { base: Base; head: Head | null; entries: Entry[] }): { copy: LocalDb; at: string | null; disk: Head | null } {
  const { base, head } = saved;
  const copy = new LocalDb(base);
  let at = base.at ?? null;
  let n = 0;
  const mine = !!base.stamp && head?.stamp === base.stamp;
  if (mine) {
    try {
      for (const e of saved.entries) {
        if (e.stamp !== base.stamp || e.n !== n + 1 || e.n > head.n) break;
        // Gli stessi passi fatti in memoria quando i cambi sono arrivati (`apply`), quindi lo stesso risultato.
        for (const delta of [...e.deltas, {}]) copy.apply({ ...e.extras, cursor: e.cursor, ...delta });
        at = e.at;
        n = e.n;
      }
    } catch { /* voce illeggibile: ci si ferma a quella prima, il resto lo porta la sincronizzazione */ }
  }
  return { copy, at, disk: mine && n === head.n ? head : null };
}

/** Cosa c'è su IndexedDB secondo questa scheda (l'ultima scrittura riuscita o la lettura all'avvio); `null`: non si sa. */
let disk: Head | null = null;
/**
 * La prossima scrittura rifà la base: la copia in memoria non è più «base su disco + cambi da scrivere» (prima volta,
 * copia riscaricata, scrittura fallita, diario da richiudere). Sta a parte da `disk` perché una scrittura ancora in
 * corso, finendo, aggiorna `disk`: se nel frattempo la copia è stata riscaricata, la voce dopo finirebbe sopra la base
 * vecchia col cursore nuovo, e i cambi in mezzo non arriverebbero più.
 */
let rebase = true;
/** Cambi già nella copia in memoria e non ancora scritti. */
let unsaved: Delta[] = [];
let writing: Promise<void> = Promise.resolve();
let saveTimer: ReturnType<typeof setTimeout> | null = null;
const deltaRows = (deltas: Delta[]) => deltas.reduce((n, d) => n + [...Object.values(d.changes ?? {}), ...Object.values(d.removed ?? {})].reduce((a, x) => a + x.length, 0), 0);
const newStamp = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** Salva fra 300 ms (più salvataggi vicini diventano uno); `now` subito. Le scritture vanno una alla volta. */
function save(now = false) {
  if (saveTimer) clearTimeout(saveTimer);
  const run = () => { saveTimer = null; writing = writing.then(write, write); };
  if (now) run(); else saveTimer = setTimeout(run, 300);
}
/**
 * Una scrittura, tutta in una transazione (o c'è tutta o non c'è): una voce di diario con i cambi non ancora scritti,
 * oppure la base intera (e il diario vuoto) se la base su disco non è quella di questa scheda (prima volta, copia
 * riscaricata, un'altra scheda ha scritto, scrittura fallita) o il diario è lungo. Due schede aperte insieme rifanno
 * quindi la base a turno, come prima: vale l'ultima, sempre intera.
 */
async function write(): Promise<void> {
  const mine = gen;
  if (!db) return;
  const d = await open();
  // Senza IndexedDB la copia vive in memoria: i cambi da scrivere non si accumulano.
  if (!d) { unsaved = []; rebase = true; return; }
  if (!db || mine !== gen) { d.close(); return; }
  await new Promise<void>((done) => {
    let next: Head | null = null;
    // Fallita (spazio pieno, scheda in chiusura): su disco resta lo stato di prima, intero, e si riparte dalla base.
    // Lo stesso se la transazione non dà più notizie (su iPhone succede tornando dallo sfondo): le scritture dopo non
    // restano in fila per sempre.
    const failed = () => { clearTimeout(stuck); rebase = true; done(); };
    const stuck = setTimeout(failed, 15_000);
    try {
      const tx = d.transaction(STORE, 'readwrite');
      const st = tx.objectStore(STORE);
      const head = st.get(HEAD);
      head.onsuccess = () => {
        if (!db || mine !== gen) return;
        const h = head.result as Head | undefined;
        const rows = (disk?.rows ?? 0) + deltaRows(unsaved);
        if (!rebase && disk && h && h.stamp === disk.stamp && h.n === disk.n && disk.n < JOURNAL_MAX.entries && rows < JOURNAL_MAX.rows) {
          next = { stamp: disk.stamp, n: disk.n + 1, rows };
          st.put({ stamp: next.stamp, n: next.n, cursor: db.cursor, extras: db.extras, at: lastOk, deltas: unsaved } satisfies Entry, [J, next.n]);
        } else {
          next = { stamp: newStamp(), n: 0, rows: 0 };
          st.put({ ...db.snapshot(), at: lastOk, stamp: next.stamp } satisfies Base, KEY);
          st.delete(journal());
          rebase = false;
        }
        st.put(next, HEAD);
        unsaved = [];
      };
      tx.oncomplete = () => { clearTimeout(stuck); if (next && mine === gen) disk = next; done(); };
      tx.onabort = tx.onerror = failed;
    } catch { failed(); }
    d.close();
  });
}
/** App in secondo piano: un diario già lungo si richiude ora nella base. */
function tidy() {
  if (!db || !disk || (disk.n < JOURNAL_IDLE.entries && disk.rows < JOURNAL_IDLE.rows)) return;
  rebase = true;
  save(true);
}

/** All'uscita o al cambio di account: la copia si cancella. */
export async function clearLocal() {
  gen++;
  touches.length = 0;
  confirmedAppearance.clear();
  db = null;
  pendingDb = null;
  pendingKey = '';
  answers = null;
  lastSync = 0;
  disk = null;
  rebase = true;
  unsaved = [];
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  const d = await open();
  try { d?.transaction(STORE, 'readwrite').objectStore(STORE).clear(); } catch { /* niente */ }
  d?.close();
}

export const localSession = () => gen;
/** La copia sul telefono c'è (e quindi mostra subito le modifiche). */
export const hasCopy = () => db !== null;
/** Lo stato di un movimento com'era all'ultima sincronizzazione, senza le modifiche di qui non ancora arrivate. */
export const statusHere = (id: string): string | undefined => db?.tables.transactions.get(id)?.status as string | undefined;
/** Di chi è la copia sul telefono. */
export const copyOwner = (): string | null => (typeof db?.extras.user_id === 'string' ? db.extras.user_id : null);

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
// ---- Modifiche mostrate subito (src/optimistic.ts) ----
// Un ritocco sta sopra la copia finché il server non ha risposto e una sincronizzazione partita dopo la risposta ha
// portato la riga vera. La copia salvata e il cursore non cambiano mai per un ritocco.
interface Touch { change: Change; /** Quando è stata fatta: i ritocchi si applicano in quest'ordine, scelte di categoria comprese. */ at: number; /** Numero dell'ultima sincronizzazione partita quando il server ha risposto. */ settled: number | null }
const touches: Touch[] = [];
let syncSeq = 0;

/** Mostra subito una modifica. `commit`: il server l'ha accettata (resta finché arriva la riga vera); `rollback`: rifiutata. */
export function optimistic(change: Change, at = Date.now()): { commit: () => void; rollback: () => void } {
  const touch: Touch = { change, at, settled: null };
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
export const touched = (id: string) => touches.some((t) => t.change.ids.includes(id)) || choicesHere().some((c) => c.id === id);

// La copia con le spese in attesa si ricostruisce solo quando cambiano copia o spese in attesa (prima a ogni lettura:
// con qualche spesa offline e 8 riquadri nella Home erano 8 copie da migliaia di righe a ogni disegno).
let pendingKey = '';
let pendingDb: LocalDb | null = null;
function withPending(): LocalDb | null {
  if (!db) return null;
  // Solo le spese di questo account: entrando con un altro account quelle rimaste in coda del primo finivano nella sua
  // copia, e si vedevano in Movimenti, nel saldo, in Statistiche e nel Budget (audit del 12 dic 2026).
  // Più le spese che il server ha registrato ma che la copia non ha ancora (B1): la riga provvisoria resta fino a lì.
  const queue = [...heldHere(), ...sentHere()];
  // Movimenti eliminati da poco, con «Annulla» ancora sullo schermo o in attesa della rete (src/deletions.ts).
  const gone = deletionsHere().map((d) => d.id);
  // Categorie scelte da poco, ancora annullabili (src/choices.ts).
  const chosen = choicesHere();
  if (!queue.length && !touches.length && !gone.length && !chosen.length) { pendingDb = null; pendingKey = ''; return db; }
  // Prima si guarda se copia, ritocchi e coda sono quelli dell'ultima volta, e solo se no si rifanno le righe
  // provvisorie: farle vuol dire scorrere tutti i movimenti per sapere quali spese sono già arrivate, e succedeva a
  // ogni lettura (19 dic 2026: con una spesa in attesa e 50.000 movimenti, otto letture 58 ms; ora 0,1). La coda entra
  // nella chiave intera: anche il solo conto cambiato deve rifare la riga.
  const key = `${gen}|${db.cursor}|${version}|${JSON.stringify(queue)}|${gone.join()}|${chosen.map((c) => `${c.id} ${c.category_id}`).join()}`;
  if (key !== pendingKey) {
    pendingKey = key;
    const extra = provisionalRows(queue, db.extras.rates, db.tables.transactions.values());
    if (!extra.length && !touches.length && !gone.length && !chosen.length) { pendingDb = null; return db; }
    const snap = db.snapshot();
    snap.tables.transactions = [...snap.tables.transactions, ...extra];
    pendingDb = new LocalDb(snap);
    // Ogni ritocco nell'ordine in cui è stato fatto: un errore in uno non ferma le letture.
    const layers = [...touches, ...chosen.map((c) => ({ change: choiceChange(c), at: c.at }))].sort((a, b) => a.at - b.at);
    for (const t of [...layers, ...gone.map((id) => ({ change: deleteTx(id) }))]) { try { t.change.apply(pendingDb.tables.transactions, pendingDb.tables.categories); } catch { /* resta la riga della copia */ } }
  }
  return pendingDb ?? db;
}

/** Legge solo i viaggi attivi. Aprire Aggiungi non deve calcolare le spese di tutti i viaggi. */
export function localStage(day: string) {
  const stages: Stage[] = [];
  if (!db) return undefined;
  for (const trip of db.tables.trips.values()) {
    if (trip.stages && trip.start_date <= day && day <= trip.end_date) {
      stages.push(...readStages(trip.stages, trip.start_date, trip.end_date));
    }
  }
  return stageFor(stages, day);
}

/** Id del movimento confermato di una spesa partita dal telefono (`external_id = app:<client_id>`), se la copia lo ha. */
export function confirmedIdFor(clientId: string): string | null {
  if (!db) return null;
  for (const t of db.tables.transactions.values()) if (t.external_id === `app:${clientId}` && !t.deleted_at) return String(t.id);
  return null;
}

// Risposte già calcolate, finché la copia non cambia. La stessa lettura serviva più volte di fila: all'avvio ogni scheda
// della Home si rifaceva quando arrivava il numero dei «da rivedere», e tornando su una pagina si ricalcolava tutto con
// gli stessi dati. Lo stesso oggetto torna uguale, quindi una schermata che rilegge senza novità non si ridisegna: chi
// legge non deve modificarlo. Vale per il giorno di adesso, perché senza `today` nel percorso alcune risposte lo usano.
let answers: { of: LocalDb; version: number; day: string; got: Map<string, unknown> } | null = null;
const MAX_ANSWERS = 80;

/** Risposta dalla copia per un GET dell'API, o `undefined` (allora si chiede al server). */
export function localGet(path: string): unknown | undefined {
  const d = withPending();
  if (!d) return undefined;
  const now = new Date();
  const day = `${now.toISOString().slice(0, 10)} ${localDay(now)}`;
  if (answers?.of !== d || answers.version !== version || answers.day !== day || answers.got.size >= MAX_ANSWERS) answers = { of: d, version, day, got: new Map() };
  let r = answers.got.get(path);
  if (r === undefined) {
    try { r = d.get(path); } catch { return undefined; }
    answers.got.set(path, r);
  }
  // Cambiando schermata la copia chiede i cambi al server, al massimo ogni 10 secondi.
  if (r !== undefined && Date.now() - lastSync > 10_000) void sync();
  return r;
}

// ---- Sincronizzazione ----
/**
 * Tempo massimo di una lettura. Senza, una richiesta rimasta appesa (telefono che cambia rete, Wi-Fi senza internet)
 * teneva occupata la sincronizzazione finché il browser non la chiudeva, e nel frattempo la copia non si aggiornava.
 * Largo apposta: una pagina di mille movimenti su una rete lenta deve arrivare. Mai sulle scritture.
 */
const READ_TIMEOUT_MS = 60_000;
export const readSignal = (): AbortSignal | undefined => (typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(READ_TIMEOUT_MS) : undefined);

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`/api${path}`, { credentials: 'same-origin', signal: readSignal() });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  return (await res.json()) as T;
}

async function downloadAll(first: SyncResponse): Promise<LocalDb> {
  const tables: Record<string, Row[]> = {};
  // Le tabelle insieme, non in fila: sul telefono nuovo erano dieci viaggi uno dopo l'altro. Righe di momenti diversi le
  // rimette a posto il giro di /sync che segue sempre.
  await Promise.all(LOCAL_TABLES.map(async (t) => {
    const rows: Row[] = tables[t] = [];
    // Il segno di pagina è del server (un numero, o un testo per i movimenti): si rimanda com'è.
    let after: number | string = 0;
    for (;;) {
      const r: { rows: Row[]; next: number | string | null } = await getJson(`/sync/full?table=${t}&after=${after}&limit=1000`);
      rows.push(...r.rows);
      if (r.next == null) break;
      after = r.next;
    }
  }));
  const { cursor, reset, changes, removed, ...extras } = first;
  void reset; void changes; void removed;
  return new LocalDb({ cursor, extras, tables });
}

/**
 * Il server sta registrando notifiche rimaste in coda (`waiting`): si torna a chiedere fra poco invece che fra un minuto,
 * al massimo dieci volte di fila (una notifica che non riesce mai esce dalla coda da sola dopo cinque tentativi).
 */
let hurried = 0;
async function askSync(since: number): Promise<SyncResponse> {
  const { waiting, ...r } = await getJson<SyncResponse & { waiting?: boolean }>(`/sync?since=${since}`);
  if (!waiting) hurried = 0;
  else if (hurried < 10) { hurried++; setTimeout(() => void sync(), 2500); }
  return r;
}

async function runSync(): Promise<void> {
  lastSync = Date.now();
  const startedAt = lastSync;
  const mine = gen;
  const seq = ++syncSeq;
  const appearanceAtStart = appearanceVersion;
  try {
    const r = await askSync(db?.cursor ?? 0);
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
        const more = await askSync(fresh.cursor);
        if (mine !== gen) return;
        if (more.reset) fresh = await downloadAll(more);
        else fresh.apply(more);
      }
      db = fresh;
      changed = true;
      // Copia riscaricata: su disco va la base nuova, non un diario sopra quella di prima.
      rebase = true;
      unsaved = [];
    } else {
      changed = db.apply(r);
      if (Object.keys(r.changes ?? {}).length || Object.keys(r.removed ?? {}).length) unsaved.push({ changes: r.changes, removed: r.removed });
    }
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
    // Le spese registrate prima che questa sincronizzazione partisse ora sono nella copia: via la riga provvisoria.
    const settled = settleSent(startedAt);
    if (changed) save();
    if (changed || settled) emit();
  } catch (e) {
    // 401: sessione finita, ci pensa api() (l'app riparte). Rete o server giù: si resta sulla copia.
    if ((e as { status?: number }).status !== 401) status(false);
  }
}

/** A che punto è la copia: il numero del registro del server fin dove ha visto tutto (0 = nessuna copia). */
export const copyCursor = (): number => db?.cursor ?? 0;
/** Oltre questo tempo senza una sincronizzazione riuscita la copia si riallinea prima di mandare qualcosa. */
const STALE_MS = 86_400_000;
const upToDate = () => !!db && !!lastOk && Math.abs(Date.now() - Date.parse(lastOk)) < STALE_MS;
/**
 * Un telefono rimasto spento a lungo prima si riallinea, poi manda ciò che aveva in coda: prima le code partivano appena
 * tornava la rete, con la copia ancora vecchia (27 dic 2026). `false`: non c'è riuscito, le code aspettano. Senza nessuna
 * copia non c'è niente di vecchio: si prova a scaricarla e poi decide il server (`requireAligned`).
 */
export async function realigned(): Promise<boolean> {
  await opening; // la copia salvata si sta ancora aprendo: senza aspettarla si riscaricherebbe tutto
  if (upToDate()) return true;
  await (running ?? sync()).catch(() => {}); // una già partita basta: `sync()` ne metterebbe in fila un'altra
  return !db || upToDate();
}
/** Descrizione breve di un movimento della copia, da ricordare con una modifica in attesa: se intanto viene eliminato altrove resta il suo nome. */
export function describeHere(id: string): string | undefined {
  const t = db?.tables.transactions.get(id);
  return t ? `${t.merchant || t.note || 'Movimento'} · ${formatDayShort(String(t.occurred_at).slice(0, 10))}` : undefined;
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
  let opened!: () => void;
  opening = new Promise((ok) => { opened = ok; });
  const saved = await idbLoad().catch(() => null);
  if (mine !== gen) { opened(); return; }
  if (saved?.base && saved.base.tables && saved.base.extras) {
    const r = restore({ ...saved, base: saved.base });
    db = r.copy;
    lastOk = r.at;
    disk = r.disk;
    rebase = !r.disk;
    emit();
  }
  opened();
  void sync();
  // Rete tornata: si sincronizza subito. Il passaggio a «raggiungibile» e' anche il segnale che fa rifare le letture
  // fallite (retryWhenOnline in src/api.ts), e arrivava solo col giro del minuto: una schermata aperta senza rete e
  // mai vista prima restava in errore fino a un minuto dopo il ritorno della rete (audit del 18 dic 2026).
  if (typeof window !== 'undefined') window.addEventListener('online', () => { void sync(); });
  // Un'altra scheda ha cambiato la coda delle spese in attesa (anche senza rete): le letture di qui la contano già,
  // ma nessuno diceva alle schermate di rifarsi, e il saldo restava quello di prima accanto all'avviso «1 spesa in
  // attesa» (audit del 19 dic 2026, C6).
  if (typeof window !== 'undefined') window.addEventListener('storage', (e) => { if (e.key === OUTBOX_KEY || e.key === SENT_KEY || e.key === DELETIONS_KEY || e.key === CHOICES_KEY || e.key === null) emit(); });
  if (typeof document !== 'undefined') {
    // App rimasta aperta oltre la mezzanotte: senza movimenti nuovi nessuno diceva alle schermate che il giorno è cambiato,
    // e la mattina «Oggi puoi ancora spendere», il mese e gli abbonamenti erano ancora quelli di ieri (22 dic 2026).
    let day = localDay();
    const awake = () => {
      if (day !== localDay()) { day = localDay(); emit(); }
      void sync();
    };
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') awake(); else tidy(); });
    setInterval(() => { if (document.visibilityState === 'visible') awake(); }, 60_000);
  }
}
