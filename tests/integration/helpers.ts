// Aiuti comuni ai test dell'audit (tests/integration/audit.test.ts).
import { expect, inject } from 'vitest';

export const BASE = inject('baseUrl');

export class Client {
  cookie = '';
  constructor(public ip = '127.0.0.1') {}
  async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const isJson = body !== undefined && typeof body !== 'string';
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
    return { status: res.status, json };
  }
  get = (p: string) => this.req('GET', p);
  post = (p: string, b?: unknown) => this.req('POST', p, b ?? {});
  put = (p: string, b: unknown) => this.req('PUT', p, b);
  del = (p: string) => this.req('DELETE', p);
}

let n = 0;
/** Un ospite nuovo con i suoi dati iniziali (ogni test ha il suo account). */
export async function guest(): Promise<Client> {
  const c = new Client(`10.160.${Math.floor(n / 200)}.${(n++ % 200) + 1}`);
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
