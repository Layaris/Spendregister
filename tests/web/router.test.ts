// 9 dic 2026: eliminata una spesa dal dettaglio, Movimenti tornava in cima invece che al punto dello scorrimento.
import { describe, expect, it } from 'vitest';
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
