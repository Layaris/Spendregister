// Salvataggio della copia sul telefono in IndexedDB (audit del 10 dic 2026, P03): una base e un diario dei cambi.
// IndexedDB qui è finto ma si comporta come quello vero per ciò che conta: una transazione alla volta, tutta o niente,
// valori copiati alla scrittura, chiavi in ordine. Il codice è quello dell'app.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Key = string | [string, number];
const order = (a: Key, b: Key) => {
  // Come IndexedDB: i testi vengono prima degli elenchi; fra elenchi conta elemento per elemento.
  if (typeof a === 'string' || typeof b === 'string') return typeof a !== typeof b ? (typeof a === 'string' ? -1 : 1) : a < b ? -1 : a > b ? 1 : 0;
  return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1];
};
const id = (k: Key) => JSON.stringify(k);

/** IndexedDB finto, un solo archivio di oggetti. `puts` ricorda ogni scrittura; `failNext` fa fallire la prossima. */
class FakeIdb {
  rows = new Map<string, { key: Key; value: unknown }>();
  puts: Key[] = [];
  failNext = false;
  /** Finché non si scioglie, le transazioni create da qui in poi hanno già scritto ma non hanno ancora finito («in corso»). */
  hold: Promise<void> | null = null;
  private created = false;
  private turn: Promise<void> = Promise.resolve();

  open() {
    const req: any = {};
    queueMicrotask(() => {
      req.result = { createObjectStore: () => {}, close: () => {}, transaction: (_s: string, mode = 'readonly') => this.transaction(mode) };
      if (!this.created) { this.created = true; req.onupgradeneeded?.(); }
      req.onsuccess?.();
    });
    return req;
  }

  private transaction(mode: string) {
    const tx: any = {};
    const queue: Array<{ req: any; run: (work: Map<string, { key: Key; value: unknown }>) => unknown }> = [];
    const request = (run: (work: Map<string, { key: Key; value: unknown }>) => unknown) => { const req: any = {}; queue.push({ req, run }); return req; };
    const inRange = (k: Key, r: { lower: Key; upper: Key }) => order(k, r.lower) >= 0 && order(k, r.upper) <= 0;
    tx.objectStore = () => ({
      get: (k: Key) => request((w) => structuredClone(w.get(id(k))?.value)),
      getAll: (r: { lower: Key; upper: Key }) => request((w) => [...w.values()].filter((x) => inRange(x.key, r)).sort((a, b) => order(a.key, b.key)).map((x) => structuredClone(x.value))),
      put: (value: unknown, k: Key) => request((w) => {
        if (this.failNext) { this.failNext = false; throw new Error('QuotaExceededError'); }
        this.puts.push(k);
        w.set(id(k), { key: k, value: structuredClone(value) });
      }),
      delete: (r: Key | { lower: Key; upper: Key }) => request((w) => { for (const [i, x] of [...w]) if (typeof r === 'object' && !Array.isArray(r) ? inRange(x.key, r) : id(x.key) === id(r as Key)) w.delete(i); }),
      clear: () => request((w) => w.clear()),
    });
    // Una transazione alla volta, in ordine di creazione; le richieste nate nelle risposte restano nella stessa.
    const hold = this.hold;
    this.turn = this.turn.then(async () => {
      await Promise.resolve();
      const work = new Map(this.rows);
      try {
        for (let next = queue.shift(); next; next = queue.shift()) {
          next.req.result = next.run(work);
          next.req.onsuccess?.();
        }
      } catch (e) {
        tx.error = e;
        tx.onerror?.();
        tx.onabort?.();
        return;
      }
      await hold;
      if (mode === 'readwrite') this.rows = work;
      tx.oncomplete?.();
    });
    return tx;
  }

  value(k: Key): any { return this.rows.get(id(k))?.value; }
  entries(): any[] { return [...this.rows.values()].filter((x) => Array.isArray(x.key)).sort((a, b) => order(a.key, b.key)).map((x) => x.value); }
}

