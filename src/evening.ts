// Tema della sera (F9): un secondo tema che prende il posto di quello scelto dalle 18:30 alle 6:30, oppure quando il
// telefono passa allo scuro. Spento di base, si accende dove si sceglie il tema. La scelta resta su questo dispositivo:
// il telefono la vuole di sera, il computer dell'ufficio no.
import type { Theme } from './api';
import { isTheme } from '../shared/themes';

export interface Evening { on: boolean; theme: Theme }
const KEY = 'ledgy-evening';
export const EVENING_START = 18 * 60 + 30;
export const EVENING_END = 6 * 60 + 30;

export function readEvening(): Evening {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Evening>;
    return { on: v.on === true, theme: isTheme(v.theme) && v.theme !== 'dark' && v.theme !== 'system' ? v.theme : 'ossidiana' };
  } catch { return { on: false, theme: 'ossidiana' }; }
}

export function saveEvening(v: Evening) {
  try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* senza memoria vale finché l'app è aperta */ }
}

/** Le stesse regole sono in public/theme.js, che sceglie il tema prima del primo disegno (prova in tests/web). */
export function isEvening(now: Date, phoneDark: boolean): boolean {
  const minutes = now.getHours() * 60 + now.getMinutes();
  return phoneDark || minutes >= EVENING_START || minutes < EVENING_END;
}

export const phoneDark = () => typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;

/** Il tema da mostrare adesso, dato quello scelto per il giorno. */
export function themeNow(day: Theme, now = new Date()): Theme {
  const e = readEvening();
  return e.on && isEvening(now, phoneDark()) ? e.theme : day;
}

/** Rilegge l'ora ogni minuto, quando si torna all'app e quando il telefono cambia fra chiaro e scuro. */
export function watchEvening(apply: () => void) {
  const check = () => { if (document.visibilityState === 'visible') apply(); };
  setInterval(check, 60_000);
  document.addEventListener('visibilitychange', check);
  matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', apply);
}
