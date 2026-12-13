// Ricerca senza maiuscole uguale sul server (SQLite) e sulla copia del telefono.
// lower() di SQLite cambia solo le lettere ASCII: «CAFFÈ» non trovava «Caffè» (caso 37). Qui si aggiungono le lettere
// accentate delle lingue latine, con la stessa regola nei due posti.
const UPPER = 'ÀÁÂÃÄÅÈÉÊËÌÍÎÏÒÓÔÕÖÙÚÛÜÇÑÝ';
const LOWER = 'àáâãäåèéêëìíîïòóôõöùúûüçñý';
// La ricerca sulla copia del telefono legge fino a cinque campi per movimento a ogni lettera scritta.
const OUTSIDE_SQL = new RegExp(`[^\\x00-\\x7f${UPPER}${LOWER}]`);
const SQL_UPPER = new RegExp(`[A-Z${UPPER}]+`, 'g');

/** Minuscole per la ricerca: ASCII e lettere accentate maiuscole. */
export function foldSearch(s: string): string {
  // Nei nomi misti (es. «PHỞ CAFFÈ») converti solo le sequenze che SQLite riconosce.
  return foldsLikeSql(s) ? s.toLowerCase() : s.replace(SQL_UPPER, (letters) => letters.toLowerCase());
}

/**
 * Vero se `foldSearch` e `foldSql` piegano questo testo come `toLowerCase` (motore delle regole): solo ASCII e lettere
 * dell'elenco. «PHỞ» no: in SQL resta «phỞ» e un confronto nel database lo perderebbe (U08).
 */
export function foldsLikeSql(s: string): boolean {
  return !OUTSIDE_SQL.test(s);
}

/** La stessa trasformazione in SQL per una colonna. */
export function foldSql(column: string): string {
  let e = column;
  for (let i = 0; i < UPPER.length; i++) e = `replace(${e}, '${UPPER[i]}', '${LOWER[i]}')`;
  return `lower(${e})`;
}

/** Elenco di testi salvato come JSON in una colonna (id, chiavi): vuoto, illeggibile o non un elenco = nessuno. */
export function stringList(s: string | null | undefined): string[] {
  if (!s) return [];
  try { const v = JSON.parse(s); return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []; } catch { return []; }
}

/** Senza accenti e altri segni sopra o sotto le lettere («Caffè» → «Caffe»), per confrontare nomi scritti in modi diversi. */
export const stripMarks = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '');
