import { readFileSync } from 'node:fs';
// 9 dic 2026: eliminata una spesa dal dettaglio, Movimenti tornava in cima invece che al punto dello scorrimento.
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lazyPage, preloadPages } from '../../src/lazyPage';
import { ScrollMemory } from '../../src/router';

describe('scorrimento per voce della cronologia (src/router.ts)', () => {
  it('tornando indietro si riprende la posizione, una voce nuova parte dall\'alto', () => {
    const m = new ScrollMemory(null);
    m.scrolled(1800); // elenco scorso
    const detail = m.navigate(null); // tocco su una spesa
    expect(detail.y).toBe(0);
    m.scrolled(300);
    expect(m.navigate(0)).toEqual({ assign: null, y: 1800 }); // elimina → indietro
    expect(m.navigate(null).y).toBe(0); // un'altra spesa: voce nuova, mai la posizione di prima
  });

  it('una voce nuova dopo un ritorno non eredita la posizione di una voce tolta', () => {
    const m = new ScrollMemory(4); // ricaricata: la voce aveva già il numero 4
    m.scrolled(500);
    const a = m.navigate(null);
    m.scrolled(900);
    m.navigate(4);
    const b = m.navigate(null); // stessa posizione nella cronologia di «a», che il browser ha scartato
    expect(b.assign).not.toBe(4);
    expect(b.y).toBe(0);
    expect(m.navigate(a.assign).y).toBe(900); // «avanti» verso una voce vista riprende anche lei
  });
});

