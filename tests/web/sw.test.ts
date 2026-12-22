import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

// public/sw.js con memoria e rete finte: la copia dei file dell'app quando la rete c'è ma non va (22 dic 2026).
function worker(answer: (path: string) => Promise<Response>) {
  const store = new Map<string, Response>();
  const pathOf = (r: string | { url: string }) => (typeof r === 'string' ? r : new URL(r.url).pathname);
  const cache = { put: async (r: string | { url: string }, res: Response) => { store.set(pathOf(r), res); }, match: async (r: string | { url: string }) => store.get(pathOf(r)) };
  const on: Record<string, (e: unknown) => void> = {};
  const self = {
    LEDGY_BUILD: { revision: 't', files: ['/', '/theme.js', '/assets/a.js'] }, location: { origin: 'https://l' },
    addEventListener: (type: string, fn: (e: unknown) => void) => { on[type] = fn; }, skipWaiting: async () => {},
  };
  class Req { url: string; constructor(path: string) { this.url = `https://l${path}`; } }
  runInNewContext(readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8'), {
    self, caches: { open: async () => cache, keys: async () => [], delete: async () => true }, URL, Request: Req, Response, Promise, Date, setTimeout,
    fetch: (r: { url: string }) => answer(new URL(r.url).pathname),
  });
  const run = async (type: string, event: object) => {
    let result: Promise<unknown> | undefined;
    on[type]({ ...event, waitUntil: (p: Promise<unknown>) => { result = p; }, respondWith: (p: Promise<unknown>) => { result = p; } });
    return result as Promise<Response>;
  };
  return { store, install: () => run('install', {}), open: (path: string, mode = 'navigate') => run('fetch', { request: { method: 'GET', mode, url: `https://l${path}` } }) };
}
const file = (text: string, type = 'text/javascript') => new Response(text, { headers: { 'content-type': type } });

it('rete ferma: la pagina e i suoi file arrivano dalla copia installata, senza aspettare ogni volta', async () => {
  vi.useFakeTimers();
  try {
    let stuck = false;
    const sw = worker((path) => (stuck ? new Promise(() => {}) : Promise.resolve(file(`file ${path}`))));
    await sw.install();
    stuck = true;
    const page = sw.open('/');
    await vi.advanceTimersByTimeAsync(3000);
    expect(await (await page).text()).toBe('file /');
    const theme = sw.open('/theme.js', 'no-cors');
    await vi.advanceTimersByTimeAsync(1);
    expect(await (await theme).text()).toBe('file /theme.js');
  } finally { vi.useRealTimers(); }
});

it('una pagina HTML al posto di un file di /assets/ non entra nella copia', async () => {
  const sw = worker(async (path) => (path.startsWith('/assets/') ? file('<!doctype html>', 'text/html; charset=utf-8') : file(path)));
  await expect(sw.install()).rejects.toThrow('/assets/a.js');
  await sw.open('/assets/nuovo.js', 'cors');
  expect([...sw.store.keys()].filter((k) => k.startsWith('/assets/'))).toEqual([]);
});
