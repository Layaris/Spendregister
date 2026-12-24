// Tasti al computer e numero sull'icona dell'app (quarto giro, proposte 26 e 28).
import { useEffect } from 'react';
import { go } from './router';

/** Si sta scrivendo in un campo, o c'è un pannello aperto: i tasti sono suoi. */
export const busyKeys = (e: KeyboardEvent) => e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey
  || !!(e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable], dialog') || !!document.querySelector('dialog[open]');

const searchField = () => document.querySelector<HTMLInputElement>('main input[type="search"]');
/** «/» porta alla ricerca della pagina; dove non c'è, a quella di Movimenti. */
function search() {
  const here = searchField();
  if (here) { here.focus(); here.select(); return; }
  go('/movimenti');
  const until = Date.now() + 1500;
  const wait = () => {
    const field = searchField();
    if (field) field.focus();
    else if (Date.now() < until) requestAnimationFrame(wait);
  };
  requestAnimationFrame(wait);
}

/** N: spesa nuova. /: cerca. Le frecce e Esc li ascolta l'elenco dei Movimenti. */
export function useShortcuts(on: boolean) {
  useEffect(() => {
    if (!on) return;
    const key = (e: KeyboardEvent) => {
      if (busyKeys(e)) return;
      if (e.key === '/') search();
      else if (e.key === 'n' || e.key === 'N') go('/aggiungi');
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [on]);
}

/**
 * I movimenti da rivedere sull'icona dell'app installata. Su iPhone serve il permesso per le notifiche (iOS 16.4); dove non si
 * può non succede niente. Con l'app chiusa lo aggiorna ogni notifica (public/sw.js).
 */
export function showBadge(count: number, on: Navigator = navigator) {
  const nav = on as Navigator & { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
  try { (count > 0 ? nav.setAppBadge?.(count) : nav.clearAppBadge?.())?.catch(() => {}); } catch { /* non si può */ }
}