const tx = (n: number, extra: Record<string, unknown> = {}) => ({ id: `tx_${String(n).padStart(4, '0')}`, type: 'expense', account_id: 'acc_1', amount: -(1000 + n), currency: 'EUR', amount_eur: -(1000 + n),
  occurred_at: `2026-11-${String(1 + (n % 28)).padStart(2, '0')} 10:00:00`, occurred_utc: `2026-11-${String(1 + (n % 28)).padStart(2, '0')}T02:00:00Z`, created_at: `2026-11-01T00:00:${String(n % 60).padStart(2, '0')}Z`,
  status: 'confirmed', split_group: null, deleted_at: null, duplicate_of: null, merchant: `Negozio ${n}`, note: null, ...extra });
const account = { id: 'acc_1', name: 'Banca', type: 'bank', currency: 'EUR', initial_balance: 1_000_000, archived: 0, position: 0 };
const extras = (settings: Record<string, unknown> = {}) => ({ user_id: 'usr_a', today: '2026-12-10', rates: {}, devices: [], settings: { timezone: 'Asia/Makassar', ...settings }, account: { email: null } });

let idb: FakeIdb;
/** Risposte di /sync dopo la prima: una per chiamata, poi «niente di nuovo». */
let steps: Array<Record<string, unknown>>;
let cursor: number;
let online: boolean;
const asked: string[] = [];
const archive = () => Array.from({ length: 40 }, (_, i) => tx(i));

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  idb = new FakeIdb();
  steps = [];
  cursor = 5;
  online = true;
  asked.length = 0;
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} });
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem() {}, removeItem() {} });
  for (const k of Object.keys(winListeners)) delete winListeners[k];
  vi.stubGlobal('window', { addEventListener: (k: string, fn: () => void) => { (winListeners[k] ??= []).push(fn); }, removeEventListener() {} });
  vi.stubGlobal('navigator', {});
  vi.stubGlobal('indexedDB', { open: () => idb.open() });
  vi.stubGlobal('IDBKeyRange', { bound: (lower: Key, upper: Key) => ({ lower, upper }) });
  vi.stubGlobal('fetch', async (url: string) => {
    const path = String(url).replace(/^\/api/, '');
    asked.push(path);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (!online) return json({}, 503);
    if (path === '/sync?since=0') return json({ cursor, reset: true, ...extras() });
    if (path.startsWith('/sync/full')) return json({ rows: path.includes('table=transactions') ? archive() : path.includes('table=accounts') ? [account] : [], next: null });
    const step = steps.shift();
    if (step) cursor = Number(step.cursor ?? cursor);
    return json({ cursor, changes: {}, removed: {}, ...extras(), ...step });
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

/** Ascoltatori registrati sulla finestra dall'app (per esempio «online»). */
const winListeners: Record<string, Array<() => void>> = {};

/** L'app appena aperta: la copia salvata (se c'è) e una sincronizzazione. */
async function start() {
  vi.resetModules();
  await import('../../src/api'); // ordine di caricamento dell'app (api → localcopy)
  const lc = await import('../../src/localcopy');
  await lc.startLocal();
  await lc.sync();
  return lc;
}
/** Aspetta il salvataggio (parte 300 ms dopo l'ultimo cambio): l'orologio finto avanza, poi si lascia finire la scrittura. */
async function saved(check: () => void) {
  await vi.advanceTimersByTimeAsync(350);
  await written(check);
}
/** Lascia finire le scritture già partite, senza far avanzare l'orologio. */
async function written(check: () => void) {
  for (let i = 0; i < 200; i++) {
    try { check(); return; } catch { await new Promise<void>((ok) => setImmediate(ok)); }
  }
  check();
}
const shown = (lc: { localGet: (p: string) => unknown }) => JSON.stringify([lc.localGet('/transactions?limit=200'), lc.localGet('/bootstrap')]);
const lastAsked = () => asked.filter((p) => p.startsWith('/sync?')).pop();

describe('copia sul telefono salvata in IndexedDB (audit del 10 dic: P03)', () => {
  it('un cambio scrive una voce di diario, non tutta la copia, e riaprendo senza rete la copia è la stessa', async () => {
    const lc = await start();
    await saved(() => expect(idb.value('head')).toMatchObject({ n: 0 }));
    // Primo scaricamento: la base intera, legata al diario dallo stesso codice.
    expect(idb.value('v1').tables.transactions).toHaveLength(40);
    expect(idb.value('v1').stamp).toBe(idb.value('head').stamp);
    idb.puts.length = 0;

    // Una nota cambiata, una spesa nuova e una tolta, in due sincronizzazioni; poi una scelta dell'aspetto.
    steps.push({ cursor: 9, changes: { transactions: [tx(7, { note: 'Pranzo' })] } });
    await lc.sync();
    await saved(() => expect(idb.value('head')).toMatchObject({ n: 1, rows: 1 }));
    steps.push({ cursor: 12, changes: { transactions: [tx(99, { merchant: 'Nuovo' })] }, removed: { transactions: ['tx_0003'] } });
    await lc.sync();
    await saved(() => expect(idb.value('head')).toMatchObject({ n: 2, rows: 3 }));
    expect(lc.rememberHomeAppearance(lc.localSession(), { theme: 'navy' })).toBe(true);
    await saved(() => expect(idb.value('head')).toMatchObject({ n: 3, rows: 3 }));
    // Prima ogni salvataggio riscriveva la base con tutti i movimenti.
    expect(idb.puts.filter((k) => k === 'v1')).toEqual([]);
    expect(idb.entries().map((e) => [e.n, e.cursor, e.deltas.length])).toEqual([[1, 9, 1], [2, 12, 1], [3, 12, 0]]);
    expect(idb.value('v1').tables.transactions.find((t: any) => t.id === 'tx_0007').note).toBeNull();

    const before = shown(lc);
    expect(before).toContain('Pranzo');
    // Riapertura senza rete: base più diario, stessi dati nello stesso ordine, e si riparte dal cursore dell'ultima voce.
    online = false;
    const again = await start();
    expect(shown(again)).toBe(before);
    expect((again.localGet('/bootstrap') as any).settings.theme).toBe('navy');
    expect(lastAsked()).toBe('/sync?since=12');
    // La scheda riaperta continua lo stesso diario.
    online = true;
    steps.push({ cursor: 15, changes: { transactions: [tx(8, { note: 'Cena' })] } });
    await again.sync();
    await saved(() => expect(idb.value('head')).toMatchObject({ n: 4, rows: 4 }));
    expect(idb.puts.filter((k) => k === 'v1')).toEqual([]);

    // All'uscita non resta niente, né base né diario.
    await again.clearLocal();
    await saved(() => expect(idb.rows.size).toBe(0));
  });

  it.each([
    ['un’altra scheda ha scritto', async () => { idb.rows.set(id('head'), { key: 'head', value: { ...idb.value('head'), n: 9 } }); }],
    ['una scrittura è fallita (spazio pieno)', async (lc: any) => {
      idb.failNext = true;
      steps.push({ cursor: 8, changes: { transactions: [tx(5, { note: 'Persa su disco' })] } });
      await lc.sync();
      await saved(() => expect(idb.failNext).toBe(false));
    }],
    ['il diario è diventato lungo', async (lc: any) => {
      steps.push({ cursor: 8, changes: { transactions: Array.from({ length: 999 }, (_, i) => tx(1000 + i)) } });
      await lc.sync();
      await saved(() => expect(idb.value('head')).toMatchObject({ n: 1, rows: 999 }));
    }],
    // La voce in corso finisce dopo il riscaricamento: quella dopo non deve andare sopra la base vecchia col cursore
    // nuovo (i cambi in mezzo non arriverebbero più).
    ['la copia è stata riscaricata mentre una scrittura era in corso', async (lc: any) => {
      let release!: () => void;
      idb.hold = new Promise<void>((ok) => { release = ok; });
      steps.push({ cursor: 8, changes: { transactions: [tx(5, { note: 'In corso' })] } });
      await lc.sync();
      await vi.advanceTimersByTimeAsync(350);
      steps.push({ cursor: 50, reset: true });
      await lc.sync();
      idb.hold = null;
      release();
      await written(() => expect(idb.value('head')).toMatchObject({ n: 1 }));
    }],
  ])('se il diario non si può continuare (%s) si riscrive la base intera', async (_name, spoil) => {
    const lc = await start();
    await saved(() => expect(idb.value('head')).toMatchObject({ n: 0 }));
    const first = idb.value('head').stamp;
    await spoil(lc);
    idb.puts.length = 0;
    steps.push({ cursor: 20, changes: { transactions: [tx(7, { note: 'Pranzo' })] } });
    await lc.sync();
    await saved(() => expect(idb.puts).toContain('v1'));
    // Base nuova con tutto quello che la scheda ha in memoria, diario vuoto, codice nuovo.
    expect(idb.value('head')).toMatchObject({ n: 0, rows: 0 });
    expect(idb.value('head').stamp).not.toBe(first);
    expect(idb.value('v1').stamp).toBe(idb.value('head').stamp);
    expect(idb.entries()).toEqual([]);
    const before = shown(lc);
    online = false;
    expect(shown(await start())).toBe(before);
    expect(lastAsked()).toBe('/sync?since=20');
  });

  it.each([
    // La base l'ha riscritta una versione di prima dell'app (senza codice): le voci rimaste non sono sue.
    ['base senza codice', (base: any) => { delete base.stamp; }, 5, false],
    ['voce di un’altra base', (_b: any, entries: any[]) => { entries[0].value.stamp = 'altra'; }, 5, false],
    // Manca la seconda voce: vale la prima, la terza no (verrebbe applicata a dati che non ha visto).
    ['buco nel diario', () => { idb.rows.delete(id(['j', 2])); }, 9, true],
  ])('all’apertura si applicano solo le voci fidate (%s)', async (_name, spoil, since, firstNote) => {
    const lc = await start();
    await saved(() => expect(idb.value('head')).toMatchObject({ n: 0 }));
    for (const [c, n, note] of [[9, 7, 'Prima'], [12, 8, 'Seconda'], [15, 9, 'Terza']] as const) {
      steps.push({ cursor: c, changes: { transactions: [tx(n, { note })] } });
      await lc.sync();
      await saved(() => expect(idb.value('head').rows).toBe(c / 3 - 2));
    }
    spoil(idb.rows.get(id('v1'))!.value, [...idb.rows.values()].filter((x) => Array.isArray(x.key)));
    online = false;
    const again = await start();
    const text = shown(again);
    expect(text.includes('Prima')).toBe(firstNote);
    expect(text).not.toContain('Seconda');
    expect(text).not.toContain('Terza');
    expect(lastAsked()).toBe(`/sync?since=${since}`);
    // Il primo salvataggio dopo rifà la base: niente voci nuove sopra un diario rotto.
    online = true;
    idb.puts.length = 0;
    steps.push({ cursor: 30, changes: { transactions: [tx(1, { note: 'Dopo' })] } });
    await again.sync();
    await saved(() => expect(idb.puts).toContain('v1'));
    expect(idb.entries()).toEqual([]);
  });

  // Audit del 12 dic 2026: entrando con un altro account, le spese rimaste in coda del primo finivano nella copia di
  // questo e si vedevano in Movimenti, nel saldo, in Statistiche e nel Budget.
  it('le spese in coda di un altro account non entrano nella copia di questo', async () => {
    const mem = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => { mem.set(k, v); },
      removeItem: (k: string) => { mem.delete(k); },
    });
    vi.resetModules();
    await import('../../src/api');
    const ob = await import('../../src/outbox');
    ob.setOutboxOwner('usr_a');
    ob.enqueue({ client_id: 'c-altro', json: { type: 'expense', amount: 500, currency: 'EUR' }, at: '2026-12-12T08:00:00Z' });
    ob.setOutboxOwner('usr_b');
    const lc = await import('../../src/localcopy');
    await lc.startLocal();
    await lc.sync();
    const items = (lc.localGet('/transactions?limit=200') as { items: Array<{ id: string }> }).items;
    expect(ob.pending()).toHaveLength(1);
    expect(items.map((t) => t.id)).not.toContain('attesa-c-altro');
  });
});

