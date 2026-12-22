// Ripristino di un backup ("Sostituisci") che riscrive solo le differenze. Il piano gratuito di D1 concede 100.000
// righe scritte al giorno per tutto l'account Cloudflare: cancellare tutto e riscrivere un archivio di 4.800 movimenti
// ne chiedeva circa 85.000. Qui il browser confronta il backup con i dati attuali (che scarica comunque come copia di
// sicurezza) e manda solo ciò che manca o è diverso; il server riconfronta ogni riga e aggiorna solo le colonne
// cambiate. Rimettere un backup di ieri costa poche righe; un account svuotato del tutto solo gli inserimenti.
// Se il limite di oggi finisce a metà, il giorno dopo si riapre lo stesso file: quello già rimesso risulta uguale e
// non si riscrive, quindi riparte da dove si era fermato, senza doppioni.
// Stesso codice nel browser (src/backup.ts) e nella prova del server (tests/integration).

export type Row = Record<string, unknown>;
export interface BackupLike { format: string; version: number; tables: Record<string, Row[]> }

/** Ordine di scrittura: prima le righe a cui le altre fanno riferimento. */
export const RESTORE_ORDER = ['settings', 'accounts', 'categories', 'labels', 'rules', 'parsers', 'devices', 'transactions', 'transaction_labels', 'captures', 'favorites', 'capture_sources', 'budgets', 'trips', 'trip_items', 'recurring', 'card_settings', 'merchant_aliases'] as const;
/** Si tolgono prima di scrivere (liberano codici e nomi unici, es. il codice di Wallet di un movimento): figli prima. */
export const REMOVE_EARLY = ['card_settings', 'merchant_aliases', 'trip_items', 'trips', 'recurring', 'budgets', 'capture_sources', 'favorites', 'captures', 'transaction_labels', 'transactions', 'rules', 'parsers', 'labels'] as const;
/** Si tolgono dopo aver scritto: movimenti e notifiche tenuti puntano già a conti, categorie e telefoni del backup. */
export const REMOVE_LATE = ['devices', 'categories', 'accounts'] as const;

export const TABLE_LABEL: Record<string, string> = {
  settings: 'impostazioni', accounts: 'conti', categories: 'categorie', labels: 'etichette', rules: 'regole', parsers: 'lettori',
  devices: 'telefoni', transactions: 'movimenti', transaction_labels: 'etichette dei movimenti', captures: 'notifiche ricevute', favorites: 'preferiti',
  capture_sources: 'carte riconosciute', budgets: 'budget', trips: 'viaggi', trip_items: 'movimenti dei viaggi', recurring: 'spese ricorrenti',
  card_settings: 'ricarichi delle carte', merchant_aliases: 'nomi dei negozi uniti',
};

/**
 * Tabelle che ogni backup di Ledgy ha sempre avuto. Se una manca il file è incompleto (tagliato, modificato a mano):
 * non va letto come «tabella vuota», o «Sostituisci» toglierebbe tutti i movimenti (caso 08). Le altre tabelle sono
 * arrivate con le versioni successive: in un file vecchio possono mancare e valgono come vuote.
 */
export const REQUIRED_TABLES = ['accounts', 'categories', 'transactions'] as const;

/** Controlla le tabelle di un backup prima di proporre qualsiasi cosa; restituisce l'errore da mostrare o null. */
export function backupProblem(tables: unknown): string | null {
  if (!tables || typeof tables !== 'object') return 'Questo file non è un backup di Ledgy';
  const t = tables as Record<string, unknown>;
  const missing = REQUIRED_TABLES.filter((k) => !Array.isArray(t[k]));
  if (missing.length) return `Backup incompleto: manca ${missing.map((k) => TABLE_LABEL[k]).join(', ')}. Non lo uso per non cancellare dati; prova con un altro file.`;
  for (const [k, v] of Object.entries(t)) if (v != null && !Array.isArray(v)) return `Backup danneggiato: ${TABLE_LABEL[k] ?? k} non è un elenco`;
  return null;
}

// `missingRefs` sta in shared/refs.ts: la usa anche la copia sul telefono a ogni primo scaricamento, che non deve
// portarsi dietro il ripristino del backup nel JavaScript dell'avvio (19 dic 2026).
export { missingRefs } from './refs';

/**
 * Dopo un ripristino completo: i movimenti attivi devono essere esattamente quelli del file (caso 07). Restituisce le
 * chiavi in più e quelle mancanti (vuote se tutto torna).
 */
