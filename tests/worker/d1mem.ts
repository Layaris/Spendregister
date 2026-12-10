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
  const stmt = (sql: string, args: unknown[] = []) => ({
    bind: (...a: unknown[]) => stmt(sql, a),
    first: async <T>() => (db.prepare(sql).get(...(args as never[])) ?? null) as T | null,
    all: async <T>() => ({ results: db.prepare(sql).all(...(args as never[])) as T[], success: true, meta: {} }),
    // Come D1: anche `run`, e quindi `batch`, restituisce le righe di un'istruzione con RETURNING (i conteggi del Worker
    // le contano: con i trigger `meta.changes` di D1 comprende il registro).
    run: async () => {
      if (!/\bRETURNING\b/i.test(sql)) return { success: true, meta: { changes: Number(db.prepare(sql).run(...(args as never[])).changes) } };
      const results = db.prepare(sql).all(...(args as never[]));
      return { results, success: true, meta: { changes: results.length } };
    },
  });
  return { prepare: (sql: string) => stmt(sql), batch: async (list: Array<{ run: () => Promise<unknown> }>) => Promise.all(list.map((s) => s.run())) } as unknown as D1Database;
}