// Audit del 18 dic 2026: una schermata aperta senza rete e mai vista prima (nessuna copia da mostrare) resta in
// errore finché la copia non dice che il server è tornato, e quel segnale arrivava solo col giro del minuto.
// Audit del 19 dic 2026 (C6): la coda delle spese in attesa è del browser, non della scheda. Quando un'altra scheda la
// cambia, questa deve ridisegnarsi: mostrava «1 spesa in attesa» accanto al saldo di prima.
describe('coda cambiata da un\u2019altra scheda', () => {
  it('le schermate di questa scheda si rifanno', async () => {
    const lc = await start();
    let rifatte = 0;
    lc.onLocalChange(() => { rifatte++; });
    for (const fn of winListeners.storage ?? []) (fn as (e: unknown) => void)({ key: 'ledgy-outbox' });
    for (const fn of winListeners.storage ?? []) (fn as (e: unknown) => void)({ key: 'altro' });
    expect(rifatte).toBe(1);
  });
});

describe('ritorno della rete', () => {
  it('fa sincronizzare subito, senza aspettare il giro del minuto', async () => {
    online = false;
    const lc = await start();
    const prima = asked.filter((p) => p.startsWith('/sync')).length;
    online = true;
    for (const fn of winListeners.online ?? []) fn();
    await lc.sync();
    expect(asked.filter((p) => p.startsWith('/sync')).length).toBeGreaterThan(prima);
    expect(winListeners.online ?? []).toHaveLength(1);
  });
});

