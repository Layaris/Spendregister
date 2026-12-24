import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { watchUpdate, type UpdateEnv } from '../../src/update';

// public/sw.js con memoria e rete finte. `all`: le copie di tutte le versioni, quando una prova ne installa più di una.
type Store = Map<string, Response>;
function worker(answer: (path: string) => Promise<Response>, revision = 't', files = ['/', '/theme.js', '/assets/a.js'], all = new Map<string, Store>()) {
  const pathOf = (r: string | { url: string }) => (typeof r === 'string' ? r : new URL(r.url).pathname);
  const copy = (store: Store) => ({ put: async (r: string | { url: string }, res: Response) => { store.set(pathOf(r), res.clone()); }, match: async (r: string | { url: string }) => store.get(pathOf(r))?.clone() });
  const open = async (name: string) => { if (!all.has(name)) all.set(name, new Map()); return copy(all.get(name)!); };
  const match = async (r: string | { url: string }) => { for (const st of all.values()) if (st.has(pathOf(r))) return copy(st).match(r); return undefined; };
  const on: Record<string, (e: unknown) => void> = {};
  const self = {
    LEDGY_BUILD: { revision, files }, location: { origin: 'https://l' },
    addEventListener: (type: string, fn: (e: unknown) => void) => { on[type] = fn; }, skipWaiting: async () => {}, clients: { claim: async () => {} },
  };
  class Req { url: string; constructor(path: string) { this.url = `https://l${path}`; } }
  runInNewContext(readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8'), {
    self, caches: { open, match, keys: async () => [...all.keys()], delete: async (name: string) => all.delete(name) }, URL, Request: Req, Response, Promise, Date, setTimeout,
    fetch: (r: { url: string }) => answer(new URL(r.url).pathname),
  });
  const run = async (type: string, event: object) => {
    let result: Promise<unknown> | undefined;
    on[type]({ ...event, waitUntil: (p: Promise<unknown>) => { result = p; }, respondWith: (p: Promise<unknown>) => { result = p; } });
    return result as Promise<Response>;
  };
  return { get store() { return all.get(`ledgy-app-${revision}`) ?? new Map<string, Response>(); }, install: async () => { await run('install', {}); await run('activate', {}); }, open: (path: string, mode = 'navigate') => run('fetch', { request: { method: 'GET', mode, url: `https://l${path}` } }) };
}
const file = (text: string, type = 'text/javascript') => new Response(text, { headers: { 'content-type': type } });

// 23 dic 2026: a ogni apertura la pagina e poi theme.js aspettavano la rete prima del primo disegno.
it('pagina e file della versione installata escono dalla copia senza chiedere niente alla rete', async () => {
  let asked: string[] = [];
  const sw = worker(async (path) => { asked.push(path); return file(`file ${path}`); });
  await sw.install();
  asked = [];
  expect(await (await sw.open('/')).text()).toBe('file /');
  expect(await (await sw.open('/theme.js', 'no-cors')).text()).toBe('file /theme.js');
  expect(asked).toEqual([]);
  // Il comando iPhone è un file da scaricare, non una pagina dell'app: arriva dal server.
  expect(await (await sw.open('/ledgy.shortcut')).text()).toBe('file /ledgy.shortcut');
});

it('una versione nuova riusa i file già scaricati e tiene quelli della versione appena prima', async () => {
  const all = new Map<string, Store>();
  const asked: string[] = [];
  const answer = async (path: string) => { asked.push(path); return path === '/assets/vecchio.js' ? file('', 'text/html') : file(`file ${path}`); };
  await worker(async (path) => file(`file ${path}`), 'v0', ['/'], all).install();
  await worker(async (path) => file(`file ${path}`), 'v1', ['/', '/assets/comune.js', '/assets/vecchio.js'], all).install();
  const v2 = worker(answer, 'v2', ['/', '/assets/comune.js', '/assets/nuovo.js'], all);
  await v2.install();
  expect(asked.sort()).toEqual(['/', '/assets/nuovo.js']);
  expect([...all.keys()]).toEqual(['ledgy-app-v1', 'ledgy-app-v2']);
  // Una scheda rimasta sulla versione di prima apre ancora una sua pagina, che il server non ha più.
  expect(await (await v2.open('/assets/vecchio.js', 'cors')).text()).toBe('file /assets/vecchio.js');
});

it('una pagina HTML al posto di un file di /assets/ non entra nella copia', async () => {
  const sw = worker(async (path) => (path.startsWith('/assets/') ? file('<!doctype html>', 'text/html; charset=utf-8') : file(path)));
  await expect(sw.install()).rejects.toThrow('/assets/a.js');
  await sw.open('/assets/nuovo.js', 'cors');
  expect([...sw.store.keys()].filter((k) => k.startsWith('/assets/'))).toEqual([]);
});

it('versione nuova pronta: ricarica da sola solo se nessuno ha toccato lo schermo, e mai alla prima visita', () => {
  const start = (controlled: boolean) => {
    const on: Record<string, () => void> = {};
    const target = { addEventListener: (type: string, fn: () => void) => { on[type] = fn; } };
    const reload = vi.fn(), offer = vi.fn();
    watchUpdate(offer, { sw: { ...target, controller: controlled ? {} : null, getRegistration: async () => undefined }, win: target, doc: { ...target, visibilityState: 'visible' }, now: () => 0, reload } as unknown as UpdateEnv);
    return { on, reload, offer };
  };
  const first = start(false);
  first.on.controllerchange();
  expect(first.reload).not.toHaveBeenCalled();
  const idle = start(true);
  idle.on.controllerchange();
  expect(idle.reload).toHaveBeenCalledTimes(1);
  const busy = start(true);
  busy.on.keydown();
  busy.on.controllerchange();
  expect(busy.reload).not.toHaveBeenCalled();
  expect(busy.offer).toHaveBeenCalledWith(busy.reload);
});

// Quarto giro, proposta 26 (24 dic 2026): con l'app chiusa il numero sull'icona arriva con le notifiche.
it.each([
  ['ci sono spese da rivedere', { review: 4 }, [4]],
  ['non ce ne sono più', { review: 0 }, ['via']],
  ['il server è ancora quello di prima', {}, ['via']],
])('numero sull’icona quando arriva una notifica: %s', async (_n, news, want) => {
  const badge: unknown[] = [];
  const shown: string[] = [];
  const on: Record<string, (e: unknown) => void> = {};
  const self = {
    location: { origin: 'https://l' }, addEventListener: (type: string, fn: (e: unknown) => void) => { on[type] = fn; },
    navigator: { setAppBadge: async (n: number) => void badge.push(n), clearAppBadge: async () => void badge.push('via') },
    registration: { pushManager: { getSubscription: async () => ({ endpoint: 'https://web.push.apple.com/x' }) }, showNotification: async (title: string) => void shown.push(title) },
  };
  runInNewContext(readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8'), {
    self, URL, Response, Promise, fetch: async () => new Response(JSON.stringify({ items: [{ id: 'n1', title: 'Budget', body: '80%' }], ...news })),
  });
  let done: Promise<unknown> | undefined;
  on.push({ waitUntil: (p: Promise<unknown>) => { done = p; } });
  await done;
  expect([badge, shown]).toEqual([want, ['Budget']]);
});