export function restoreGaps(backup: BackupLike, after: BackupLike, current?: BackupLike): { missing: string[]; extra: string[]; concurrent: string[] } {
  const tr = translatorFor(after);
  const live = (rows: Row[] | undefined) => (rows ?? []).filter((r) => !r.deleted_at);
  const want = new Set(live(backup.tables.transactions).map((r) => tr(String(r.id))));
  const have = new Set(live(after.tables.transactions).map((r) => String(r.id)));
  // Movimenti nuovi, assenti sia dal file sia dai dati letti all'inizio: li ha scritti un altro telefono durante il
  // ripristino. Non sono un errore e non si tolgono (caso 161: l'annullamento cancellava un acquisto già confermato).
  const before = current ? new Set((current.tables.transactions ?? []).map((r) => String(r.id))) : null;
  const extra = [...have].filter((k) => !want.has(k));
  return {
    missing: [...want].filter((k) => !have.has(k)),
    extra: before ? extra.filter((k) => before.has(k)) : extra,
    concurrent: before ? extra.filter((k) => !before.has(k)) : [],
  };
}

/**
 * Dati da rimettere annullando un ripristino: quelli di prima più le righe scritte nel frattempo da un altro
 * dispositivo (assenti sia dai dati di prima sia dal file). Così l'annullamento non cancella un acquisto confermato
 * altrove durante l'operazione (caso 161).
 */
export function rollbackTarget(before: BackupLike, backup: BackupLike, now: BackupLike): BackupLike {
  const tr = translatorFor(now);
  const keyText2 = (table: string, r: Row) => { const k = rowKey(table, r); return Array.isArray(k) ? `${k[0]}\u0000${k[1]}` : k; };
  const keyTr = (table: string, r: Row) => { const k = rowKey(table, r); return Array.isArray(k) ? `${tr(k[0])}\u0000${tr(k[1])}` : tr(k); };
  const tables: Record<string, Row[]> = {};
  for (const [table, rows] of Object.entries(before.tables)) {
    if (table === 'settings') { tables[table] = rows; continue; }
    const known = new Set([...(rows ?? []).map((r) => keyText2(table, r)), ...(backup.tables[table] ?? []).map((r) => keyTr(table, r))]);
    const fresh = (now.tables[table] ?? []).filter((r) => !known.has(keyText2(table, r)));
    // Righe che c'erano prima: torna la versione di prima, salvo quelle che un altro dispositivo ha cambiato o tolto durante
    // il ripristino (caso 197: la spesa portata da 7 a 19 € tornava a 7, e una tolta ricompariva). Cambiata da altri =
    // diversa sia da prima sia dal backup; tolta da altri = il backup la conteneva, quindi il ripristino non l'ha tolta.
    const nowBy = new Map((now.tables[table] ?? []).map((r) => [keyText2(table, r), r]));
    const backupBy = new Map((backup.tables[table] ?? []).map((r) => [keyTr(table, r), r]));
    const same = (a: Row, b: Row) => Object.keys(b).every((k) => k === 'updated_at' || k === 'user_id' || !(k in a) || sameValue(a[k], b[k])
      || (typeof b[k] === 'string' && sameValue(a[k], tr(b[k] as string))));
    const kept: Row[] = [];
    for (const r of rows ?? []) {
      const k = keyText2(table, r);
      const n = nowBy.get(k);
      const bk = backupBy.get(k);
      if (!n) { if (!bk) kept.push(r); continue; }
      kept.push(!same(n, r) && !(bk && same(n, bk)) ? n : r);
    }
    tables[table] = [...kept, ...fresh];
  }
  return { ...before, tables };
}

/**
 * Tabelle le cui righe hanno una versione (`updated_at`) e si cambiano a mano: «Sostituisci» tocca solo le righe rimaste
 * alla versione che il browser ha confrontato. Prima solo i movimenti; dal 20 dic 2026 anche regole, abbonamenti e budget.
 */
export const VERSIONED = new Set(['transactions', 'rules', 'recurring', 'budgets']);
/** Colonna che identifica una riga dentro l'account (di base `id`). */
export const KEY_COLUMN: Record<string, string> = { budgets: 'category_id', capture_sources: 'key', card_settings: 'card', merchant_aliases: 'alias' };
/** Tabelle con chiave doppia: si mandano come coppie. */
export const PAIR_KEY: Record<string, [string, string]> = { transaction_labels: ['transaction_id', 'label_id'], trip_items: ['trip_id', 'transaction_id'] };

