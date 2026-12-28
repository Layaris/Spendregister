// Eliminazioni fra dispositivi (27 dic 2026): due telefoni simulati con il codice vero dell'app (copia, coda, modifiche in
// attesa) davanti al Worker vero su un D1 in memoria. Il tempo passa davvero per tutti: ogni giorno gira la pulizia.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, any>;
// Percorsi in una variabile: il Worker ha altri tipi, e qui servono solo le sue risposte.
const load = (path: string): Promise<any> => import(/* @vite-ignore */ path);
const DAY = 86_400_000;

let db: any, env: any, worker: any, cookie: string;
const ctx = { waitUntil: () => {}, passThroughOnException: () => {} };

/** Una richiesta diretta al server, come la farebbe un'app di prima se `at` manca. */
const raw = async (method: string, path: string, json?: unknown, at?: number) => {
  const res: Response = await worker.fetch(new Request(`https://ledgy.test/api${path}`, {
    method, body: json === undefined ? undefined : JSON.stringify(json),
    headers: { cookie, 'content-type': 'application/json', ...(at === undefined ? {} : { 'x-ledgy-sync': String(at) }) },
  }), env, ctx);
  return { status: res.status, json: await res.json() as any };
};
const all = async (sql: string, ...v: unknown[]): Promise<Row[]> => (await db.prepare(sql).bind(...v).all()).results;
const names = async () => (await all('SELECT merchant FROM transactions WHERE deleted_at IS NULL ORDER BY merchant')).map((r) => r.merchant);
const traces = async () => (await all('SELECT merchant FROM transactions WHERE deleted_at IS NOT NULL ORDER BY merchant')).map((r) => r.merchant);
const floor = async () => Number((await all("SELECT value FROM settings WHERE key = 'sync_floor'"))[0]?.value ?? 0);

/** Passano `n` giorni, ognuno con il suo giro notturno. */
async function days(n: number) {
  for (let i = 0; i < n; i++) {
    vi.setSystemTime(Date.now() + DAY);
    await worker.scheduled({}, env, ctx);
  }
}

