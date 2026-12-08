/**
 * App installata su iPhone: a volte iOS lascia la finestra «corta» (per esempio dopo che la tastiera si è chiusa,
 * o tornando all'app con un'altra in primo piano) e la barra in basso, `position: fixed; bottom: 0`, resta a metà
 * schermo con i contenuti visibili sotto (8 dic 2026). È un difetto di WebKit (bug 297779 e simili): la pagina non
 * lo provoca e non lo può evitare, ma lo può accorgere e far ricalcolare. Cambiare schermata lo sistemava già
 * (si ridisegna tutto), quindi qui si fa lo stesso senza cambiare schermata: si nasconde e si rimostra la radice
 * nello stesso istante (nessun fotogramma vuoto) e si rimette lo scorrimento dov'era.
 */

export type ViewportSample = {
  /** App aggiunta alla schermata Home su iPhone (`navigator.standalone`, che esiste solo su iOS). */
  iosStandalone: boolean;
  /** Un campo di testo ha il fuoco: con la tastiera aperta la finestra corta è giusta. */
  editing: boolean;
  innerWidth: number;
  innerHeight: number;
  screenWidth: number;
  screenHeight: number;
};

/** Oltre questo scarto (px) la finestra è considerata rimasta corta. */
export const STALE_MIN_GAP = 40;

/**
 * Quanti pixel mancano alla finestra dell'app installata rispetto allo schermo, 0 se è giusta.
 * Su iPhone l'app installata con `viewport-fit=cover` occupa tutto lo schermo: la larghezza dice l'orientamento,
 * e la finestra deve essere alta quanto l'altro lato dello schermo. Se la larghezza non è un lato dello schermo
 * (iPad con più app affiancate) non si giudica.
 */
export function staleViewportGap(s: ViewportSample): number {
  if (!s.iosStandalone || s.editing) return 0;
  const short = Math.min(s.screenWidth, s.screenHeight);
  const long = Math.max(s.screenWidth, s.screenHeight);
  if (!short || !long) return 0;
  const near = (a: number, b: number) => Math.abs(a - b) <= 2;
  const expected = near(s.innerWidth, short) ? long : near(s.innerWidth, long) ? short : 0;
  if (!expected) return 0;
  const gap = expected - s.innerHeight;
  return gap > STALE_MIN_GAP ? gap : 0;
}

function isEditing(el: Element | null): boolean {
  if (!el || el === document.body) return false;
  if ((el as HTMLElement).isContentEditable) return true;
  if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
  if (el.tagName !== 'INPUT') return false;
  const type = (el as HTMLInputElement).type;
  return !['button', 'checkbox', 'radio', 'range', 'color', 'file', 'submit', 'reset', 'image'].includes(type);
}

function sample(): ViewportSample {
  return {
    iosStandalone: (navigator as Navigator & { standalone?: boolean }).standalone === true,
    editing: isEditing(document.activeElement),
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    screenWidth: screen.width,
    screenHeight: screen.height,
  };
}

/** Fa ricalcolare a WebKit le misure della finestra, come un cambio di schermata ma restando dove si è. */
function relayout() {
  const root = document.getElementById('root');
  const x = window.scrollX;
  const y = window.scrollY;
  if (root) {
    root.style.display = 'none';
    void root.offsetHeight;
    root.style.display = '';
    void root.offsetHeight;
  }
  window.scrollTo(x, y + 1);
  window.scrollTo(x, y);
}

/** Avvia il controllo (una volta, all'avvio dell'app). Non fa nulla fuori dall'app installata su iPhone. */
export function watchViewport() {
  if ((navigator as Navigator & { standalone?: boolean }).standalone !== true) return;
  let tries = 0;
  let lastHeight = window.innerHeight;
  let timer = 0;
  const check = () => {
    timer = 0;
    if (window.innerHeight !== lastHeight) { lastHeight = window.innerHeight; tries = 0; }
    if (!staleViewportGap(sample())) { tries = 0; return; }
    // Al massimo tre tentativi finché le misure non cambiano: se iOS non si lascia correggere, non si insiste.
    if (tries >= 3) return;
    tries++;
    relayout();
    later(400);
  };
  const later = (ms: number) => { if (!timer) timer = window.setTimeout(check, ms); };
  const fresh = (ms: number) => () => { tries = 0; later(ms); };
  // Dopo la chiusura della tastiera iOS anima per circa 300 ms prima di dare le misure finali.
  document.addEventListener('focusout', fresh(450));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') fresh(300)(); });
  window.addEventListener('pageshow', fresh(300));
  window.addEventListener('orientationchange', fresh(600));
  window.addEventListener('resize', () => later(300));
  window.visualViewport?.addEventListener('resize', () => later(300));
  // Il difetto si vede scorrendo: il controllo costa poco (misure già pronte), la correzione al massimo 3 volte.
  window.addEventListener('scroll', () => later(250), { passive: true });
  later(1000);
}
