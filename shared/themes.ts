/** Identificatori salvati nelle preferenze e nei backup. Anche i vecchi file con Scuro o Auto sono validi. */
export const THEME_NAMES = {
  light: 'Salvia', blue: 'Acqua 2', navy: 'Navy', minimal: 'Minimal',
  sakura: 'Sakura Pop', aqua1: 'Acqua 1', ossidiana: 'Ossidiana', yuhi: 'Yūhi',
} as const;

export type Theme = keyof typeof THEME_NAMES | 'dark' | 'system';

export function isTheme(value: unknown): value is Theme {
  return typeof value === 'string' && (Object.hasOwn(THEME_NAMES, value) || value === 'dark' || value === 'system');
}
