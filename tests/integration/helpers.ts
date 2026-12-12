// Aiuti comuni a tutti i test d'integrazione.
import { expect, inject } from 'vitest';

export const BASE = inject('baseUrl');

export class Client {
  cookie = '';
  constructor(public ip = '127.0.0.1') {}
  async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    // Un corpo che non è né testo né modulo si manda come JSON (un modulo serve alle prove di MacroDroid).
    const isJson = body !== undefined && typeof body !== 'string' && !(body instanceof URLSearchParams);
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: { ...(this.cookie ? { cookie: this.cookie } : {}), ...(isJson ? { 'content-type': 'application/json' } : {}), 'cf-connecting-ip': this.ip, ...headers },
      body: isJson ? JSON.stringify(body) : (body as BodyInit | undefined),
    });
    const set = res.headers.get('set-cookie');
    const m = set?.match(/ledgy_session=([^;]*)/);
    if (m) this.cookie = m[1] ? `ledgy_session=${m[1]}` : '';
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { json = text; }
    // `rows`: righe lette su D1 (intestazione x-d1-rows), per le soglie delle prove di prestazione.
    return { status: res.status, json, rows: Number(res.headers.get('x-d1-rows') ?? 0) };
  }
  get = (p: string) => this.req('GET', p);
  post = (p: string, b?: unknown, h?: Record<string, string>) => this.req('POST', p, b ?? {}, h);
  put = (p: string, b: unknown) => this.req('PUT', p, b);
  del = (p: string) => this.req('DELETE', p);
}

let n = 0;
/** Un ospite nuovo con i suoi dati iniziali (ogni test ha il suo account). `ip` per le prove del limite degli ospiti. */
export async function guest(ip?: string): Promise<Client> {
  const c = new Client(ip ?? `10.160.${Math.floor(n / 200)}.${(n++ % 200) + 1}`);
  expect((await c.post('/api/guest')).status).toBe(201);
  return c;
}

/** Id delle categorie e dei conti iniziali senza il suffisso dell'account. */
export async function own(c: Client): Promise<Record<string, string>> {
  const b = (await c.get('/api/bootstrap')).json;
  const out: Record<string, string> = {};
  for (const x of [...b.categories, ...b.accounts]) out[x.id.split('~')[0]] = x.id;
  return out;
}

export async function phone(c: Client): Promise<string> {
  return (await c.post('/api/capture/devices', { name: 'Telefono di prova', platform: 'android', method: 'macrodroid' })).json.url.replace(BASE, '') as string;
}

export const items = async (c: Client, q = '') => (await c.get(`/api/transactions?limit=500${q}`)).json.items as any[];
export const balances = async (c: Client) => Object.fromEntries((await c.get('/api/bootstrap')).json.accounts.map((a: any) => [a.name, a.balance]));
/** Spesa totale contata (senza doppioni) in un intervallo largo. */
export const spent = async (c: Client) => (await c.get('/api/stats?from=2000-01-01&to=2100-01-01')).json.spent as number;

/** Copia completa dell'account come la scarica il telefono (src/localcopy.ts), per confrontare le risposte. */
export async function localCopy(c: Client) {
  const { LocalDb, LOCAL_TABLES } = await import('../../shared/local');
  const first = (await c.get('/api/sync?since=0')).json;
  const tables: Record<string, any[]> = {};
  for (const t of LOCAL_TABLES) {
    tables[t] = [];
    for (let after = 0; ;) { const r = (await c.get(`/api/sync/full?table=${t}&after=${after}&limit=1000`)).json; tables[t].push(...r.rows); if (r.next == null) break; after = r.next; }
  }
  const { cursor, reset, changes, removed, ...extras } = first;
  void reset; void changes; void removed;
  return new LocalDb({ cursor, extras, tables } as any);
}

/** Stessa risposta dal server e dalla copia sul telefono; restituisce quella del server. */
export async function same(c: Client, path: string) {
  const server = (await c.get(`/api${path}`)).json;
  // Come nel confronto di api.test.ts: le righe del server portano anche user_id, la copia no.
  const strip = (x: any): void => { if (Array.isArray(x)) x.forEach(strip); else if (x && typeof x === 'object') { delete x.user_id; Object.values(x).forEach(strip); } };
  strip(server);
  const local = (await localCopy(c)).get(path) as any;
  if (process.env.DEBUG_SAME && JSON.stringify(local) !== JSON.stringify(server)) {
    const keys = (o: any) => Object.keys(o?.items?.[0] ?? o ?? {});
    console.log('DIFF', path, keys(server).filter((k) => !keys(local).includes(k)), keys(local).filter((k) => !keys(server).includes(k)),
      Object.keys(server).filter((k) => JSON.stringify(server[k]) !== JSON.stringify(local?.[k])).map((k) => [k, JSON.stringify(server[k]).slice(0, 200), JSON.stringify(local?.[k]).slice(0, 200)]));
  }
  expect(local).toEqual(server);
  return server;
}

// Backup come lo fa l'app: tutte le tabelle a pagine; «Aggiungi» manda le righe a blocchi con le mappe degli id.
export const exportFile = async (c: Client) => {
  const { RESTORE_ORDER } = await import('../../shared/restore');
  const tables: Record<string, any[]> = {};
  for (const t of RESTORE_ORDER) {
    tables[t] = [];
    for (let after = 0; ;) {
      const r = (await c.get(`/api/backup/export?table=${t}&after=${after}&limit=1000`)).json;
      tables[t].push(...r.rows);
      if (r.next == null) break;
      after = r.next;
    }
  }
  return { format: 'ledgy-backup', version: 1, exported_at: new Date().toISOString(), tables };
};
export const addFile = async (c: Client, b: { tables: Record<string, any[]> }) => {
  const { RESTORE_ORDER } = await import('../../shared/restore');
  expect((await c.post('/api/backup/import/begin', { mode: 'merge', format: 'ledgy-backup', version: 1 })).status).toBe(200);
  const maps: Record<string, Record<string, string>> = {};
  for (const table of RESTORE_ORDER) {
    const rows = b.tables[table] ?? [];
    for (let i = 0; i < rows.length; i += 200) {
      const r = await c.post('/api/backup/import/chunk', { mode: 'merge', table, rows: rows.slice(i, i + 200), maps });
      expect(r.status).toBe(200);
      if (r.json.map) maps[table] = { ...(maps[table] ?? {}), ...r.json.map };
    }
  }
};
