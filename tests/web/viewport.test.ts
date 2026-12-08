// 8 dic 2026: app installata su iPhone, la barra in basso resta a metà schermo perché iOS lascia la finestra corta.
import { describe, expect, it } from 'vitest';
import { staleViewportGap, type ViewportSample } from '../../src/viewport';

// iPhone 15 Pro Max: schermo 430 × 932.
const ok: ViewportSample = { iosStandalone: true, editing: false, innerWidth: 430, innerHeight: 932, screenWidth: 430, screenHeight: 932 };

describe('finestra rimasta corta (src/viewport.ts)', () => {
  it.each([
    ['finestra giusta', {}, 0],
    ['finestra corta dopo la tastiera (screenshot: barra 273 px più in alto)', { innerHeight: 659 }, 273],
    ['scarto piccolo (arrotondamenti, barre di sistema)', { innerHeight: 900 }, 0],
    ['tastiera aperta: la finestra corta è giusta', { innerHeight: 600, editing: true }, 0],
    ['in Safari o su Android non si tocca nulla', { innerHeight: 600, iosStandalone: false }, 0],
    ['orizzontale giusto', { innerWidth: 932, innerHeight: 430 }, 0],
    ['orizzontale corto', { innerWidth: 932, innerHeight: 250 }, 180],
    ['iPad con app affiancate: larghezza che non è un lato dello schermo', { innerWidth: 320, innerHeight: 600, screenWidth: 820, screenHeight: 1180 }, 0],
  ] as [string, Partial<ViewportSample>, number][])('%s', (_name, change, gap) => {
    expect(staleViewportGap({ ...ok, ...change })).toBe(gap);
  });
});
