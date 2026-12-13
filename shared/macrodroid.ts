// Corpo mandato da MacroDroid (Android): testo a righe, non JSON (il testo delle notifiche può contenere virgolette o
// "&" che romperebbero JSON e moduli).

import saveTemplate from './macrodroid-md2/salva-spese';
import sendTemplate from './macrodroid-md2/invia-coda';

/**
 * Formato delle due macro di buildMacros: pacchetto, titolo, codice unico della notifica (`ref`) e ora (`posted_at`),
 * presi una volta sola dalla macro e riusati a ogni nuovo tentativo, così un reinvio dopo una risposta persa non crea
 * una seconda spesa.
 *   riga 1: ledgy-md2   riga 2: pacchetto   riga 3: titolo   riga 4: codice   riga 5: ora   resto: testo
 */
export const MACRO_MARK_2 = 'ledgy-md2';

/** Un testo magico che MacroDroid non ha sostituito ({…} o […]) non è un valore: si ignora. */
const filled = (v: string | undefined) => {
  const t = (v ?? '').trim();
  return t && !/[{}[\]]/.test(t) ? t.slice(0, 80) : null;
};

/** Legge il corpo mandato dalla macro; null se non è nel formato a righe. */
export function parseMacroBody(raw: string): { app: string; title: string; text: string; source: string; ref?: string; posted_at?: string } | null {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  if (lines[0]?.trim() !== MACRO_MARK_2) return null;
  const ref = filled(lines[3]);
  const posted = filled(lines[4]);
  return {
    app: (lines[1] ?? '').trim(), title: (lines[2] ?? '').trim(), text: lines.slice(5).join('\n').trim(), source: 'macrodroid',
    ...(ref ? { ref } : {}), ...(posted ? { posted_at: posted } : {}),
  };
}

/**
 * Le due macro MacroDroid della cattura Android (formato 2), scritte e provate da Codex sull'emulatore Android 16 con
 * MacroDroid 6.2.9 (3 dic 2026, verbale in docs/verifica-308-351.md).
 *   «Ledgy • Salva spese MD2»: a ogni notifica delle app scelte un blocco «Codice Java» scrive nella memoria privata di
 *   MacroDroid (files/ledgy-md2-spool-v1) il corpo ledgy-md2 completo, con codice unico e ora di pubblicazione di
 *   Android ({not_timestamp}), poi avvia l'invio.
 *   «Ledgy • Invia coda MD2»: manda ogni file così com'è a /api/in/<token> (sempre gli stessi byte: il server scarta i
 *   reinvii per codice) e lo toglie solo con una risposta finale del server. Riparte al ritorno della rete e ogni 15 minuti.
 * Non si usa il file a /batch (ledgy-q1): non porta il pacchetto Android, e conto e segno della spesa dipendono da lui.
 * La 01 richiama blocco e 02 per nome: i nomi qui sotto non vanno cambiati.
 */
export const MD2_SEND_NAME = 'Ledgy • Invia coda MD2';
export const MD2_BLOCK_NAME = 'Ledgy · Conserva una notifica MD2';
const PLACEHOLDER = 'https://ledgy.example.invalid/api/in/INSERISCI_TOKEN';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
/**
 * I GUID delle macro sono interi a 64 bit più grandi di quelli che JavaScript tiene esatti: leggendoli come numeri i
 * dieci valori diversi diventavano tutti lo stesso (T2, audit del 12 dic di Codex). Si leggono e si riscrivono come
 * testo, così i file scaricati hanno le stesse cifre dell'export di MacroDroid.
 */
const BIG = /(:\s*)(-?\d{16,})(\s*[,}\]\n])/g;
const MARK = '@@guid:';
const copy = (o: unknown): Json => (typeof o === 'string' ? JSON.parse(o.replace(BIG, `$1"${MARK}$2"$3`)) : JSON.parse(JSON.stringify(o)));
const exported = (macro: Json) => JSON.stringify({ macro, macroExportVersion: 1 }, null, 1)
  .replace(new RegExp(`"${MARK}(-?\\d+)"`, 'g'), '$1');

/**
 * I file da importare in MacroDroid, nell'ordine: prima `send` (con l'indirizzo privato di questo telefono), poi `save`.
 * `block` e `saveSeparate` servono solo se MacroDroid non propone il blocco incluso nella `save`.
 */
export function buildMacros(url: string): { send: string; save: string; block: string; saveSeparate: string } {
  if (!/^https?:\/\/[^\s"]+\/api\/in\/[^\s/"]+$/.test(url)) throw new Error('Indirizzo della cattura non valido');
  const send = copy(sendTemplate).macro as Json;
  const address = (send.localVariables as Json[]).find((v) => v.m_name === 'indirizzo');
  if (!address || address.m_stringValue !== PLACEHOLDER) throw new Error('Modello della macro di invio cambiato');
  address.m_stringValue = url;
  const save = copy(saveTemplate).macro as Json;
  const block = (save.exportedActionBlocks as Json[])[0];
  const separate = copy(save);
  delete separate.exportedActionBlocks;
  return { send: exported(send), save: exported(save), block: exported(block), saveSeparate: exported(separate) };
}
