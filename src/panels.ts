// «Indietro» chiude il pannello aperto invece di lasciare la pagina (quarto giro, proposta 1, 24 dic 2026).
// Ogni pannello aggiunge alla cronologia una voce con lo stesso indirizzo, segnata con il suo numero (`ledgyPanel`):
// - il gesto o il tasto indietro toglie la voce, e il pannello si chiude;
// - chiuso in un altro modo (X, tocco fuori, trascinamento, una scelta), la voce si toglie da qui;
// - una pagina aperta da un pannello prende il posto della sua voce: da lì «indietro» riporta alla pagina di sotto, senza
//   un passo a vuoto.
// Le altre cose scritte in `history.state` (scorrimento, dettaglio accanto) si copiano nella voce del pannello.

const MARK = 'ledgyPanel';
interface Panel { id: number; close: () => void }

/** I pannelli aperti, dal più vecchio: uno può stare sopra l'altro (la categoria sopra i filtri). */
const open: Panel[] = [];
let last = 0;
/** Pannello appena chiuso la cui voce si sta per togliere: se nello stesso istante se ne apre un altro, la riusa. */
let closing: ReturnType<typeof setTimeout> | null = null;
/** `history.back()` partito da qui e non ancora arrivato: chi vuole navigare aspetta. */
let dropping: ReturnType<typeof setTimeout> | null = null;
let waiting: Array<() => void> = [];
let ready = false;

const mark = (): number | null => {
  const v = (history.state as Record<string, unknown> | null)?.[MARK];
  return typeof v === 'number' ? v : null;
};

function setup() {
  if (ready) return;
  ready = true;
  window.addEventListener('popstate', () => {
    arrived();
    const m = mark();
    // Voce di un pannello già chiuso (era sotto un altro, o si è andati «avanti»): non c'è niente da vedere, si torna.
    if (m != null && !open.some((p) => p.id === m)) { drop(); return; }
    for (const p of [...open].reverse()) if (p.id > (m ?? 0)) leave(p);
    flush();
  });
  // Un collegamento toccato nell'istante in cui la voce si toglie: il ritorno arriverebbe dopo, e riporterebbe alla pagina di prima.
  window.addEventListener('click', (e) => { if (closing || dropping) follow(e); });
}

/** «Indietro» sul pannello: se non può chiudersi (un'operazione in corso) la sua voce torna al suo posto. */
function leave(p: Panel) {
  p.close();
  setTimeout(() => { if (open.includes(p) && mark() !== p.id) enter(p); }, 120);
}

function enter(p: Panel) {
  if (dropping) { waiting.push(() => { if (open.includes(p)) enter(p); }); return; }
  const next = { ...(history.state as Record<string, unknown> ?? {}), [MARK]: p.id };
  // Safari rifiuta più di cento voci in mezzo minuto: senza la voce il pannello funziona lo stesso.
  try {
    if (closing) { clearTimeout(closing); closing = null; history.replaceState(next, ''); } else history.pushState(next, '');
  } catch { /* si chiude con la X o toccando fuori */ }
}

/** Toglie la voce di adesso, se è di un pannello che non c'è più. */
function drop() {
  closing = null;
  const m = mark();
  if (m == null || open.some((p) => p.id === m)) { flush(); return; }
  if (dropping) clearTimeout(dropping);
  // Il browser risponde in pochi millisecondi. Se non lo facesse, l'app non resta ferma ad aspettarlo.
  dropping = setTimeout(() => { arrived(); flush(); }, 800);
  history.back();
}
function arrived() {
  if (dropping) clearTimeout(dropping);
  dropping = null;
}
function flush() {
  if (dropping || closing) return;
  const todo = waiting;
  waiting = [];
  for (const run of todo) run();
}

/** Da chiamare quando un pannello compare; la funzione che torna si chiama quando sparisce. */
export function openPanel(close: () => void): () => void {
  setup();
  const p = { id: last = Math.max(last, mark() ?? 0) + 1, close };
  open.push(p);
  enter(p);
  return () => {
    const i = open.indexOf(p);
    if (i < 0) return;
    open.splice(i, 1);
    // La voce non è più questa: ci ha pensato «indietro», oppure al suo posto c'è già una pagina nuova.
    if (mark() !== p.id) { flush(); return; }
    if (closing) clearTimeout(closing);
    closing = setTimeout(drop);
  };
}

/** Apre un indirizzo («#/…»), anche da un pannello aperto o appena chiuso. */
export function navigate(hash: string) {
  if (dropping) { waiting.push(() => navigate(hash)); return; }
  if (mark() == null) { location.hash = hash; return; }
  // Lo stesso indirizzo della pagina di sotto: basta che il pannello si chiuda.
  if (hash === (location.hash || '#/')) return;
  if (closing) { clearTimeout(closing); closing = null; }
  location.replace(hash);
}

/** Un tocco semplice su un collegamento dell'app; con Ctrl, Cmd o Maiusc, o se l'ha già preso qualcuno, il browser fa come sempre. */
export function follow(e: Pick<MouseEvent, 'target' | 'defaultPrevented' | 'button' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'preventDefault'>) {
  const a = (e.target as Element).closest?.('a[href^="#"]');
  if (!a || e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  navigate(a.getAttribute('href')!);
}

/**
 * Cambia l'indirizzo di questa pagina senza aggiungere una voce (la spesa in attesa che diventa quella vera). Con un
 * pannello aperto aspetta che si chiuda: al suo posto cambierebbe la voce del pannello, e «indietro» andrebbe a vuoto.
 */
export function redirect(hash: string) {
  const at = location.hash;
  const run = () => {
    if (open.length || closing || dropping) { waiting.push(run); return; }
    // Nel frattempo si è andati altrove: quella pagina non c'entra più.
    if (location.hash === at) location.replace(hash);
  };
  run();
}

/** Aspetta che la voce di un pannello appena chiuso sia tolta (`back()` toglierebbe quella e non la pagina). */
export function whenSettled(run: () => void) {
  if (closing || dropping) waiting.push(run); else run();
}

// Pagina ricaricata con un pannello aperto: la sua voce è rimasta ma il pannello no. Si toglie subito, se no il primo «indietro»
// non farebbe niente.
if (typeof history !== 'undefined' && mark() != null) { setup(); drop(); }
