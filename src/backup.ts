// Backup locali: il file si compone e si legge qui nel browser, il server lavora a pagine.
import { RESTORE_ORDER, restorePlan, sameRow, backupProblem, chunksFor, missingRefs, rollbackTarget, runRestore, RestoreNotStarted, TABLE_LABEL, type Post } from '../shared/restore';
import { api, ApiError } from './api';
import { localDay } from './util';
import { outboxOwner, pending, pendingEdits } from './outbox';

export const TABLE_ORDER = RESTORE_ORDER;
type Row = Record<string, unknown>;

export interface Backup {
  format: 'ledgy-backup';
  version: number;
  exported_at: string;
  tables: Record<string, Row[]>;
}

export type Progress = (label: string) => void;

/** Tabelle che il registro della copia sul telefono non segue: il segno non le vede, si rileggono e si confrontano. */
const UNTRACKED = ['settings', 'rules', 'parsers', 'devices', 'captures', 'favorites', 'capture_sources'] as const;

export async function exportBackup(onProgress: Progress = () => {}): Promise<Backup> {
  // Se durante la lettura un altro dispositivo aggiunge un conto e una spesa, il file avrebbe la spesa senza il conto:
  // si rilegge, e se non torna ancora ci si ferma invece di consegnare un file incoerente (caso 88).
  for (let attempt = 0; ; attempt++) {
    // Segno prima, e alla fine «è cambiato qualcosa dopo il segno?» (caso 162; audit del 10 dic, D06). Le tabelle fuori dal
    // registro si rileggono: uguali vuol dire che non sono cambiate durante la lettura (una regola rinominata e un
    // preferito aggiunto davano un file con il nome vecchio e il preferito nuovo, mai esistiti insieme).
    const s0 = (await api<{ stamp: number }>('/backup/stamp', { fresh: true })).stamp;
    const b = await readAll(onProgress);
    let moved = !!(await api<{ moved?: boolean }>(`/backup/stamp?since=${s0}`, { fresh: true })).moved;
    if (!moved) {
      const again = await readAll(onProgress, UNTRACKED);
      moved = UNTRACKED.some((t) => JSON.stringify(again.tables[t]) !== JSON.stringify(b.tables[t]));
    }
    const gaps = missingRefs(b.tables);
    if (!gaps.length && !moved) return b;
    if (attempt >= 2 && moved && !gaps.length) throw new Error('Backup interrotto: i dati cambiano mentre li leggo (un altro telefono sta scrivendo). Riprova tra poco.');
    if (attempt >= 2) throw new Error(`Backup interrotto: i dati sono cambiati durante la copia (${gaps.slice(0, 3).join(', ')}). Riprova tra poco.`);
    onProgress('I dati sono cambiati durante la copia: rileggo…');
  }
}

async function readAll(onProgress: Progress, only: readonly string[] = TABLE_ORDER): Promise<Backup> {
  const tables: Record<string, Row[]> = {};
  for (const t of only) {
    const rows: Row[] = [];
    // Il segno di pagina dei movimenti non è un numero ma «<rowid>.<data>» (il server li scorre lungo l'indice per
    // utente e data): si rimanda com'è, come fa la copia sul telefono con `/api/sync/full`.
    let after: number | string = 0;
    for (;;) {
      const r: { rows: Row[]; next: number | string | null } | null = await api<{ rows: Row[]; next: number | string | null }>(`/backup/export?table=${t}&after=${after}&limit=1000`, { fresh: true });
      if (!r || !Array.isArray(r.rows)) throw new Error(`Backup interrotto: lettura di ${TABLE_LABEL[t]} non valida. Nessun file scaricato.`);
      rows.push(...r.rows);
      onProgress(`Lettura ${TABLE_LABEL[t]}: ${rows.length}`);
      if (r.next == null) break;
      after = r.next;
    }
    tables[t] = rows;
  }
  return { format: 'ledgy-backup', version: 1, exported_at: new Date().toISOString(), tables };
}