// F10 (22 dic 2026): «Elimina» toglie subito il movimento da elenchi e saldi e parte solo a tempo scaduto.
describe('eliminare con «Annulla»', () => {
  const memory = new Map<string, string>();
  const sent: string[] = [];
  let answer = 200;
  beforeEach(() => {
    memory.clear();
    sent.length = 0;
    answer = 200;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.stubGlobal('localStorage', { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v), removeItem: (k: string) => void memory.delete(k) });
    const plain = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      if (init.method !== 'DELETE') return plain(url, init);
      sent.push(String(url));
      if (answer === 200) steps.push({ cursor: cursor + 1, removed: { transactions: [String(url).split('/').pop()!] } });
      return new Response(JSON.stringify(answer === 200 ? { ok: true } : { error: 'Non si può' }), { status: answer, headers: { 'content-type': 'application/json' } });
    });
  });
  const view = (lc: Awaited<ReturnType<typeof start>>) => {
    const items = (lc.localGet('/transactions?limit=200') as any).items as Array<{ id: string }>;
    return [items.some((t) => t.id === 'tx_0007'), (lc.localGet('/bootstrap') as any).accounts[0].balance as number] as const;
  };
  const open = async () => {
    const lc = await start();
    const { removeLater } = await import('../../src/deletions');
    const toasts: Array<{ msg: string; run?: () => void }> = [];
    return { lc, toasts, remove: () => removeLater(['tx_0007'], (msg, action) => void toasts.push({ msg, run: action?.run })) };
  };

  it('sparisce subito; con «Annulla» torna e il server non sa niente', async () => {
    const { lc, toasts, remove } = await open();
    const [, before] = view(lc);
    remove();
    expect(view(lc)).toEqual([false, before + 1010]); // −1,007 €: i saldi si mostrano al centesimo
    toasts[0].run!();
    expect(view(lc)).toEqual([true, before]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sent).toEqual([]);
  });
  it('a tempo scaduto parte una sola richiesta', async () => {
    const { lc, remove } = await open();
    // Una nota scritta senza rete prima di eliminarlo non parte più: il server risponderebbe «Non trovato» (24 dic 2026).
    memory.set('ledgy-edits', JSON.stringify(['tx_0007', 'tx_0008'].map((id) => ({ id, patch: { note: 'x' }, at: '2026-12-01' }))));
    remove();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(2_000);
    await written(() => expect(memory.has('ledgy-deletions')).toBe(false));
    expect(sent).toHaveLength(1);
    expect(view(lc)[0]).toBe(false);
    await written(() => expect(JSON.parse(memory.get('ledgy-edits')!).map((e: { id: string }) => e.id)).toEqual(['tx_0008']));
  });
  it('rifiutata dal server, il movimento torna e si dice', async () => {
    const { lc, toasts, remove } = await open();
    answer = 409;
    remove();
    await vi.advanceTimersByTimeAsync(8_000);
    await written(() => expect(toasts.at(-1)!.msg).toContain('Non si può'));
    expect(view(lc)[0]).toBe(true);
  });
  it('senza rete resta in coda, anche riaprendo l’app', async () => {
    const { remove } = await open();
    answer = 503;
    remove();
    await vi.advanceTimersByTimeAsync(8_000);
    await written(() => expect(sent.length).toBeGreaterThan(0));
    expect(memory.has('ledgy-deletions')).toBe(true);
    expect(view(await start())[0]).toBe(false);
  });
});

