// Versione nuova dell'app. Il service worker apre subito quella installata (public/sw.js) e intanto il browser scarica
// l'eventuale versione nuova: quando è pronta prende il controllo della pagina, che è ancora quella di prima.

/** Fra un controllo e l'altro di un'app che resta aperta: il browser da solo guarda solo a ogni apertura. */
const CHECK_MS = 60 * 60_000;
const TOUCHES = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;

export interface UpdateEnv {
  sw: Pick<ServiceWorkerContainer, 'controller' | 'addEventListener' | 'getRegistration'>;
  win: Pick<Window, 'addEventListener'>;
  doc: Pick<Document, 'addEventListener' | 'visibilityState'>;
  now: () => number;
  reload: () => void;
}

/**
 * Se nessuno ha ancora toccato lo schermo la pagina si ricarica da sola: non c'è niente da perdere, e chi apre l'app
 * dopo una pubblicazione vede la versione nuova. Altrimenti `offer` la propone; alla prossima apertura arriva comunque.
 */
export function watchUpdate(offer: (reload: () => void) => void, env: UpdateEnv) {
  const { sw, win, doc, now, reload } = env;
  // Prima visita: il service worker prende il controllo di una pagina che è già l'ultima versione.
  let known = !!sw.controller;
  let touched = false;
  for (const type of TOUCHES) win.addEventListener(type, () => { touched = true; }, { capture: true, passive: true });
  sw.addEventListener('controllerchange', () => {
    if (!known) { known = true; return; }
    if (touched) offer(reload); else reload();
  });
  let checked = now();
  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState !== 'visible' || now() - checked < CHECK_MS) return;
    checked = now();
    void sw.getRegistration().then((r) => r?.update()).catch(() => {});
  });
}

let offered: (() => void) | null = null;
let listener: ((reload: () => void) => void) | null = null;
/** Chi mostra l'avviso (la cornice dell'app); una versione arrivata prima che fosse in piedi si propone appena c'è. */
export function onUpdate(fn: (reload: () => void) => void) {
  listener = fn;
  if (offered) fn(offered);
  return () => { if (listener === fn) listener = null; };
}
/** Da chiamare una volta all'avvio (src/main.tsx). */
export function startUpdates() {
  if (!('serviceWorker' in navigator)) return;
  watchUpdate((reload) => { offered = reload; listener?.(reload); },
    { sw: navigator.serviceWorker, win: window, doc: document, now: Date.now, reload: () => location.reload() });
}
