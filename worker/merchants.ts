// Negozi con nomi diversi uniti in uno. Unire riscrive il nome nei movimenti vecchi e lascia un "alias"
// (nome in minuscolo → nome scelto) che la cattura e l'inserimento a mano applicano ai movimenti nuovi.
import { Hono } from 'hono';
import { MAX_MERGE, suggestMerges } from '../shared/merchants';
import { bad, body, nowIso, optText, text, uid, type AppEnv } from './lib';

/** Nome scelto per un negozio, se l'utente l'ha unito a un altro; altrimenti il nome com'è. */
export async function canonicalMerchant(db: D1Database, userId: string, name: string | null): Promise<string | null> {
  if (!name) return name;
  const row = await db.prepare('SELECT merchant FROM merchant_aliases WHERE user_id = ? AND alias = ?').bind(userId, name.trim().toLowerCase()).first<{ merchant: string }>();
  return row?.merchant ?? name;
}

export const merchantsApi = new Hono<AppEnv>();

/** Negozi usati (con quante volte), proposte da unire e nomi già uniti. Legge tutti i movimenti: solo all'apertura della pagina. */
merchantsApi.get('/', async (c) => {
  const db = c.env.DB;
  const u = uid(c);
  const [list, aliases] = await Promise.all([
    db.prepare(`SELECT merchant, COUNT(*) AS n, COALESCE(SUM(CASE WHEN amount_eur < 0 THEN -amount_eur ELSE 0 END), 0) AS spent
                FROM transactions INDEXED BY tx_user_merchant
                WHERE user_id = ? AND deleted_at IS NULL AND merchant IS NOT NULL AND merchant <> '' AND type <> 'transfer'
                GROUP BY merchant COLLATE NOCASE ORDER BY n DESC`).bind(u).all<{ merchant: string; n: number; spent: number }>(),
    db.prepare('SELECT alias, merchant, created_at FROM merchant_aliases WHERE user_id = ? ORDER BY merchant COLLATE NOCASE, alias').bind(u).all<{ alias: string; merchant: string; created_at: string }>(),
  ]);
  return c.json({ items: list.results, suggestions: suggestMerges(list.results), aliases: aliases.results });
});

/** Unisce più nomi in uno: rinomina i movimenti (anche quelli ricorrenti) e ricorda gli alias per il futuro. */
merchantsApi.post('/merge', async (c) => {
  const b = await body<{ into?: string; names?: string[] }>(c);
  if (typeof b.into !== 'string' || !Array.isArray(b.names)) bad('Scegli il nome da tenere e i nomi da unire');
  return c.json(await mergeMerchants(c.env.DB, uid(c), b.into, b.names));
});

/**
 * Unisce più nomi di negozio in `into`: rinomina lo storico, salva gli alias per le spese future e tiene una sola spesa
 * ricorrente tra quelle dei nomi uniti. Usata da «Negozi uniti» e da «È il rinnovo di…?» (worker/recurring.ts).
 */
