import { flushSync } from 'react-dom';
import { useEffect, useState } from 'react';
import { navigate, whenSettled } from './panels';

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
/** Come ci si è arrivati: una voce nuova, la freccia «indietro» dell'app, oppure il gesto o il tasto del telefono. */
type Way = 'new' | 'back' | 'gesture';
let way: Way = 'new';
/** `back()` è partito da qui: serve a distinguerlo dal gesto del telefono. */
let mine = false;
/** Dove riprendere lo scorrimento della schermata che sta per comparire. */
let resumeAt = 0;
/** La schermata che si vede. */
let shown: Route = { parts: [], hash: '' };
let draw: (next: Route) => void = () => {};
/** Da quale pagina si è aperta questa voce («movimenti»…). */
const FROM = 'ledgyFrom';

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
    if (assign != null) history.replaceState({ ...(history.state ?? {}), [KEY]: assign, [FROM]: shown.parts[0] ?? '' }, '');
    // In cima alla lista la posizione è zero, ma anche qui si devono ritrovare ricerca e filtri.
    returning = assign == null;
    way = assign != null ? 'new' : mine ? 'back' : 'gesture';
    mine = false;
    resumeAt = y;
  });
  letTouchesThrough();
  memory = m;
  return m;
}

/** La pagina da cui si è aperta questa, anche dopo esserci tornati. */
export const cameFrom = (): string | undefined => (history.state as Record<string, string> | null)?.[FROM];

/** Vero se la schermata è stata raggiunta tornando indietro a una posizione salvata (per riprendere anche ricerca e righe caricate). */
export function isReturning(): boolean {
  return returning;
}

// ---- Passaggi fra schermate (quarto giro, proposta 11) ----
export type Motion = 'in' | 'back' | 'fade' | null;
/** Le sezioni della barra in basso; le quattro viste di Statistiche sono la stessa pagina. */
const VIEWS = ['spese', 'entrate', 'flusso', 'saldo'];
const isTab = (p: string[]) => (p[0] === 'statistiche' ? !p[1] || VIEWS.includes(p[1]) : p.length < 2 && ['', 'movimenti', 'altro'].includes(p[0] ?? ''));
const pageOf = (p: string[]) => (p[0] === 'statistiche' && isTab(p) ? 'statistiche' : `${p[0] ?? ''}/${p[0] === 'statistiche' || p[0] === 'altro' ? p[1] ?? '' : p.length}`);

/**
 * Come cambia la schermata: una pagina più interna entra da destra, con la freccia «indietro» esce, fra due sezioni della
 * barra c'è una dissolvenza. Niente quando la pagina è la stessa (un'altra vista di Statistiche, la spesa in attesa che
 * diventa quella vera) e col gesto del telefono, che ha già la sua animazione: ce ne sarebbero due.
 */
export function motionFor(now: string[], next: string[], how: Way): Motion {
  if (how === 'gesture' || pageOf(now) === pageOf(next)) return null;
  if (how === 'back') return isTab(now) ? 'fade' : 'back';
  return isTab(next) ? 'fade' : 'in';
}

interface Transition { ready?: Promise<unknown>; finished?: Promise<unknown>; skipTransition?: () => void }
type Animated = Document & { startViewTransition?: (update: () => void) => Transition };
/** Solo dove il browser li sa fare (iOS 18, Chrome), sul telefono, e se non hai chiesto meno movimento. */
const animates = () => typeof (document as Animated).startViewTransition === 'function' && document.visibilityState === 'visible'
  && !matchMedia('(prefers-reduced-motion: reduce)').matches && !matchMedia('(min-width: 1024px)').matches;

/** Il passaggio che si sta vedendo. */
let moving: Transition | null = null;
/**
 * Mentre due pagine si danno il cambio il browser non fa arrivare i tocchi a nessuna delle due: chi apriva una spesa con + e
 * scriveva subito perdeva la prima cifra. Al primo tocco il passaggio finisce e il tocco va a ciò che c'è sotto il dito. Non il
 * secondo di un doppio tocco, nello stesso punto: quello finirebbe su un pulsante della pagina nuova.
 */
function letTouchesThrough() {
  let last = { x: -99, y: -99 };
  let early = false;
  window.addEventListener('pointerdown', (e) => {
    early = !!moving && Math.hypot(e.clientX - last.x, e.clientY - last.y) > 30;
    if (early) moving?.skipTransition?.();
  }, true);
  window.addEventListener('click', (e) => {
    last = { x: e.clientX, y: e.clientY };
    if (!early) return;
    early = false;
    if (e.target !== document.documentElement) return;
    const under = document.elementFromPoint(e.clientX, e.clientY);
    under?.closest<HTMLElement>('input, textarea, select')?.focus();
    under?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY }));
  }, true);
}

export interface Route { parts: string[]; /** L'indirizzo di questa schermata: durante un passaggio quello del browser è già il successivo. */ hash: string }
const readRoute = (): Route => ({ parts: (location.hash.replace(/^#\/?/, '') || '').split('?')[0].split('/').filter(Boolean), hash: location.hash });

/** Navigazione con l'hash (#/movimenti, #/m/<id>): funziona ovunque, anche nella PWA. */
export function useRoute(): Route {
  const [route, setRoute] = useState(readRoute);
  useEffect(() => {
    setup();
    shown = readRoute();
    draw = setRoute;
    const on = () => {
      const next = readRoute();
      const motion = animates() ? motionFor(shown.parts, next.parts, way) : null;
      shown = next;
      if (!motion) { moving?.skipTransition?.(); setRoute(next); restore(resumeAt); return; }
      document.documentElement.dataset.nav = motion;
      // La pagina si disegna un attimo dopo: vale l'indirizzo di allora, che può essere già cambiato (la spesa appena salvata
      // che prende il suo indirizzo vero).
      const now = moving = (document as Animated).startViewTransition!(() => { flushSync(() => setRoute(shown)); restore(resumeAt); });
      const over = () => { if (moving === now) moving = null; };
      now.finished?.then(over, over);
      now.ready?.catch(() => {}); // un passaggio interrotto da quello dopo non è un errore
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

/** Un altro contenuto nella stessa schermata (il movimento dopo): niente voce nuova, e lo scorrimento resta dov'è. */
export function swap(path: string) {
  history.replaceState(history.state, '', `#${path}`);
  shown = readRoute();
  draw(shown);
}

export function go(path: string) {
  navigate(path.startsWith('#') ? path : `#${path}`);
}

/**
 * Da prendere prima di aspettare il server: porta alla pagina dopo solo se si è ancora qui. Chi intanto aveva aperto
 * un'altra pagina veniva portato via da quella (27 dic 2026).
 */
export function whenDone() {
  const at = location.hash;
  return (path: string) => { if (location.hash === at) go(path); };
}

export function back(fallback = '/') {
  whenSettled(() => {
    // Nella prima voce dell'app non c'è niente a cui tornare, anche se la cronologia ne ha altre: quella di un pannello
    // chiuso resta «avanti», e la freccia non faceva niente.
    if (history.length > 1 && entryOf(history.state) !== 0) {
      mine = true;
      setTimeout(() => { mine = false; }, 1000);
      history.back();
    } else go(fallback);
  });
}