export type Key = string | [string, string];

export function rowKey(table: string, r: Row): Key {
  const pair = PAIR_KEY[table];
  if (pair) return [String(r[pair[0]] ?? ''), String(r[pair[1]] ?? '')];
  return String(r[KEY_COLUMN[table] ?? 'id'] ?? '');
}
const keyText = (k: Key) => (Array.isArray(k) ? `${k[0]}\u0000${k[1]}` : k);

const norm = (v: unknown): unknown => {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v !== null && typeof v === 'object') return JSON.stringify(v);
  return v;
};

/** Stesso valore per il database: 1 e "1" sono uguali (affinità delle colonne), null e assente pure. */
export function sameValue(a: unknown, b: unknown): boolean {
  const x = norm(a);
  const y = norm(b);
  if (x === y) return true;
  if (x === null || y === null) return false;
  return String(x) === String(y);
}

export function sameRow(a: Row, b: Row): boolean {
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (!sameValue(a[k], b[k])) return false;
  return true;
}

export interface RestorePlan {
  /** Righe del backup da mandare: nuove o diverse da quelle attuali. */
  send: Record<string, Row[]>;
  /** Chiavi delle righe attuali che nel backup non ci sono. */
  remove: Record<string, Key[]>;
  /** Quante righe si scriveranno e toglieranno, per tabella (il server stima le righe del limite di oggi). */
  writes: Record<string, number>;
  deletes: Record<string, number>;
  /** Righe del backup già uguali ai dati attuali (non si mandano). */
  same: number;
  /** Chiavi di quelle righe uguali, per tabella. */
  kept: Record<string, string[]>;
  /**
   * Righe attuali che il piano cambia o toglie, per tabella (`VERSIONED`), con la versione (`updated_at`) letta per il
   * confronto: il server tocca solo quelle rimaste a quella versione (audit del 19 dic 2026, S02/S03: la correzione
   * fatta da un altro dispositivo durante il ripristino veniva sovrascritta o cancellata senza dirlo).
   */
  seen: Record<string, Record<string, string>>;
}

/**
 * Il backup di un altro account ha id che qui il server ha già cambiato in "id~account": se l'account ha già quella
 * riga, la chiave è quella (caso 93: una seconda sostituzione non toglie e rimette tutto).
 */
function translatorFor(current: BackupLike): (k: string) => string {
  const ids = new Set<string>();
  const suffixes = new Map<string, number>();
  for (const [table, rows] of Object.entries(current.tables)) {
    for (const r of rows ?? []) {
      const k = rowKey(table, r);
      if (Array.isArray(k)) k.forEach((x) => ids.add(x));
      else ids.add(k);
      const m = typeof r.id === 'string' ? r.id.match(/~(usr_[A-Za-z0-9]+)$/) : null;
      if (m) suffixes.set(m[1], (suffixes.get(m[1]) ?? 0) + 1);
    }
  }
  // Ogni chiave col suffisso che ha davvero: in un file della versione precedente categorie e regole possono avere il
  // suffisso di un altro account e i movimenti quello di questo (caso 332: il controllo cercava i cinque movimenti col
  // suffisso più frequente, li dava per mancanti e l'annullamento li lasciava). A parità, il suffisso più frequente.
  const order = [...suffixes].sort((a, b) => b[1] - a[1]).map(([s]) => s);
  return (k: string) => {
    if (ids.has(k)) return k;
    for (const s of order) if (ids.has(`${k}~${s}`)) return `${k}~${s}`;
    return k;
  };
}