export async function mergeMerchants(db: D1Database, u: string, intoRaw: unknown, namesRaw: unknown[]): Promise<{ into: string; changed: number }> {
  const into = text(intoRaw, 200, 'Scegli il nome da tenere'); // come il negozio di un movimento
  // Solo testo: un elenco con dentro un oggetto salvava l'alias «[object object]» (audit del 12 dic 2026, terzo giro).
  const names = [...new Set(namesRaw.map((n) => (optText(n, 200, 'Nome') ?? '')).filter(Boolean))];
  // Oltre il limite si rifiuta tutto: prima i nomi in più restavano fuori senza dirlo (audit del 10 dic, D19).
  if (names.length > MAX_MERGE) bad(`Al massimo ${MAX_MERGE} nomi per volta`);
  const others = names.filter((n) => n.toLowerCase() !== into.toLowerCase());
  if (!others.length) bad('Scegli almeno un altro nome da unire');
  const now = nowIso();
  const txStmts: D1PreparedStatement[] = [];
  const stmts: D1PreparedStatement[] = [];
  // Più spese ricorrenti tra i nomi uniti: ne resta una (quella del nome scelto, o la prima), prima di rinominare (caso 131).
  const wanted = new Set([...others, into].map((n) => n.toLocaleLowerCase()));
  const recs = (await db.prepare('SELECT id, merchant, status FROM recurring WHERE user_id = ?').bind(u).all<{ id: string; merchant: string; status: string }>()).results
    .filter((r) => wanted.has(r.merchant.toLocaleLowerCase()));
  // Resta quella confermata (l'unico abbonamento attivo), anche se il nome da tenere era quello di una vecchia proposta
  // scartata (caso 337: si cancellava il contratto attivo e il cron non addebitava più). A parità, quella del nome scelto.
  const rank = (r: { merchant: string; status: string }) => (r.status === 'confirmed' ? 0 : 2) + (r.merchant.toLocaleLowerCase() === into.toLocaleLowerCase() ? 0 : 1);
  const keepRec = [...recs].sort((a, b) => rank(a) - rank(b))[0];
  // Prima si tolgono le altre (una può avere già il nome scelto), poi si rinomina quella che resta.
  for (const r of recs) if (r.id !== keepRec?.id) stmts.push(db.prepare('DELETE FROM recurring WHERE id = ? AND user_id = ?').bind(r.id, u));
  if (keepRec) stmts.push(db.prepare('UPDATE recurring SET merchant = ?, updated_at = ? WHERE id = ? AND user_id = ?').bind(into, now, keepRec.id, u));
  // Anche lo stesso nome scritto con maiuscole diverse prende la forma scelta.
  for (const n of [...others, into]) {
    txStmts.push(
      db.prepare(`UPDATE transactions INDEXED BY tx_user_merchant SET merchant = ?, updated_at = ? WHERE user_id = ? AND merchant = ? COLLATE NOCASE AND merchant <> ? COLLATE BINARY RETURNING 1`)
        .bind(into, now, u, n, into),
    );
  }
  for (const n of others) {
    stmts.push(
      db.prepare(`INSERT INTO merchant_aliases (user_id, alias, merchant, created_at) VALUES (?, ?, ?, ?)
                  ON CONFLICT (user_id, alias) DO UPDATE SET merchant = excluded.merchant`).bind(u, n.toLowerCase(), into, now),
      // Chi puntava al nome tolto ora punta a quello scelto.
      db.prepare('UPDATE merchant_aliases SET merchant = ? WHERE user_id = ? AND merchant = ? COLLATE NOCASE').bind(into, u, n),
    );
  }
  // Il nome scelto non può essere a sua volta un alias.
  stmts.push(db.prepare('DELETE FROM merchant_aliases WHERE user_id = ? AND alias = ?').bind(u, into.toLowerCase()));
  // Tutto in un'unica operazione: o si unisce tutto o niente (caso 131: prima lo storico restava rinominato a metà).
  let changed = 0;
  const res = await db.batch([...stmts, ...txStmts]);
  for (const r of res.slice(stmts.length)) changed += r.results?.length ?? 0;
  return { into, changed };
}

/** Toglie un nome unito: i movimenti vecchi restano col nome scelto, quelli nuovi tengono il proprio. */
merchantsApi.delete('/alias/:alias', async (c) => {
  // Il parametro arriva già decodificato: si toglie esattamente il nome scelto, anche se contiene «%20» (caso 349: si
  // toglieva «Emporio Isola» al posto di «Emporio%20Isola»). Solo se quel nome non c'è si prova a decodificarlo ancora,
  // per le app vecchie che lo mandavano codificato due volte; «Emporio 50%» resta com'è (caso 132).
  const raw = c.req.param('alias').toLowerCase();
  const del = (alias: string) => c.env.DB.prepare('DELETE FROM merchant_aliases WHERE user_id = ? AND alias = ? RETURNING 1').bind(uid(c), alias).all();
  let r = await del(raw);
  if (!r.results.length && /%[0-9A-Fa-f]{2}/.test(raw)) {
    let decoded = raw;
    try { decoded = decodeURIComponent(raw).toLowerCase(); } catch { decoded = raw; }
    if (decoded !== raw) r = await del(decoded);
  }
  return c.json({ deleted: r.results.length });
});
