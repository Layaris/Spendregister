// D1 in memoria per le prove unitarie delle funzioni del Worker (node:sqlite, stesse istruzioni di D1).
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function memoryD1(withMigrations = true): D1Database {
  const db = new DatabaseSync(':memory:');
  if (withMigrations) {
    const dir = join(import.meta.dirname, '../../migrations');
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) db.exec(readFileSync(join(dir, f), 'utf8').replace(/PRAGMA optimize;/g, ''));
  }
  // D1 accetta al massimo 100 valori per istruzione: oltre risponde con un errore interno (e il Worker con un 500).
  // node:sqlite non ha questo limite, quindi lo impone il finto, altrimenti una query che li supera passa le prove
  // e fallisce solo in produzione (audit del 12 dic 2026, secondo giro).
  const MAX_BOUND = 100;
  const stmt = (sql: string, args: unknown[] = []) => ({
    bind: (...a: unknown[]) => {
      if (a.length > MAX_BOUND) throw new Error(`D1_ERROR: too many SQL variables (${a.length} > ${MAX_BOUND})`);
      // D1 rifiuta Infinity e NaN (un «1e999» arrivato dal browser): node:sqlite li accetterebbe e il difetto
      // si vedrebbe solo in produzione come 500 (audit del 12 dic 2026, quinto giro).
      for (const v of a) if (typeof v === 'number' && !Number.isFinite(v)) throw new Error('D1_TYPE_ERROR: Wrong API parameter');
      return stmt(sql, a);
    },
    first: async <T>() => (db.prepare(sql).get(...(args as never[])) ?? null) as T | null,
    all: async <T>() => stmt(sql, args).allSync<T>(),
    allSync: <T>() => {
      // `changes()` è il conto dell'ultima istruzione che ha scritto, non di questa: dopo una SELECT restituiva il
      // numero di una scrittura di prima, dove D1 dà 0, e un codice che legge `meta.changes` da una lettura passava le
      // prove e sbagliava in produzione. La differenza di `total_changes()` conta solo ciò che ha scritto questa.
      const before = Number((db.prepare('SELECT total_changes() AS c').get() as { c: number }).c);
      const results = db.prepare(sql).all(...(args as never[])) as T[];
      const after = Number((db.prepare('SELECT total_changes() AS c').get() as { c: number }).c);
      return { results, success: true, meta: { changes: after - before } };
    },
    run: async () => ({ success: true, meta: { changes: Number(db.prepare(sql).run(...(args as never[])).changes) } }),
  });
  return { prepare: (sql: string) => stmt(sql), // Come D1: ogni istruzione del batch restituisce anche le sue righe (`RETURNING`), non solo il conto dei cambi.
    // E come D1 il batch è una transazione sola: se un'istruzione fallisce le altre non restano scritte. Prima ognuna
    // andava per conto suo, e un batch annullato a metà lasciava nelle prove dati che in produzione non ci sarebbero.
    batch: async (list: Array<{ allSync: () => unknown }>) => {
      db.exec('BEGIN');
      try {
        const out = list.map((s) => s.allSync());
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    } } as unknown as D1Database;
}