// Audit del 19 dic 2026, C7: un pezzo di pagina che non si scarica lasciava lo schermo bianco. Ogni pagina a parte passa
// da `lazyPage`, che la mette anche fra quelle precaricate.
it('ogni pagina caricata a parte ha la schermata «Ricarica» e si precarica dopo l\'avvio', () => {
  const app = readFileSync(new URL('../../src/App.tsx', import.meta.url), 'utf8');
  const pages = app.split('\n').filter((l) => l.includes("import('./pages/"));
  expect(pages.length).toBeGreaterThan(5);
  expect(pages.filter((l) => !/ = lazyPage\(.*, Stale\);$/.test(l))).toEqual([]);
  expect(app).toContain('setTimeout(preloadPages');
  // 30 dic 2026: con `Suspense` la prima pagina a parte restava vuota 300 ms anche con il pezzo già arrivato.
  expect(app).not.toMatch(/Suspense|\blazy\(/);
});

// 23 dic 2026: con il solo `lazy` la prima apertura di ogni sezione passava da «Caricamento…» (e React lo tiene almeno
// 300 ms) anche con il pezzo già scaricato.
it('una pagina già scaricata si disegna subito, senza passare da «Caricamento…»', async () => {
  const Page = lazyPage<{ name: string }>(async () => ({ name }) => createElement('p', null, `Ciao ${name}`), () => null);
  const html = () => renderToString(createElement(Page, { name: 'Ledgy' }));
  expect(html()).toContain('Caricamento…');
  await preloadPages();
  expect(html()).toContain('Ciao Ledgy');
  expect(html()).not.toContain('Caricamento…');
});

// Quarto giro, proposta 1 (24 dic 2026): «indietro» chiude il pannello aperto e non lascia la pagina. La cronologia qui è finta
// ma, come quella vera, risponde a `back()` un attimo dopo.
describe('pannelli e tasto «indietro» (src/panels.ts)', () => {
  let entries: Array<{ state: Record<string, unknown> | null; hash: string }>;
  let at: number;
  const on: Record<string, Array<(e?: unknown) => void>> = {};
  const fire = (type: string, e?: unknown) => { for (const fn of on[type] ?? []) fn(e); };
  const move = (to: number) => {
    if (!entries[to]) return;
    const was = entries[at].hash;
    at = to;
    fire('popstate');
    if (entries[to].hash !== was) fire('hashchange');
  };
  const add = (state: Record<string, unknown> | null, hash: string) => { entries = [...entries.slice(0, at + 1), { state, hash }]; at++; };
  const settle = () => vi.advanceTimersByTimeAsync(300);
  const back = async () => { move(at - 1); await settle(); };
  const start = async () => { vi.resetModules(); return import('../../src/panels'); };
  beforeEach(() => {
    vi.useFakeTimers();
    for (const k of Object.keys(on)) delete on[k];
    entries = [{ state: null, hash: '' }, { state: { ledgyScroll: 3 }, hash: '#/movimenti' }];
    at = 1;
    vi.stubGlobal('window', { addEventListener: (k: string, fn: () => void) => { (on[k] ??= []).push(fn); } });
    vi.stubGlobal('history', {
      get state() { return entries[at].state; },
      pushState: (state: Record<string, unknown>) => add(state, entries[at].hash),
      replaceState: (state: Record<string, unknown>) => { entries[at] = { ...entries[at], state }; },
      back: () => { setTimeout(() => move(at - 1), 5); },
    });
    vi.stubGlobal('location', {
      get hash() { return entries[at].hash; },
      set hash(hash: string) { add(null, hash); fire('popstate'); fire('hashchange'); },
      replace: (hash: string) => { entries[at] = { state: null, hash }; fire('popstate'); fire('hashchange'); },
    });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  /** Un pannello come lo monta l'app: chiudendosi sparisce, se non ha un'operazione in corso. */
  const panel = (panels: typeof import('../../src/panels')) => {
    const p = { shown: true, busy: false, close() { if (p.busy || !p.shown) return; p.shown = false; gone(); } };
    const gone = panels.openPanel(() => p.close());
    return p;
  };
  const here = () => [at, entries[at].hash, entries[at].state?.ledgyPanel];

  it('«indietro» chiude un pannello alla volta, poi lascia la pagina; lo scorrimento della voce resta scritto', async () => {
    const panels = await start();
    const filters = panel(panels);
    const category = panel(panels);
    expect(entries[at].state?.ledgyScroll).toBe(3);
    await back();
    expect([category.shown, filters.shown, entries[at].hash]).toEqual([false, true, '#/movimenti']);
    await back();
    expect([filters.shown, ...here()]).toEqual([false, 1, '#/movimenti', undefined]);
    await back();
    expect(entries[at].hash).toBe('');
  });
  it('chiuso con la X non lascia voci in più; se subito dopo se ne apre un altro la voce è la stessa', async () => {
    const panels = await start();
    for (let i = 0; i < 3; i++) { panel(panels).close(); await settle(); }
    expect(here()).toEqual([1, '#/movimenti', undefined]);
    panel(panels).close();
    const next = panel(panels);
    await settle();
    expect([next.shown, at, entries.length]).toEqual([true, 2, 3]);
    await back();
    expect([next.shown, at]).toEqual([false, 1]);
  });
  it('una pagina aperta da un pannello prende il suo posto: da lì «indietro» torna alla pagina di sotto', async () => {
    const panels = await start();
    const p = panel(panels);
    panels.navigate('#/categorie');
    p.close();
    await settle();
    expect(entries.map((e) => e.hash)).toEqual(['', '#/movimenti', '#/categorie']);
    await back();
    expect(here()).toEqual([1, '#/movimenti', undefined]);
    // Chiuso un attimo prima di andare altrove (un collegamento con il suo «chiudi»): uguale.
    panel(panels).close();
    panels.navigate('#/conto/a');
    await settle();
    expect(entries.map((e) => e.hash)).toEqual(['', '#/movimenti', '#/conto/a']);
  });
  it('un collegamento toccato mentre la voce si toglie porta alla sua pagina', async () => {
    const panels = await start();
    panel(panels).close();
    await vi.advanceTimersByTimeAsync(2); // «indietro» è partito e non è ancora arrivato
    const tap = { button: 0, defaultPrevented: false, preventDefault() { tap.defaultPrevented = true; }, target: { closest: () => ({ getAttribute: () => '#/statistiche' }) } };
    fire('click', tap);
    if (!tap.defaultPrevented) location.hash = '#/statistiche';
    await settle();
    expect(entries.slice(0, at + 1).map((e) => e.hash)).toEqual(['', '#/movimenti', '#/statistiche']);
  });
  it('con un’operazione in corso il pannello resta, e il prossimo «indietro» vale ancora per lui', async () => {
    const panels = await start();
    const p = panel(panels);
    p.busy = true;
    await back();
    expect([p.shown, at, typeof entries[at].state?.ledgyPanel]).toEqual([true, 2, 'number']);
    p.busy = false;
    await back();
    expect([p.shown, at]).toEqual([false, 1]);
  });
  it('ricaricando con un pannello aperto la sua voce rimasta si toglie da sola', async () => {
    add({ ledgyScroll: 3, ledgyPanel: 7 }, '#/movimenti');
    const panels = await start();
    await settle();
    expect(here()).toEqual([1, '#/movimenti', undefined]);
    const p = panel(panels);
    await back();
    expect([p.shown, at]).toEqual([false, 1]);
  });
});
