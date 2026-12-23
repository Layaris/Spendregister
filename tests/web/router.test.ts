import { readFileSync } from 'node:fs';
// 9 dic 2026: eliminata una spesa dal dettaglio, Movimenti tornava in cima invece che al punto dello scorrimento.
import { createElement, Suspense } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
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
});

// 23 dic 2026: con il solo `lazy` la prima apertura di ogni sezione passava da «Caricamento…» (e React lo tiene almeno
// 300 ms) anche con il pezzo già scaricato.
it('una pagina già scaricata si disegna subito, senza passare da «Caricamento…»', async () => {
  const Page = lazyPage<{ name: string }>(async () => ({ name }) => createElement('p', null, `Ciao ${name}`), () => null);
  const html = () => renderToString(createElement(Suspense, { fallback: 'Caricamento…' }, createElement(Page, { name: 'Ledgy' })));
  expect(html()).toContain('Caricamento…');
  await preloadPages();
  expect(html()).toContain('Ciao Ledgy');
  expect(html()).not.toContain('Caricamento…');
});
