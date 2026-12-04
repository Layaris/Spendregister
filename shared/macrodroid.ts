// Corpo mandato da MacroDroid (Android): testo a righe, non JSON (il testo delle notifiche può contenere virgolette o
// "&" che romperebbero JSON e moduli). Formato 1 (macro unica distribuita fino al 4 dic 2026, telefoni già configurati):
//   riga 1: ledgy-md1   riga 2: pacchetto dell'app   riga 3: titolo   resto: testo della notifica

import saveTemplate from './macrodroid-md2/salva-spese.json';
import sendTemplate from './macrodroid-md2/invia-coda.json';

export const MACRO_MARK = 'ledgy-md1';

/**
 * Formato 2 (le due macro di buildMacros): come il primo con due righe in più dopo il titolo, codice unico della
 * notifica (`ref`) e ora (`posted_at`), presi una volta sola dalla macro e riusati a ogni nuovo tentativo, così un
 * reinvio dopo una risposta persa non crea una seconda spesa (come il comando iPhone v8).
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
  const mark = lines[0]?.trim();
  if (mark === MACRO_MARK_2) {
    const ref = filled(lines[3]);
    const posted = filled(lines[4]);
    return {
      app: (lines[1] ?? '').trim(), title: (lines[2] ?? '').trim(), text: lines.slice(5).join('\n').trim(), source: 'macrodroid',
      ...(ref ? { ref } : {}), ...(posted ? { posted_at: posted } : {}),
    };
  }
  if (mark !== MACRO_MARK) return null;
  return { app: (lines[1] ?? '').trim(), title: (lines[2] ?? '').trim(), text: lines.slice(3).join('\n').trim(), source: 'macrodroid' };
}

/**
 * Le due macro MacroDroid della cattura Android (formato 2), scritte e provate da Codex sull'emulatore Android 16 con
 * MacroDroid 6.2.9 (3 dic 2026, verbale in docs/verifica-308-351.md). Sostituiscono la macro unica del formato 1.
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
const copy = (o: unknown): Json => JSON.parse(JSON.stringify(o));
const exported = (macro: Json) => JSON.stringify({ macro, macroExportVersion: 1 }, null, 1);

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