export function downloadFile(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** CSV con separatore ";" come quello di Wallet, importi in unità (non millesimi). */
export function backupToCsv(b: Backup): string {
  const cats = new Map(b.tables.categories.map((c) => [c.id as string, c]));
  const accs = new Map(b.tables.accounts.map((a) => [a.id as string, a.name as string]));
  const labelName = new Map(b.tables.labels.map((l) => [l.id as string, l.name as string]));
  const labelsOf = new Map<string, string[]>();
  for (const tl of b.tables.transaction_labels) {
    const k = tl.transaction_id as string;
    labelsOf.set(k, [...(labelsOf.get(k) ?? []), labelName.get(tl.label_id as string) ?? '']);
  }
  const cols = ['data', 'tipo', 'conto', 'importo', 'valuta', 'importo_eur', 'tasso', 'merchant', 'testo_originale', 'categoria', 'categoria_madre', 'natura', 'nota', 'carta', 'fonte', 'stato', 'etichette', 'id', 'doppione_di', 'nei_totali'];
  const esc = (v: unknown) => {
    if (v == null) return '';
    const s = String(v);
    return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [cols.join(';')];
  const txs = b.tables.transactions.filter((t) => !t.deleted_at).sort((x, y) => String(x.occurred_utc).localeCompare(String(y.occurred_utc)));
  for (const t of txs) {
    const cat = cats.get(t.category_id as string);
    const parent = cat?.parent_id ? cats.get(cat.parent_id as string) : null;
    lines.push([
      t.occurred_at, t.type, accs.get(t.account_id as string) ?? '', (Number(t.amount) / 1000).toString(), t.currency,
      // Senza cambio il controvalore è sconosciuto, non zero: cella vuota (caso 18). Uno zero vero resta 0.00.
      t.currency !== 'EUR' && t.fx_rate == null && Number(t.amount) !== 0 && !Number(t.amount_eur) ? '' : (Number(t.amount_eur) / 1000).toFixed(2), t.fx_rate ?? '', t.merchant, t.merchant_raw, cat?.name ?? '', parent?.name ?? '',
      t.nature, t.note, t.card, t.source, t.status, (labelsOf.get(t.id as string) ?? []).join('|'),
      // Un possibile doppione non conta nei totali di Ledgy: lo si dice e si indica di quale movimento (caso 109).
      t.id, t.duplicate_of ?? '', t.duplicate_of || t.type === 'transfer' ? 'no' : 'sì',
    ].map(esc).join(';'));
  }
  return lines.join('\n');
}

export function parseBackup(text: string): Backup {
  let data: Backup;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('Il file non è un JSON valido');
  }
  if (data?.format !== 'ledgy-backup' || typeof data.tables !== 'object' || !data.tables) throw new Error('Questo file non è un backup di Ledgy');
  const problem = backupProblem(data.tables);
  if (problem) throw new Error(problem);
  // Solo le tabelle arrivate con versioni successive possono mancare: valgono come vuote.
  for (const t of TABLE_ORDER) if (!Array.isArray(data.tables[t])) data.tables[t] = [];
  // File fatto da un'app vecchia mentre un altro dispositivo scriveva: una spesa punta a un conto (o categoria) che nel
  // file non c'è. Ripristinarlo toglierebbe quel conto e lascerebbe la spesa senza conto (caso 163): si rifiuta prima di
  // scrivere qualunque cosa.
  // Solo i movimenti vivi e le loro etichette: l'etichetta di una spesa eliminata non rende il file incompleto (caso 196).
  const live = data.tables.transactions.filter((t) => !t.deleted_at);
  const liveIds = new Set(live.map((t) => String(t.id)));
  const gaps = missingRefs({ ...data.tables, transactions: live, transaction_labels: (data.tables.transaction_labels ?? []).filter((l) => liveIds.has(String(l.transaction_id))) });
  if (gaps.length) {
    throw new Error(`Backup incompleto: ${gaps.length === 1 ? 'un movimento punta' : 'alcuni movimenti puntano'} a ${gaps.slice(0, 3).join(', ')}, che nel file non c'è (copia fatta mentre un altro dispositivo scriveva). Non lo uso per non perdere dati: fai un backup nuovo.`);
  }
  return data;
}

export function summarize(b: Backup): string {
  const t = b.tables;
  return `${t.transactions.length} movimenti, ${t.accounts.length} conti, ${t.categories.length} categorie, ${t.rules.length} regole`;
}

/** Usiamo lo stesso confronto del ripristino, incluse le chiavi tradotte. Nessuna scrittura in anteprima. */
export function previewRestore(file: Backup, current: Backup) {
  // Stesso id non significa che la spesa resterà nel saldo. Un backup può già
  // contenerla eliminata o contrassegnata come doppione.
  const hidden: Row[] = [];
  const p = restorePlan(file, current, (before, after) => {
    if (!before.deleted_at && !before.duplicate_of && (after.deleted_at || after.duplicate_of)) hidden.push(before);
  });
  const txs = current.tables.transactions ?? [];
  const lost = new Set(p.remove.transactions);
  const removed = txs.filter(t => lost.has(String(t.id)));
  const unchanged = p.kept.transactions.length;
  const modified = txs.length - unchanged - removed.length;
  return { current, unchanged, modified, removed, hidden, added: p.writes.transactions - modified,
    other: RESTORE_ORDER.filter(k => k !== 'transactions' && p.deletes[k]).map(k => [TABLE_LABEL[k], p.deletes[k]] as const) };
}

export class PreviewChanged extends Error {
  constructor(readonly current: Backup) {
    super('Il bilancio è cambiato. Nessun dato sostituito. Controlla il confronto aggiornato prima di confermare di nuovo.');
  }
}

export interface ImportResult { inserted: number; skipped: number; updated?: number; removed?: number; unchanged?: number;
  /** «Sostituisci»: movimenti cambiati da un altro dispositivo durante il ripristino, lasciati com'erano. */
  changed?: number }

/** "Aggiungi": manda tutto il backup, il server inserisce solo ciò che manca. */
async function sendAll(b: Backup, onProgress: Progress): Promise<ImportResult> {
  await api('/backup/import/begin', { method: 'POST', json: { mode: 'merge', format: b.format, version: b.version } });
  const maps: Record<string, Record<string, string>> = {};
  const total: ImportResult = { inserted: 0, skipped: 0 };
  for (const table of TABLE_ORDER) {
    let rows = b.tables[table] ?? [];
    if (table === 'categories') rows = [...rows].sort((x, y) => (x.parent_id ? 1 : 0) - (y.parent_id ? 1 : 0));
    let done = 0;
    for (const part of chunksFor(table, rows)) {
      const r = await api<ImportResult & { map?: Record<string, string> }>('/backup/import/chunk', {
        method: 'POST', json: { mode: 'merge', table, rows: part, maps },
      });
      if (r.map) maps[table] = { ...(maps[table] ?? {}), ...r.map };
      total.inserted += r.inserted;
      total.skipped += r.skipped;
      done += part.length;
      onProgress(`Scrittura ${TABLE_LABEL[table]}: ${done} di ${rows.length}`);
    }
  }
  return total;
}


const post: Post = (path, json) => api(path, { method: 'POST', json });

/**
 * Importa un backup. "merge" aggiunge ai dati attuali senza toccare ciò che esiste già; "replace" rende l'account
 * uguale al backup riscrivendo solo le differenze (shared/restore.ts). In "replace", se qualcosa va storto a metà,
 * rimette i dati di prima (copiati all'inizio); se finisce il limite di scritture di oggi, si riprende domani.
 */
export async function importBackup(b: Backup, mode: 'merge' | 'replace', onProgress: Progress = () => {}, reviewed?: Backup): Promise<ImportResult> {
  if (mode === 'merge') return sendAll(b, onProgress);
  // Modifiche o spese ancora sul telefono partirebbero dopo e riscriverebbero quello che il backup ha appena rimesso
  // (caso 245): prima devono arrivare al server.
  // Solo quelle di questo profilo: le modifiche di un altro account restano sue e non riscrivono questo (caso 303).
  const me = outboxOwner();
  const mine = (o?: string) => !o || o === me;
  const waiting = pending().filter((p) => mine(p.owner)).length + pendingEdits().filter((e) => mine(e.owner)).length;
  if (waiting) throw new Error(`Import non iniziato, i tuoi dati non sono stati toccati. Ci ${waiting === 1 ? 'è una modifica' : `sono ${waiting} modifiche`} fatte senza rete ancora da inviare: aspetta che il server le riceva, poi riprova.`);
  onProgress('Copia di sicurezza dei dati attuali…');
  const before = await exportBackup(onProgress);
  if (reviewed && TABLE_ORDER.some(k => {
    const a = reviewed.tables[k] ?? [], b = before.tables[k] ?? [];
    return a.length !== b.length || a.some((row, i) => !sameRow(row, b[i]));
  })) throw new PreviewChanged(before);
  const safety = () => downloadFile(`ledgy-copia-di-sicurezza-${localDay()}.json`, JSON.stringify(before), 'application/json');
  try {
    const r = await runRestore(b, before, post, onProgress, () => exportBackup(() => {}));
    return { inserted: r.inserted, skipped: 0, updated: r.updated, removed: r.removed, unchanged: r.unchanged, changed: r.changed };
  } catch (err) {
    // Rifiutato all'inizio: non è stato toccato niente, non c'è niente da rimettere.
    if (err instanceof RestoreNotStarted) throw new Error(`Import non iniziato, i tuoi dati non sono stati toccati. ${err.message}`);
    if (err instanceof ApiError && err.status === 429 && (err.data as { quota?: boolean } | undefined)?.quota) {
      safety();
      throw new Error('Ripristino a metà: per oggi è finito il limite gratuito di scritture di Cloudflare. Domani dopo le 8 di mattina (ora di Bali) '
        + 'riapri lo stesso file e scegli di nuovo «Sostituisci»: riparte da dove si era fermato, senza doppioni. Per sicurezza ho scaricato la copia dei dati di prima.');
    }
    onProgress('Errore: rimetto i dati di prima…');
    try {
      const now = await exportBackup(onProgress);
      // Si rimette lo stato di prima, ma senza togliere quello che un altro telefono ha scritto nel frattempo (caso 161).
      await runRestore(rollbackTarget(before, b, now), now, post, onProgress);
    } catch {
      safety();
      throw new Error(`Import non riuscito e ripristino non riuscito: ho scaricato la copia di sicurezza dei dati di prima. Dettaglio: ${(err as Error).message}`);
    }
    throw new Error(`Import non riuscito, i dati di prima sono stati rimessi. Dettaglio: ${(err as Error).message}`);
  }
}
