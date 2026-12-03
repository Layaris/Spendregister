// Coda del comando iPhone (v4): ogni spesa si salva prima in un file sul telefono (Ledgy-coda.txt), poi si manda
// tutto il file. Senza rete l'invio fallisce ma la spesa resta nel file e parte con la prossima notifica, con il
// segnale del mattino o quando torna il Wi-Fi. Formato di ogni spesa (testo, una riga per campo):
//   =====LEDGY=====
//   ledgy-q1
//   <codice unico>
//   <ora della notifica, ISO 8601>
//   <titolo della notifica>
//   <testo completo della notifica, anche su più righe>
export const QUEUE_SEPARATOR = '=====LEDGY=====';
export const QUEUE_MARK = 'ledgy-q1';

export interface QueuedCapture { ref: string; posted_at: string | null; title: string | null; text: string }

/** Impronta stabile di un testo (FNV-1a a 32 bit): lo stesso pezzo di file dà sempre lo stesso codice. */
function stableCode(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36);
}

/**
 * Come parseShortcutQueue, con il testo originale di ogni spesa (`raw`, per restituire al comando v8 quelle da tenere) e
 * i pezzi illeggibili (`broken`: segno giusto ma senza testo). Una spesa senza codice prende un codice stabile dal suo
 * testo, così i reinvii non la duplicano e il file non resta bloccato su di lei.
 */
export function splitShortcutQueue(raw: string): { items: Array<QueuedCapture & { raw: string }>; broken: string[] } {
  const items: Array<QueuedCapture & { raw: string }> = [];
  const broken: string[] = [];
  for (const chunk of raw.replace(/\r\n?/g, '\n').split(QUEUE_SEPARATOR)) {
    const lines = chunk.replace(/^\n+/, '').split('\n');
    if (lines[0]?.trim() !== QUEUE_MARK) { if (chunk.trim()) broken.push(chunk); continue; }
    const text = lines.slice(4).join('\n').trim();
    if (!text) { broken.push(chunk); continue; }
    const ref = (lines[1] ?? '').trim() || `auto-${stableCode(chunk.trim())}`;
    items.push({ ref: ref.slice(0, 80), posted_at: (lines[2] ?? '').trim() || null, title: (lines[3] ?? '').trim() || null, text, raw: chunk });
  }
  return { items, broken };
}

export function parseShortcutQueue(raw: string): QueuedCapture[] {
  const out: QueuedCapture[] = [];
  for (const chunk of raw.replace(/\r\n?/g, '\n').split(QUEUE_SEPARATOR)) {
    const lines = chunk.replace(/^\n+/, '').split('\n');
    if (lines[0]?.trim() !== QUEUE_MARK) continue;
    const ref = (lines[1] ?? '').trim();
    const text = lines.slice(4).join('\n').trim();
    if (!ref || !text) continue;
    out.push({ ref: ref.slice(0, 80), posted_at: (lines[2] ?? '').trim() || null, title: (lines[3] ?? '').trim() || null, text });
  }
  return out;
}