// Quarto giro, proposte 14 e 16 (24 dic 2026): la categoria scelta dall'elenco o in Da rivedere si vede subito, e parte solo
// quando non si può più annullare.
describe('categoria scelta con «Annulla»', () => {
  const memory = new Map<string, string>();
  let sent: Array<{ how: string; category_id?: unknown; nature?: unknown }>;
  let answer: number;
  let toasts: Array<{ msg: string; run?: () => void; closed?: boolean }>;
  /** Com'è la spesa sul server: solo la conferma la toglie da quelle da rivedere. */
  let there: Record<string, unknown>;
  beforeEach(() => {
    memory.clear();
    sent = [];
    toasts = [];
    answer = 200;
    there = { status: 'review', category_id: null, review_reason: 'Categoria da scegliere' };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.stubGlobal('localStorage', { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v), removeItem: (k: string) => void memory.delete(k) });
    const plain = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      if (!init.method || init.method === 'GET') return plain(url, init);
      const body = init.body ? JSON.parse(String(init.body)) : {};
      sent.push({ how: `${init.method} ${String(url).split('/transactions/')[1]}`, ...body });
      if (answer === 200) {
        there = { ...there, ...body, ...(init.method === 'POST' ? { status: 'confirmed', review_reason: null } : {}) };
        steps.push({ cursor: cursor + 1, changes: { transactions: [tx(7, there)] } });
      }
      return new Response(JSON.stringify(answer === 200 ? { ok: true } : { error: 'Non si può' }), { status: answer, headers: { 'content-type': 'application/json' } });
    });
  });
  const open = async () => {
    const lc = await start();
    // Una spesa letta senza categoria: da rivedere.
    steps.push({ cursor: 6, changes: { transactions: [tx(7, there)] } });
    await lc.sync();
    const choices = await import('../../src/choices');
    const toast = (msg: string, action?: { run: () => void }) => { const t: (typeof toasts)[number] = { msg, run: action?.run }; toasts.push(t); return () => { t.closed = true; }; };
    const row = () => ((lc.localGet('/transactions?limit=200') as any).items as any[]).find((t) => t.id === 'tx_0007');
    const see = () => [row().category_id, row().status, (lc.localGet('/bootstrap') as any).review_count];
    const choose = (category: string) => choices.chooseLater({ id: 'tx_0007', status: row().status, merchant: 'Bar' }, category, 'Caffè', toast);
    return { lc, choices, toast, see, choose };
  };

  it('si vede subito; con «Annulla» torna da rivedere com’era e il server non sa niente', async () => {
    const { see, choose } = await open();
    choose('cat_a');
    expect(see()).toEqual(['cat_a', 'confirmed', 0]);
    toasts[0].run!();
    expect(see()).toEqual([null, 'review', 1]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sent).toEqual([]);
  });
  it('cambiata due volte parte una volta sola, dopo i sette secondi, e la conferma resta', async () => {
    const { see, choose } = await open();
    choose('cat_a');
    await vi.advanceTimersByTimeAsync(4_000);
    choose('cat_b');
    await vi.advanceTimersByTimeAsync(6_000);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(2_000);
    await written(() => expect(memory.has('ledgy-choices')).toBe(false));
    expect(see()).toEqual(['cat_b', 'confirmed', 0]);
    expect(sent).toEqual([{ how: 'POST tx_0007/confirm', category_id: 'cat_b' }]);
    // Confermata, un'altra categoria è una modifica come le altre.
    choose('cat_c');
    await vi.advanceTimersByTimeAsync(8_000);
    await written(() => expect(memory.has('ledgy-choices')).toBe(false));
    expect(sent.at(-1)).toEqual({ how: 'PUT tx_0007', category_id: 'cat_c' });
    expect(see()).toEqual(['cat_c', 'confirmed', 0]);
  });
  it('uscendo da Da rivedere parte subito, e il suo «Annulla» se ne va', async () => {
    const { choices, toast, choose } = await open();
    choose('cat_a');
    await choices.flushChoices(true, toast);
    expect(sent).toEqual([{ how: 'POST tx_0007/confirm', category_id: 'cat_a' }]);
    expect(toasts.map((t) => t.closed)).toEqual([true]);
    toasts[0].run!();
    expect(toasts.at(-1)!.msg).toBe('Ormai è salvato');
  });
  it('un’altra modifica dello stesso movimento non passa davanti; eliminandolo la scelta non parte', async () => {
    const { choose } = await open();
    const { api } = await import('../../src/api');
    choose('cat_a');
    await api('/transactions/tx_0007', { method: 'PUT', json: { nature: 'want' } });
    expect(sent.map((s) => s.how)).toEqual(['POST tx_0007/confirm', 'PUT tx_0007']);
    choose('cat_b');
    await api('/transactions/tx_0007', { method: 'DELETE' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sent.map((s) => s.how)).toEqual(['POST tx_0007/confirm', 'PUT tx_0007', 'DELETE tx_0007']);
  });
  it('rifiutata torna com’era e si dice; senza rete resta, anche riaprendo l’app', async () => {
    const { see, choose } = await open();
    answer = 503;
    choose('cat_a');
    await vi.advanceTimersByTimeAsync(8_000);
    await written(() => expect(sent.length).toBeGreaterThan(0));
    expect(see()).toEqual(['cat_a', 'confirmed', 0]);
    const again = await start();
    expect(((again.localGet('/transactions?limit=200') as any).items as any[]).find((t) => t.id === 'tx_0007').category_id).toBe('cat_a');
    answer = 409;
    const { flushChoices } = await import('../../src/choices');
    await flushChoices(true, (msg) => void toasts.push({ msg }));
    expect(toasts.at(-1)!.msg).toContain('Non si può');
    expect(memory.has('ledgy-choices')).toBe(false);
  });
});

