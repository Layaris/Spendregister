/** Identificatori salvati nelle preferenze e nei backup. Anche i vecchi file con Scuro o Auto sono validi. */
export const THEME_NAMES = {
  light: 'Salvia', blue: 'Acqua 2', navy: 'Navy', minimal: 'Minimal',
  sakura: 'Sakura Pop', aqua1: 'Acqua 1', ossidiana: 'Ossidiana', yuhi: 'Yūhi',
} as const;

/** L'icona dell'app nel colore del tema del giorno: file in `public/brand/` e `public/manifest-<nome>.webmanifest`. `public/theme.js` ha lo stesso elenco. */
export const THEME_ICON: Record<keyof typeof THEME_NAMES, string> = {
  light: 'salvia', blue: 'acqua', navy: 'navy', minimal: 'minimal', sakura: 'sakura', aqua1: 'acqua', ossidiana: 'ossidiana', yuhi: 'yuhi',
};

export type Theme = keyof typeof THEME_NAMES | 'dark' | 'system';

export function isTheme(value: unknown): value is Theme {
  return typeof value === 'string' && (Object.hasOwn(THEME_NAMES, value) || value === 'dark' || value === 'system');
}