/** Confronta il backup con i dati attuali dell'account (esportati nello stesso formato). */
export function restorePlan(backup: BackupLike, current: BackupLike, onTxChange?: (before: Row, after: Row) => void): RestorePlan {
  const plan: RestorePlan = { send: {}, remove: {}, writes: {}, deletes: {}, same: 0, kept: {}, seen: {} };
  const see = (table: string, k: string, r: Row | undefined) => { if (VERSIONED.has(table) && r && typeof r.updated_at === 'string') (plan.seen[table] ??= {})[k] = r.updated_at; };
  const tr = translatorFor(current);
  const key = (table: string, r: Row) => { const k = rowKey(table, r); return keyText(Array.isArray(k) ? [tr(k[0]), tr(k[1])] : tr(k)); };
  for (const table of RESTORE_ORDER) {
    if (table === 'settings') continue;
    const rows = backup.tables[table] ?? [];
    const now = new Map((current.tables[table] ?? []).map((r) => [keyText(rowKey(table, r)), r]));
    const keep = new Set<string>();
    const send: Row[] = [];
    plan.kept[table] = [];
    for (const r of rows) {
      const k = key(table, r);
      keep.add(k);
      const old = now.get(k);
      if (old && sameRow(old, r)) {
        plan.same++;
        plan.kept[table].push(k);
      } else {
        if (table === 'transactions' && old) onTxChange?.(old, r);
        send.push(r);
        see(table, k, old);
      }
    }
    const gone = (current.tables[table] ?? []).filter((r) => !keep.has(keyText(rowKey(table, r))));
    for (const r of gone) see(table, keyText(rowKey(table, r)), r);
    plan.send[table] = table === 'categories' ? [...send].sort((x, y) => (x.parent_id ? 1 : 0) - (y.parent_id ? 1 : 0)) : send;
    plan.remove[table] = removalOrder(table, gone).map((r) => rowKey(table, r));
    plan.writes[table] = send.length;
    plan.deletes[table] = gone.length;
  }
  return plan;
}

/** Sottocategorie prima delle loro categorie madri. */
function removalOrder(table: string, rows: Row[]): Row[] {
  return table === 'categories' ? [...rows].sort((x, y) => (y.parent_id ? 1 : 0) - (x.parent_id ? 1 : 0)) : rows;
}

export interface RestoreResult { inserted: number; updated: number; removed: number; unchanged: number; parts: boolean;
  /** Righe (movimenti, regole, abbonamenti, budget) che un altro dispositivo ha cambiato durante il ripristino: restano com'erano. */
  changed: number }

/** Il server non ha accettato l'inizio: niente è stato toccato. */
export class RestoreNotStarted extends Error {}

/** Una richiesta POST all'API che restituisce il JSON o lancia un errore. */
export type Post = <T>(path: string, json: unknown) => Promise<T>;

const BLOCK = 200;

/**
 * Rende l'account uguale al backup: toglie ciò che il backup non ha (prima le righe "foglia", alla fine telefoni,
 * categorie e conti), scrive solo righe nuove o diverse. `current` sono i dati attuali appena esportati.
 */