describe('nuovi dall’ultima volta (quarto giro, proposta 15)', () => {
  it('si contano tutti, non solo quelli delle righe già caricate, anche con una data vecchia', async () => {
    const lc = await start();
    const arrived = Array.from({ length: 70 }, (_, i) => tx(500 + i, { source: 'capture', created_at: '2026-12-01T00:00:00Z' }));
    steps.push({ cursor: 9, changes: { transactions: arrived } });
    await lc.sync();
    const { arrivedSince, recentRows } = await import('../../src/arrivals');
    const loaded = (lc.localGet('/transactions?limit=60') as { items: any[] }).items;
    expect(arrivedSince(recentRows(loaded), '2026-11-02T00:00:00Z')).toHaveLength(70);
  });
});

describe('letture dalla copia e notifiche in registrazione (23 dic 2026)', () => {
  it('la stessa lettura torna lo stesso oggetto finché la copia non cambia, poi si ricalcola', async () => {
    const lc = await start();
    const path = '/transactions?limit=5';
    const first = lc.localGet(path) as { items: Array<{ id: string; note: string | null }> };
    expect(lc.localGet(path)).toBe(first);
    steps.push({ cursor: 6, changes: { transactions: [tx(first.items.length && Number(first.items[0].id.slice(3)), { note: 'cambiata' })] } });
    await lc.sync();
    const after = lc.localGet(path) as typeof first;
    expect(after).not.toBe(first);
    expect(after.items.find((t) => t.id === first.items[0].id)?.note).toBe('cambiata');
  });

  it('se il server sta registrando notifiche l’app torna a chiedere fra poco, ma non all’infinito', async () => {
    const lc = await start();
    const syncs = () => asked.filter((p) => p.startsWith('/sync?')).length;
    const before = syncs();
    steps.push({ waiting: true });
    await lc.sync();
    expect(syncs()).toBe(before + 1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(syncs()).toBe(before + 2);
    // Una coda che non si svuota mai: dieci richieste ravvicinate, poi si torna al giro del minuto.
    for (let i = 0; i < 40; i++) steps.push({ waiting: true });
    await lc.sync();
    for (let i = 0; i < 14; i++) await vi.advanceTimersByTimeAsync(2600);
    expect(syncs() - before).toBeLessThan(16);
  });
});
