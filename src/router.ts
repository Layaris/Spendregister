import { useEffect, useState } from 'react';

/**
 * Posizione dello scorrimento per ogni voce della cronologia (9 dic 2026: dopo aver eliminato una spesa da
 * Movimenti si tornava in cima all'elenco). Ogni voce ha un numero in `history.state`; una voce già numerata è
 * un ritorno (indietro, gesto del bordo, avanti) e riprende la sua posizione, una voce nuova parte dall'alto.
 * Logica pura, senza DOM, per le prove.
 */
export class ScrollMemory {
  private positions = new Map<number, number>();
  private next: number;
  current: number;

  constructor(initial: number | null) {
    this.current = initial ?? 0;
    this.next = this.current + 1;
  }

  /** Lo scorrimento della voce di adesso. */
  scrolled(y: number) {
    this.positions.set(this.current, y);
  }

  /**
   * Cambio di voce. `entry` è il numero già scritto nella voce raggiunta (null se è nuova).
   * Restituisce il numero da scrivere nella voce (solo se nuova) e la posizione da riprendere.
   */
  navigate(entry: number | null): { assign: number | null; y: number } {
    if (entry != null) {
      this.current = entry;
      this.next = Math.max(this.next, entry + 1);
      return { assign: null, y: this.positions.get(entry) ?? 0 };
    }
    this.current = this.next++;
    this.positions.delete(this.current);
    return { assign: this.current, y: 0 };
  }

  /** La voce di adesso è un ritorno con una posizione salvata. */
  saved(): number | undefined {
    return this.positions.get(this.current);
  }
}

const KEY = 'ledgyScroll';
const entryOf = (state: unknown): number | null => {
  const v = (state as Record<string, unknown> | null)?.[KEY];
  return typeof v === 'number' ? v : null;
};

let memory: ScrollMemory | null = null;
/** La schermata di adesso è stata raggiunta tornando indietro (o avanti) nella cronologia. */
let returning = false;
let stopRestore: (() => void) | null = null;

/**
 * Riporta lo scorrimento a `y`. La pagina di ritorno si ridisegna da zero e i dati arrivano un attimo dopo
 * (copia sul telefono): finché la pagina è troppo corta si riprova a ogni fotogramma, per al massimo 2 secondi,
 * e un tocco o la rotella fermano tutto (mai uno scatto mentre si scorre a mano).
 */
function restore(y: number) {
  stopRestore?.();
  if (y <= 0) { window.scrollTo(0, 0); return; }
  const until = Date.now() + 2000;
  let frame = 0;
  const stop = () => {
    cancelAnimationFrame(frame);
    for (const e of ['touchstart', 'wheel', 'keydown'] as const) window.removeEventListener(e, stop);
    if (stopRestore === stop) stopRestore = null;
  };
  stopRestore = stop;
  for (const e of ['touchstart', 'wheel', 'keydown'] as const) window.addEventListener(e, stop, { passive: true });
  const step = () => {
    window.scrollTo(0, y);
    if (Math.abs(window.scrollY - y) <= 1 || Date.now() > until) { stop(); return; }
    frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
}

function setup(): ScrollMemory {
  if (memory) return memory;
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  const m = new ScrollMemory(entryOf(history.state));
  if (entryOf(history.state) == null) history.replaceState({ ...(history.state ?? {}), [KEY]: m.current }, '');
  window.addEventListener('scroll', () => { if (!stopRestore) m.scrolled(window.scrollY); }, { passive: true });
  // Registrato prima delle schermate: la posizione della voce lasciata è già salvata dall'ascolto dello scorrimento.
  window.addEventListener('hashchange', () => {
    const { assign, y } = m.navigate(entryOf(history.state));
    if (assign != null) history.replaceState({ ...(history.state ?? {}), [KEY]: assign }, '');
    // In cima alla lista la posizione è zero, ma anche qui si devono ritrovare ricerca e filtri.
    returning = assign == null;
    restore(y);
  });
  memory = m;
  return m;
}

/** Vero se la schermata è stata raggiunta tornando indietro a una posizione salvata (per riprendere anche ricerca e righe caricate). */
export function isReturning(): boolean {
  return returning;
}

/** Navigazione con l'hash (#/movimenti, #/m/<id>): funziona ovunque, anche nella PWA. */
export function useRoute(): string[] {
  const read = () => (location.hash.replace(/^#\/?/, '') || '').split('?')[0].split('/').filter(Boolean);
  const [parts, setParts] = useState(read);
  useEffect(() => {
    setup();
    const on = () => setParts(read());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return parts;
}

export function go(path: string) {
  location.hash = path.startsWith('#') ? path : `#${path}`;
}

export function back(fallback = '/') {
  if (history.length > 1) history.back();
  else go(fallback);
}