export async function runRestore(backup: BackupLike, current: BackupLike, post: Post, onProgress: (text: string) => void = () => {}, reread?: () => Promise<BackupLike>): Promise<RestoreResult> {
  const problem = backupProblem(backup.tables);
  if (problem) throw new RestoreNotStarted(problem);
  if (backupProblem(current.tables)) throw new RestoreNotStarted('Lettura dei dati attuali incompleta: riprova quando il server risponde');
  onProgress('Confronto il backup con i dati attuali…');
  const plan = restorePlan(backup, current);
  let begin: { parts?: boolean };
  try {
    begin = await post<{ parts?: boolean }>('/backup/import/begin', { mode: 'restore', format: backup.format, version: backup.version, plan: { writes: plan.writes, deletes: plan.deletes } });
  } catch (e) {
    throw new RestoreNotStarted((e as Error).message);
  }
  const out: RestoreResult = { inserted: 0, updated: 0, removed: 0, unchanged: plan.same, parts: !!begin.parts, changed: 0 };
  const changed = new Set<string>();
  const seenFor = (table: string) => (plan.seen[table] && Object.keys(plan.seen[table]).length ? { seen: plan.seen[table] } : {});
  if (out.parts) onProgress('Ripristino grande: più di quanto Cloudflare concede gratis in un giorno. Oggi ne faccio una parte, il resto domani…');
  const remove = async (table: string, keys: Key[]) => {
    for (let i = 0; i < keys.length; i += BLOCK) {
      const r = await post<{ removed: number; changed?: string[] }>('/backup/import/remove', { table, keys: keys.slice(i, i + BLOCK), ...seenFor(table) });
      out.removed += r.removed;
      for (const k of r.changed ?? []) changed.add(table === 'transactions' ? k : `${table}|${k}`);
      onProgress(`Tolgo ${TABLE_LABEL[table]} che nel backup non ci sono: ${Math.min(i + BLOCK, keys.length)} di ${keys.length}`);
    }
  };
  for (const table of REMOVE_EARLY) await remove(table, plan.remove[table] ?? []);
  // Conti, categorie e telefoni si tolgono alla fine e solo se nessuna riga del backup li usa: le chiavi tenute sono
  // quelle già uguali più quelle che il server ha scritto (se un id era di un altro account, il server lo cambia).
  const kept: Record<string, Set<string>> = Object.fromEntries(REMOVE_LATE.map((t) => [t, new Set(plan.kept[t] ?? [])]));
  for (const table of RESTORE_ORDER) {
    const rows = table === 'settings' ? backup.tables.settings ?? [] : plan.send[table] ?? [];
    for (let i = 0; i < rows.length; i += BLOCK) {
      const r = await post<{ inserted: number; updated?: number; unchanged?: number; keys?: string[]; changed?: string[] }>('/backup/import/chunk', { mode: 'restore', table, rows: rows.slice(i, i + BLOCK), maps: {}, ...seenFor(table) });
      for (const k of r.changed ?? []) changed.add(table === 'transactions' ? k : `${table}|${k}`);
      for (const k of r.keys ?? []) kept[table]?.add(k);
      if (table !== 'settings') {
        out.inserted += r.inserted;
        out.updated += r.updated ?? 0;
        out.unchanged += r.unchanged ?? 0;
      }
      onProgress(`Scrittura ${TABLE_LABEL[table]}: ${Math.min(i + BLOCK, rows.length)} di ${rows.length}`);
    }
  }
  for (const table of REMOVE_LATE) {
    const gone = (current.tables[table] ?? []).filter((r) => !kept[table].has(keyText(rowKey(table, r))));
    await remove(table, removalOrder(table, gone).map((r) => rowKey(table, r)));
  }
  // Controllo finale con una lettura nuova: i movimenti attivi sono quelli del file (non se il lavoro continua domani).
  if (reread && !out.parts) {
    onProgress('Controllo che i movimenti siano quelli del backup…');
    const gaps = restoreGaps(backup, await reread(), current);
    // I movimenti lasciati com'erano perché cambiati altrove non sono un ripristino incompleto.
    gaps.missing = gaps.missing.filter((k) => !changed.has(k));
    gaps.extra = gaps.extra.filter((k) => !changed.has(k));
    if (gaps.missing.length || gaps.extra.length) {
      throw new Error(`Ripristino incompleto: ${gaps.missing.length} movimenti del backup mancano e ${gaps.extra.length} non dovrebbero esserci`);
    }
  }
  out.changed = changed.size;
  return out;
}

/**
 * Blocchi da 200 righe. I movimenti di una spesa divisa viaggiano tutti nello stesso blocco: il server decide se
 * quella divisione l'account ce l'ha già confrontando la somma del gruppo (worker/backup.ts), e con il gruppo
 * spezzato in due blocchi ne vedrebbe solo una parte (audit del 13 dic: la quota a cavallo spariva). Lo stesso per
 * i due lati di un giroconto o di un prelievo: con l'invio interrotto fra due blocchi restava un lato solo, e i soldi
 * usciti da un conto non entravano nell'altro (audit del 19 dic 2026, S04).
 */
export function chunksFor(table: string, rows: Row[]): Row[][] {
  const out: Row[][] = [];
  let cur: Row[] = [];
  const push = (block: Row[]) => {
    if (cur.length && cur.length + block.length > 200) { out.push(cur); cur = []; }
    cur.push(...block);
  };
  if (table !== 'transactions') { for (const r of rows) push([r]); }
  else {
    // Le quote di una divisione possono stare lontanissime dalla loro testa (divisa dopo altre spese): si
    // raccolgono per gruppo, tenendo l'ordine della prima riga di ciascuno.
    const byGroup = new Map<string, Row[]>();
    const order: (Row | string)[] = [];
    for (const r of rows) {
      const g = r.split_group != null ? `s:${String(r.split_group)}` : r.transfer_group != null ? `t:${String(r.transfer_group)}` : '';
      if (!g) { order.push(r); continue; }
      const list = byGroup.get(g);
      if (list) list.push(r);
      else { byGroup.set(g, [r]); order.push(g); }
    }
    for (const o of order) push(typeof o === 'string' ? byGroup.get(o)! : [o]);
  }
  if (cur.length) out.push(cur);
  return out;
}