/** Un telefono: memoria sua, copia sua, rete sua. `lost`: il server riceve, la risposta si perde. */
async function phone() {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
  const net = { mode: 'on' as 'on' | 'off' | 'lost', sent: [] as string[] };
  const use = () => {
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('sessionStorage', storage);
    vi.stubGlobal('navigator', { get onLine() { return net.mode !== 'off'; } });
    vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} });
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      if (net.mode === 'off') throw new TypeError('offline');
      net.sent.push(`${init.method ?? 'GET'} ${String(url).replace('/api', '').split('?')[0]}`);
      const res = await worker.fetch(new Request(`https://ledgy.test${url}`, { method: init.method, body: init.body, headers: { ...(init.headers as Record<string, string>), cookie } }), env, ctx);
      if (net.mode === 'lost' && init.method) throw new TypeError('risposta persa');
      return res;
    });
  };
  use();
  vi.resetModules();
  const { api } = await import('../../src/api');
  const lc = await import('../../src/localcopy');
  const ob = await import('../../src/outbox');
  ob.setOutboxOwner((await raw('GET', '/me')).json.id);
  await lc.sync();
  const seen = () => ((lc.localGet('/transactions?limit=200') as { items: Row[] }).items).map((t) => t.merchant).sort();
  /** Come l'avviso in alto (`ConnectionBanner`) quando torna la rete. */
  const back = async () => { const said: string[] = []; await ob.flushEdits((m) => said.push(m)); await ob.flushOutbox((m) => said.push(m)); await lc.sync(); return said; };
  return { use, net, api, lc, ob, seen, back };
}
const spesa = (merchant: string, amount = 10) => ({ type: 'expense', amount, currency: 'EUR', merchant, occurred_at: `${new Date().toISOString().slice(0, 19)}Z` });
const add = async (merchant: string) => (await raw('POST', '/transactions', spesa(merchant), Number.MAX_SAFE_INTEGER)).json.id as string;
const remove = (id: string) => raw('DELETE', `/transactions/${id}`, undefined, Number.MAX_SAFE_INTEGER);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-03-01T01:00:00Z') });
  worker = (await load('../../worker/index')).default;
  db = (await load('../worker/d1mem')).memoryD1();
  env = { DB: db, FX_FIXED: 'IDR:0.00005,USD:0.9', GUEST_LIMITS: '1000,100000' };
  const res: Response = await worker.fetch(new Request('https://ledgy.test/api/guest', { method: 'POST' }), env, ctx);
  cookie = res.headers.get('set-cookie')!.split(';')[0];
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('eliminazioni fra due telefoni', () => {
  it('un’eliminazione normale arriva all’altro telefono, e resta tale quando la traccia sparisce', async () => {
    const id = await add('Bar');
    await add('Resta');
    const b = await phone();
    const a = await phone();
    await a.api(`/transactions/${id}`, { method: 'DELETE' });
    expect(a.seen()).toEqual(['Resta']);
    b.use();
    expect(b.seen()).toEqual(['Bar', 'Resta']);
    await b.lc.sync();
    expect(b.seen()).toEqual(['Resta']);
    await days(62);
    expect(await traces()).toEqual([]);
    await b.lc.sync();
    expect(b.seen()).toEqual(['Resta']);
  });

  it('la traccia di 59 giorni resta, quella di 61 sparisce; una seconda pulizia non cambia niente', async () => {
    const [vecchia, nuova] = [await add('Di 61 giorni'), await add('Di 59 giorni')];
    await add('Viva');
    await days(5);
    await remove(vecchia);
    await days(2);
    await remove(nuova);
    await days(58);
    expect(await traces()).toEqual(['Di 59 giorni', 'Di 61 giorni']);
    const before = await all('SELECT * FROM account_totals');
    await days(1);
    expect(await traces()).toEqual(['Di 59 giorni']);
    const after = [await traces(), await names(), await floor(), await all('SELECT * FROM account_totals'), await all('SELECT * FROM sync_log'), await all('SELECT * FROM settings ORDER BY key')];
    await worker.scheduled({}, env, ctx);
    expect([await traces(), await names(), await floor(), await all('SELECT * FROM account_totals'), await all('SELECT * FROM sync_log'), await all('SELECT * FROM settings ORDER BY key')]).toEqual(after);
    expect(after[3]).toEqual(before);
    expect(after[1]).toEqual(['Viva']);
  });

  it('restano le tracce che servono a qualcosa di vivo, e quelle importate da Wallet', async () => {
    const ids: Record<string, string> = {};
    for (const n of ['quota', 'lato', 'originale', 'wallet', 'sola', 'v1', 'v2', 'v3']) ids[n] = await add(n);
    const set = (n: string, sql: string, ...v: unknown[]) => db.prepare(`UPDATE transactions SET ${sql} WHERE id = ?`).bind(...v, ids[n]).run();
    for (const n of ['quota', 'v1']) await set(n, 'split_group = ?', ids.quota);
    for (const n of ['lato', 'v2']) await set(n, "transfer_group = 'g'");
    await set('v3', 'duplicate_of = ?', ids.originale);
    await set('wallet', "external_id = 'wallet:1'");
    await db.prepare("UPDATE transactions SET deleted_at = ? WHERE merchant NOT LIKE 'v_'").bind(new Date().toISOString()).run();
    await days(70);
    expect(await traces()).toEqual(['lato', 'originale', 'quota', 'wallet']);
    expect(await names()).toEqual(['v1', 'v2', 'v3']);
  });

  it('un telefono spento 90 giorni si riallinea prima di inviare: niente ricompare e niente di suo si perde', async () => {
    const cancellata = await add('Eliminata altrove');
    const viva = await add('Viva');
    const b = await phone();
    // Il server la registra, ma la risposta si perde: per il telefono è ancora da mandare.
    b.net.mode = 'lost';
    await b.ob.enqueue({ client_id: 'persa-0001', at: '', json: spesa('Risposta persa') });
    await b.ob.flushOutbox();
    // Poi resta senza rete: una spesa nuova e due modifiche.
    b.net.mode = 'off';
    await b.ob.enqueue({ client_id: 'nuova-0001', at: '', json: spesa('Mai inviata') });
    await b.ob.flushOutbox();
    await b.ob.queueEdit(viva, { note: 'nota sulla viva' }, { note: null });
    await b.ob.queueEdit(cancellata, { note: 'nota da non perdere' }, { note: null });
    expect(await names()).toEqual(['Eliminata altrove', 'Risposta persa', 'Viva']);

    const a = await phone();
    for (const t of await all("SELECT id FROM transactions WHERE merchant IN ('Eliminata altrove', 'Risposta persa')")) await a.api(`/transactions/${t.id}`, { method: 'DELETE' });
    await days(90);
    expect(await traces()).toEqual([]);

    b.use();
    b.net.mode = 'on';
    b.net.sent.length = 0;
    const said = await b.back();
    // Prima la copia intera, poi gli invii.
    expect(b.net.sent.indexOf('GET /sync/full')).toBeGreaterThanOrEqual(0);
    expect(b.net.sent.indexOf('GET /sync/full')).toBeLessThan(b.net.sent.findIndex((x) => !x.startsWith('GET')));
    expect(await names()).toEqual(['Mai inviata', 'Viva']);
    expect((await all('SELECT note FROM transactions WHERE id = ?', viva))[0].note).toBe('nota sulla viva');
    // Quella dubbia è ancora sul telefono, da decidere; la modifica alla spesa eliminata si legge ancora.
    expect(b.ob.outboxState().rejected.map((p) => [p.json.merchant, p.rejected])).toEqual([['Risposta persa', expect.stringContaining('eliminata da un altro dispositivo')]]);
    expect(b.ob.editsHere()).toEqual([expect.objectContaining({ gone: true, about: expect.stringContaining('Eliminata altrove'), patch: { note: 'nota da non perdere' } })]);
    expect(said).toHaveLength(2);
    // Altri giri non cambiano niente; salvata di nuovo a mano, la spesa dubbia entra.
    await b.back();
    expect(await names()).toEqual(['Mai inviata', 'Viva']);
    await b.ob.enqueue(b.ob.pending()[0]);
    await b.back();
    expect(await names()).toEqual(['Mai inviata', 'Risposta persa', 'Viva']);
    expect(b.seen()).toEqual(['Mai inviata', 'Risposta persa', 'Viva']);
    await b.ob.dropEdits(cancellata);
    expect(b.ob.editsHere()).toEqual([]);
  });

  it('una voce scritta da una versione di prima, dopo l’aggiornamento, chiede invece di ricomparire', async () => {
    const b = await phone();
    await add('Altro');
    await days(70);
    localStorage.setItem('ledgy-outbox', JSON.stringify([{ client_id: 'antica-0001', at: '', json: spesa('Antica') }]));
    await b.back();
    expect([await names(), b.ob.outboxState().rejected.length]).toEqual([['Altro'], 1]);
  });

  it('una versione di prima dell’app: scrive finché nessuna traccia è stata tolta, poi viene fermata e le si chiede di aggiornare', async () => {
    expect((await raw('POST', '/transactions', spesa('Prima'))).status).toBe(201);
    await days(70);
    const top = await floor();
    expect(top).toBeGreaterThan(0);
    const id = (await all('SELECT id FROM transactions'))[0].id;
    // 403: le versioni di prima lo leggono come «riprova più tardi» e tengono la voce in coda.
    for (const [m, p, j] of [['POST', '/transactions', spesa('Dopo')], ['PUT', `/transactions/${id}`, { note: 'x' }], ['DELETE', `/transactions/${id}`, undefined]] as const) {
      expect(await raw(m, p, j)).toEqual({ status: 403, json: { error: expect.stringContaining('aggiornarla') } });
    }
    expect((await raw('GET', '/sync?since=0')).status).toBe(200);
    // Una copia ferma a prima delle tracce tolte: deve riallinearsi. Una aggiornata scrive.
    expect(await raw('POST', '/transactions', spesa('Dopo'), top - 1)).toMatchObject({ status: 409, json: { resync: true } });
    expect(await names()).toEqual(['Prima']);
    expect((await raw('POST', '/transactions', spesa('Dopo'), top)).status).toBe(201);
  });

  it.each([
    ['«Svuota il bilancio»', () => raw('POST', '/account/wipe-transactions', { confirm: 'SVUOTA' })],
    ['un ripristino che la toglie', async () => raw('POST', '/backup/import/remove', { table: 'transactions', keys: (await all('SELECT id FROM transactions')).map((r) => r.id) })],
  ])('%s da un telefono: la spesa che l’altro ha ancora in coda non torna', async (_name, clear) => {
    const b = await phone();
    b.net.mode = 'lost';
    await b.ob.enqueue({ client_id: 'persa-0002', at: '', json: spesa('Risposta persa') });
    await b.ob.flushOutbox();
    expect(await names()).toEqual(['Risposta persa']);
    expect((await clear()).status).toBe(200);
    b.net.mode = 'on';
    await b.back();
    expect([await names(), b.ob.pending()]).toEqual([[], []]);
  });
});
