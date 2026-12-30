// Rotte del Worker sopra il D1 in memoria: controlli dei valori mandati dal browser (revisione dell'8 dic 2026, confronto
// fra quattro audit). Più veloce dell'integrazione: niente wrangler, cambi fissi.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import worker from '../../worker/index';
import { drainInbound } from '../../worker/capture';
import { runRecurring } from '../../worker/recurring';
import { nextDate } from '../../shared/recurring';
import { memoryD1 } from './d1mem';
import { AMBIGUOUS, ASK_CATEGORY, ORPHAN, readyToConfirm } from '../../shared/review';
import { shiftDay, zonedIso } from '../../shared/time';

const ctx = { waitUntil: () => {}, passThroughOnException: () => {} };
const env = (db: D1Database) => ({ DB: db, FX_FIXED: 'IDR:0.00005,USD:0.9', GUEST_LIMITS: '1000,100000' }) as never;

type Guest = Awaited<ReturnType<typeof guest>>;

/**
 * Oggi nel fuso del bilancio (UTC+8) e i giorni contati da oggi. Il cron guarda l'orologio vero: una rata con la data
 * fissa «1° dicembre 2026» da gennaio ne avrebbe generate due, e le prove che ne contano una avrebbero fermato la
 * pubblicazione il 1° gennaio 2027 (audit del 19 dic 2026). Le prove che fanno girare il cron usano date relative.
 */
const OGGI = zonedIso(new Date(), 'Asia/Makassar').slice(0, 10);
const giorno = (n: number) => shiftDay(OGGI, n);

/** Un ospite nuovo su un database in memoria, con le richieste già firmate dal suo cookie. */
async function guest(db = memoryD1()) {
  const res = await worker.fetch(new Request('https://ledgy.test/api/guest', { method: 'POST' }), env(db), ctx as never);
  // Il cookie si aggiorna da sé: dopo un accesso la sessione è un'altra (serve alle prove che uniscono due profili).
  let cookie = res.headers.get('set-cookie')!.split(';')[0];
  const call = async (method: string, path: string, json?: unknown) => {
    const r = await worker.fetch(new Request(`https://ledgy.test/api${path}`, {
      method, headers: { cookie, 'content-type': 'application/json', origin: 'https://ledgy.test' }, body: json === undefined ? undefined : JSON.stringify(json),
    }), env(db), ctx as never);
    const set = r.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: r.status, json: await r.json().catch(() => null) as any };
  };
  const boot = (await call('GET', '/bootstrap')).json;
  const kids = boot.categories.filter((x: any) => x.kind === 'expense' && x.parent_id);
  return {
    db, call, boot, cookie,
    get: (p: string) => call('GET', p), post: (p: string, j: unknown) => call('POST', p, j), put: (p: string, j: unknown) => call('PUT', p, j), del: (p: string) => call('DELETE', p),
    expense: kids.map((x: any) => x.id) as string[],
    income: boot.categories.find((x: any) => x.kind === 'income' && x.parent_id)?.id ?? boot.categories.find((x: any) => x.kind === 'income').id as string,
    account: boot.accounts[0].id as string,
    user: (await call('GET', '/me')).json.id as string,
    saldo: async (name: string) => ((await call('GET', '/bootstrap')).json.accounts.find((x: any) => x.name === name)?.balance ?? null) as number | null,
  };
}

/** Le righe di una tabella di un profilo, come le scriverebbe il backup di quel profilo. */
const tableRows = async (db: D1Database, table: string, user: string) =>
  (await db.prepare(`SELECT * FROM ${table} WHERE user_id = ?`).bind(user).all<Record<string, unknown>>()).results
    .map(({ user_id: _u, ...rest }) => rest);

/** Il backup di un profilo come lo scarica l'app (tutte le tabelle, a pagine). */
const esporta = async (g: Guest) => {
  const { RESTORE_ORDER } = await import('../../shared/restore');
  const tables: Record<string, any[]> = {};
  for (const t of RESTORE_ORDER) {
    tables[t] = [];
    for (let after: unknown = 0; ;) { const r = (await g.get(`/backup/export?table=${t}&after=${after}&limit=1000`)).json; tables[t].push(...r.rows); if (r.next == null) break; after = r.next; }
  }
  return { format: 'ledgy-backup', version: 1, tables };
};
/** «Sostituisci» come lo fa l'app: confronto con i dati di adesso e solo le differenze (shared/restore.ts). */
const sostituisci = async (g: Guest, file: Awaited<ReturnType<typeof esporta>>) => {
  const { runRestore } = await import('../../shared/restore');
  const post = async (path: string, json: unknown) => { const r = await g.post(path.replace(/^\/api/, ''), json); if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.json)}`); return r.json; };
  return runRestore(file, await esporta(g), post as never);
};

/** «Aggiungi»: le righe di un altro profilo dello stesso database entrano in questo, tabella per tabella. */
const aggiungiDa = async (g: Guest, da: { user: string }, tabelle = ['accounts', 'recurring', 'transactions']) => {
  await g.post('/backup/import/begin', { mode: 'merge', format: 'ledgy', version: 1 });
  const maps: Record<string, Record<string, string>> = {};
  for (const t of tabelle) {
    const r = await g.post('/backup/import/chunk', { mode: 'merge', table: t, rows: await tableRows(g.db, t, da.user), maps });
    if (r.json?.map) maps[t] = r.json.map;
  }
};

describe('valori del browser: 400 invece di dati sbagliati (confronto fra quattro audit)', () => {
  // U18: importo solo numero finito, positivo e sotto il tetto dei conti; U04: data illeggibile o impossibile.
  it.each([
    ['U18 importo enorme', { amount: 1e17 }],
    ['U18 infinito di fatto', { amount: 1e300 }],
    ['U18 vero/falso', { amount: true }],
    ['U18 elenco', { amount: [5] }],
    ['U18 testo', { amount: '5' }],
    ['U18 sotto il millesimo', { amount: 0.0001 }],
    ['U04 solo il giorno', { amount: 5, occurred_at: '2026-11-02' }],
    ['U04 ora 24', { amount: 5, occurred_at: '2026-11-02 24:00:00' }],
    ['U04 testo', { amount: 5, occurred_at: 'boh' }],
    ['U04 giorno impossibile', { amount: 5, occurred_at: '2026-02-31T10:00' }],
    // R9 (20 dic 2026): un fuso che non esiste diventava «adesso», una spesa di novembre contata a dicembre.
    ['R9 fuso che non esiste', { amount: 5, occurred_at: '2026-11-30T23:55:00+15:00' }],
  ])('POST /transactions · %s', async (_n, extra) => {
    const g = await guest();
    const r = await g.post('/transactions', { currency: 'EUR', merchant: 'Bar', ...extra });
    expect(r.status).toBe(400);
    expect((await g.get('/transactions?limit=5')).json.items).toHaveLength(0);
  });
  it.each([
    ['U18 importo enorme', { amount: 1e300 }],
    ['U18 zero', { amount: 0 }],
    ['U18 vuoto', { amount: '' }],
    ['U18 vero/falso', { amount: true }],
    ['U04 solo il giorno', { occurred_at: '2026-11-02' }],
    ['U04 ora 24', { occurred_at: '2026-11-02 24:00:00' }],
    ['U04 testo', { occurred_at: 'boh' }],
  ])('PUT /transactions · %s', async (_n, patch) => {
    const g = await guest();
    const id = (await g.post('/transactions', { amount: 5, currency: 'EUR', merchant: 'Bar', occurred_at: '2026-11-02 09:30:00' })).json.id;
    const r = await g.put(`/transactions/${id}`, patch);
    const t = (await g.get(`/transactions/${id}`)).json;
    expect([r.status, t.amount, t.occurred_at.slice(0, 16)]).toEqual([400, -5000, '2026-11-02T09:30']);
  });
  it('U18 controllo: importi giusti e date valide passano, anche il segno meno in modifica', async () => {
    const g = await guest();
    const r = await g.post('/transactions', { amount: 12.5, currency: 'EUR', merchant: 'Bar', occurred_at: '2026-11-02 09:30:00' });
    expect(r.status).toBe(201);
    expect((await g.put(`/transactions/${r.json.id}`, { amount: -7, occurred_at: '2026-11-03T10:00:00+08:00' })).status).toBe(200);
    expect((await g.get(`/transactions/${r.json.id}`)).json).toMatchObject({ amount: -7000, occurred_at: '2026-11-03T10:00:00+08:00' });
  });
  it('U26 negozio, luogo e nota hanno una lunghezza massima', async () => {
    const g = await guest();
    const r = await g.post('/transactions', { amount: 5, currency: 'EUR', merchant: 'm'.repeat(5000), place: 'p'.repeat(5000), note: 'n'.repeat(100_000) });
    const t = (await g.get(`/transactions/${r.json.id}`)).json;
    expect([t.merchant_raw.length, t.place.length, t.note.length]).toEqual([200, 200, 2000]);
    await g.put(`/transactions/${r.json.id}`, { merchant: 'x'.repeat(5000), note: 'y'.repeat(100_000), place: 'z'.repeat(5000) });
    const u = (await g.get(`/transactions/${r.json.id}`)).json;
    expect([u.merchant.length, u.place.length, u.note.length]).toEqual([200, 200, 2000]);
  });
  it.each([[null], [''], [false], [[]], ['100'], [{}]])('U40 correzione del saldo con %j: 400, il saldo resta', async (balance) => {
    const g = await guest();
    const r = await g.post(`/accounts/${g.account}/adjust`, { balance });
    expect(r.status).toBe(400);
    expect((await g.get('/transactions?limit=5')).json.items).toHaveLength(0);
  });
  it.each([[[]], [{}], [true], [5]])('U42 prova di una notifica con app %j: 400, non 500', async (app) => {
    const g = await guest();
    await g.post('/capture/parsers', { name: 'Banca', app: 'Banca', pattern: '(?<amount>\\d+) EUR', flags: 'i', direction: 'expense', default_currency: 'EUR' });
    expect((await g.post('/capture/test', { text: 'Paid EUR 5 at X', app })).status).toBe(400);
    expect((await g.post('/capture/test', { text: ['Paid EUR 5 at X'] })).status).toBe(400);
  });
});

describe('audit Opus medio dell’8 dic (sera)', () => {
  // A4: con il filtro paese una data illeggibile arrivava a placeWindow e new Date(NaN) rispondeva 500.
  // Una valuta senza paese conosciuto in Paesi resta col suo codice: «Vedi le spese» mostrava tutte le spese (22 dic 2026).
  it('le spese di un paese che Ledgy conosce solo per valuta (KZT) si filtrano', async () => {
    const g = await guest();
    await g.post('/transactions', { amount: 500, currency: 'KZT', merchant: 'Bazar', occurred_at: '2026-12-01 09:00:00' });
    await g.post('/transactions', { amount: 9, currency: 'EUR', merchant: 'Bar', occurred_at: '2026-06-01 09:00:00' });
    const q = 'country=KZT&from=2026-01-01&to=2027-01-01';
    expect([(await g.get('/stats/countries?from=2026-12-01&to=2027-01-01')).json.countries.map((x: any) => x.country), (await g.get(`/transactions?${q}`)).json.items.map((x: any) => x.merchant), (await g.get(`/stats?${q}`)).json.count]).toEqual([['KZT'], ['Bazar'], 1]);
  });
  it.each([['from', '?country=ID&from=abc'], ['to', '?country=ID&to=2026-02-31'], ['senza paese', '?from=boh']])('A4 GET /transactions con data non valida (%s) è 400', async (_n, qs) => {
    const g = await guest();
    expect((await g.get(`/transactions${qs}`)).status).toBe(400);
  });
  // A1: markReceiptTwins (unione dell'ospite, backup «Aggiungi») cercava le notifiche di ogni movimento senza indice:
  // movimenti × notifiche righe lette (4.000 e 4.000: 8 s e decine di milioni di righe, oltre il limite di D1).
  it('A1 i doppioni delle ricevute riunite si cercano con un indice, anche con migliaia di notifiche', async () => {
    const { markReceiptTwins } = await import('../../worker/capture');
    const g = await guest();
    const u = g.boot.account?.id ?? (await g.get('/me')).json.id;
    const N = 3000;
    await g.db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?2)
      INSERT INTO transactions (id, user_id, type, amount, currency, amount_eur, occurred_at, occurred_utc, source, status, created_at, updated_at)
      SELECT 'tx' || i, ?1, 'expense', -1000, 'EUR', -1000, '2026-11-01 10:00', '2026-11-01T10:00:00Z', 'capture', 'confirmed', '2026-11-01T10:00:00Z', '2026-11-01T10:00:00Z' FROM n`).bind(u, N).run();
    await g.db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?2)
      INSERT INTO captures (id, user_id, received_at, text, hash, status, transaction_id)
      SELECT 'cap' || i, ?1, '2026-11-01T10:00:' || printf('%02d', i % 60) || 'Z', 'x', CASE WHEN i IN (1, 2) THEN 'same' ELSE 'h' || i END, 'created', 'tx' || i FROM n`).bind(u, N).run();
    const t0 = performance.now();
    expect(await markReceiptTwins(g.db, u)).toBe(1);
    expect(performance.now() - t0).toBeLessThan(1000);
    expect((await g.db.prepare('SELECT duplicate_of FROM transactions WHERE id = ?').bind('tx2').first<{ duplicate_of: string }>())?.duplicate_of).toBe('tx1');
  });
  // A2: nell'anno dopo l'inizio il riporto iniziale non si vede (carry_base = 0) e «Ricalcola dall'inizio» lo rimandava a
  // zero, perdendo quello salvato. Con lo stesso mese di inizio e senza riporto nella richiesta resta quello di prima.
  it('A2 cambiare l’importo dello stesso budget con riporto non azzera il riporto salvato', async () => {
    const g = await guest();
    const carry = async () => (await g.db.prepare(`SELECT rollover_carry AS c FROM budgets WHERE category_id = '*'`).first<{ c: number }>())?.c;
    expect((await g.put('/budgets', { category_id: '*', amount: 1_000_000, rollover_from: '2026-12', rollover_carry: 4_500_000 })).status).toBe(200);
    expect((await g.put('/budgets', { category_id: '*', amount: 800_000, rollover_from: '2026-12' })).status).toBe(200);
    expect(await carry()).toBe(4_500_000);
    // Un mese di inizio nuovo senza riporto riparte da zero, come prima.
    expect((await g.put('/budgets', { category_id: '*', amount: 800_000, rollover_from: '2027-01' })).status).toBe(200);
    expect(await carry()).toBe(0);
  });
  // Scelta del proprietario del 9 dic 2026: «Solo da questo mese» e «Azzera il riporto» spostano l'inizio in avanti, ma i
  // mesi passati restano come erano (prima prendevano l'importo nuovo e l'inizio nuovo: un solo tratto per budget).
  it('budget con riporto: «Solo da questo mese» e «Azzera» non cambiano i mesi passati', async () => {
    const g = await guest();
    await g.post('/transactions', { amount: 1_000, currency: 'EUR', merchant: 'Bar', occurred_at: '2026-06-10 09:00' });
    await g.post('/transactions', { amount: 500, currency: 'EUR', merchant: 'Bar', occurred_at: '2026-08-10 09:00' });
    const view = async (m: string) => (await g.get(`/budgets?month=${m}&today=2026-09-10`)).json.total;
    expect((await g.put('/budgets', { category_id: '*', amount: 4_000_000, rollover_from: '2026-06' })).status).toBe(200);
    // Maggio è prima dell'inizio del riporto: tetto semplice di 4.000 € (audit del 10 dic, D21: prendeva l'importo nuovo).
    const may = await view('2026-05');
    expect(may).toMatchObject({ amount: 4_000_000, rollover: null });
    const june = await view('2026-06');
    const july = await view('2026-07');
    expect(july).toMatchObject({ amount: 7_000_000, rollover: { base: 4_000_000, from: '2026-06' } });
    // Agosto: «Solo da questo mese» con 2.000 € e il riporto di agosto (10.000 €).
    const aug = await view('2026-08');
    expect(aug.rollover.carried).toBe(7_000_000);
    expect((await g.put('/budgets', { category_id: '*', amount: 2_000_000, rollover_from: '2026-08', rollover_carry: aug.rollover.carried })).status).toBe(200);
    expect(await view('2026-06')).toEqual(june);
    expect(await view('2026-07')).toEqual(july);
    const aug2 = await view('2026-08');
    expect(aug2).toMatchObject({ amount: 9_000_000, rollover: { base: 2_000_000, carried: 7_000_000 } });
    // Settembre: «Azzera il riporto». Giugno, luglio e agosto restano come erano.
    expect((await g.put('/budgets', { category_id: '*', amount: 2_000_000, rollover_from: '2026-09', rollover_carry: 0 })).status).toBe(200);
    expect([await view('2026-05'), await view('2026-06'), await view('2026-07'), await view('2026-08')]).toEqual([may, june, july, aug2]);
    expect(await view('2026-09')).toMatchObject({ amount: 2_000_000, rollover: { carried: 0, from: '2026-09' } });
    // «Ricalcola dall'inizio» da un mese prima rifà i mesi da lì (i tratti prima restano); un importo semplice toglie riporto e tratti.
    expect((await g.put('/budgets', { category_id: '*', amount: 3_000_000, rollover_from: '2026-07' })).status).toBe(200);
    expect(await view('2026-06')).toEqual(june);
    expect(await view('2026-08')).toMatchObject({ amount: 6_000_000, rollover: { base: 3_000_000, from: '2026-07' } });
    expect((await g.put('/budgets', { category_id: '*', amount: 1_000_000 })).status).toBe(200);
    expect((await g.db.prepare(`SELECT rollover_past AS p FROM budgets WHERE category_id = '*'`).first<{ p: string | null }>())?.p).toBeNull();
  });
  // A8: promemoria «Domani: …» e dettaglio del movimento calcolano il prossimo addebito come la pagina Abbonamenti:
  // un pagamento per cui hai risposto «No» (o una spesa diversa con lo stesso nome) non sposta la data.
  it('A8 il prossimo addebito di un abbonamento ignora i pagamenti rifiutati, come la pagina', async () => {
    const g = await guest();
    const ids: string[] = [];
    for (const d of ['2026-10-15', '2026-11-15', '2026-12-03']) {
      const r = await g.post('/transactions', { amount: 10.99, currency: 'EUR', merchant: 'Spotify', occurred_at: `${d} 09:00` });
      ids.push(r.json.id ?? r.json.transaction?.id);
    }
    const u = (await g.get('/me')).json.id;
    await g.db.prepare(`INSERT INTO recurring (id, user_id, merchant, amount_eur, period, every, status, last_date, day, rejected_tx, created_at, updated_at)
      VALUES ('rec1', ?, 'Spotify', -10990, 'month', 1, 'confirmed', '2026-11-15', 15, ?, '2026-11-15', '2026-11-15')`).bind(u, JSON.stringify([ids[2]])).run();
    const page = (await g.get('/recurring?today=2026-12-08')).json.confirmed[0];
    expect(page.next_date).toBe('2026-12-15');
    expect((await g.get('/recurring/of/Spotify?today=2026-12-08')).json.item.next_date).toBe(page.next_date);
  });
  // A10: eliminare l'originale di un possibile doppione riscriveva tutti i motivi della copia: «Separatore ambiguo»
  // spariva e «Conferma tutte» confermava un importo letto male. Ora si toglie solo il doppione.
  it('A10 eliminare l’originale toglie solo il motivo «doppione» dalla copia', async () => {
    const g = await guest();
    const a = (await g.post('/transactions', { amount: 15, currency: 'EUR', merchant: 'Bar', category_id: g.expense[0] })).json;
    const b = (await g.post('/transactions', { amount: 1500, currency: 'EUR', merchant: 'Bar', category_id: g.expense[0] })).json;
    const ida = a.id ?? a.transaction?.id, idb = b.id ?? b.transaction?.id;
    await g.db.prepare(`UPDATE transactions SET duplicate_of = ?, status = 'review', review_reason = 'Possibile doppione · Separatore ambiguo' WHERE id = ?`).bind(ida, idb).run();
    expect((await g.del(`/transactions/${ida}`)).status).toBe(200);
    const row = await g.db.prepare('SELECT review_reason AS r, duplicate_of AS d FROM transactions WHERE id = ?').bind(idb).first<{ r: string; d: string | null }>();
    expect(row?.d).toBeNull();
    // Stesso testo del ritocco sul telefono (src/optimistic.ts, deleteTx).
    expect(row?.r).toBe('Separatore ambiguo · Il movimento di cui sembrava un doppione è stato eliminato');
  });
  // B6: registro dei cambi vuoto dopo la pulizia (nessuna scrittura per 45 giorni): il cursore tornava 0 e ogni /sync
  // diventava un riscaricamento completo, ogni minuto.
  it('B6 con il registro vuoto il cursore non torna indietro e /sync non riscarica tutto', async () => {
    const g = await guest();
    const cursor = (await g.get('/sync')).json.cursor;
    expect(cursor).toBeGreaterThan(0);
    await g.db.prepare('DELETE FROM sync_log').run();
    await g.db.prepare(`INSERT INTO settings (key, value) VALUES ('sync_floor', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(String(cursor)).run();
    const r = (await g.get(`/sync?since=${cursor}`)).json;
    expect(r.reset).toBeFalsy();
    expect(r.cursor).toBe(cursor);
  });
  // B1: le scelte di «Chiedimi» passano dagli stessi controlli della categoria di una regola: del tipo giusto e accese.
  it('B1 «Chiedimi» non propone categorie di un altro tipo o spente', async () => {
    const g = await guest();
    const [a, b] = g.expense;
    await g.post('/rules', { name: 'Chiedi', definition: { conditions: [{ field: 'merchant', op: 'contains', value: 'tokoz' }], actions: { ask: [a, b] } } });
    // Un rimborso: le due scelte sono spese, quindi niente pulsanti (toccarli dava 400).
    const inc = (await g.post('/transactions', { amount: 9, currency: 'EUR', merchant: 'Tokoz rimborso', type: 'income' })).json;
    expect((await g.get(`/transactions/${inc.id ?? inc.transaction?.id}`)).json.review_choices).toEqual([]);
    // Una delle due spenta: resta l'altra, che diventa la categoria.
    expect((await g.put(`/categories/${a}`, { archived: true })).status).toBe(200);
    const exp = (await g.post('/transactions', { amount: 9, currency: 'EUR', merchant: 'Tokoz' })).json;
    expect((await g.get(`/transactions/${exp.id ?? exp.transaction?.id}`)).json).toMatchObject({ category_id: b, review_choices: [] });
  });
  // B2 B4: eliminando una categoria dentro un'altra, «Chiedimi» con una sola scelta rimasta diventa quella categoria
  // (prima la regola e la spesa perdevano tutto) e i movimenti spostati prendono la natura della categoria nuova.
  it('B2 B4 eliminare una categoria: «Chiedimi» ridotto a una scelta diventa la categoria, la natura segue', async () => {
    const g = await guest();
    const kids = g.boot.categories.filter((x: any) => x.kind === 'expense' && x.parent_id);
    const want = kids.find((x: any) => x.nature === 'want').id, need = kids.find((x: any) => x.nature === 'need').id;
    const rule = (await g.post('/rules', { name: 'Chiedi', definition: { conditions: [{ field: 'merchant', op: 'contains', value: 'scelta' }], actions: { ask: [want, need] } } })).json.id;
    const asked = (await g.post('/transactions', { amount: 9, currency: 'EUR', merchant: 'scelta B2' })).json;
    const askedId = asked.id ?? asked.transaction?.id;
    expect((await g.get(`/transactions/${askedId}`)).json.review_choices).toEqual([want, need]);
    const moved = (await g.post('/transactions', { amount: 7, currency: 'EUR', merchant: 'Altro B4', category_id: want })).json;
    const movedId = moved.id ?? moved.transaction?.id;
    expect((await g.del(`/categories/${want}?into=${need}`)).status).toBe(200);
    const def = JSON.parse((await g.db.prepare('SELECT definition FROM rules WHERE id = ?').bind(rule).first<{ definition: string }>())!.definition);
    expect(def.actions).toEqual({ category_id: need });
    expect((await g.get(`/transactions/${askedId}`)).json).toMatchObject({ category_id: need, review_choices: [], status: 'confirmed', nature: 'need' });
    expect((await g.get(`/transactions/${movedId}`)).json).toMatchObject({ category_id: need, nature: 'need' });
  });
  // A5: una spesa senza cambio vale «sconosciuto», non 0 €: non abbassa la media del negozio per la «spesa insolita».
  it('A5 la spesa insolita non conta le spese senza cambio nella media', async () => {
    const g = await guest();
    const day = (d: number) => new Date(Date.now() - d * 86400_000).toISOString().slice(0, 10);
    for (const d of [40, 30]) expect((await g.post('/transactions', { amount: 20, currency: 'EUR', merchant: 'Bar Uno', occurred_at: `${day(d)} 10:00` })).status).toBe(201);
    expect((await g.post('/transactions', { amount: 30, currency: 'SGD', merchant: 'Bar Uno', occurred_at: `${day(20)} 10:00` })).status).toBe(201);
    const t = (await g.post('/transactions', { amount: 27, currency: 'EUR', merchant: 'Bar Uno', occurred_at: `${day(1)} 10:00` })).json;
    const alerts = (await g.get(`/insights?today=${day(0)}`)).json.alerts;
    expect(alerts.filter((a: any) => a.kind === 'unusual' && a.tx === (t.id ?? t.transaction?.id))).toHaveLength(0);
  });
  // A3: il prelievo ricostruiva i motivi da capo e perdeva separatore ambiguo, lettura incerta e regola «da controllare»:
  // un importo letto male diventava un giroconto confermato fra due conti.
  it('A3 un prelievo con il separatore ambiguo resta da rivedere su entrambi i lati', async () => {
    const g = await guest();
    const dev = (await g.post('/capture/devices', { name: 'Telefono', platform: 'android' })).json;
    const path = new URL(dev.url).pathname.replace(/^\/api/, '');
    const r = await g.post(path, { title: 'DBS', text: 'ATM cash withdrawal SGD 1.500 at DBS ORCHARD' });
    expect(r.status).toBe(200);
    const legs = (await g.get('/transactions?limit=10')).json.items.filter((t: any) => t.type === 'transfer');
    expect(legs).toHaveLength(2);
    for (const t of legs) { expect(t.status).toBe('review'); expect(t.review_reason).toContain('Separatore ambiguo'); }
  });
});

// D18: dopo l'unione di un ospite, un ripristino o i 90 giorni della pulizia notturna la prenotazione della ricevuta non
// c'è più, la ricevuta sì (arrivata più di 30 minuti fa). Il reinvio non è un secondo pagamento.
describe('ricevuta reinviata senza la sua prenotazione (audit del 10 dic: D18)', () => {
  it.each([
    ['riferimento della banca, ora del nuovo inoltro', 'Hai pagato 31,00 EUR a Cartoleria Sole\nRRN 993471028542', '2026-12-01T10:40:00+08:00', 'duplicate', 1],
    ['riferimento della banca, stessa ora', 'Hai pagato 31,00 EUR a Cartoleria Sole\nRRN 993471028542', '2026-12-01T10:00:00+08:00', 'duplicate', 1],
    ['senza riferimento, stessa ora', 'Hai pagato 31,00 EUR a Cartoleria Sole', '2026-12-01T10:00:00+08:00', 'duplicate', 1],
    ['controllo: senza riferimento, un altro pagamento più tardi', 'Hai pagato 31,00 EUR a Cartoleria Sole', '2026-12-01T18:00:00+08:00', 'created', 2],
  ])('%s', async (_n, text, again, status, count) => {
    const g = await guest();
    const dev = (await g.post('/capture/devices', { name: 'Telefono', platform: 'ios' })).json;
    const path = new URL(dev.url).pathname.replace(/^\/api/, '');
    expect((await g.post(path, { title: 'Revolut', text, posted_at: '2026-12-01T10:00:00+08:00' })).json.status).toBe('created');
    await g.db.prepare('DELETE FROM capture_claims').run();
    await g.db.prepare('UPDATE captures SET received_at = ?').bind(new Date(Date.now() - 2 * 3600_000).toISOString()).run();
    expect((await g.post(path, { title: 'Revolut', text, posted_at: again })).json.status).toBe(status);
    const live = (await g.get('/transactions?limit=10')).json.items;
    expect(live).toHaveLength(count);
  });
});

describe('categoria del tipo giusto anche nelle divisioni e nelle ricorrenti (U06, U17)', () => {
  it('U06 una parte di una spesa divisa non va in una categoria di entrata', async () => {
    const g = await guest();
    const id = (await g.post('/transactions', { amount: 50, currency: 'EUR', merchant: 'Cena', category_id: g.expense[0] })).json.id;
    const r = await g.post(`/transactions/${id}/split`, { parts: [{ amount: 30, category_id: g.income }, { amount: 20, category_id: g.expense[0] }] });
    expect(r.status).toBe(400);
  });
  it.each([
    ['U06 categoria di entrata', { category_id: 'INCOME' }],
    ['U17 importo zero', { amount_eur: 0 }],
    ['U17 importo vuoto', { amount_eur: '' }],
  ])('ricorrente: %s → 400', async (_n, extra) => {
    const g = await guest();
    const fields: Record<string, unknown> = { merchant: 'Palestra', period: 'month', every: 1, amount_eur: -30_000, status: 'confirmed', ...extra };
    if (fields.category_id === 'INCOME') fields.category_id = g.income;
    expect((await g.post('/recurring', fields)).status).toBe(400);
  });
});

describe('bozze dell’Assistente (U38, U04)', () => {
  it.each([
    ['U38 entrata in una categoria di spesa', { type: 'income', amount: 20, category_id: 'cibo' }, { category_id: null }],
    ['U38 controllo: spesa in una categoria di spesa', { type: 'expense', amount: 20, category_id: 'cibo' }, { category_id: 'cibo' }],
    ['U04 ora 24:00', { type: 'expense', amount: 20, time: '24:00' }, { time: null }],
    ['U04 minuti 75', { type: 'expense', amount: 20, time: '10:75' }, { time: null }],
    ['U04 controllo: ora valida', { type: 'expense', amount: 20, time: '9:05' }, { time: '09:05' }],
  ])('%s', async (_n, draft, want) => {
    const { cleanDrafts } = await import('../../worker/assistant');
    const kinds = new Map([['cibo', 'expense'], ['stipendio', 'income']]);
    expect(cleanDrafts({ transactions: [draft] }, '2026-12-08', kinds, 'EUR')[0]).toMatchObject(want);
  });
  // Audit del 24 dic 2026: i modelli economici a volte tolgono l'oggetto intorno all'elenco o scrivono il ragionamento.
  it.each([
    ['elenco senza oggetto', '```json\n[null, {"amount": 5, "merchant": "Bar"}, {"amount": 7, "merchant": "Taxi"}]\n```', 2],
    ['un movimento solo', 'Ecco: {"amount": 5, "merchant": "Bar"}', 1],
    ['ragionamento prima', '<think>forse {"amount": 9}</think>{"transactions": [{"amount": 5}]}', 1],
    ['nota di una fonte prima', 'Fonte [1] {"type": "expense", "amount": 5}', 1],
    ['controllo: come richiesto', 'Nota [1]: {"transactions": [{"amount": 5}, {"amount": 6}]}', 2],
  ])('risposta dell’AI: %s', async (_n, text, n) => {
    const [{ cleanDrafts }, { jsonFrom }] = [await import('../../worker/assistant'), await import('../../worker/ai')];
    expect(cleanDrafts(jsonFrom(text), '2026-12-24', new Map(), 'EUR')).toHaveLength(n);
  });
  // Audit del 22 dic 2026: «Sconto −5,00» letto come riga negativa diventava un articolo da 5 € in più.
  it.each([
    ['riga negativa e nessuno sconto', -5, 0, 5],
    ['riga negativa scritta come testo', '-5,00', null, 5],
    ['sconto già dato dall’AI: non si somma', -5, 5, 5],
  ])('scontrino: %s', async (_n, amount, discount, want) => {
    const { cleanLines } = await import('../../worker/assistant');
    const r = cleanLines([{ amount: 30, merchant: 'Riso' }, { amount, merchant: 'Sconto' }], discount, '2026-12-22', new Map(), 'EUR', true);
    expect(r.lines.map((x: { amount: number | null }) => x.amount)).toEqual([30]);
    expect(r.discount).toBe(want);
  });
});

describe('contabilità e dati (confronto fra quattro audit)', () => {
  it.each([
    // budget della categoria eliminata, budget della destinazione → budget della destinazione dopo
    ['U05 annuale verso nessun budget: resta annuale', { amount: 1_200_000, period: 'year' }, null, { amount: 1_200_000, period: 'year' }],
    ['U05 annuale verso annuale: si sommano', { amount: 1_200_000, period: 'year' }, { amount: 600_000, period: 'year' }, { amount: 1_800_000, period: 'year' }],
    ['U05 annuale verso mensile: la destinazione tiene il suo', { amount: 1_200_000, period: 'year' }, { amount: 100_000 }, { amount: 100_000, period: null }],
    ['U05 mensile verso annuale: la destinazione tiene il suo', { amount: 100_000 }, { amount: 1_200_000, period: 'year' }, { amount: 1_200_000, period: 'year' }],
    ['U05 controllo: mensile verso mensile si sommano', { amount: 100_000 }, { amount: 50_000 }, { amount: 150_000, period: null }],
  ])('%s', async (_n, gone, target, want) => {
    const g = await guest();
    const [a, b] = g.expense;
    expect((await g.put('/budgets', { category_id: a, ...gone })).status).toBe(200);
    if (target) expect((await g.put('/budgets', { category_id: b, ...target })).status).toBe(200);
    expect((await g.del(`/categories/${a}?into=${b}`)).status).toBe(200);
    expect(await g.db.prepare('SELECT amount, period FROM budgets WHERE category_id = ?').bind(b).first()).toEqual(want);
  });
  it.each([
    ['U07 conto con saldo', (g: Guest) => g.post('/accounts', { name: 'Banca', currency: 'EUR', initial_balance: 500 }), 1],
    ['U07 budget', (g: Guest) => g.put('/budgets', { category_id: '*', amount: 1_000_000 }), 1],
    ['U07 viaggio', (g: Guest) => g.post('/trips', { name: 'Bali', place: 'Bali', start_date: '2026-12-01', end_date: '2026-12-10' }), 1],
    ['U07 ricorrente', (g: Guest) => g.post('/recurring', { merchant: 'Palestra', period: 'month', every: 1, amount_eur: -30_000, status: 'confirmed' }), 1],
    ['U07 chiave AI', (g: Guest) => g.db.prepare("INSERT INTO ai_settings (user_id, enabled, gemini_key, updated_at) SELECT id, 1, 'k', '2026-01-01' FROM users").run(), 1],
    ['U07 controllo: davvero vuoto, si toglie', async () => {}, 0],
  ])('%s: il cron toglie un ospite di 10 giorni con la sessione attiva solo se è vuoto', async (_n, add, left) => {
    const g = await guest();
    await add(g);
    await g.db.prepare('UPDATE users SET created_at = ?').bind(new Date(Date.now() - 10 * 86400_000).toISOString()).run();
    await worker.scheduled({ cron: '0 1 * * *' } as never, env(g.db), ctx as never);
    expect((await g.db.prepare('SELECT COUNT(*) AS n FROM users').first<{ n: number }>())?.n).toBe(left);
  });
  it.each(['login', 'register-fresh'])('U16 le notifiche attivate da ospite restano all’ingresso nell’account (%s)', async (way) => {
    const db = memoryD1();
    const owner = await guest(db);
    if (way === 'login') expect((await owner.post('/register', { email: 'u16@example.com', password: 'password-u16-1' })).status).toBe(201);
    const g = await guest(db);
    const endpoint = 'https://web.push.apple.com/u16';
    expect((await g.post('/push/subscribe', { endpoint })).status).toBe(200);
    const r = way === 'login'
      ? await g.call('POST', '/login', { email: 'u16@example.com', password: 'password-u16-1' })
      : await g.call('POST', '/register', { email: 'u16b@example.com', password: 'password-u16-1', choice: 'fresh' });
    expect(r.status).toBeLessThan(300);
    const account = await db.prepare('SELECT id FROM users WHERE email IS NOT NULL ORDER BY created_at DESC LIMIT 1').first<{ id: string }>();
    expect(await db.prepare('SELECT user_id FROM push_subscriptions WHERE endpoint = ?').bind(endpoint).first()).toEqual({ user_id: account!.id });
  });
  // D14: un backup con il segno del canone sbagliato (+45 €) non fa registrare al cron un accredito.
  it.each([
    ['dal backup', 'backup'],
    ['già nel database', 'db'],
  ])('D14 la rata di una ricorrente con importo positivo %s resta una spesa (audit del 10 dic)', async (_n, way) => {
    const g = await guest();
    const main = g.boot.accounts[0].id;
    const due = new Date(Date.now() - 2 * 86400_000).toISOString().slice(0, 10);
    const row = { id: 'rec_d14', merchant: 'Palestra sintetica', period: 'month', every: 1, status: 'confirmed', last_date: due, auto_add: 1, account_id: main, amount_eur: 45_000, amount: 45_000, currency: 'EUR' };
    if (way === 'backup') {
      expect((await g.post('/backup/import/begin', { mode: 'merge', format: 'ledgy-backup', version: 1 })).status).toBe(200);
      expect((await g.post('/backup/import/chunk', { mode: 'merge', table: 'recurring', rows: [row], maps: { accounts: { [main]: main } } })).status).toBe(200);
      expect(await g.db.prepare('SELECT amount_eur, amount FROM recurring').first()).toEqual({ amount_eur: -45_000, amount: -45_000 });
    } else {
      await g.db.prepare(`INSERT INTO recurring (id, user_id, merchant, amount_eur, amount, currency, period, every, status, last_date, auto_add, account_id, created_at, updated_at)
        SELECT 'rec_d14', id, 'Palestra sintetica', 45000, 45000, 'EUR', 'month', 1, 'confirmed', ?, 1, ?, '2026-01-01', '2026-01-01' FROM users`).bind(due, main).run();
    }
    await worker.scheduled({ cron: '0 1 * * *' } as never, env(g.db), ctx as never);
    expect(await g.db.prepare("SELECT type, amount, amount_eur FROM transactions WHERE source = 'recurring'").first()).toEqual({ type: 'expense', amount: -45_000, amount_eur: -45_000 });
  });
  it('U31 U32 la rata registrata da Ledgy ha la natura della categoria; la spesa vera che la sostituisce resta da rivedere per il conto', async () => {
    const g = await guest();
    const cat = g.boot.categories.find((x: any) => x.kind === 'expense' && x.parent_id && x.nature) ?? g.boot.categories.find((x: any) => x.kind === 'expense' && x.parent_id
      && g.boot.categories.find((p: any) => p.id === x.parent_id)?.nature);
    const nature = cat.nature ?? g.boot.categories.find((p: any) => p.id === cat.parent_id).nature;
    const yesterday = new Date(Date.now() - 86400_000).toISOString().slice(0, 10);
    expect((await g.post('/recurring', { merchant: 'Netflix', period: 'month', every: 1, amount_eur: -12_000, status: 'confirmed', next_date: yesterday, auto_add: true, category_id: cat.id })).status).toBe(200);
    await worker.scheduled({ cron: '0 1 * * *' } as never, env(g.db), ctx as never);
    expect(await g.db.prepare("SELECT category_id, nature FROM transactions WHERE source = 'recurring'").first()).toEqual({ category_id: cat.id, nature });
    // Spesa vera arrivata dal telefono senza categoria e con il conto di ripiego da controllare.
    const id = (await g.post('/transactions', { amount: 12, currency: 'EUR' })).json.id;
    const { ARCHIVED_TARGET } = await import('../../worker/transactions');
    await g.db.prepare("UPDATE transactions SET merchant = 'Netflix', category_id = NULL, nature = NULL, status = 'review', review_reason = ? WHERE id = ?").bind(`${ARCHIVED_TARGET} · Categoria da scegliere`, id).run();
    const { replaceAutoTwin } = await import('../../worker/recurring');
    const userId = (await g.db.prepare('SELECT id FROM users').first<{ id: string }>())!.id;
    expect((await replaceAutoTwin(g.db, userId, id)).replaced).toBe(true);
    expect(await g.db.prepare('SELECT category_id, nature, status, review_reason FROM transactions WHERE id = ?').bind(id).first())
      .toEqual({ category_id: cat.id, nature, status: 'review', review_reason: ARCHIVED_TARGET });
  });
  it('U43 la natura si legge solo dalle categorie dell’account', async () => {
    const db = memoryD1();
    await db.prepare("INSERT INTO users (id, created_at) VALUES ('a', '2026-01-01'), ('b', '2026-01-01')").run();
    await db.prepare("INSERT INTO categories (id, user_id, name, kind, nature) VALUES ('casa', 'b', 'Casa', 'expense', 'must')").run();
    const { defaultNature } = await import('../../worker/transactions');
    expect([await defaultNature(db, 'a', 'casa'), await defaultNature(db, 'b', 'casa')]).toEqual([null, 'must']);
  });
  /** Spesa divisa in due quote e una spesa intera dello stesso negozio. */
  async function splitAndWhole(g: Guest, merchant: string) {
    const [a, b] = g.expense;
    const id = (await g.post('/transactions', { amount: 42, currency: 'EUR', merchant, category_id: a })).json.id;
    expect((await g.post(`/transactions/${id}/split`, { parts: [{ amount: 30, category_id: a }, { amount: 12, category_id: b }] })).status).toBe(200);
    const whole = (await g.post('/transactions', { amount: 10, currency: 'EUR', merchant, category_id: a })).json.id;
    const parts = async () => (await g.db.prepare('SELECT category_id FROM transactions WHERE split_group IS NOT NULL ORDER BY category_id').all<{ category_id: string }>()).results.map((r) => r.category_id);
    return { whole, parts, before: [a, b].sort() };
  }
  it('U37 «anche alle altre spese» non tocca le quote di una spesa divisa', async () => {
    const g = await guest();
    const s = await splitAndWhole(g, 'Pepito');
    const put = await g.put(`/transactions/${s.whole}`, { category_id: g.expense[2] });
    const r = await g.post('/transactions/recategorize', { merchant: 'Pepito', category_id: g.expense[2] });
    expect({ others: put.json.others, changed: r.json.changed, parts: await s.parts() }).toEqual({ others: 0, changed: 0, parts: s.before });
  });
  it('U39 «Applica al passato» non riscrive le quote di una spesa divisa', async () => {
    const g = await guest();
    const s = await splitAndWhole(g, 'Emporio');
    const rule = await g.post('/rules', { name: 'Emporio', definition: { conditions: [{ field: 'merchant', op: 'contains', value: 'emporio' }], actions: { category_id: g.expense[2] } } });
    const preview = (await g.post('/rules/preview', { definition: { conditions: [{ field: 'merchant', op: 'contains', value: 'emporio' }], actions: { category_id: g.expense[2] } } })).json;
    const applied = (await g.post(`/rules/${rule.json.id}/apply`, { after: 0 })).json;
    expect({ matched: preview.matched, changed: applied.changed, parts: await s.parts() }).toEqual({ matched: 1, changed: 1, parts: s.before });
  });
  it('U33 «Applica al passato» dà alla spesa la natura della categoria nuova', async () => {
    const g = await guest();
    const cats = g.boot.categories.filter((x: any) => x.kind === 'expense');
    const natureOf = (c: any): string | null => c.nature ?? (c.parent_id ? natureOf(cats.find((p: any) => p.id === c.parent_id)) : null);
    const kids = cats.filter((x: any) => x.parent_id && natureOf(x));
    const from = kids[0];
    const to = kids.find((x: any) => natureOf(x) !== natureOf(from));
    const id = (await g.post('/transactions', { amount: 9, currency: 'EUR', merchant: 'Locale', category_id: from.id })).json.id;
    const rule = await g.post('/rules', { name: 'Locale', definition: { conditions: [{ field: 'merchant', op: 'contains', value: 'locale' }], actions: { category_id: to.id } } });
    await g.post(`/rules/${rule.json.id}/apply`, { after: 0 });
    expect(await g.db.prepare('SELECT category_id, nature FROM transactions WHERE id = ?').bind(id).first()).toEqual({ category_id: to.id, nature: natureOf(to) });
  });
  it.each([['PHỞ 24'], ['phở 24'], ['ĐÀ NẴNG']])('U08 anteprima e «Applica al passato» trovano i negozi con lettere accentate fuori elenco (%s)', async (value) => {
    const g = await guest();
    await g.post('/transactions', { amount: 9, currency: 'EUR', merchant: 'Phở 24 Đà Nẵng', category_id: g.expense[0] });
    const preview = (await g.post('/rules/preview', { definition: { conditions: [{ field: 'merchant', op: 'contains', value }], actions: { category_id: g.expense[1] } } })).json;
    expect(preview.matched).toBe(1);
  });
  it('U34 costo del cambio di una spesa senza cambio: sconosciuto, non zero', async () => {
    const g = await guest();
    const userId = (await g.db.prepare('SELECT id FROM users').first<{ id: string }>())!.id;
    await g.db.prepare("INSERT INTO card_settings (user_id, card, currency, markup_bp, updated_at) VALUES (?, 'Visa', 'USD', 200, '2026-12-01')").bind(userId).run();
    const day = new Date().toISOString().slice(0, 10);
    const id = (await g.post('/transactions', { amount: 100, currency: 'USD', merchant: 'Bar' })).json.id;
    const missing = (await g.post('/transactions', { amount: 50_000, currency: 'IDR', merchant: 'Warung' })).json.id;
    const known = (await g.post('/transactions', { amount: 100_000, currency: 'IDR', merchant: 'Toko' })).json.id;
    await g.db.prepare("UPDATE transactions SET card = 'Visa'").run();
    await g.db.prepare('UPDATE transactions SET amount_eur = 0, fx_rate = NULL WHERE id = ?').bind(missing).run();
    expect([(await g.get(`/transactions/${missing}`)).json.fx_fee, (await g.get(`/transactions/${known}`)).json.fx_fee]).toEqual([null, 100]);
    void id;
    const fees = (await g.get(`/stats/fees?from=${day}&to=${new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10)}`)).json;
    expect(fees).toMatchObject({ fx: 100, fx_missing: 1, cards: [{ card: 'Visa', fx: 100, fx_missing: 1 }] });
  });
  it('U14 la notifica dice «superato» solo oltre il budget, come l’avviso nell’app', async () => {
    const { vi } = await import('vitest');
    const spinte = vi.fn(async () => new Response(null, { status: 201 }));
    vi.stubGlobal('fetch', spinte);
    try {
      const g = await guest();
      const userId = (await g.db.prepare('SELECT id FROM users').first<{ id: string }>())!.id;
      await g.db.prepare('UPDATE users SET features = ? WHERE id = ?').bind(JSON.stringify({ push_budget: true }), userId).run();
      expect((await g.post('/push/subscribe', { endpoint: 'https://web.push.apple.com/u14' })).status).toBe(200);
      const cat = g.expense[0];
      await g.put('/budgets', { category_id: '*', amount: 10_000 });
      await g.put('/budgets', { category_id: cat, amount: 10_000 });
      await g.post('/transactions', { amount: 10, currency: 'EUR', merchant: 'Bar', category_id: cat });
      const { budgetPush } = await import('../../worker/push');
      const sent = async () => (await g.db.prepare('SELECT dedupe FROM notify_queue ORDER BY dedupe').all<{ dedupe: string }>()).results.map((r) => r.dedupe.split(':').slice(2).join(':'));
      await budgetPush(env(g.db), userId);
      expect(await sent()).toEqual(['80']);
      await g.post('/transactions', { amount: 0.01, currency: 'EUR', merchant: 'Bar', category_id: cat });
      await budgetPush(env(g.db), userId);
      expect(await sent()).toEqual(['100', '80', cat]);
      // Due avvisi nati insieme, una spinta sola: con due il telefono ne mostrava anche uno generico in più (22 dic 2026).
      await new Promise((r) => setTimeout(r, 60)); // anche quella partita in sottofondo con la spesa
      expect(spinte).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('U25 con il nome dato da Apple Intelligence valgono le regole su valuta e importo della spesa vera', async () => {
    const g = await guest();
    const taxi = g.expense[3];
    const rule = { name: 'Bluebird in rupie', definition: { conditions: [{ field: 'merchant', op: 'contains', value: 'bluebird' }, { field: 'currency', op: 'equals', value: 'IDR' }], actions: { category_id: taxi } } };
    expect((await g.post('/rules', rule)).status).toBeLessThan(300);
    const url = new URL((await g.post('/capture/devices', { name: 'iPhone', platform: 'ios', method: 'shortcut' })).json.url).pathname.replace(/^\/api/, '');
    const r = (await g.post(url, { title: 'Card payment', text: 'Card payment\n\n90,000.00 IDR | PT ZQX ABADI | Card payment', can_hint: '1' })).json;
    expect(r.hint).toBeTruthy();
    expect((await g.post(`${url}/hint`, { capture_id: r.capture_id, merchant: 'Bluebird Taxi', category: '' })).json.status).toBe('ok');
    expect((await g.get(`/transactions/${r.transaction_id}`)).json.category_id).toBe(taxi);
  });
  it('U35 il saldo iniziale modificato si arrotonda ai decimali della valuta, come alla creazione', async () => {
    const g = await guest();
    const id = (await g.post('/accounts', { name: 'Rupie', currency: 'IDR', initial_balance: 1000.4 })).json.id;
    await g.put(`/accounts/${id}`, { initial_balance: 2000.6 });
    expect(await g.db.prepare('SELECT initial_balance FROM accounts WHERE id = ?').bind(id).first()).toEqual({ initial_balance: 2_001_000 });
  });
});

/** La prima istruzione che corrisponde a `punto`, da sola o dentro un batch, fa `invece` al posto suo (`go` la esegue). Restituisce come si toglie. */
function fermaA(db: D1Database, punto: RegExp, invece: (go: () => Promise<unknown>) => Promise<never>): () => void {
  const [prepare, batch] = [db.prepare, db.batch];
  const suoi = new WeakSet<object>();
  let prima = true;
  const forse = <T>(go: () => Promise<T>): Promise<T> => { if (!prima) return go(); prima = false; return invece(go); };
  const segna = (s: any): any => {
    suoi.add(s);
    const [bind, first, all, run] = [s.bind, s.first, s.all, s.run];
    return Object.assign(s, { bind: (...a: unknown[]) => segna(bind(...a)), first: (c?: string) => forse(() => first(c)), all: () => forse(all), run: () => forse(run) });
  };
  db.prepare = (sql: string) => { const s = prepare(sql); return punto.test(sql) ? segna(s) : s; };
  db.batch = ((list: D1PreparedStatement[]) => (list.some((s) => suoi.has(s)) ? forse(() => batch(list) as Promise<never>) : batch(list))) as typeof db.batch;
  return () => { db.prepare = prepare; db.batch = batch; };
}

/**
 * D1 che conta le query e i «giri» in fila: ogni query aspetta un poco (come il viaggio verso D1), e un giro nuovo
 * comincia solo quando nessuna query è in corso. Le query lanciate insieme (`Promise.all`, `batch`) fanno un giro solo.
 */
function countingD1(inner: D1Database) {
  const stats = { queries: 0, rounds: 0, sql: [] as string[] };
  let inFlight = 0;
  const run = async <T>(sql: string, go: () => Promise<T>): Promise<T> => {
    if (!inFlight) stats.rounds++;
    inFlight++;
    stats.queries++;
    stats.sql.push(sql.replace(/\s+/g, ' ').slice(0, 60));
    try { await new Promise((ok) => setTimeout(ok, 2)); return await go(); } finally { inFlight--; }
  };
  const wrap = (s: D1PreparedStatement, sql: string): D1PreparedStatement => ({
    bind: (...a: unknown[]) => wrap(s.bind(...a), sql),
    first: (col?: string) => run(sql, () => (col ? s.first(col) : s.first())),
    all: () => run(sql, () => s.all()),
    run: () => run(sql, () => s.run()),
    inner: s,
  }) as unknown as D1PreparedStatement;
  const db = {
    prepare: (sql: string) => wrap(inner.prepare(sql), sql),
    batch: (list: Array<{ inner: D1PreparedStatement }>) => run(`BATCH x${list.length}`, () => inner.batch(list.map((s) => s.inner))),
  } as unknown as D1Database;
  return { db, stats };
}

describe('«Salva spesa»: poche query in fila (8 dic 2026, salvataggio lento da Bali)', () => {
  it('spesa con negozio, categoria e conto: al massimo 5 giri verso D1 (prima 18), stessa riga salvata', async () => {
    const g = await guest();
    const { db, stats } = countingD1(g.db);
    const day = new Date().toISOString().slice(0, 10);
    // Cambio già in cache (come in produzione dopo la prima spesa del giorno): nessun fornitore esterno.
    await g.db.prepare('INSERT INTO fx_rates (date, currency, eur_per_unit, source) VALUES (?, ?, ?, ?)').bind(`${day}`, 'IDR', 0.00005, 'prova').run();
    const res = await worker.fetch(new Request('https://ledgy.test/api/transactions', {
      method: 'POST',
      headers: { cookie: g.cookie, 'content-type': 'application/json', origin: 'https://ledgy.test' },
      body: JSON.stringify({ type: 'expense', amount: 55000, currency: 'IDR', merchant: 'Warung Sari', category_id: g.expense[0], account_id: g.account, note: null, client_id: 'abcdefgh-1234', occurred_at: `${day}T12:00:00+08:00` }),
    }), { DB: db, GUEST_LIMITS: '1000,100000' } as never, ctx as never);
    expect(res.status).toBe(201);
    const t = (await g.get(`/transactions/${(await res.json() as { id: string }).id}`)).json;
    expect(t).toMatchObject({ amount: -55_000_000, amount_eur: -2750, fx_rate: 0.00005, merchant: 'Warung Sari', category_id: g.expense[0], account_id: g.account, status: 'confirmed' });
    expect(stats.rounds).toBeLessThanOrEqual(5);
    // Il dettaglio aperto dalla riga provvisoria del telefono (`attesa-<client_id>`) trova il movimento registrato.
    expect((await g.get('/transactions/attesa-abcdefgh-1234')).json.id).toBe(t.id);
  });
});

describe('sincronizzazione: poche query in fila (23 dic 2026, ogni salvataggio la aspetta)', () => {
  const sync = async (g: Awaited<ReturnType<typeof guest>>, since: unknown) => {
    const { db, stats } = countingD1(g.db);
    const later: Array<Promise<unknown>> = [];
    const res = await worker.fetch(new Request(`https://ledgy.test/api/sync?since=${since}`, { headers: { cookie: g.cookie } }),
      { DB: db, GUEST_LIMITS: '1000,100000' } as never, { waitUntil: (p: Promise<unknown>) => later.push(p), passThroughOnException() {} } as never);
    const rounds = stats.rounds;
    for (let i = 0; i < later.length; i++) await later[i];
    return { calls: stats.queries, status: res.status, json: await res.json() as { cursor: number; reset?: boolean; waiting?: boolean; changes: Record<string, Array<Record<string, unknown>>>; removed: Record<string, string[]>; rates: Record<string, number> }, rounds };
  };
  it('sessione, stato, righe: tre giri verso D1 (prima dodici) con più tabelle cambiate, una tolta e un conto in valuta', async () => {
    const g = await guest();
    const today = new Date().toISOString().slice(0, 10);
    await g.db.prepare('INSERT OR REPLACE INTO fx_rates (date, currency, eur_per_unit, source) VALUES (?, ?, ?, ?)').bind(today, 'IDR', 0.00005, 'prova').run();
    const { cursor } = (await sync(g, 0)).json;
    const acc = (await g.post('/accounts', { name: 'Rupie', currency: 'IDR' })).json.id;
    const tx = (await g.post('/transactions', { type: 'expense', amount: 5, currency: 'EUR', merchant: 'Bar', account_id: g.account, labels: ['gita'] })).json.id;
    const trip = (await g.post('/trips', { name: 'Giava', start_date: today, end_date: today })).json.id;
    await g.db.prepare('DELETE FROM trips WHERE id = ?').bind(trip).run();
    const r = await sync(g, cursor);
    expect(r.rounds).toBeLessThanOrEqual(3);
    expect(r.json.changes.accounts.map((a) => a.id)).toContain(acc);
    expect(r.json.changes.transactions).toEqual([expect.objectContaining({ id: tx, merchant: 'Bar', label_ids: expect.any(String) })]);
    expect(r.json.removed).toEqual({ trips: [trip] });
    expect(r.json.rates).toEqual({ IDR: 0.00005 });
    expect(r.json.reset).toBeUndefined();
  });
  // Il piano gratuito concede 50 chiamate a D1 per richiesta: cinque notifiche per volta da 25 chiamate le superavano, e
  // il tentativo rifiutato contava come fallito.
  it('con notifiche in coda e un abbonamento resta sotto le 50 chiamate a D1, e dice all’app di tornare', async () => {
    const g = await guest();
    await g.post('/capture/devices', { name: 'T', platform: 'android' });
    await g.post('/recurring', { merchant: 'Netflix', amount: 12, currency: 'EUR', period: 'month', every: 1, next_date: giorno(20) });
    for (let i = 0; i < 6; i++) {
      await g.db.prepare('INSERT INTO inbound_queue (token_hash, content_type, body, received_at) SELECT token_hash, ?, ?, ? FROM devices')
        .bind('application/json', JSON.stringify({ title: 'Banca', text: `Pagamento di ${i + 3},00 EUR presso Bottega ${i}. RRN 55555555555${i}` }), new Date().toISOString()).run();
    }
    const calls: number[] = [];
    let r = await sync(g, 0);
    for (let i = 0; i < 9 && r.json.waiting; i++) { calls.push(r.calls); r = await sync(g, r.json.cursor); }
    expect(calls).toHaveLength(6);
    // Una sola per volta: restano una ventina di chiamate per il budget da controllare e per la categoria chiesta all'AI.
    expect(Math.max(...calls)).toBeLessThanOrEqual(30);
    expect((await g.get('/transactions?limit=20')).json.items).toHaveLength(6);
  });
  it.each(['0', '-3', 'abc', '1e999', '999999999'])('cursore %s: si riscarica tutto, mai un errore', async (since) => {
    const r = await sync(await guest(), since);
    expect(r).toMatchObject({ status: 200, json: { reset: true, cursor: expect.any(Number) } });
  });
});

describe('audit Fable medio del 9 dic 2026', () => {
  const device = async (g: Awaited<ReturnType<typeof guest>>) => new URL((await g.post('/capture/devices', { name: 'T', platform: 'android' })).json.url).pathname.replace(/^\/api/, '');

  // F1: la data dopo «Rif.» valeva come riferimento della banca e il secondo caffè uguale del giorno spariva.
  it('F1 due pagamenti uguali nello stesso giorno con una data dopo «Rif.» sono due movimenti', async () => {
    const g = await guest();
    const path = await device(g);
    const text = 'Pagamento di 3,00 EUR presso BAR SPORT. Rif. operazione del 09-12-2026';
    await g.post(path, { title: 'Banca', text, posted_at: '2026-12-09 08:00:00' });
    const second = await g.post(path, { title: 'Banca', text, posted_at: '2026-12-09 16:30:00' });
    expect(second.json.status).not.toBe('duplicate');
    expect((await g.get('/transactions?limit=10')).json.items).toHaveLength(2);
  });

  // F2: rinominando un lettore cambiava solo la carta dei movimenti: la calibrazione del cambio restava sul vecchio
  // nome (persa) e la notifica dopo riprendeva la carta di prima dalla fonte imparata.
  it('F2 lettore rinominato: calibrazione e fonte imparata seguono il nome nuovo', async () => {
    const g = await guest();
    const path = await device(g);
    const p = await g.post('/capture/parsers', { name: 'Jago', app: 'jago', pattern: 'Bayar (?<currency>USD) (?<amount>[\\d.,]+) di (?<merchant>.+)' });
    const first = await g.post(path, { title: 'Jago', app: 'com.jago', text: 'Bayar USD 10.00 di AMAZON' });
    expect((await g.post('/cards/calibrate', { tx_id: first.json.transaction_id, charged: 9.2, currency: 'EUR' })).status).toBe(200);
    await g.post(`/capture/captures/${first.json.capture_id}/card`, { card: 'Jago' });
    expect((await g.put(`/capture/parsers/${p.json.id}`, { name: 'Jago Visa' })).status).toBe(200);
    const cards = (await g.get('/cards')).json.items as Array<{ name: string; fx: unknown }>;
    expect(cards.map((x) => x.name)).toEqual(['Jago Visa']);
    expect(cards[0].fx).toBeTruthy();
    const next = await g.post(path, { title: 'Jago', app: 'com.jago', text: 'Bayar USD 20.00 di AMAZON' });
    expect((await g.get(`/transactions/${next.json.transaction_id}`)).json.card).toBe('Jago Visa');
  });

  // Audit del 10 dic, D20: la chiave della fonte comprime gli spazi e mette in minuscolo anche le lettere accentate, la
  // ricerca nello storico no: la notifica scelta restava con la carta di prima.
  it.each(['Carta   Oro', 'ÉCOLE BANQUE', 'Carta Oro'])('«Usa questa carta» vale anche per la notifica scelta, titolo «%s»', async (title) => {
    const g = await guest();
    const path = await device(g);
    const first = await g.post(path, { title, app: 'com.revolut.revolut', text: 'Hai pagato 10,00 EUR a Uno', ref: `d20-${title}` });
    expect((await g.post(`/capture/captures/${first.json.capture_id}/card`, { card: 'Personale' })).status).toBe(200);
    expect((await g.get(`/transactions/${first.json.transaction_id}`)).json.card).toBe('Personale');
  });

  // Audit del 10 dic, D23: «Conferma i 2 pronti» contava anche l'importo ambiguo, che il server non conferma.
  it('«Conferma i pronti» conta solo quelli che il server conferma', async () => {
    const g = await guest();
    const path = await device(g);
    const amb = await g.post(path, { title: 'Banca', app: 'com.bank', text: 'Hai pagato 1.234 EUR a Ristorante Uno', ref: 'd23a' });
    const ok = await g.post(path, { title: 'Banca', app: 'com.bank', text: 'Hai pagato 12,00 EUR a Ristorante Due', ref: 'd23b' });
    await g.db.prepare("UPDATE transactions SET status = 'review', review_reason = 'Da controllare per regola' WHERE id = ?").bind(ok.json.transaction_id).run();
    const items = (await g.get('/transactions?status=review&limit=50')).json.items as Array<Parameters<typeof readyToConfirm>[0] & { id: string }>;
    expect(items.find((t) => t.id === amb.json.transaction_id)).toMatchObject({ review_reason: expect.stringContaining(AMBIGUOUS) });
    const ready = items.filter(readyToConfirm).map((t) => t.id);
    expect(ready).toEqual([ok.json.transaction_id]);
    expect((await g.post('/transactions/confirm-ready', { ids: items.map((t) => t.id) })).json.confirmed).toBe(ready.length);
  });

  // F13: la spesa «normale» al giorno divideva sempre per 90, anche con un bilancio cominciato 10 giorni prima.
  it('F13 viaggio: i giorni normali si contano sullo storico che c’è', async () => {
    const g = await guest();
    for (const day of ['2026-10-22', '2026-10-27', '2026-10-31']) await g.post('/transactions', { amount: 30, currency: 'EUR', merchant: 'Spesa', occurred_at: `${day}T12:00:00+08:00` });
    const trip = await g.post('/trips', { name: 'Lombok', start_date: '2026-11-01', end_date: '2026-11-05' });
    // 90 € in 10 giorni di storico: 9 € al giorno (prima 1 €).
    expect((await g.get(`/trips/${trip.json.id}`)).json.normal_per_day).toBe(9000);
  });

  // F5: il nome da tenere si tagliava a 80 caratteri mentre un negozio ne ha fino a 200: ne nascevano tre nomi.
  it('F5 unire negozi con un nome lungo tiene il nome intero', async () => {
    const g = await guest();
    const long = `Ristorante ${'N'.repeat(110)}`;
    await g.post('/transactions', { amount: 1, currency: 'EUR', merchant: long });
    await g.post('/transactions', { amount: 1, currency: 'EUR', merchant: 'Altro nome' });
    expect((await g.post('/merchants/merge', { into: long, names: ['Altro nome'] })).status).toBe(200);
    const names = (await g.get('/transactions?limit=10')).json.items.map((x: { merchant: string }) => x.merchant);
    expect(new Set(names)).toEqual(new Set([long]));
  });

  // Audit del 10 dic, D19: con 51 nomi il cinquantunesimo restava col nome di prima senza dirlo. Oltre il limite la
  // richiesta è rifiutata e non cambia niente; fino al limite si unisce tutto.
  it.each([[50, 200], [51, 400]])('unire %i nomi di negozi: risposta %i, mai una parte sola', async (n, status) => {
    const g = await guest();
    const names = Array.from({ length: n }, (_, i) => `Negozio ${String(i).padStart(2, '0')}`);
    for (const m of names) await g.post('/transactions', { amount: 1, currency: 'EUR', merchant: m });
    expect((await g.post('/merchants/merge', { into: names[0], names })).status).toBe(status);
    const left = new Set((await g.get('/transactions?limit=100')).json.items.map((x: { merchant: string }) => x.merchant));
    expect(left.size).toBe(status === 200 ? 1 : n);
  });
});

describe('audit Fable medio del 9 dic 2026: carte, coda, abbonamenti, regole, notifiche push, backup', () => {
  const uidOf = async (g: Guest) => (await g.get('/me')).json.id as string;
  it('F9 la carta scelta su un movimento catturato senza titolo né app resta sul movimento', async () => {
    const g = await guest();
    const u = await uidOf(g);
    const id = (await g.post('/transactions', { amount: 5, currency: 'EUR', merchant: 'Bar' })).json.id;
    await g.db.prepare(`INSERT INTO captures (id, user_id, received_at, text, hash, status, transaction_id) VALUES ('cap1', ?, '2026-12-09T01:00:00Z', 'Totale 5 EUR Bar', 'h', 'created', ?)`).bind(u, id).run();
    await g.db.prepare('UPDATE transactions SET capture_id = ? WHERE id = ?').bind('cap1', id).run();
    expect((await g.put(`/transactions/${id}`, { card: 'Visa 1234' })).status).toBe(200);
    expect((await g.db.prepare('SELECT card FROM transactions WHERE id = ?').bind(id).first<{ card: string }>())?.card).toBe('Visa 1234');
  });
  it('F12 F-N3 importi che non sono numeri veri: 400 su abbonamenti e budget', async () => {
    const g = await guest();
    const u = await uidOf(g);
    await g.db.prepare(`INSERT INTO recurring (id, user_id, merchant, amount_eur, period, status, created_at, updated_at) VALUES ('rec1', ?, 'Netflix', -9990, 'month', 'confirmed', 'x', 'x')`).bind(u).run();
    for (const amount_eur of [1e300, true, '5', [5]]) expect([amount_eur, (await g.put('/recurring/rec1', { amount_eur })).status]).toEqual([amount_eur, 400]);
    expect((await g.put('/recurring/rec1', { amount_eur: 8_000, currency: 'USD', amount: 1e300 })).status).toBe(400);
    expect((await g.db.prepare('SELECT amount_eur FROM recurring WHERE id = ?').bind('rec1').first<{ amount_eur: number }>())?.amount_eur).toBe(-9990);
    for (const bad of [{ amount: true }, { amount: [500_000] }, { amount: 0.4 }, { amount: '0' }, { amount: null, percent: true }]) {
      expect([bad, (await g.put('/budgets', { category_id: '*', ...bad })).status]).toEqual([bad, 400]);
    }
  });
  it('F13 una regola con etichette che non sono una lista resta spenta e non blocca le spese', async () => {
    const g = await guest();
    const u = await uidOf(g);
    const def = JSON.stringify({ conditions: [{ field: 'merchant', op: 'contains', value: 'bar' }], actions: { labels: 5 } });
    await g.db.prepare(`INSERT INTO rules (id, user_id, name, enabled, priority, definition, created_at, updated_at) VALUES ('r1', ?, 'Rotta', 1, 1, ?, 'x', 'x')`).bind(u, def).run();
    expect((await g.post('/transactions', { amount: 5, currency: 'EUR', merchant: 'Bar' })).status).toBe(201);
  });
  it('F14 rinominare una carta con lo stesso nome non toglie la calibrazione del cambio', async () => {
    const g = await guest();
    const u = await uidOf(g);
    await g.db.prepare(`INSERT INTO card_settings (user_id, card, currency, markup_bp, updated_at) VALUES (?, 'Visa', 'EUR', 150, 'x')`).bind(u).run();
    expect((await g.post('/cards/rename', { from: 'Visa', to: ' Visa ' })).status).toBe(200);
    expect((await g.db.prepare('SELECT markup_bp FROM card_settings WHERE card = ?').bind('Visa').first<{ markup_bp: number }>())?.markup_bp).toBe(150);
  });
  it('N5 «Disattiva» trova l’iscrizione anche se l’indirizzo è scritto in un’altra forma', async () => {
    const g = await guest();
    const raw = 'https://WEB.Push.Apple.com:443/abc';
    expect((await g.post('/push/subscribe', { endpoint: raw })).status).toBe(200);
    await g.post('/push/unsubscribe', { endpoint: raw });
    expect((await g.db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').first<{ n: number }>())?.n).toBe(0);
  });
  it('N4 la chiave di un avviso annuale o di un telefono fermo resta oltre i 30 giorni', async () => {
    const g = await guest();
    const u = await uidOf(g);
    const old = new Date(Date.now() - 60 * 86400_000).toISOString();
    for (const [id, kind, dedupe] of [['n1', 'budget', 'budget:2026:anno:cat'], ['n2', 'capture_silent', 'silent:iPhone:2026-10-01'], ['n3', 'budget', 'budget:2026-10:100']]) {
      await g.db.prepare('INSERT INTO notify_queue (id, user_id, kind, dedupe, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(id, u, kind, dedupe, 't', 'b', old).run();
    }
    const { dailyPush } = await import('../../worker/push');
    await dailyPush({ DB: g.db } as never);
    expect((await g.db.prepare('SELECT id FROM notify_queue ORDER BY id').all<{ id: string }>()).results.map((r) => r.id)).toEqual(['n1', 'n2']);
  });
  it('N2 un movimento del backup con valori impossibili non si scrive', async () => {
    const g = await guest();
    const base = { type: 'expense', currency: 'EUR', amount: -5_000, amount_eur: -5_000, occurred_at: '2026-11-02T10:00:00+08:00', status: 'confirmed', merchant: 'Bar', source: 'manual' };
    const rows = [{ ...base, id: 'ok1' }, { ...base, id: 'b1', occurred_at: '2026-02-31T10:00:00+08:00' }, { ...base, id: 'b2', amount: 1e300 },
      { ...base, id: 'b3', amount: 'abc' }, { ...base, id: 'b4', type: 'foo' }, { ...base, id: 'b5', currency: 'euro' }];
    await g.post('/backup/import/chunk', { mode: 'merge', table: 'transactions', rows });
    const ids = (await g.db.prepare("SELECT id FROM transactions WHERE merchant = 'Bar'").all<{ id: string }>()).results.map((r) => r.id.split('~')[0]);
    expect(ids).toEqual(['ok1']);
  });
});

describe('audit del 12 dic 2026, secondo giro: un gruppo con tante sottocategorie si elimina', () => {
  // D1 accetta al massimo 100 valori per istruzione. L'eliminazione legava l'elenco di gruppo e figlie in cinque
  // istruzioni: oltre 96 sottocategorie la categoria non si poteva più togliere (500). Ora le righe da spostare si
  // cercano con una sottoquery, quindi i valori legati sono sempre quattro.
  it('97 sottocategorie', async () => {
    const g = await guest();
    const group = (await g.post('/categories', { name: 'Gruppo grande', kind: 'expense' })).json.id as string;
    for (let i = 0; i < 97; i++) expect((await g.post('/categories', { name: `Figlia ${i}`, kind: 'expense', parent_id: group })).status).toBe(201);
    const into = g.expense[0];
    const kid = (await g.get('/bootstrap')).json.categories.find((x: any) => x.parent_id === group).id as string;
    expect((await g.post('/transactions', { amount: 12, currency: 'EUR', merchant: 'Bar', category_id: kid })).status).toBe(201);
    expect((await g.del(`/categories/${group}?into=${into}`)).status).toBe(200);
    const after = (await g.get('/bootstrap')).json.categories.map((x: any) => x.id);
    expect(after).not.toContain(group);
    expect(after).not.toContain(kid);
    expect((await g.get('/transactions?limit=5')).json.items[0].category_id).toBe(into);
  });
});

describe('audit del 12 dic 2026, terzo giro: un movimento che ha incontrato tante regole si apre', () => {
  // Stessa causa dei due casi del secondo giro: D1 accetta al massimo 100 valori per istruzione. Il dettaglio legava
  // l'intero elenco di `rule_ids`, quindi un movimento passato per molte regole (o arrivato da un backup scritto a
  // mano) rispondeva 500 e la schermata restava su «Caricamento…».
  it('101 regole sul movimento', async () => {
    const g = await guest();
    const id = (await g.post('/transactions', { amount: 7, currency: 'EUR', merchant: 'Bar', category_id: g.expense[0] })).json.id as string;
    const ids = Array.from({ length: 101 }, (_, i) => `rul_${i}`);
    await g.db.prepare('UPDATE transactions SET rule_ids = ? WHERE id = ?').bind(JSON.stringify(ids), id).run();
    const r = await g.get(`/transactions/${id}`);
    expect(r.status).toBe(200);
    expect(r.json.rules).toEqual([]);
  });
});

describe('audit del 12 dic 2026, secondo giro: valori ostili nei numeri di pagina', () => {
  // Un valore non valido è sempre 400 o un valore sano, mai 500: l'app tratta i 5xx come «server irraggiungibile»,
  // mostra l'avviso in alto e rimanda la stessa richiesta. `limit` era già protetto, `offset` no: «1e999» diventava
  // Infinity, passava il «|| 0» e D1 rifiutava l'OFFSET.
  it.each([
    ['notazione esponenziale', '1e999'],
    ['intero enorme', '9999999999999999999999'],
    ['oltre il massimo', '1e20'],
    ['negativo', '-5'],
    ['testo', 'abc'],
    ['con la virgola', '1.5'],
  ])('%s', async (_n, offset) => {
    const g = await guest();
    const r = await g.get(`/transactions?limit=5&offset=${encodeURIComponent(offset)}`);
    expect(r.status).toBe(200);
    expect(Number.isSafeInteger(r.json.offset)).toBe(true);
    expect(r.json.offset).toBeGreaterThanOrEqual(0);
  });
});

// 30 dic 2026, 230.000 richieste con valori a caso su tutte le rotte: due sole rispondevano «Errore interno».
it('Wallet irraggiungibile e un modello AI che non esiste hanno la loro risposta, mai un errore interno', async () => {
  const g = await guest();
  expect((await g.put('/ai', { gemini_model: false })).status).toBe(400);
  vi.stubGlobal('fetch', async () => { throw new TypeError('fetch failed'); });
  try {
    const r = await g.post('/import/wallet/prepare', { token: 'chiave-di-prova' });
    expect([r.status, r.json.error]).toEqual([502, 'Wallet non risponde. Riprova più tardi.']);
  } finally { vi.unstubAllGlobals(); }
});

describe('svuotamento con spese ancora in viaggio (caso 314, audit del 10 dic: D27)', () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `coda-${String(i).padStart(5, '0')}`);
  // Il server ricorda tutte le spese scartate, anche dopo un altro svuotamento: il loro invio arrivato dopo non le rimette.
  it.each([
    ['uno svuotamento', [['coda-314ab']], 'coda-314ab'],
    ['due svuotamenti, il secondo senza spese in coda', [['coda-314ab'], []], 'coda-314ab'],
    ['499 in coda', [ids(499)], ids(499).at(-1)!],
    ['500 in coda', [ids(500)], ids(500).at(-1)!],
    ['501 in coda', [ids(501)], ids(501).at(-1)!],
  ])('%s', async (_n, wipes, late) => {
    const g = await guest();
    for (const discard of wipes) expect((await g.post('/account/wipe-transactions', { confirm: 'SVUOTA', discard })).status).toBe(200);
    const r = await g.post('/transactions', { amount: 17, currency: 'EUR', merchant: 'Bar 314', client_id: late });
    expect(r.json.discarded).toBe(true);
    expect((await g.get('/transactions?limit=5')).json.items).toHaveLength(0);
  });
});

/**
 * Modifica scritta senza rete che arriva al server dopo una più recente (audit del 13 dic 2026, blocco 10): il PUT
 * porta il valore da cui partiva e il campo già cambiato da qualcun altro non si riscrive.
 */
describe('modifica vecchia e modifica recente sullo stesso campo (audit del 13 dic 2026)', () => {
  it.each([
    ['il campo è ancora quello di partenza', 'Palestra Cedro', 'Seconda in attesa'],
    ['il campo è già stato cambiato', 'Palestra Cedro 2026', 'Palestra Cedro 2026'],
  ])('%s', async (_n, adesso, atteso) => {
    const g = await guest();
    const tx = (await g.post('/transactions', { amount: 45, currency: 'EUR', merchant: 'Palestra Cedro', occurred_at: '2026-12-01 09:00' })).json;
    // La modifica online arrivata per prima.
    expect((await g.put(`/transactions/${tx.id}`, { merchant: adesso })).status).toBe(200);
    // Il PUT rimasto in volo, scritto quando il negozio era «Palestra Cedro».
    expect((await g.put(`/transactions/${tx.id}`, { merchant: 'Seconda in attesa', if_unchanged: { merchant: 'Palestra Cedro' } })).status).toBe(200);
    expect((await g.get(`/transactions/${tx.id}`)).json.merchant).toBe(atteso);
  });

  // Audit del 19 dic 2026 (C5b): le etichette scritte senza rete sostituivano quelle messe nel frattempo dall'altro
  // dispositivo. Con le etichette di partenza il server riporta solo aggiunte e rimozioni del telefono.
  it.each([
    ['il telefono aggiunge «Famiglia»', ['Base', 'Famiglia'], ['Base', 'Famiglia', 'Ufficio']],
    ['il telefono toglie «Base»', [], ['Ufficio']],
  ])('etichette: %s mentre il computer aggiungeva «Ufficio»', async (_n, telefono, attese) => {
    const g = await guest();
    const tx = (await g.post('/transactions', { amount: 11, currency: 'EUR', merchant: 'Bar', labels: ['Base'], occurred_at: '2026-12-01 09:00' })).json;
    expect((await g.put(`/transactions/${tx.id}`, { labels: ['Base', 'Ufficio'] })).status).toBe(200);
    expect((await g.put(`/transactions/${tx.id}`, { labels: telefono, if_unchanged: { labels: ['Base'] } })).status).toBe(200);
    expect([...(await g.get(`/transactions/${tx.id}`)).json.labels].sort()).toEqual(attese);
  });

  // Audit del 19 dic 2026 (C5): il confronto si faceva solo sulla riga letta, quindi la modifica dell'altro dispositivo
  // arrivata fra quella lettura e la scrittura veniva sovrascritta da quella vecchia.
  it.each(['merchant', 'note', 'card'] as const)('%s cambiato dall\u2019altro dispositivo durante la scrittura: resta il suo', async (campo) => {
    const g = await guest();
    const tx = (await g.post('/transactions', { amount: 11, currency: 'EUR', merchant: 'Base', note: 'Base', card: 'Base', occurred_at: '2026-12-01 09:00' })).json;
    // Il valore che il telefono aveva sotto gli occhi (la carta di una spesa scritta a mano parte vuota).
    const visto = (await g.db.prepare(`SELECT ${campo} AS v FROM transactions WHERE id = ?`).bind(tx.id).first<{ v: string | null }>())!.v;
    const batch = g.db.batch.bind(g.db);
    let prima = true;
    g.db.batch = (async (items: D1PreparedStatement[]) => {
      if (prima) { prima = false; expect((await g.put(`/transactions/${tx.id}`, { [campo]: 'Computer' })).status).toBe(200); }
      return batch(items);
    }) as typeof g.db.batch;
    const r = await g.put(`/transactions/${tx.id}`, { [campo]: 'Telefono', if_unchanged: { [campo]: visto } });
    g.db.batch = batch;
    expect([r.json.conflicts, await g.db.prepare(`SELECT ${campo} AS v FROM transactions WHERE id = ?`).bind(tx.id).first()]).toEqual([{ [campo]: 'Computer' }, { v: 'Computer' }]);
  });
});

describe('spesa eliminata dalla riga provvisoria senza la risposta del server (audit del 10 dic: D03)', () => {
  // Il telefono non sa se il server l'aveva registrata: DELETE /transactions/attesa-<codice> vale in entrambi i casi.
  it.each([
    ['arrivata prima dell’eliminazione', true],
    ['arrivata dopo l’eliminazione', false],
  ])('%s', async (_n, first) => {
    const g = await guest();
    const send = () => g.post('/transactions', { amount: 17, currency: 'EUR', merchant: 'Bar D03', client_id: 'persa-d03' });
    if (first) expect((await send()).status).toBe(201);
    expect((await g.del('/transactions/attesa-persa-d03')).status).toBe(200);
    if (!first) expect((await send()).json.discarded).toBe(true);
    expect((await g.get('/transactions?limit=5')).json.items).toHaveLength(0);
  });
  // La spesa vera che sostituisce una rata «Automatico» divisa ne eredita la divisione: «Elimina» dalla riga
  // provvisoria toglieva solo la prima quota e i soldi delle altre restavano nei saldi (audit del 13 dic 2026).
  it.each([[[30, 15]], [[15, 30]]])('rata divisa %s ereditata: «Elimina» non lascia quote', async (parti) => {
    const g = await guest();
    expect((await g.post('/recurring', { merchant: 'Palestra Cedro', period: 'month', every: 1, amount_eur: -45_000, status: 'confirmed', next_date: giorno(-2), auto_add: true })).status).toBe(200);
    await worker.scheduled({ cron: '0 1 * * *' } as never, env(g.db), ctx as never);
    const rata = (await g.db.prepare("SELECT id FROM transactions WHERE source = 'recurring'").first<{ id: string }>())!;
    expect((await g.post(`/transactions/${rata.id}/split`, { parts: parti.map((a, i) => ({ amount: a, category_id: g.expense[i] })) })).status).toBe(200);
    expect((await g.post('/transactions', { amount: 45, currency: 'EUR', merchant: 'Palestra Cedro', occurred_at: `${giorno(-1)} 11:00`, client_id: 'rata-divisa' })).json.replaced_auto).toBe(true);
    expect((await g.del('/transactions/attesa-rata-divisa')).status).toBe(200);
    expect((await g.get('/transactions?limit=10')).json.items).toHaveLength(0);
    expect((await g.get('/bootstrap')).json.accounts.reduce((s: number, a: any) => s + a.balance, 0)).toBe(0);
  });

  // Secondo giro: le due richieste insieme. Una si ferma appena prima di una sua scrittura e l'altra passa tutta in mezzo:
  // in qualunque ordine la spesa eliminata non resta.
  it.each([
    ['l’eliminazione passa mentre l’invio sta per scrivere la spesa', 'POST', /^\s*INSERT INTO transactions/],
    ['l’invio passa mentre l’eliminazione sta per scrivere il segno', 'DELETE', /INSERT OR IGNORE INTO capture_claims/],
  ] as Array<[string, 'POST' | 'DELETE', RegExp]>)('insieme: %s', async (_n, paused, at) => {
    const g = await guest();
    const send = (db: D1Database) => callWith(db, g.cookie, 'POST', '/transactions', { amount: 17, currency: 'EUR', merchant: 'Bar D03', client_id: 'insieme-d03' });
    const drop = (db: D1Database) => callWith(db, g.cookie, 'DELETE', '/transactions/attesa-insieme-d03');
    const other = paused === 'POST' ? drop : send;
    const r = await (paused === 'POST' ? send : drop)(pausingD1(g.db, at, () => other(g.db)));
    expect(r.status).toBeLessThan(300);
    expect((await g.get('/transactions?limit=5')).json.items).toHaveLength(0);
  });
});

const callWith = async (db: D1Database, cookie: string, method: string, path: string, json?: unknown) => {
  const r = await worker.fetch(new Request(`https://ledgy.test/api${path}`, {
    method, headers: { cookie, 'content-type': 'application/json', origin: 'https://ledgy.test' }, body: json === undefined ? undefined : JSON.stringify(json),
  }), env(db), ctx as never);
  return { status: r.status, json: await r.json().catch(() => null) as any };
};

/** D1 che, appena prima della prima istruzione che corrisponde a `at`, lascia passare `between` per intero. */
function pausingD1(inner: D1Database, at: RegExp, between: () => Promise<unknown>): D1Database {
  let done = false;
  const gate = async (sql: string) => { if (!done && at.test(sql)) { done = true; await between(); } };
  const wrap = (s: D1PreparedStatement, sql: string): D1PreparedStatement => ({
    bind: (...a: unknown[]) => wrap(s.bind(...a), sql),
    first: async (col?: string) => { await gate(sql); return col ? s.first(col) : s.first(); },
    all: async () => { await gate(sql); return s.all(); },
    run: async () => { await gate(sql); return s.run(); },
  }) as unknown as D1PreparedStatement;
  return {
    prepare: (sql: string) => wrap(inner.prepare(sql), sql),
    batch: (list: D1PreparedStatement[]) => Promise.all(list.map((x) => x.run())),
  } as unknown as D1Database;
}

describe('correzione del saldo con una spesa partita senza risposta (audit del 10 dic: D26)', () => {
  // Il telefono manda i codici delle spese in viaggio: già registrate (risposta solo in ritardo) il saldo le conta e si
  // corregge; non ancora arrivate, la correzione si ferma, altrimenti la differenza conterebbe due volte.
  it.each([
    ['già registrata, risposta in ritardo', true, 200, 100_000],
    ['non ancora arrivata al server', false, 409, 83_000],
  ])('%s', async (_n, arrived, status, balance) => {
    const g = await guest();
    expect((await g.post(`/accounts/${g.account}/adjust`, { balance: 100 })).status).toBe(200);
    if (arrived) expect((await g.post('/transactions', { amount: 17, currency: 'EUR', merchant: 'Bar D26', account_id: g.account, client_id: 'viaggio-d26' })).status).toBe(201);
    expect((await g.post(`/accounts/${g.account}/adjust`, { balance: 100, in_flight: ['viaggio-d26'] })).status).toBe(status);
    // Arrivata dopo il rifiuto: conta una volta sola.
    if (!arrived) expect((await g.post('/transactions', { amount: 17, currency: 'EUR', merchant: 'Bar D26', account_id: g.account, client_id: 'viaggio-d26' })).status).toBe(201);
    const acc = (await g.get('/bootstrap')).json.accounts.find((a: { id: string }) => a.id === g.account);
    expect(acc.balance).toBe(balance);
  });
});

describe('categorie spente (audit del 12 dic 2026, quarto giro)', () => {
  /** Il gruppo facoltativo «Famiglia e figli» nasce spento, con le sue sottocategorie. */
  async function catalog(g: Guest) {
    const items = (await g.get('/categories')).json.items as { id: string; name: string; kind: string; parent_id: string | null; archived: number }[];
    const group = items.find((x) => x.name === 'Famiglia e figli')!;
    return { items, group, child: items.find((x) => x.parent_id === group.id)!, open: items.find((x) => !x.parent_id && x.kind === 'expense' && !x.archived)! };
  }

  // L'interruttore sta solo sui gruppi: una figlia spenta sotto una madre accesa non si poteva più riaccendere.
  it('una sottocategoria spenta spostata sotto un gruppo acceso si riaccende', async () => {
    const g = await guest();
    const { group, child, open } = await catalog(g);
    expect(group.archived).toBe(1);
    expect((await g.put(`/categories/${child.id}`, { parent_id: open.id })).status).toBe(200);
    const after = (await catalog(g)).items.find((x) => x.id === child.id)!;
    expect(after.parent_id).toBe(open.id);
    expect(after.archived).toBe(0);
  });

  it('una sottocategoria non si accende lasciando la madre spenta', async () => {
    const g = await guest();
    const { child } = await catalog(g);
    expect((await g.post(`/categories/${child.id}/enabled`, { enabled: true })).status).toBe(400);
    expect((await catalog(g)).items.find((x) => x.id === child.id)!.archived).toBe(1);
  });

  it('creare una categoria con il nome di una spenta riaccende quella, con le figlie e la natura', async () => {
    const g = await guest();
    const { group, child } = await catalog(g);
    const before = (await g.get('/categories')).json.items as { id: string; nature: string | null }[];
    const nature = before.find((x) => x.id === group.id)!.nature;
    const r = await g.post('/categories', { name: 'Famiglia e figli', kind: 'expense' });
    expect(r.json.id).toBe(group.id);
    const items = (await catalog(g)).items.filter((x) => x.name === 'Famiglia e figli');
    expect(items.length).toBe(1);
    expect(items[0].archived).toBe(0);
    // Quinto giro: il gruppo tornava acceso con le sottocategorie ancora spente e senza più interruttore su di loro,
    // e la natura si azzerava (l'app non la manda nel POST).
    expect((await catalog(g)).items.find((x) => x.id === child.id)!.archived).toBe(0);
    expect(((await g.get('/categories')).json.items as { id: string; nature: string | null }[]).find((x) => x.id === group.id)!.nature).toBe(nature);
  });

  // Quinto giro: la spenta vinceva sull'accesa, quindi restavano due categorie accese con lo stesso nome.
  it('con una accesa dello stesso nome non si riaccende la spenta', async () => {
    const g = await guest();
    const { group, open } = await catalog(g);
    expect((await g.put(`/categories/${open.id}`, { name: 'Famiglia e figli' })).status).toBe(200);
    const r = await g.post('/categories', { name: 'Famiglia e figli', kind: 'expense' });
    expect(r.json.repeated).toBe(true);
    expect(r.json.id).toBe(open.id);
    expect((await catalog(g)).items.find((x) => x.id === group.id)!.archived).toBe(1);
  });

  it('una figlia non si riaccende dal PUT lasciando la madre spenta', async () => {
    const g = await guest();
    const { child } = await catalog(g);
    expect((await g.put(`/categories/${child.id}`, { archived: false })).status).toBe(400);
    expect((await catalog(g)).items.find((x) => x.id === child.id)!.archived).toBe(1);
  });
});

describe('minori smaltiti (audit del 12 dic 2026, quinto giro)', () => {
  // Un numero enorme diventava Infinity e D1 rifiutava il confronto con un 500: l'app lo legge come
  // «server irraggiungibile» e rimanda la richiesta all'infinito.
  it('«after» di /sync/full fuori scala non è un 500', async () => {
    const g = await guest();
    expect((await g.get('/sync/full?table=accounts&limit=5&after=1e999')).status).toBe(200);
  });

  // L'unica rotta che leggeva il corpo da sé: con «null» il primo campo dava un errore interno.
  it('il ripristino con corpo «null» è 400, non 500', async () => {
    const g = await guest();
    expect((await g.post('/backup/import/chunk', null as unknown as Record<string, unknown>)).status).toBe(400);
  });

  it('un preferito ripetuto resta uno solo e rifiuta un importo fuori scala', async () => {
    const g = await guest();
    const body = { name: 'Caffè', amount: 25000, currency: 'IDR', merchant: 'Warung' };
    const a = await g.post('/favorites', body);
    const b = await g.post('/favorites', body);
    expect(b.json.id).toBe(a.json.id);
    expect(((await g.get('/favorites')).json.items as unknown[]).length).toBe(1);
    const big = await g.post('/favorites', { name: 'Enorme', amount: 1e300, currency: 'EUR' });
    const saved = ((await g.get('/favorites')).json.items as { id: string; amount: number | null }[]).find((x) => x.id === big.json.id)!;
    expect(saved.amount).toBe(null);
  });
});

// Audit del 12 dicembre 2026 di Codex (casi G, S, T): una prova per causa, sulle rotte vere e sul D1 in memoria.
describe('audit del 12 dic di Codex', () => {
  const device = async (g: Guest) => new URL((await g.post('/capture/devices', { name: 'T', platform: 'android' })).json.url).pathname.replace(/^\/api/, '');
  const live = (g: Guest) => g.db.prepare('SELECT COUNT(*) AS n FROM transactions WHERE deleted_at IS NULL').first<{ n: number }>().then((r) => r!.n);

  // T1: con lo stesso riferimento della banca la chiave della variante era solo «valuta|importo», quindi due acquisti
  // diversi dello stesso importo (12 € in due negozi) avevano la stessa impronta e il terzo si perdeva in silenzio.
  it('T1 stesso riferimento, due pagamenti uguali in negozi diversi: nessuno si perde', async () => {
    const g = await guest();
    const path = await device(g);
    const send = (t: string) => g.post(path, { title: 'Banca', text: t });
    await send('Pagamento EUR 80,00 presso BAR SPORT Rif. 778899');
    await send('Pagamento EUR 12,00 presso BAR SPORT Rif. 778899');
    await send('Pagamento EUR 12,00 presso FARMACIA MIRO Rif. 778899');
    expect(await live(g)).toBe(3);
  });

  // Audit del 19 dic 2026 (T1), con i testi esatti: l'avviso provvisorio e la ricevuta definitiva hanno lo stesso
  // riferimento della banca, ma «Tech Store pending» non era lo stesso negozio di «Tech Store» e oltre i tre minuti
  // (dove non c'è più il confronto dei doppioni vicini) restavano due pagamenti. La finestra non c'entra e non cambia:
  // un altro acquisto dello stesso importo con un altro riferimento resta un altro acquisto.
  it.each([['pending', 181], ['pending', 600], ['processing', 600]])('T1 «%s» e poi «completed» dopo %i secondi: un pagamento solo', async (parola, secondi) => {
    const g = await guest();
    const path = await device(g);
    const quando = (s: number) => new Date(Date.UTC(2026, 11, 4, 2, 0, s)).toISOString();
    const manda = (ref: string, testo: string, s: number) => g.post(path, { ref, title: 'Banca Demo', text: testo, posted_at: quando(s) });
    await manda('d1', `Card payment of 80.00 EUR at Tech Store ${parola}. RRN 805300192745`, 0);
    expect((await manda('d2', 'Card payment of 80.00 EUR at Tech Store completed. RRN 805300192745', secondi)).json.status).toBe('duplicate');
    expect(await live(g)).toBe(1);
    expect((await manda('d3', 'Card payment of 80.00 EUR at Tech Store completed. RRN 805300199999', secondi + 60)).json.status).not.toBe('duplicate');
    expect(await live(g)).toBe(2);
  });

  // G7: la variante si prenotava soltanto; dopo l'unione di un ospite, un ripristino o i 30 minuti della prenotazione il
  // reinvio della stessa ricevuta diventava un secondo pagamento. Ora la notifica già registrata vale quanto la prenotazione.
  it('G7 la variante reinviata dopo la scadenza della prenotazione resta un pagamento solo', async () => {
    const g = await guest();
    const path = await device(g);
    const second = 'Pagamento EUR 45,00 presso BAR SPORT Rif. 112233';
    await g.post(path, { title: 'Banca', text: 'Pagamento EUR 30,00 presso BAR SPORT Rif. 112233' });
    await g.post(path, { title: 'Banca', text: second });
    expect(await live(g)).toBe(2);
    // Giorni dopo (prenotazione scaduta, o unione di un ospite, ripristino, pulizia dei 90 giorni).
    await g.db.prepare('DELETE FROM capture_claims').run();
    await g.db.prepare("UPDATE captures SET received_at = '2026-12-01T10:00:00Z'").run();
    await g.db.prepare("UPDATE transactions SET occurred_at = '2026-12-01 10:00', occurred_utc = '2026-12-01T10:00:00Z'").run();
    expect((await g.post(path, { title: 'Banca', text: second })).json.status).toBe('duplicate');
    expect(await live(g)).toBe(2);
  });

  // S2: con un conto archiviato la rata «Automatico» cercava i pagamenti su quel conto, non sul principale dove la
  // rata poi finisce: la spesa vera già registrata non la fermava e i 45 € si contavano due volte.
  // Il pagamento vero può stare sul conto principale (dove la rata finirebbe) o sul conto archiviato stesso, se è
  // arrivato prima dell'archiviazione (audit del 13 dic 2026: 90 € invece di 45).
  it.each([['sul conto principale', false], ['sul conto poi archiviato', true]])('S2 rata automatica su un conto archiviato, pagamento %s: la rata non si ripete', async (_n, suRiserva) => {
    const g = await guest();
    const acc = (await g.post('/accounts', { name: 'Riserva', currency: 'EUR' })).json.id;
    expect((await g.post('/recurring', { merchant: 'Palestra Cedro', period: 'month', every: 1, amount_eur: -45_000, status: 'confirmed', next_date: giorno(-2), auto_add: true, account_id: acc })).status).toBe(200);
    expect((await g.post('/transactions', { amount: 45, currency: 'EUR', merchant: 'Palestra Cedro', occurred_at: `${giorno(-2)} 11:00`, account_id: suRiserva ? acc : g.account })).status).toBe(201);
    expect((await g.put(`/accounts/${acc}`, { archived: true })).status).toBe(200);
    await worker.scheduled({ cron: '0 1 * * *' } as never, env(g.db), ctx as never);
    expect(await live(g)).toBe(1);
  });

  // Il pagamento vero diviso in due quote, con la seconda rinominata e spostata un'ora prima della testa: il gruppo
  // prendeva nome, giorno e conto dalla prima riga che arrivava dalla query, quindi il cron non lo riconosceva come
  // pagamento della rata e ne registrava un'altra (audit del 13 dic 2026: 90 € invece di 45).
  // Audit del 18 dic 2026: la stessa cosa succedeva pagando una quota in un'altra valuta (24 € + 420.000 Rp = 21 €):
  // il gruppo sommava i due importi originali (420.024) tenendo la valuta della testa, quindi l'importo non somigliava
  // piu' ai 45 € della rata.
  // Audit del 18 dic 2026, stessa causa vista da altri due lati: il pagamento diviso non somigliava piu' alla rata
  // perche' il gruppo era sbagliato. In valuta diversa (24 € + 420.000 Rp = 21 €) i due importi originali si sommavano
  // comunque, e il pagamento risultava di «420.024 EUR»; con una quota rinominata e spostata di giorni il gruppo
  // restava fuori dai filtri della query (negozio e date) e il pagamento risultava di 24 € invece di 45.
  it.each([['rinominata e spostata prima della testa', 'ora'], ['pagata in un\u2019altra valuta', 'valuta'], ['rinominata e spostata di sei giorni', 'giorni']])(
    'una quota %s non fa registrare una seconda rata', async (_n, come) => {
      const g = await guest();
      // Con l'importo originale (una rata creata dalla pagina Abbonamenti dopo qualche pagamento ce l'ha sempre) il
      // confronto avviene nella valuta originale, ed e' li' che la somma di due valute diverse non somigliava piu'.
      expect((await g.post('/recurring', { merchant: 'Palestra Cedro', period: 'month', every: 1, amount_eur: -45_000, status: 'confirmed', next_date: giorno(-2), auto_add: true, ...(come === 'valuta' ? { amount: 45_000, currency: 'EUR' } : {}) })).status).toBe(200);
      const tx = (await g.post('/transactions', { amount: 45, currency: 'EUR', merchant: 'Palestra Cedro', occurred_at: `${giorno(-2)} 09:00` })).json;
      expect((await g.post(`/transactions/${tx.id}/split`, { parts: [{ amount: 24 }, { amount: 21 }] })).status).toBe(200);
      const quota = (await g.db.prepare('SELECT id FROM transactions WHERE split_group IS NOT NULL AND abs(amount) = 21000').first<{ id: string }>())!;
      if (come === 'valuta') expect((await g.put(`/transactions/${quota.id}`, { amount: 420_000, currency: 'IDR' })).status).toBe(200);
      else if (come === 'giorni') expect((await g.put(`/transactions/${quota.id}`, { merchant: 'Abbigliamento', occurred_at: `${giorno(-8)} 09:00` })).status).toBe(200);
      else {
        expect((await g.put(`/transactions/${quota.id}`, { merchant: 'Lezione privata' })).status).toBe(200);
        await g.db.prepare('UPDATE transactions SET occurred_at = ?, occurred_utc = ? WHERE id = ?').bind(`${giorno(-2)}T08:00:00+08:00`, `${giorno(-2)}T00:00:00.000Z`, quota.id).run();
      }
      await worker.scheduled({ cron: '0 1 * * *' } as never, env(g.db), ctx as never);
      expect(await live(g)).toBe(2);
    });

  // S6 e S7: la testa della rata divisa era la prima riga in ordine di ora, non quella col codice `rec:` (bastava
  // spostare una quota di un'ora); e una rata divisa in più di dieci quote faceva rifiutare la spesa vera con un 400.
  it.each([['S6 quota spostata prima della testa', 2, false], ['S7 rata divisa in undici quote', 11, false],
    ['quota rinominata e spostata prima della testa', 2, true]])('%s: la spesa vera entra una volta sola', async (_n, parts, rinomina) => {
    const g = await guest();
    expect((await g.post('/recurring', { merchant: 'Palestra Cedro', period: 'month', every: 1, amount_eur: -45_000, status: 'confirmed', next_date: giorno(-2), auto_add: true })).status).toBe(200);
    await worker.scheduled({ cron: '0 1 * * *' } as never, env(g.db), ctx as never);
    const rate = (await g.db.prepare("SELECT id, user_id FROM transactions WHERE source = 'recurring'").first<{ id: string; user_id: string }>())!;
    // La rata divisa a mano: la quota col codice `rec:` resta, le altre arrivano prima in ordine di ora.
    const share = Math.round(45_000 / parts);
    await g.db.prepare('UPDATE transactions SET split_group = ?, amount = ?, amount_eur = ? WHERE id = ?')
      .bind(rate.id, -(45_000 - share * (parts - 1)), -(45_000 - share * (parts - 1)), rate.id).run();
    for (let i = 1; i < parts; i++) {
      await g.db.prepare(`INSERT INTO transactions (id, user_id, type, amount, currency, amount_eur, fx_rate, fx_date, occurred_at, occurred_utc, split_group, source, status, category_id, merchant, created_at, updated_at)
        SELECT ?1, user_id, type, ?2, currency, ?2, fx_rate, fx_date, ?5, ?6, ?3, source, status, category_id, ?4, created_at, updated_at FROM transactions WHERE id = ?3`)
        .bind(`q${i}`, -share, rate.id, rinomina ? 'Lezione privata' : 'Palestra Cedro', `${giorno(-2)} 08:00`, `${giorno(-2)}T08:00:00Z`).run();
    }
    const real = await g.post('/transactions', { amount: 45, currency: 'EUR', merchant: 'Palestra Cedro', occurred_at: `${giorno(-1)} 11:00` });
    expect(real.status).toBe(201);
    expect(await g.db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE deleted_at IS NULL AND source = 'recurring'").first<{ n: number }>().then((r) => r!.n)).toBe(0);
    expect(await g.db.prepare("SELECT SUM(amount) AS s FROM transactions WHERE deleted_at IS NULL AND type = 'expense'").first<{ s: number }>().then((r) => r!.s)).toBe(-45_000);
  });

  // S3: correggendo l'importo del lato senza cambio di un giroconto, l'altro lato perdeva il suo cambio e il suo
  // controvalore andava a zero: i soldi sparivano dal saldo.
  it('S3 il lato opposto di un giroconto tiene il suo cambio quando questo non ce l’ha', async () => {
    const g = await guest();
    const u = (await g.get('/me')).json.id;
    const row = (id: string, amount: number, eur: number, rate: number | null, status: string) => g.db
      .prepare(`INSERT INTO transactions (id, user_id, type, amount, currency, amount_eur, fx_rate, fx_date, occurred_at, occurred_utc, transfer_group, source, status, review_reason, created_at, updated_at)
        VALUES (?1, ?2, 'transfer', ?3, 'SGD', ?4, ?5, '2026-12-01', '2026-12-01 10:00', '2026-12-01T10:00:00Z', 'tg1', 'manual', ?6, ?7, 'x', 'x')`)
      .bind(id, u, amount, eur, rate, status, status === 'review' ? 'missing_fx' : null).run();
    await row('o1', -80_000, 0, null, 'review');
    await row('i1', 80_000, 56_000, 0.7, 'confirmed');
    expect((await g.put('/transactions/o1', { amount: 84 })).status).toBe(200);
    expect(await g.db.prepare('SELECT amount, amount_eur, fx_rate, status FROM transactions WHERE id = ?').bind('i1').first())
      .toEqual({ amount: 84_000, amount_eur: 58_800, fx_rate: 0.7, status: 'confirmed' });
  });
});

/** Un ospite con un telefono collegato e le funzioni per mandargli notifiche. */
async function conTelefono() {
  const g = await guest();
  const url: string = (await g.post('/capture/devices', { name: 'Telefono', platform: 'ios', method: 'shortcut' })).json.url;
  const token = url.split('/api/in/')[1];
  const sendRaw = (body: unknown) => worker.fetch(new Request(`https://ledgy.test/api/in/${token}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), env(g.db), ctx as never);
  const send = async (text: string) => (await sendRaw({ text, title: 'Banca' })).status;
  const coda = async () => (await g.db.prepare('SELECT COUNT(*) n FROM inbound_queue').first<{ n: number }>())!.n;
  const soldi = async () => (await g.db.prepare('SELECT COALESCE(SUM(amount), 0) s FROM transactions WHERE deleted_at IS NULL').first<{ s: number }>())!.s;
  return { ...g, send, sendRaw, coda, soldi };
}

// Audit del 13 dic 2026 di Codex, blocco 1: la coda delle notifiche arrivate mentre il database non rispondeva.
// Il guasto si simula con un trigger che fa fallire l'inserimento in `captures` lasciando funzionante `inbound_queue`,
// che è esattamente la condizione che riempie la coda.
describe('coda delle notifiche: nessuna spesa persa (audit del 13 dic 2026)', () => {
  const guasto = (db: D1Database) => db.prepare("CREATE TRIGGER guasto BEFORE INSERT ON captures BEGIN SELECT RAISE(ABORT, 'database giu'); END").run();
  const fine = (db: D1Database) => db.prepare('DROP TRIGGER guasto').run();

  it('il guasto che dura più di cinque tentativi non cancella le notifiche in coda', async () => {
    const g = await conTelefono();
    await guasto(g.db);
    for (const [n, rrn] of [[65, '111111111111'], [65, '222222222222'], [65, '333333333333']] as const) {
      expect(await g.send(`Hai pagato ${n},00 EUR presso Negozio ${rrn.slice(0, 3)}. RRN ${rrn}`)).toBe(202);
    }
    expect(await g.coda()).toBe(3);
    // Prima la voce spariva al quinto giro: `giveUp` falliva anche lui e il suo errore era ignorato.
    for (let i = 0; i < 6; i++) await drainInbound(env(g.db), ctx as never);
    expect(await g.coda()).toBe(3);
    await fine(g.db);
    for (let i = 0; i < 3; i++) await drainInbound(env(g.db), ctx as never);
    expect([await g.coda(), await g.soldi()]).toEqual([0, -195_000]);
  });

  it('una notifica che fa sempre fallire il server esce dalla coda come «non registrata»', async () => {
    const g = await conTelefono();
    expect(await g.send('Hai pagato 10,00 EUR presso Negozio Buono. RRN 444444444444')).toBe(200);
    // Il database funziona: dopo i tentativi la notifica resta visibile fra le ricevute e la coda va avanti.
    await g.db.prepare("INSERT INTO inbound_queue (token_hash, content_type, body, received_at, tries) SELECT token_hash, 'application/json', '{\"text\":\"\"}', '2026-12-13T10:00:00.000Z', 4 FROM devices LIMIT 1").run();
    for (let i = 0; i < 3; i++) await drainInbound(env(g.db), ctx as never);
    expect(await g.coda()).toBe(0);
  });

  // Audit del 18 dic 2026: la coda si leggeva sempre dalle prime righe per numero, quindi tredici notifiche di un
  // telefono che davano sempre errore tenevano ferme quelle buone dietro di loro per una quindicina di giri (il tempo
  // di esaurire i cinque tentativi di ognuna). Ora chi ha gia' fallito passa in fondo.
  it('una notifica che fallisce sempre non tiene ferme quelle dietro di lei', async () => {
    const g = await conTelefono();
    await g.db.prepare("CREATE TRIGGER veleno BEFORE INSERT ON captures WHEN NEW.text LIKE '%VELENO%' BEGIN SELECT RAISE(ABORT, 'database giu'); END").run();
    const h = (await g.db.prepare('SELECT token_hash h FROM devices LIMIT 1').first<{ h: string }>())!.h;
    const metti = (testo: string, quando: string) => g.db.prepare('INSERT INTO inbound_queue (token_hash, content_type, body, received_at) VALUES (?, ?, ?, ?)')
      .bind(h, 'application/json', JSON.stringify({ text: testo }), quando).run();
    for (let i = 0; i < 6; i++) await metti(`Hai pagato 1${i},00 EUR presso VELENO ${i}`, `2026-12-18T10:0${i}:00.000Z`);
    await metti('Hai pagato 7,00 EUR presso Negozio Buono', '2026-12-18T10:10:00.000Z');
    await metti('Hai pagato 8,00 EUR presso Altro Negozio', '2026-12-18T10:11:00.000Z');
    for (let i = 0; i < 8; i++) await drainInbound(env(g.db), ctx as never);
    expect(await g.soldi()).toBe(-15_000);
    await g.db.prepare('DROP TRIGGER veleno').run();
  });

  // Audit del 19 dic 2026 (C1, C1b): un secondo giro della coda riprendeva la riga che il primo stava ancora
  // registrando, riceveva «già vista» e la cancellava; poi il primo falliva, annullava movimento e ricevuta, e la
  // spesa non esisteva più da nessuna parte. Il secondo caso è lo stesso con la ricevuta già scritta e visibile.
  it.each([
    ['prima che la ricevuta sia scritta', /INSERT INTO captures \(id, user_id/],
    ['con la ricevuta già visibile', /SELECT 1 FROM recurring WHERE user_id/],
  ])('due giri insieme e un errore %s: la spesa resta', async (_nome, punto) => {
    const g = await conTelefono();
    const h = (await g.db.prepare('SELECT token_hash h FROM devices LIMIT 1').first<{ h: string }>())!.h;
    await g.db.prepare('INSERT INTO inbound_queue (token_hash, content_type, body, received_at) VALUES (?, ?, ?, ?)')
      .bind(h, 'application/json', JSON.stringify({ text: 'Hai pagato 9,00 EUR presso Negozio Lento', title: 'Banca' }), new Date().toISOString()).run();
    let fermo!: () => void, via!: () => void;
    const inPausa = new Promise<void>(r => { fermo = r; }), riparti = new Promise<void>(r => { via = r; });
    const rimetti = fermaA(g.db, punto, async () => { fermo(); await riparti; throw new Error('D1_ERROR: guasto di un momento'); });
    const primo = drainInbound(env(g.db), ctx as never);
    await inPausa;
    await drainInbound(env(g.db), ctx as never);
    via();
    await primo;
    rimetti();
    for (let i = 0; i < 3; i++) await drainInbound(env(g.db), ctx as never);
    expect([await g.coda(), await g.soldi()]).toEqual([0, -9_000]);
  });

  // Rischio rimasto dal 19 dic, verificato il 20: il Worker che registra viene interrotto (limite di CPU, istanza
  // spenta) e non esegue né l'annullamento né la fine del segno «in corso». Per 60 secondi chi riprova tiene la sua
  // copia; dopo, la spesa deve esistere una volta sola, ovunque sia caduta l'interruzione.
  // Interrotto prima del movimento o dopo la ricevuta andava già bene (provato il 20 dic); fra i due il movimento restava
  // senza ricevuta e, passato il minuto, il reinvio ne scriveva un secondo: −18 € invece di −9.
  it('Worker interrotto fra il movimento e la ricevuta: dopo il minuto di attesa la spesa c’è una volta sola', async () => {
    const punto = /INSERT INTO captures \(id, user_id/;
    const g = await conTelefono();
    const h = (await g.db.prepare('SELECT token_hash h FROM devices LIMIT 1').first<{ h: string }>())!.h;
    await g.db.prepare('INSERT INTO inbound_queue (token_hash, content_type, body, received_at) VALUES (?, ?, ?, ?)')
      .bind(h, 'application/json', JSON.stringify({ text: 'Hai pagato 9,00 EUR presso Negozio Lento', title: 'Banca' }), new Date().toISOString()).run();
    let fermo!: () => void;
    const inPausa = new Promise<void>(r => { fermo = r; });
    // Mai una risposta: il Worker non c'è più.
    const rimetti = fermaA(g.db, punto, () => { fermo(); return new Promise<never>(() => {}); });
    void drainInbound(env(g.db), ctx as never);
    await inPausa;
    rimetti();
    // Subito: un altro giro non la dà per fatta e non la registra due volte.
    await drainInbound(env(g.db), ctx as never);
    expect(await g.coda()).toBe(1);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 61_000);
      for (let i = 0; i < 3; i++) await drainInbound(env(g.db), ctx as never);
      const attivi = (await g.db.prepare('SELECT COUNT(*) n FROM transactions WHERE deleted_at IS NULL').first<{ n: number }>())!.n;
      expect([await g.coda(), await g.soldi(), attivi]).toEqual([0, -9_000, 1]);
    } finally { vi.useRealTimers(); }
  });

  it('un giro lento non cancella la notifica che ha ereditato il suo numero', async () => {
    const g = await conTelefono();
    const row = await g.db.prepare('SELECT token_hash h FROM devices LIMIT 1').first<{ h: string }>();
    const put = (body: string, when: string) => g.db.prepare('INSERT INTO inbound_queue (token_hash, content_type, body, received_at) VALUES (?, ?, ?, ?)')
      .bind(row!.h, 'application/json', body, when).run();
    await put(JSON.stringify({ text: 'Hai pagato 10,00 EUR presso Negozio A. RRN 777777777777' }), '2026-12-13T10:00:00.000Z');
    const a = await g.db.prepare('SELECT id FROM inbound_queue').first<{ id: number }>();
    // Mentre il giro registra A, un secondo giro la toglie dalla coda e arriva B, che riprende lo stesso numero
    // perché `id` è il rowid. Il trigger fa accadere le due cose proprio in mezzo all'elaborazione.
    await g.db.prepare(`CREATE TRIGGER sorpasso AFTER INSERT ON captures BEGIN
        DELETE FROM inbound_queue WHERE id = ${a!.id};
        INSERT INTO inbound_queue (token_hash, content_type, body, received_at)
          VALUES ('${row!.h}', 'application/json', '{"text":"Hai pagato 30,00 EUR presso Negozio B. RRN 888888888888"}', '2026-12-13T10:05:00.000Z');
      END`).run();
    await drainInbound(env(g.db), ctx as never);
    await g.db.prepare('DROP TRIGGER sorpasso').run();
    const b = await g.db.prepare('SELECT id, received_at FROM inbound_queue').first<{ id: number; received_at: string }>();
    // Prima il giro lento cancellava per solo id e si portava via B, mai registrata.
    expect([b?.id, b?.received_at]).toEqual([a!.id, '2026-12-13T10:05:00.000Z']);
    await drainInbound(env(g.db), ctx as never);
    expect([await g.coda(), await g.soldi()]).toEqual([0, -40_000]);
  });
});

describe('backup «Aggiungi»: una spesa divisa a cavallo dei blocchi (audit del 13 dic 2026)', () => {
  const spesa = (id: string, amount: number, extra: Record<string, unknown> = {}) => ({
    id, type: 'expense', amount, currency: 'EUR', amount_eur: amount, fx_rate: 1, occurred_at: '2026-12-02T10:00:00.000Z',
    status: 'confirmed', merchant: id, source: 'manual', ...extra,
  });

  // Il client manda il backup a blocchi di 200 righe e il server salta le quote di una divisione che l'account ha
  // già. Finché bastava che la testa fosse nel database, la testa inserita dal blocco prima faceva saltare la sua
  // stessa quota: i 20 € sparivano e nemmeno ripetere «Aggiungi» li recuperava.
  it.each([
    ['le due righe a cavallo del confine', (t: Record<string, unknown>[], a: Record<string, unknown>, b: Record<string, unknown>) => t.splice(199, 0, a, b)],
    ['la quota in fondo, lontana dalla testa', (t: Record<string, unknown>[], a: Record<string, unknown>, b: Record<string, unknown>) => { t.unshift(a); t.push(b); }],
  ])('%s: la divisione entra tutta nell’account vuoto', async (_nome, metti) => {
    const { chunksFor } = await import('../../shared/restore');
    const g = await guest();
    const righe: Record<string, unknown>[] = [];
    for (let i = 0; i < 210; i++) righe.push(spesa(`tx_p${i}`, -1000, { account_id: g.account, category_id: g.expense[0] }));
    metti(righe,
      spesa('tx_testa', -60_000, { account_id: g.account, category_id: g.expense[0], split_group: 'tx_testa' }),
      spesa('tx_quota', -20_000, { account_id: g.account, category_id: g.expense[0], split_group: 'tx_testa' }));

    await g.post('/backup/import/begin', { mode: 'merge', format: 'ledgy', version: 1 });
    const maps: Record<string, Record<string, string>> = {};
    for (const part of chunksFor('transactions', righe)) {
      const r = await g.post('/backup/import/chunk', { mode: 'merge', table: 'transactions', rows: part, maps });
      if (r.json?.map) maps.transactions = { ...(maps.transactions ?? {}), ...r.json.map };
    }
    const tot = await g.db.prepare('SELECT COUNT(*) n, COALESCE(SUM(amount),0) s FROM transactions WHERE deleted_at IS NULL').first<{ n: number; s: number }>();
    expect([tot!.n, tot!.s]).toEqual([212, -290_000]);
  });

  // Audit del 19 dic 2026 (S04, S12): i due lati di un giroconto viaggiano nello stesso blocco, e un lato che l'account
  // ha eliminato non fa entrare l'altro da solo.
  it.each([
    ['l’invio si ferma dopo il primo blocco', false],
    ['arriva un lato solo, lo si elimina e si ripete «Aggiungi»', true],
  ])('giroconto a cavallo dei blocchi, %s: mai un lato solo', async (_nome, elimina) => {
    const { chunksFor } = await import('../../shared/restore');
    const g = await guest();
    const righe: Record<string, unknown>[] = [];
    for (let i = 0; i < 199; i++) righe.push(spesa(`tx_p${i}`, -1000, { account_id: g.account, category_id: g.expense[0] }));
    const lato = (id: string, amount: number) => spesa(id, amount, { type: 'transfer', account_id: g.account, transfer_group: 'giro_1' });
    righe.push(lato('tx_esce', -65_000), lato('tx_entra', 65_000));
    const manda = (rows: Record<string, unknown>[]) => g.post('/backup/import/chunk', { mode: 'merge', table: 'transactions', rows, maps: {} });
    await g.post('/backup/import/begin', { mode: 'merge', format: 'ledgy', version: 1 });
    const blocchi = chunksFor('transactions', righe);
    if (elimina) {
      await manda([righe[199]]);
      expect((await g.del('/transactions/tx_esce')).status).toBe(200);
      for (const part of blocchi) await manda(part);
    } else await manda(blocchi[0]);
    const giro = await g.db.prepare("SELECT COALESCE(SUM(amount), 0) AS s FROM transactions WHERE type = 'transfer' AND deleted_at IS NULL").first<{ s: number }>();
    expect(giro!.s).toBe(0);
  });

  // Quando la divisione nell'account vale meno di quella del file (una quota persa da un'importazione finita male),
  // «Aggiungi» la rimette: prima bastava che la testa ci fosse e la quota non tornava più.
  // Anche quando la testa ha un id esterno (una spesa scritta nell'app, `app:<codice>`): prima «già nota per id
  // esterno» valeva «l'account ha il pagamento intero» (audit del 19 dic 2026, S28).
  it.each([['senza id esterno', null], ['con l’id esterno dell’app, da un altro profilo', 'app:cena']])('un «Aggiungi» ripetuto recupera la quota che manca (testa %s)', async (_n, esterno) => {
    const { chunksFor } = await import('../../shared/restore');
    const g = await guest();
    const righe = [
      spesa('tx_testa', -60_000, { account_id: g.account, category_id: g.expense[0], split_group: 'tx_testa', external_id: esterno }),
      spesa('tx_quota', -20_000, { account_id: g.account, category_id: g.expense[0], split_group: 'tx_testa' }),
    ];
    // Il file viene da un altro profilo, che ha ancora quelle righe: qui gli id cambiano e la testa si ritrova dall'id esterno.
    if (esterno) await (await guest(g.db)).post('/backup/import/chunk', { mode: 'merge', table: 'transactions', rows: righe, maps: {} });
    await g.post('/backup/import/begin', { mode: 'merge', format: 'ledgy', version: 1 });
    // Primo giro: arriva solo la testa (l'importazione di prima si era fermata lì).
    await g.post('/backup/import/chunk', { mode: 'merge', table: 'transactions', rows: [righe[0]], maps: {} });
    for (const part of chunksFor('transactions', righe)) await g.post('/backup/import/chunk', { mode: 'merge', table: 'transactions', rows: part, maps: {} });
    const tot = await g.db.prepare('SELECT COUNT(*) n, COALESCE(SUM(amount),0) s FROM transactions WHERE deleted_at IS NULL AND user_id = ?').bind(g.user).first<{ n: number; s: number }>();
    expect([tot!.n, tot!.s]).toEqual([2, -80_000]);
  });

  // Il rovescio della stessa regola (caso 333/G1): la spesa che l'account ha già intera non si gonfia con le quote
  // del file, e un secondo «Aggiungi» non aggiunge niente.
  // Audit del 19 dic 2026: il valore del gruppo nel file contava anche una quota eliminata prima di ridividere (50 + 30
  // più i 20 cancellati = 100 contro gli 80 dell'account), e una quota cambiata di valuta si sommava com'era: in tutti
  // e due i casi la quota da 30 si aggiungeva alla spesa intera (110 € invece di 80).
  it.each([
    ['divisa 60+20', [[-60_000], [-20_000]]],
    ['ridivisa 50+30 dopo aver eliminato una quota da 20', [[-50_000], [-20_000, { deleted_at: '2026-12-03T10:00:00.000Z' }], [-30_000]]],
    ['ridivisa 50 € + 600.000 Rp', [[-50_000], [-600_000_000, { currency: 'IDR', amount_eur: -30_000, fx_rate: 0.00005 }]]],
  ] as Array<[string, Array<[number, Record<string, unknown>?]>]>)('la spesa che l’account ha già intera resta di 80 € (nel file: %s)', async (_n, quote) => {
    const { chunksFor } = await import('../../shared/restore');
    const g = await guest();
    const prima = await g.post('/transactions', { amount: 80, currency: 'EUR', merchant: 'Cena', occurred_at: '2026-12-02 10:00:00' });
    const id = prima.json.id as string;
    const righe = quote.map(([importo, extra], i) => spesa(i ? `tx_quota${i}` : id, importo, { account_id: g.account, category_id: g.expense[0], split_group: id, merchant: 'Cena', ...extra }));
    await g.post('/backup/import/begin', { mode: 'merge', format: 'ledgy', version: 1 });
    for (let giro = 0; giro < 2; giro++) {
      for (const part of chunksFor('transactions', righe)) await g.post('/backup/import/chunk', { mode: 'merge', table: 'transactions', rows: part, maps: {} });
    }
    const tot = await g.db.prepare('SELECT COUNT(*) n, COALESCE(SUM(amount),0) s FROM transactions WHERE deleted_at IS NULL').first<{ n: number; s: number }>();
    expect([tot!.n, tot!.s]).toEqual([1, -80_000]);
  });
});

describe('saldi iniziali fra due profili (audit del 13 dic 2026)', () => {
  const aggiungi = async (g: { call: (m: string, p: string, j?: unknown) => Promise<{ json: any }> }, file: Record<string, unknown[]>) => {
    await g.call('POST', '/backup/import/begin', { mode: 'merge', format: 'ledgy', version: 1 });
    const maps: Record<string, Record<string, string>> = {};
    for (const t of ['accounts', 'transactions']) {
      const r = await g.call('POST', '/backup/import/chunk', { mode: 'merge', table: t, rows: file[t], maps });
      if (r.json?.map) maps[t] = r.json.map;
    }
  };

  // L'apertura che il conto di B ha preso dal conto di A tornava indietro a ogni giro: il file di B la riportava in A,
  // dove quei soldi c'erano già, e il saldo cresceva di 100 € per volta.
  it.each([
    ['B parte da zero', 0, 83_000],
    ['B ha una sua apertura di 200', 200, 283_000],
  ])('%s: il backup che torna al profilo di partenza non raddoppia l’apertura', async (_nome, apertura, atteso) => {
    const db = memoryD1();
    const A = await guest(db);
    const B = await guest(db);
    const accA = (await A.post('/accounts', { name: 'Banca Alfa', currency: 'EUR', initial_balance: 100 })).json;
    await A.post('/transactions', { amount: 10, currency: 'EUR', merchant: 'Spesa A', account_id: accA.id, occurred_at: '2026-12-01 10:00:00' });
    const accB = (await B.post('/accounts', { name: 'Banca Alfa', currency: 'EUR', initial_balance: apertura })).json;

    await aggiungi(B, { accounts: await tableRows(db, 'accounts', A.user), transactions: await tableRows(db, 'transactions', A.user) });
    await B.post('/transactions', { amount: 7, currency: 'EUR', merchant: 'Spesa B', account_id: accB.id, occurred_at: '2026-12-02 10:00:00' });
    expect(await B.saldo('Banca Alfa')).toBe(atteso);
    await aggiungi(A, { accounts: await tableRows(db, 'accounts', B.user), transactions: await tableRows(db, 'transactions', B.user) });
    expect(await A.saldo('Banca Alfa')).toBe(atteso);
  });

  // Audit del 19 dic 2026: dopo il primo «Aggiungi» il conto dell'account porta il segno di aver assorbito quello del
  // file, ma lo si ritrovava solo per nome. Rinominato, lo stesso file creava un secondo conto con l'apertura intera.
  // Stesso giorno (S21, S22): con un'apertura di zero il segno non si scriveva affatto, e il collegamento a Wallet del
  // conto assorbito si perdeva, quindi la stessa banca reimportata apriva un secondo conto.
  it.each([
    ['con le aperture (290 €, non 390)', 100, 200, 290_000],
    ['senza aperture e con il conto di Wallet', 0, 0, -10_000],
  ])('lo stesso file aggiunto di nuovo dopo aver rinominato il conto, %s: resta un conto solo', async (_n, aperturaA, aperturaB, atteso) => {
    const db = memoryD1();
    const A = await guest(db);
    const accA = (await A.post('/accounts', { name: 'Alfa', currency: 'EUR', initial_balance: aperturaA })).json;
    await db.prepare("UPDATE accounts SET external_id = 'wallet:alfa' WHERE id = ?").bind(accA.id).run();
    await A.post('/transactions', { amount: 10, currency: 'EUR', merchant: 'Spesa A', account_id: accA.id, occurred_at: '2026-12-01 10:00:00' });
    const file = { accounts: await tableRows(db, 'accounts', A.user), transactions: await tableRows(db, 'transactions', A.user) };
    const B = await guest(db);
    const accB = (await B.post('/accounts', { name: 'Alfa', currency: 'EUR', initial_balance: aperturaB })).json;
    await aggiungi(B, file);
    expect(await B.saldo('Alfa')).toBe(atteso);
    await B.put(`/accounts/${accB.id}`, { name: 'Corrente' });
    await aggiungi(B, file);
    const suoi = (await B.get('/bootstrap')).json.accounts as { name: string; balance: number }[];
    expect(suoi.filter((x) => x.balance).map((x) => [x.name, x.balance])).toEqual([['Corrente', atteso]]);
    expect(suoi.some((x) => x.name === 'Alfa')).toBe(false);
    expect((await db.prepare('SELECT external_id AS e FROM accounts WHERE id = ?').bind(accB.id).first<{ e: string }>())!.e.split(' ')).toContain('wallet:alfa');
  });

  // Unendo i profili, due conti che sono lo stesso conto reale (stesso codice Wallet) hanno una sola apertura, anche
  // quando nell'ospite il conto ha cambiato nome (audit del 19 dic 2026: restava un secondo conto, 920 € in tutto).
  it.each([['con lo stesso nome', null], ['rinominato nell’ospite', 'Cedro personale']])('lo stesso conto Wallet importato nei due profili, %s, resta un conto da 420 €', async (_n, nuovoNome) => {
    const db = memoryD1();
    const A = await guest(db);
    await A.post('/register', { email: 'a@test.it', password: 'password123' });
    const metti = async (g: Awaited<ReturnType<typeof guest>>) => {
      const acc = (await g.post('/accounts', { name: 'Banca Cedro', currency: 'EUR', initial_balance: 500 })).json;
      await db.prepare("UPDATE accounts SET external_id = 'wallet:cedro' WHERE id = ?").bind(acc.id).run();
      const tx = (await g.post('/transactions', { amount: 80, currency: 'EUR', merchant: 'Spesa Wallet', account_id: acc.id, occurred_at: '2026-12-01 10:00:00' })).json;
      await db.prepare("UPDATE transactions SET external_id = 'wallet:tx1' WHERE id = ?").bind(tx.id).run();
    };
    await metti(A);
    const B = await guest(db);
    await metti(B);
    if (nuovoNome) await B.put(`/accounts/${((await B.get('/bootstrap')).json.accounts as { id: string; name: string }[]).find((x) => x.name === 'Banca Cedro')!.id}`, { name: nuovoNome });
    expect((await B.post('/login', { email: 'a@test.it', password: 'password123', choice: 'merge' })).status).toBe(200);
    expect(((await B.get('/bootstrap')).json.accounts as { name: string; balance: number }[]).filter((x) => x.balance).map((x) => [x.name, x.balance])).toEqual([['Banca Cedro', 420_000]]);
  });

  // Rischio rimasto dal 19 dic, verificato il 20: due conti di Wallet diversi che si chiamano allo stesso modo (codici
  // diversi) non sono lo stesso conto. Per nome si univano, e l'account restava con un conto solo che era tutti e due.
  it.each([['con «Aggiungi»', 'file'], ['entrando nell’account', 'unione']])('due conti di Wallet diversi con lo stesso nome, %s: restano due conti', async (_n, modo) => {
    const db = memoryD1();
    const A = await guest(db);
    await A.post('/register', { email: 'a@test.it', password: 'password123' });
    const metti = async (g: Awaited<ReturnType<typeof guest>>, codice: string, apertura: number) => {
      const acc = (await g.post('/accounts', { name: 'Contanti viaggio', currency: 'EUR', initial_balance: apertura })).json;
      await db.prepare('UPDATE accounts SET external_id = ? WHERE id = ?').bind(`wallet:${codice}`, acc.id).run();
    };
    await metti(A, 'uno', 100);
    const B = await guest(db);
    await metti(B, 'due', 300);
    if (modo === 'file') await aggiungi(A, { accounts: await tableRows(db, 'accounts', B.user), transactions: [] });
    else expect((await B.post('/login', { email: 'a@test.it', password: 'password123', choice: 'merge' })).status).toBe(200);
    const chi = modo === 'file' ? A : B;
    const conti = ((await chi.get('/bootstrap')).json.accounts as { name: string; balance: number }[]).filter((x) => x.name === 'Contanti viaggio').map((x) => x.balance).sort((x, y) => x - y);
    expect(conti).toEqual([100_000, 300_000]);
  });

  // Audit del 19 dic 2026: il backup dell'account ripristinato in un secondo profilo, riesportato da lì e ripristinato
  // in un terzo ha gli id con due suffissi (`acc~secondo~terzo`). L'unione ne toglieva uno solo, non ritrovava il conto
  // di partenza e contava apertura e spese un'altra volta (173 € invece di 83, anche senza rinominare niente).
  it.each([['rinominato', 'Corrente'], ['con lo stesso nome', null]])('il backup passato per due profili torna a casa una volta sola (conto %s)', async (_n, nuovoNome) => {
    const db = memoryD1();
    const A = await guest(db);
    await A.post('/register', { email: 'a@test.it', password: 'password123' });
    const acc = (await A.post('/accounts', { name: 'Alfa', currency: 'EUR', initial_balance: 100 })).json;
    await A.post('/transactions', { amount: 10, currency: 'EUR', merchant: 'Spesa A', account_id: acc.id, occurred_at: '2026-12-01 10:00:00' });
    const B = await guest(db);
    await sostituisci(B, await esporta(A));
    const C = await guest(db);
    await sostituisci(C, await esporta(B));
    const suo = ((await C.get('/bootstrap')).json.accounts as { id: string; name: string }[]).find((x) => x.name === 'Alfa')!;
    if (nuovoNome) await C.put(`/accounts/${suo.id}`, { name: nuovoNome });
    await C.post('/transactions', { amount: 7, currency: 'EUR', merchant: 'Spesa C', account_id: suo.id, occurred_at: '2026-12-02 10:00:00' });
    const regole = (await tableRows(db, 'rules', A.user)).length;
    expect((await C.post('/login', { email: 'a@test.it', password: 'password123', choice: 'merge' })).status).toBe(200);
    expect(((await C.get('/bootstrap')).json.accounts as { name: string; balance: number }[]).filter((x) => x.balance).map((x) => [x.name, x.balance])).toEqual([['Alfa', 83_000]]);
    // Anche le regole tornano quelle: raddoppiavano tutte (22 dic 2026).
    expect((await tableRows(db, 'rules', A.user)).length).toBe(regole);
  });

  // Un conto arrivato nell'ospite da un backup dell'account resta quel conto anche se qui viene rinominato: la sua
  // apertura è la stessa apertura e l'unione non deve contarla una seconda volta (83 € diventavano 183 €). Con due
  // conti rinominati a vicenda il nome portava per giunta ogni conto dentro l'altro (563 € invece di 263 €). I conti
  // **iniziali** dei due profili restano invece due quando hanno nomi diversi: lì il nome conta ancora (caso 244).
  it.each([
    ['un conto rinominato', [100], ['Banca Beta'], 83_000],
    ['due conti con i nomi scambiati', [100, 200], ['Banca Beta', 'Banca Alfa'], 263_000],
  ])('%s: l’apertura tornata a casa non si somma di nuovo', async (_nome, aperture, nuovi, atteso) => {
    const db = memoryD1();
    const A = await guest(db);
    await A.post('/register', { email: 'a@test.it', password: 'password123' });
    const nomi = ['Banca Alfa', 'Banca Beta'];
    for (const [i, apertura] of aperture.entries()) {
      const acc = (await A.post('/accounts', { name: nomi[i], currency: 'EUR', initial_balance: apertura })).json;
      await A.post('/transactions', { amount: 10 * (i + 1), currency: 'EUR', merchant: `Spesa ${i}`, account_id: acc.id, occurred_at: '2026-12-01 10:00:00' });
    }
    await A.put(`/accounts/${A.account}`, { name: 'Cassa famiglia', initial_balance: 300 });

    const B = await guest(db);
    await aggiungi(B, { accounts: await tableRows(db, 'accounts', A.user), transactions: await tableRows(db, 'transactions', A.user) });
    const suoi = ((await B.get('/bootstrap')).json.accounts as { id: string; name: string }[]);
    // Rinomina in due passi, per poter scambiare due nomi senza che l'account abbia due conti omonimi.
    for (const i of nuovi.keys()) await B.put(`/accounts/${suoi.find((x) => x.name === nomi[i])!.id}`, { name: `tmp${i}` });
    for (const [i, nome] of nuovi.entries()) await B.put(`/accounts/${suoi.find((x) => x.name === nomi[i])!.id}`, { name: nome });
    await B.put(`/accounts/${B.account}`, { name: 'Cassa personale', initial_balance: 500 });
    await B.post('/transactions', { amount: 7, currency: 'EUR', merchant: 'Spesa B', account_id: suoi.find((x) => x.name === nomi[0])!.id, occurred_at: '2026-12-02 10:00:00' });

    expect((await B.post('/login', { email: 'a@test.it', password: 'password123', choice: 'merge' })).status).toBe(200);
    const dopo = (await B.get('/bootstrap')).json.accounts as { name: string; balance: number }[];
    expect(dopo.filter((x) => x.name.startsWith('Banca')).reduce((s, x) => s + x.balance, 0)).toBe(atteso);
    expect([await B.saldo('Cassa famiglia'), await B.saldo('Cassa personale')]).toEqual([300_000, 500_000]);
  });
  // Audit del 19 dic 2026 (S01, S08, S20): l'apertura di A (100 €) presa da due profili, o tornata indietro, si
  // contava di nuovo quando quei profili si riunivano. Ogni conto ricorda da chi ha già preso un'apertura, anche di
  // seconda mano, e quella parte non si somma più.
  const file = async (db: D1Database, g: { user: string }) => ({ accounts: await tableRows(db, 'accounts', g.user), transactions: await tableRows(db, 'transactions', g.user) });
  const login = { email: 'a@test.it', password: 'password123' };
  it.each([['aggiunge il file di B', false, 590_000], ['accoglie B che entra con «Unisci»', true, 588_000]])('B e C hanno aggiunto lo stesso backup di A, poi C %s: l’apertura di A conta una volta', async (_n, unisci, atteso) => {
    const db = memoryD1();
    const [A, B, C] = [await guest(db), await guest(db), await guest(db)];
    if (unisci) await C.post('/register', login);
    const accA = (await A.post('/accounts', { name: 'Cassa', currency: 'EUR', initial_balance: 100 })).json;
    await A.post('/transactions', { amount: 10, currency: 'EUR', merchant: 'Spesa A', account_id: accA.id, occurred_at: '2026-12-01 10:00:00', client_id: 'spesa-di-a' });
    const accB = (await B.post('/accounts', { name: 'Cassa', currency: 'EUR', initial_balance: 200 })).json;
    await C.post('/accounts', { name: 'Cassa', currency: 'EUR', initial_balance: 300 });
    const daA = await file(db, A);
    await aggiungi(B, daA);
    await aggiungi(C, daA);
    if (unisci) {
      await B.post('/transactions', { amount: 2, currency: 'EUR', merchant: 'Spesa B', account_id: accB.id, occurred_at: '2026-12-02 10:00:00' });
      expect((await B.post('/login', { ...login, choice: 'merge' })).status).toBe(200);
    } else await aggiungi(C, await file(db, B));
    expect(await (unisci ? B : C).saldo('Cassa')).toBe(atteso);
  });

  it('due profili che si sono aggiunti a vicenda e poi si uniscono non tolgono né sommano l’apertura', async () => {
    const db = memoryD1();
    const [A, B] = [await guest(db), await guest(db)];
    await A.post('/register', login);
    await A.post('/accounts', { name: 'Cassa', currency: 'EUR', initial_balance: 100 });
    const accB = (await B.post('/accounts', { name: 'Cassa', currency: 'EUR', initial_balance: 200 })).json;
    await aggiungi(B, await file(db, A));
    await aggiungi(A, await file(db, B));
    await B.post('/transactions', { amount: 2, currency: 'EUR', merchant: 'Spesa B', account_id: accB.id, occurred_at: '2026-12-02 10:00:00' });
    expect((await B.post('/login', { ...login, choice: 'merge' })).status).toBe(200);
    expect(await B.saldo('Cassa')).toBe(298_000);
  });

  // 24 dic 2026: il conto con cui nasce ogni profilo è lo stesso solo di nome, e l'apertura scritta dall'ospite spariva.
  // E il segno di un conto valeva tutta la sua apertura, comprese quelle prese da altri: dopo due passaggi la stessa
  // parte si toglieva due volte, o non arrivava più.
  it('l’ospite che entra nell’account porta l’apertura dei suoi «Contanti»', async () => {
    const db = memoryD1();
    const [A, B] = [await guest(db), await guest(db)];
    await A.post('/register', login);
    await A.put(`/accounts/${A.account}`, { initial_balance: 50 });
    await B.put(`/accounts/${B.account}`, { initial_balance: 100 });
    expect((await B.post('/login', { ...login, choice: 'merge' })).status).toBe(200);
    expect(await B.saldo('Contanti')).toBe(150_000);
  });
  it('fra più profili ogni apertura conta una volta, in qualunque ordine si passino i file', async () => {
    const db = memoryD1();
    const ps = [await guest(db), await guest(db), await guest(db)];
    const [A, B, C] = ps;
    for (const [i, g] of ps.entries()) await g.post('/accounts', { name: 'Cassa', currency: 'EUR', initial_balance: [8, 9, 16][i] });
    await aggiungi(C, await file(db, B));
    await aggiungi(B, await file(db, A));
    await aggiungi(C, await file(db, B)); // B adesso porta anche l'apertura di A
    expect(await C.saldo('Cassa')).toBe(33_000);
    // C torna nel profilo da cui era partita una parte: B ha già le aperture di A e di B, prende solo quella di C.
    await B.post('/register', { ...login, choice: 'keep' });
    expect((await C.post('/login', { ...login, choice: 'merge' })).status).toBe(200);
    expect(await C.saldo('Cassa')).toBe(33_000);
  });

  // 22 dic 2026: C ha il file di B, B entra nell'account e poi entra anche C. La copia arrivata in C ha un suffisso in
  // più del conto già assorbito e sembrava un conto nuovo; con un omonimo in C, l'omonimo si prendeva il conto e la copia
  // restava accanto.
  it.each([
    ['l’account ha un omonimo', 100, 0, 300_000],
    ['C ha un omonimo archiviato', 0, 30, 230_000],
  ])('il conto di B arrivato da due strade conta una volta (%s)', async (_n, diA, diC, atteso) => {
    const db = memoryD1();
    const [A, B, C] = [await guest(db), await guest(db), await guest(db)];
    await A.post('/register', login);
    if (diA) await A.post('/accounts', { name: 'Cassa', currency: 'EUR', initial_balance: diA });
    await B.post('/accounts', { name: 'Cassa', currency: 'EUR', initial_balance: 200 });
    if (diC) await C.put(`/accounts/${(await C.post('/accounts', { name: 'Cassa', currency: 'EUR', initial_balance: diC })).json.id}`, { archived: true });
    await aggiungi(C, await file(db, B));
    for (const g of [B, C]) expect((await g.post('/login', { ...login, choice: 'merge' })).status).toBe(200);
    expect((await tableRows(db, 'accounts', A.user)).filter((x) => x.name === 'Cassa').reduce((s, x) => s + Number(x.initial_balance), 0)).toBe(atteso);
  });

  // 22 dic 2026: il doppione segnato nell'ospite puntava alla sua copia dell'originale, cancellata con lui: restava fuori
  // dai totali senza più modo di deciderlo. Senza originale (eliminato nell'account) la copia torna una spesa a sé.
  it.each([['c’è ancora', false], ['è stato eliminato nell’account', true]])('unendo i profili il possibile doppione segue l’originale, che %s', async (_n, eliminato) => {
    const db = memoryD1();
    const A = await guest(db);
    await A.post('/register', login);
    const paga = async (g: Guest, merchant: string) => (await g.post('/transactions', { amount: 20, currency: 'EUR', merchant, occurred_at: '2026-12-01 10:00:00' })).json.id as string;
    const originale = await paga(A, 'Bar');
    const B = await guest(db);
    await sostituisci(B, await esporta(A));
    const copia = await paga(B, 'Bar Centrale');
    await db.prepare("UPDATE transactions SET duplicate_of = ?, status = 'review' WHERE id = ?").bind(`${originale}~${B.user}`, copia).run();
    if (eliminato) await A.del(`/transactions/${originale}`);
    expect((await B.post('/login', { ...login, choice: 'merge' })).status).toBe(200);
    const t = (await B.get(`/transactions/${copia}`)).json;
    expect([t.duplicate_of, t.status, t.review_reason]).toEqual(eliminato ? [null, 'review', ORPHAN] : [originale, 'review', null]);
  });

  it('«Aggiungi»: la regola iniziale applicata a una spesa è quella di questo account', async () => {
    const [A, B] = [await guest(), await guest()];
    const id = (await A.post('/transactions', { amount: 20, currency: 'EUR', merchant: 'Bar', occurred_at: '2026-12-01 10:00:00' })).json.id;
    await A.db.prepare('UPDATE transactions SET rule_ids = ? WHERE id = ?').bind(JSON.stringify([`rule_t_ai~${A.user}`]), id).run();
    await aggiungi(B, await file(A.db, A));
    expect(JSON.parse(String((await tableRows(B.db, 'transactions', B.user))[0].rule_ids))).toEqual([`rule_t_ai~${B.user}`]);
  });

  // S26: l'unione scrive a blocchi; fermata fra il primo e il secondo e poi rifatta, sommava l'apertura due volte.
  it('«Unisci» fermato a metà da un errore e rifatto somma l’apertura una volta sola', async () => {
    const db = memoryD1();
    const [A, B] = [await guest(db), await guest(db)];
    await A.post('/register', login);
    await A.post('/accounts', { name: 'Cassa', currency: 'EUR', initial_balance: 100 });
    await B.put(`/accounts/${B.account}`, { name: 'Cassa', initial_balance: 200 });
    const batch = db.batch.bind(db);
    let giri = 0;
    db.batch = (async (stmts: D1PreparedStatement[]) => { if (++giri === 2) throw new Error('D1_ERROR: guasto di un momento'); return batch(stmts); }) as typeof db.batch;
    expect((await B.post('/login', { ...login, choice: 'merge' })).status).toBeGreaterThanOrEqual(500);
    db.batch = batch;
    expect((await B.post('/login', { ...login, choice: 'merge' })).status).toBe(200);
    expect(await B.saldo('Cassa')).toBe(300_000);
  });
});

// Audit del 19 dic 2026 (S02, S03): «Sostituisci» confronta il file con i dati letti all'inizio; una correzione arrivata
// da un altro dispositivo dopo quella lettura veniva sovrascritta (o la spesa cancellata) senza dirlo.
describe('«Sostituisci» e una modifica arrivata durante il ripristino (audit del 19 dic 2026)', () => {
  it.each([
    ['che il file riporterebbe a 10 €', true, '/backup/import/chunk'],
    ['che il file toglierebbe', false, '/backup/import/remove'],
  ])('la spesa %s, corretta nel frattempo a 73 €, resta a 73 €', async (_n, nelFile, passo) => {
    const g = await guest();
    const paga = (amount: number) => g.post('/transactions', { amount, currency: 'EUR', merchant: 'Bar', occurred_at: '2026-12-01 09:00' });
    const prima = nelFile ? (await paga(10)).json.id as string : null;
    const file = await esporta(g);
    const id = prima ?? (await paga(20)).json.id as string;
    if (prima) await g.put(`/transactions/${id}`, { amount: 20 });
    const { runRestore } = await import('../../shared/restore');
    let fatto = false;
    const post = async (path: string, json: any) => {
      if (!fatto && path === passo && json.table === 'transactions') { fatto = true; expect((await g.put(`/transactions/${id}`, { amount: 73 })).status).toBe(200); }
      const r = await g.post(path, json);
      if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.json)}`);
      return r.json;
    };
    const esito = await runRestore(file, await esporta(g), post as never, () => {}, () => esporta(g));
    expect([fatto, esito.changed, (await g.get(`/transactions/${id}`)).json.amount]).toEqual([true, 1, -73_000]);
  });

  // Rischio rimasto dal 19 dic, chiuso il 20: la stessa protezione per le altre righe che si cambiano a mano e hanno
  // una versione (regole, abbonamenti, budget). Prima il budget corretto durante il ripristino tornava a 100 € o spariva.
  it.each([
    ['che il file riporterebbe a 100 €', true, '/backup/import/chunk'],
    ['che il file toglierebbe', false, '/backup/import/remove'],
  ])('il budget %s, corretto nel frattempo a 73 €, resta a 73 €', async (_n, nelFile, passo) => {
    const g = await guest();
    const cat = g.expense[0];
    const budget = (amount: number) => g.put('/budgets', { category_id: cat, amount });
    if (nelFile) await budget(100_000);
    const file = await esporta(g);
    await budget(200_000);
    const { runRestore } = await import('../../shared/restore');
    let fatto = false;
    const post = async (path: string, json: any) => {
      if (!fatto && path === passo && json.table === 'budgets') { fatto = true; await new Promise((ok) => setTimeout(ok, 3)); expect((await budget(73_000)).status).toBe(200); }
      const r = await g.post(path, json);
      if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.json)}`);
      return r.json;
    };
    const esito = await runRestore(file, await esporta(g), post as never, () => {}, () => esporta(g));
    const ora = (await g.db.prepare('SELECT amount FROM budgets WHERE user_id = ? AND category_id = ?').bind(g.user, cat).first<{ amount: number }>())?.amount;
    expect([fatto, esito.changed, ora]).toEqual([true, 1, 73_000]);
  });
});

// Audit del 19 dic 2026 (S11): due abbonamenti nel file; poi uno si chiude e i negozi si uniscono sotto il suo nome, così
// l'altro contratto ne prende il nome. Rimettendo il file, il contratto chiuso non rientrava (nome ancora occupato
// nell'istante dell'inserimento) e il ripristino finiva comunque «riuscito».
describe('«Sostituisci» dopo un\u2019unione dei negozi (audit del 19 dic 2026)', () => {
  it('tornano tutti e due gli abbonamenti del file', async () => {
    const g = await guest();
    for (const [merchant, euro] of [['Palestra', 45], ['Piscina', 25]] as const) {
      await g.post('/transactions', { amount: euro, currency: 'EUR', merchant, occurred_at: '2026-12-01 09:00' });
      expect((await g.post('/recurring', { new: true, merchant, amount_eur: euro * 1000, period: 'month', every: 1, auto_add: true, next_date: giorno(8) })).status).toBe(200);
    }
    const file = await esporta(g);
    await g.del(`/recurring/${file.tables.recurring.find((r) => r.merchant === 'Piscina').id}`);
    expect((await g.post('/merchants/merge', { into: 'Piscina', names: ['Palestra'] })).status).toBe(200);
    await sostituisci(g, file);
    expect((await esporta(g)).tables.recurring.map((r) => r.merchant).sort()).toEqual(['Palestra', 'Piscina']);
  });
});

describe('unione dei profili: niente copie dei movimenti tornati a casa (audit del 13 dic 2026)', () => {
  // L'ospite nato da un backup dell'account ha gli stessi movimenti con l'id più il suo suffisso. Senza id esterno
  // (una rettifica del saldo, le gambe di un prelievo) o con un id esterno tradotto (la rata registrata da Ledgy,
  // `rec:<ricorrente>:<data>`) l'unione non li riconosceva e li aggiungeva una seconda volta.
  it.each([
    ['una rettifica del saldo', 'adjustment', false],
    ['una rata registrata da Ledgy', 'recurring', true],
  ])('%s non si somma due volte', async (_nome, source, conRata) => {
    const db = memoryD1();
    const A = await guest(db);
    await A.post('/register', { email: 'a@test.it', password: 'password123' });
    const conto = (await A.get('/bootstrap')).json.accounts[0];
    // La rata registrata dal cron porta l'id della ricorrente nel suo id esterno: il backup lo traduce, quindi nel
    // profilo dell'ospite quell'id esterno non è più quello dell'account.
    const rec = conRata ? (await A.post('/recurring', { new: true, merchant: 'Palestra', period: 'month', every: 1, amount_eur: 45, auto_add: true, next_date: '2027-01-01' })).json.id as string : null;
    const external = rec ? `rec:${rec}:2026-12-01` : null;
    await db.prepare(`INSERT INTO transactions (id, user_id, type, amount, currency, amount_eur, fx_rate, occurred_at, occurred_utc, account_id, source, status, merchant, external_id, created_at, updated_at)
      VALUES ('tx_uno', ?, 'transfer', 500000, 'EUR', 500000, 1, '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z', ?, ?, 'confirmed', 'Rettifica', ?, '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z')`)
      .bind(A.user, conto.id, source, external).run();
    expect(await A.saldo(conto.name)).toBe(500_000);

    const B = await guest(db);
    await B.post('/backup/import/begin', { mode: 'merge', format: 'ledgy', version: 1 });
    const maps: Record<string, Record<string, string>> = {};
    for (const t of ['accounts', 'recurring', 'transactions']) {
      const r = await B.post('/backup/import/chunk', { mode: 'merge', table: t, rows: await tableRows(db, t, A.user), maps });
      if (r.json?.map) maps[t] = r.json.map;
    }
    const suo = (await B.get('/bootstrap')).json.accounts.find((x: any) => x.name === conto.name);
    await B.post('/transactions', { amount: 7, currency: 'EUR', merchant: 'Spesa B', account_id: suo.id, occurred_at: '2026-12-02 10:00:00' });
    expect(await B.saldo(conto.name)).toBe(493_000);
    expect((await B.post('/login', { email: 'a@test.it', password: 'password123', choice: 'merge' })).status).toBe(200);
    expect(await B.saldo(conto.name)).toBe(493_000);
  });

  // Audit del 19 dic 2026 (S05, S06, S33, S34): la stessa riga arrivata per due strade ha due id diversi (`X~B` nel
  // profilo B, `X~C` nel profilo C, `X` nel file di A) e contava come due movimenti.
  it.each([
    ['C aggiunge anche il file di B', 'aggiungi'],
    ['B entra in C con «Unisci»', 'unisci'],
    ['B entra in C e poi C rimette il file di A con «Sostituisci»', 'sostituisci'],
  ])('la stessa rettifica presa da A in due profili, poi %s: conta una volta', async (_n, modo) => {
    const db = memoryD1();
    const [A, B, C] = [await guest(db), await guest(db), await guest(db)];
    const login = { email: 'c@test.it', password: 'password123' };
    await C.post('/register', login);
    const conto = (await A.get('/bootstrap')).json.accounts[0].name as string;
    expect((await A.post(`/accounts/${A.account}/adjust`, { balance: 70, currency: 'EUR' })).status).toBe(200);
    const fileDiA = await esporta(A);
    await aggiungiDa(B, A);
    if (modo !== 'sostituisci') await aggiungiDa(C, A);
    if (modo === 'aggiungi') await aggiungiDa(C, B);
    else expect((await B.post('/login', { ...login, choice: 'merge' })).status).toBe(200);
    const dopo = modo === 'aggiungi' ? C : B;
    if (modo === 'sostituisci') await sostituisci(dopo, fileDiA);
    const vive = await db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE user_id = ? AND source = 'adjustment' AND deleted_at IS NULL").bind(C.user).first<{ n: number }>();
    expect([vive!.n, await dopo.saldo(conto)]).toEqual([1, 70_000]);
  });

  it('il prelievo resta un giroconto con due sole gambe', async () => {
    const db = memoryD1();
    const A = await guest(db);
    await A.post('/register', { email: 'a@test.it', password: 'password123' });
    const banca = (await A.post('/accounts', { name: 'Banca Alfa', currency: 'EUR', initial_balance: 300 })).json;
    const contanti = (await A.get('/bootstrap')).json.accounts[0];
    const gamba = (id: string, acc: string, amount: number) => db.prepare(`INSERT INTO transactions (id, user_id, type, amount, currency, amount_eur, fx_rate, occurred_at, occurred_utc, account_id, source, status, merchant, transfer_group, created_at, updated_at)
      VALUES (?, ?, 'transfer', ?, 'EUR', ?, 1, '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z', ?, 'capture', 'confirmed', 'ATM CENTRO', 'grp_atm', '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z')`)
      .bind(id, A.user, amount, amount, acc).run();
    await gamba('tx_out', banca.id, -80_000);
    await gamba('tx_in', contanti.id, 80_000);

    const B = await guest(db);
    await B.post('/backup/import/begin', { mode: 'merge', format: 'ledgy', version: 1 });
    const maps: Record<string, Record<string, string>> = {};
    for (const t of ['accounts', 'transactions']) {
      const r = await B.post('/backup/import/chunk', { mode: 'merge', table: t, rows: await tableRows(db, t, A.user), maps });
      if (r.json?.map) maps[t] = r.json.map;
    }
    expect((await B.post('/login', { email: 'a@test.it', password: 'password123', choice: 'merge' })).status).toBe(200);
    const gambe = await db.prepare("SELECT COUNT(*) n FROM transactions WHERE transfer_group = 'grp_atm' AND deleted_at IS NULL").first<{ n: number }>();
    expect([gambe!.n, await B.saldo('Banca Alfa'), await B.saldo(contanti.name)]).toEqual([2, 220_000, 80_000]);
    // Con quattro gambe la correzione del prelievo a 90 € ne toccava solo due: banca −170 e contanti +180.
    expect((await B.put('/transactions/tx_out', { amount: -90 })).status).toBe(200);
    expect([await B.saldo('Banca Alfa'), await B.saldo(contanti.name)]).toEqual([210_000, 90_000]);
  });
});

describe('reinvio di una ricevuta registrata come variante (audit del 13 dic 2026)', () => {
  const PEND = 'Your card payment of 80.00 EUR at Tech Store is pending. RRN 805300192745';
  const DONE = 'Card payment of 80.00 EUR at Tech Store completed. RRN 805300192745';
  const giorni = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

  /**
   * La ricevuta arrivata dopo un avviso «in attesa» con lo stesso riferimento si registra sotto la chiave della sua
   * variante. Al reinvio quella chiave non si ritrovava più in due casi, e il pagamento si contava due volte.
   */
  it.each([
    ['la prenotazione è sparita con la pulizia dei 90 giorni', async (g: Guest) => {
      const vecchia = await g.db.prepare("SELECT id, hash FROM captures WHERE status NOT IN ('created', 'review') ORDER BY received_at LIMIT 1").first<{ id: string; hash: string }>();
      await g.db.prepare('UPDATE captures SET received_at = ? WHERE id = ?').bind(giorni(91), vecchia!.id).run();
      await g.db.prepare('UPDATE capture_claims SET created_at = ? WHERE hash = ?').bind(giorni(91), vecchia!.hash).run();
      await g.db.prepare('UPDATE captures SET received_at = ? WHERE id <> ?').bind(giorni(89), vecchia!.id).run();
      await g.db.prepare('UPDATE capture_claims SET created_at = ? WHERE hash <> ?').bind(giorni(89), vecchia!.hash).run();
      await (worker as unknown as { scheduled: (c: unknown, e: unknown, x: unknown) => Promise<void> }).scheduled({}, env(g.db), ctx);
    }],
    ['la ricevuta era stata salvata con la chiave di prima del 12 dic', async (g: Guest) => {
      const vecchio = createHash('sha256').update('rrn|805300192745|EUR|-80000').digest('hex');
      const ora = await g.db.prepare("SELECT hash FROM captures WHERE status IN ('created', 'review')").first<{ hash: string }>();
      await g.db.prepare('UPDATE captures SET hash = ? WHERE hash = ?').bind(vecchio, ora!.hash).run();
      await g.db.prepare('UPDATE capture_claims SET hash = ? WHERE hash = ?').bind(vecchio, ora!.hash).run();
    }],
  ])('%s: il reinvio resta un pagamento solo', async (_nome, prepara) => {
    const g = await guest();
    const path = new URL((await g.post('/capture/devices', { name: 'T', platform: 'android' })).json.url).pathname.replace(/^\/api/, '');
    await g.post(path, { title: 'Banca', text: PEND, posted_at: '2026-12-04 10:00:00' });
    await g.post(path, { title: 'Banca', text: DONE, posted_at: '2026-12-08 10:00:00' });
    await prepara(g);
    expect((await g.post(path, { title: 'Banca', text: DONE, posted_at: '2026-12-13 10:00:00' })).json.status).toBe('duplicate');
    expect((await g.get('/transactions?limit=10')).json.items.reduce((s: number, t: any) => s + t.amount, 0)).toBe(-80_000);
  });
});

/**
 * Stessa ricevuta registrata in due profili poi riuniti (audit del 13 dic 2026, blocco 6): il nome del negozio può
 * essere stato cambiato a mano in uno dei due, e sotto la stessa impronta primaria possono esserci più ricevute,
 * perché nel suo profilo ognuna aveva prenotato per prima.
 */
describe('ricevute con lo stesso riferimento della banca fra due profili (audit del 13 dic 2026)', () => {
  const device = async (g: Guest) => new URL((await g.post('/capture/devices', { name: 'T', platform: 'android' })).json.url).pathname.replace(/^\/api/, '');
  const saldo = async (g: Guest) => (await g.get('/bootstrap')).json.accounts.reduce((s: number, a: any) => s + a.balance, 0);
  const CARTOLERIA = 'Hai pagato 80,00 EUR presso Cartoleria Riva 0004. RRN 900100200300';
  const LIBRERIA = 'Hai pagato 31,00 EUR presso Libreria Monti. RRN 900100200300';
  const BAR = 'Hai pagato 19,00 EUR presso Bar Sole. RRN 900100200300';

  it('il negozio rinominato a mano non fa due pagamenti della stessa ricevuta', async () => {
    const db = memoryD1();
    const A = await guest(db);
    await A.post('/register', { email: 'a@test.it', password: 'password123' });
    await A.post(await device(A), { title: 'Banca', text: CARTOLERIA, posted_at: '2026-12-04 10:00:00' });

    const B = await guest(db);
    await B.post(await device(B), { title: 'Banca', text: CARTOLERIA, posted_at: '2026-12-04 10:00:00' });
    const tx = (await B.get('/transactions?limit=5')).json.items[0];
    expect((await B.put(`/transactions/${tx.id}`, { merchant: 'Cartoleria Riva' })).status).toBe(200);
    expect((await B.post('/login', { email: 'a@test.it', password: 'password123', choice: 'merge' })).status).toBe(200);
    expect(await saldo(B)).toBe(-80_000);
  });

  // Audit del 19 dic 2026: la spesa arrivata all'ospite con un backup dell'account e divisa lì 60+20. La testa si
  // riconosceva (id tornato a casa) e restava all'ospite, ma la quota da 20 € passava all'account, appesa a un gruppo
  // che non esiste più: −100 € invece di −80.
  it('la spesa del backup divisa nell’ospite non lascia una quota in più', async () => {
    const db = memoryD1();
    const A = await guest(db);
    await A.post('/register', { email: 'a@test.it', password: 'password123' });
    await A.post(await device(A), { title: 'Banca', text: 'Hai pagato 80,00 EUR presso Cartoleria Riva. RRN 900100200300', posted_at: '2026-12-04 10:00:00' });
    const B = await guest(db);
    await sostituisci(B, await esporta(A));
    const tx = (await B.get('/transactions?limit=5')).json.items[0];
    expect((await B.post(`/transactions/${tx.id}/split`, { parts: [{ amount: 60 }, { amount: 20 }] })).status).toBe(200);
    expect((await B.post('/login', { email: 'a@test.it', password: 'password123', choice: 'merge' })).status).toBe(200);
    expect(await saldo(B)).toBe(-80_000);
    expect((await db.prepare('SELECT COUNT(*) AS n FROM transactions WHERE deleted_at IS NULL').first<{ n: number }>())!.n).toBe(1);
  });

  it.each([
    ['prima il pagamento grande', [LIBRERIA, BAR, BAR]],
    ['prima il pagamento piccolo', [BAR, LIBRERIA, LIBRERIA]],
  ])('%s: il reinvio dopo l’unione non è un terzo pagamento', async (_nome, testi) => {
    const db = memoryD1();
    const A = await guest(db);
    await A.post('/register', { email: 'a@test.it', password: 'password123' });
    await A.post(await device(A), { title: 'Alfa', text: testi[0], posted_at: '2026-12-04 10:00:00' });
    const B = await guest(db);
    const suo = await device(B);
    await B.post(suo, { title: 'Beta', text: testi[1], posted_at: '2026-12-04 11:00:00' });
    expect((await B.post('/login', { email: 'a@test.it', password: 'password123', choice: 'merge' })).status).toBe(200);
    expect(await saldo(B)).toBe(-50_000);
    // Lo stesso avviso che arriva di nuovo, con l'ora della consegna aggiornata.
    expect((await B.post(suo, { title: 'Beta', text: testi[2], posted_at: '2026-12-06 09:00:00' })).json.status).toBe('duplicate');
    expect(await saldo(B)).toBe(-50_000);
  });
});

/**
 * «Riprova» su una notifica rimasta non riconosciuta, e lettore spento dopo (audit del 13 dic 2026, blocco 7): la
 * notifica che si riprova non prenota niente, e il testo di una ricevuta già registrata può non essere più leggibile.
 */
describe('riprova di una notifica non riconosciuta (audit del 13 dic 2026)', () => {
  const POS = 'POS: 80 / Cartoleria Riva. RRN 123456789422';
  const LETTORE = { name: 'POS', app: 'Banca', pattern: 'POS: (?<amount>\\d+) / (?<merchant>[^.]+)', direction: 'expense' as const, default_currency: 'EUR' };
  const saldo = async (g: Guest) => (await g.get('/bootstrap')).json.accounts.reduce((s: number, a: any) => s + a.balance, 0);

  it('due tocchi su «Riprova» registrano una spesa sola (audit del 22 dic 2026)', async () => {
    const g = await guest();
    const path = new URL((await g.post('/capture/devices', { name: 'T', platform: 'android' })).json.url).pathname.replace(/^\/api/, '');
    const pos = await g.post(path, { title: 'Banca', text: 'POS: 80 / Cartoleria Riva.', posted_at: '2026-12-04 12:00:00' });
    await g.post('/capture/parsers', LETTORE);
    const url = `/capture/captures/${pos.json.capture_id}/retry`;
    await Promise.all([g.post(url, {}), g.post(url, {})]);
    expect(await saldo(g)).toBe(-80_000);
    expect((await g.get('/transactions')).json.items).toHaveLength(1);
  });

  it('il lettore aggiunto dopo non rifà il pagamento che la banca aveva già mandato', async () => {
    const g = await guest();
    const path = new URL((await g.post('/capture/devices', { name: 'T', platform: 'android' })).json.url).pathname.replace(/^\/api/, '');
    const pos = await g.post(path, { title: 'Banca', text: POS, posted_at: '2026-12-04 12:00:00' });
    expect(pos.json.status).toBe('unrecognized');
    await g.post(path, { title: 'Banca', text: 'Hai pagato 80,00 EUR presso Cartoleria Riva. RRN 123456789422', posted_at: '2026-12-04 12:04:00' });
    expect(await saldo(g)).toBe(-80_000);
    // La riprova arriva oltre i 30 minuti del controllo delle notifiche uguali.
    await g.db.prepare("UPDATE captures SET received_at = '2026-12-04T12:00:00.000Z'").run();
    await g.post('/capture/parsers', LETTORE);
    expect((await g.post(`/capture/captures/${pos.json.capture_id}/retry`, {})).json.status).toBe('duplicate');
    expect(await saldo(g)).toBe(-80_000);
  });

  it('con il lettore spento una spesa di un’altra banca con lo stesso riferimento resta un pagamento', async () => {
    const g = await guest();
    const path = new URL((await g.post('/capture/devices', { name: 'T', platform: 'android' })).json.url).pathname.replace(/^\/api/, '');
    const lettore = (await g.post('/capture/parsers', LETTORE)).json;
    await g.post(path, { title: 'Banca', text: POS, posted_at: '2026-12-04 12:00:00' });
    expect(await saldo(g)).toBe(-80_000);
    expect((await g.put(`/capture/parsers/${lettore.id}`, { enabled: false })).status).toBe(200);
    await g.post(path, { title: 'Altra banca', text: 'Pagamento di 12,00 EUR presso Farmacia Centro. RRN 123456789422', posted_at: '2026-12-08 09:00:00' });
    expect(await saldo(g)).toBe(-92_000);
  });
});

// Verifica B dell'audit del 13 dic 2026: notifiche bancarie Android con l'importo solo nel titolo e il corpo vuoto.
// Il server le rifiutava con «Testo della notifica mancante» e la spesa spariva in silenzio.
describe('notifica col solo titolo (verifica B del 13 dic 2026)', () => {
  it.each([
    ['titolo pieno, corpo vuoto', { title: 'Pagamento di 12,50 EUR presso BAR SPORT', text: '' }, 200, -12_500],
    ['titolo pieno, corpo assente', { title: 'Pagamento di 12,50 EUR presso BAR SPORT' }, 200, -12_500],
    ['titolo di sole cifre e ora che non è un’ora', { title: 12345, text: 'Pagamento di 12,50 EUR presso BAR SPORT', posted_at: {} }, 200, -12_500],
    ['niente titolo e niente testo', { title: '', text: '' }, 400, 0],
  ])('%s', async (_nome, body, atteso, soldi) => {
    const g = await conTelefono();
    const r = await g.sendRaw(body);
    expect(r.status).toBe(atteso);
    expect(await g.soldi()).toBe(soldi);
  });
});

// Audit del 18 dic 2026: la stessa ricevuta inoltrata da due telefoni diventava un secondo pagamento quando la spesa
// era stata divisa in quote di valute diverse (24 € + 420.000 Rp = 21 €): il totale del gruppo sommava i due importi
// originali e valeva «420.024 EUR», quindi non somigliava piu' ai 45 € della notifica (-90 € invece di -45).
describe('doppione di una spesa divisa in pi\u00f9 valute (audit del 18 dic 2026)', () => {
  const TXT = 'Hai pagato 45,00 EUR presso Palestra Cedro';
  const dividi = async (g: Guest, inRupie: boolean) => {
    const tx = (await g.db.prepare("SELECT id FROM transactions WHERE source = 'capture'").first<{ id: string }>())!;
    expect((await g.post(`/transactions/${tx.id}/split`, { parts: [{ amount: 24 }, { amount: 21 }] })).status).toBe(200);
    if (!inRupie) return;
    const q = (await g.db.prepare('SELECT id FROM transactions WHERE split_group IS NOT NULL AND abs(amount) = 21000').first<{ id: string }>())!;
    expect((await g.put(`/transactions/${q.id}`, { amount: 420_000, currency: 'IDR' })).status).toBe(200);
  };
  const telefono = async (g: Guest, nome: string) => new URL((await g.post('/capture/devices', { name: nome, platform: 'android' })).json.url).pathname.replace(/^\/api/, '');
  const netto = async (g: Guest) => (await g.db.prepare('SELECT COALESCE(SUM(amount_eur), 0) AS s FROM transactions WHERE deleted_at IS NULL AND duplicate_of IS NULL').first<{ s: number }>())!.s;

  it.each([['quota in rupie', true], ['controllo: tutte le quote in euro', false]])('%s: la ricevuta dall\u2019altro telefono resta un pagamento solo', async (_n, inRupie) => {
    const g = await guest();
    const [a, b] = [await telefono(g, 'A'), await telefono(g, 'B')];
    await g.post(a, { ref: 'a1', title: 'Banca', text: TXT, posted_at: '2026-12-04 10:00:00' });
    await dividi(g, inRupie);
    await g.post(b, { ref: 'b1', title: 'Banca', text: TXT, posted_at: '2026-12-04 10:00:01' });
    expect(await netto(g)).toBe(-45_000);
  });

  // Audit del 19 dic 2026 (regressione della correzione sopra): il confronto in euro valeva per ogni spesa divisa, anche
  // tutta in euro, quindi un acquisto vero in un'altra valuta dello stesso controvalore (50 $ o 900.000 Rp = 45 €), che
  // con la spesa intera resta un secondo pagamento, dopo la divisione veniva escluso come possibile doppione.
  it.each([['divisa in euro, 50 $', false, '50,00 USD'], ['divisa in euro, 900.000 Rp', false, 'IDR 900.000'], ['quote in euro e rupie, 50 $', true, '50,00 USD']])(
    'un acquisto vero in un\u2019altra valuta dopo la divisione (%s) resta un secondo pagamento', async (_n, inRupie, importo) => {
      const g = await guest();
      const [a, b] = [await telefono(g, 'A'), await telefono(g, 'B')];
      await g.post(a, { ref: 'a1', title: 'Banca', text: TXT, posted_at: '2026-12-04 10:00:00' });
      await dividi(g, inRupie);
      expect((await g.post(b, { ref: 'b1', title: 'Banca', text: `Hai pagato ${importo} presso Palestra Cedro`, posted_at: '2026-12-04 10:01:00' })).json.status).toBe('created');
      expect(await netto(g)).toBe(-90_000);
    });

  // Caso 169: il totale della divisa vale come doppione, una quota no. Un acquisto vero dell'importo di una quota
  // resta una spesa a se', anche quando la quota e' in un'altra valuta.
  it('un acquisto vero dell\u2019importo di una quota non e\u0300 un doppione', async () => {
    const g = await guest();
    const [a, b] = [await telefono(g, 'A'), await telefono(g, 'B')];
    await g.post(a, { ref: 'a1', title: 'Banca', text: TXT, posted_at: '2026-12-04 10:00:00' });
    await dividi(g, true);
    await g.post(b, { ref: 'b1', title: 'Banca', text: 'Hai pagato 24,00 EUR presso Palestra Cedro', posted_at: '2026-12-04 10:00:30' });
    expect(await netto(g)).toBe(-69_000);
  });
});

// Audit del 18 dic 2026: un backup che scrive «[]» al posto di NULL in `review_choices` (o `rule_ids`) lasciava
// movimenti che l'elenco dava per pronti — la lista letta e' vuota — e che «Conferma i pronti» non confermava mai,
// perche' le query cercavano NULL. Con 205 movimenti cosi' restavano 205 da rivedere.
describe('scelte «Chiedimi» vuote in un file di backup (audit del 18 dic 2026)', () => {
  it('la lista vuota vale come nessuna scelta, e il ripristino non la scrive', async () => {
    const g = await guest();
    const cat = (await g.get('/bootstrap')).json.categories.find((c: { kind: string; parent_id: string | null }) => c.kind === 'expense' && c.parent_id)!;
    const tx = (await g.post('/transactions', { amount: 12, currency: 'EUR', merchant: 'Bar', category_id: cat.id, occurred_at: '2026-12-02 10:00' })).json;
    await g.db.prepare("UPDATE transactions SET status = 'review', review_reason = ?, review_choices = '[]' WHERE id = ?").bind(ASK_CATEGORY, tx.id).run();
    // L'elenco la dà per pronta: la lista letta è vuota.
    expect((await g.get('/transactions?status=review&limit=10')).json.items[0].review_choices).toEqual([]);
    expect((await g.post('/transactions/confirm-ready', {})).json.confirmed).toBe(1);

    const row = (await g.db.prepare('SELECT * FROM transactions WHERE id = ?').bind(tx.id).first<Record<string, unknown>>())!;
    await g.call('POST', '/backup/import/begin', { mode: 'merge', format: 'ledgy', version: 1 });
    await g.call('POST', '/backup/import/chunk', { mode: 'merge', table: 'transactions', rows: [{ ...row, id: 'altro', external_id: 'x1', review_choices: '[]', rule_ids: '[]' }], maps: {} });
    expect(await g.db.prepare("SELECT review_choices, rule_ids FROM transactions WHERE external_id = 'x1'").first())
      .toMatchObject({ review_choices: null, rule_ids: null });
  });
});

// Audit di Codex del 19 dic 2026 sulle ricorrenze: dieci casi (R1-R10), sei cause. Le date sono contate da oggi, perché
// il cron guarda l'orologio vero.
describe('abbonamenti e spese divise (audit del 19 dic 2026)', () => {
  const cron = (g: Guest) => worker.scheduled({ cron: '0 1 * * *' } as never, env(g.db), ctx as never);
  const netto = async (g: Guest) => (await g.db.prepare('SELECT COALESCE(SUM(amount_eur), 0) AS s FROM transactions WHERE deleted_at IS NULL AND duplicate_of IS NULL').first<{ s: number }>())!.s;
  const contratto = (g: Guest, extra: object = {}) => g.post('/recurring', { merchant: 'Palestra Cedro', period: 'week', every: 1, amount_eur: -45_000, amount: 45_000, currency: 'EUR', status: 'confirmed', next_date: OGGI, auto_add: true, ...extra });
  const paga = (g: Guest, day: string, extra: object = {}) => g.post('/transactions', { amount: 45, currency: 'EUR', merchant: 'Palestra Cedro', occurred_at: `${day} 00:10`, ...extra });
  const quota = async (g: Guest, abs: number) => (await g.db.prepare('SELECT id FROM transactions WHERE split_group IS NOT NULL AND abs(amount) = ? AND deleted_at IS NULL').bind(abs).first<{ id: string }>())!.id;
  const rata = async (g: Guest) => (await g.db.prepare("SELECT id FROM transactions WHERE source = 'recurring' AND deleted_at IS NULL").first<{ id: string }>())!.id;
  const vive = (g: Guest) => g.db.prepare(`SELECT t.type, t.amount, c.kind, t.note, t.country, t.category_id,
      (SELECT group_concat(l.name) FROM transaction_labels tl JOIN labels l ON l.id = tl.label_id WHERE tl.transaction_id = t.id) AS labels
    FROM transactions t LEFT JOIN categories c ON c.id = t.category_id WHERE t.deleted_at IS NULL ORDER BY t.rowid`).all<Record<string, any>>().then((r) => r.results);
  /** La copia sul telefono, scaricata come fa l'app. */
  const copia = async (g: Guest) => {
    const { LocalDb, LOCAL_TABLES } = await import('../../shared/local');
    const { cursor, reset: _r, changes: _c, removed: _d, ...extras } = (await g.get('/sync?since=0')).json;
    const tables: Record<string, any[]> = {};
    for (const t of LOCAL_TABLES) {
      tables[t] = [];
      for (let after: unknown = 0; ;) { const r = (await g.get(`/sync/full?table=${t}&after=${after}&limit=1000`)).json; tables[t].push(...r.rows); if (r.next == null) break; after = r.next; }
    }
    return new LocalDb({ cursor, extras, tables } as any);
  };

  it('E4 due richieste contemporanee e un reinvio muovono i due saldi una volta sola', async () => {
    const g = await guest();
    const conto = async (name: string, currency = 'EUR') => (await g.post('/accounts', { name, currency, initial_balance: 850 })).json.id;
    const from = await conto('Primo'), to = await conto('Secondo'), yen = await conto('Estero', 'JPY');
    const body = { from, to, amount: 100.02, currency: 'EUR', occurred_at: OGGI + 'T10:00', client_id: 'transfer-123' };
    const send = (change = {}) => g.post('/transactions/transfer', { ...body, ...change });
    expect((await send({ to: from })).status).toBe(400);
    expect((await send({ to: yen })).status).toBe(400);
    expect((await send({ amount: 100.001 })).status).toBe(400);
    // Col solo giorno il giroconto prendeva l'ora di adesso (audit del 20 dic, R9b).
    expect((await send({ occurred_at: OGGI, client_id: 'transfer-giorno' })).status).toBe(400);
    expect(await vive(g)).toHaveLength(0);
    const [a, b] = await Promise.all([send(), send()]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(b.json.id).toBe(a.json.id);
    expect((await send()).json.id).toBe(a.json.id);
    expect((await send({ amount: 90 })).status).toBe(409);
    expect(await vive(g)).toHaveLength(2);
    expect(await netto(g)).toBe(0);
    expect(await g.saldo('Primo')).toBe(749_980);
    expect(await g.saldo('Secondo')).toBe(950_020);
    // Dal dettaglio valgono le regole della creazione: mai senza conto né in un'altra valuta (audit del 19 dic, E4).
    const sposta = (account_id: string | null) => g.put('/transactions/' + a.json.id, { account_id });
    expect([(await sposta(null)).status, (await sposta(yen)).status]).toEqual([400, 400]);
    expect((await sposta(await conto('Terzo'))).status).toBe(200);
    expect((await g.db.prepare("SELECT merchant FROM transactions WHERE amount > 0 AND type = 'transfer'").first<{ merchant: string }>())!.merchant).toBe('Da Terzo');
    expect([await g.saldo('Primo'), await g.saldo('Terzo'), await netto(g)]).toEqual([850_000, 749_980, 0]);
    expect((await sposta(from)).status).toBe(200);
    // Uno spostamento non prende una categoria, nemmeno chiesta (audit del 30 dic 2026).
    await g.put('/transactions/' + a.json.id, { category_id: g.expense[0], note: 'x' });
    expect((await g.get('/transactions/' + a.json.id)).json).toMatchObject({ category_id: null, note: 'x' });
    expect((await g.del('/transactions/' + a.json.id)).status).toBe(200);
    expect(await vive(g)).toHaveLength(0);
    expect((await send()).status).toBe(409);
    expect(await g.saldo('Primo')).toBe(850_000);
  });

  it('N2 la carta dichiarata alla creazione si ritrova nella calibrazione e nella copia locale', async () => {
    const g = await guest();
    const fields = { amount: 10, currency: 'USD', merchant: 'Caffè', card: '  Carta Blu  ', occurred_at: OGGI + ' 10:00', client_id: 'manual-card-123' };
    const id = (await g.post('/transactions', fields)).json.id;
    const row = (await g.get('/transactions')).json.items[0];
    expect(row.card).toBe('Carta Blu');
    expect((await g.post('/transactions', fields)).json.id).toBe(id);
    expect((await g.post('/cards/calibrate', { tx_id: id, charged: Math.abs(row.amount_eur) * 1.02 / 1000, currency: 'EUR' })).status).toBe(200);
    const cards = (await g.get('/cards')).json;
    expect(cards.items[0].fx.markup_bp).toBeCloseTo(200, -1);
    expect((await copia(g)).get('/cards')).toEqual(cards);
    expect(await vive(g)).toHaveLength(1);
  });

  it('N1 il saldo ricostruito separa i movimenti futuri anche sul telefono', async () => {
    const g = await guest();
    await paga(g, giorno(-3));
    await paga(g, OGGI, { type: 'income', amount: 60 });
    await paga(g, giorno(1), { amount: 25 });
    // Una spesa senza cambio di prima della data scelta: il saldo di partenza è incompleto e va detto (19 dic, N1).
    await paga(g, giorno(-3), { amount: 90, currency: 'XAF', merchant: 'Mercato' });
    const path = `/stats/explain?date=${giorno(-1)}&today=${OGGI}`;
    const info = (await g.get(path)).json;
    expect(info).toMatchObject({ start: -45_000, income: 60_000, expense: 0, future: -25_000, transfer: 0, missing: 1 });
    expect(info.upcoming).toHaveLength(1);
    expect((await copia(g)).get(path)).toEqual(info);
  });

  it('N3 salta, reinvia e riattiva solo la data scelta. La copia e il backup la conservano', async () => {
    const g = await guest();
    await contratto(g, { next_date: giorno(2) });
    const path = `/recurring?today=${OGGI}`;
    const read = async () => (await g.get(path)).json.confirmed[0];
    const id = (await read()).id;
    const change = (n: number, skip = true) => g.put(`/recurring/${id}/skip`, { date: giorno(n), skip });
    expect((await change(0)).status).toBe(400);
    expect((await change(3)).status).toBe(409);
    expect((await change(2)).status).toBe(200);
    expect((await change(2)).status).toBe(200);
    expect(await read()).toMatchObject({ next_date: giorno(9), skipped: [giorno(2)] });
    expect((await copia(g)).get(path)).toEqual((await g.get(path)).json);
    const file = await esporta(g);
    expect((await change(2, false)).status).toBe(200);
    expect((await read()).next_date).toBe(giorno(2));
    await sostituisci(g, file);
    expect((await read()).next_date).toBe(giorno(9));
  });

  it('N3 il cron ripetuto non crea la rata saltata, resta la spesa vera', async () => {
    const g = await guest();
    await contratto(g);
    await g.db.prepare('UPDATE recurring SET skipped_dates = ?').bind(JSON.stringify([OGGI])).run();
    await cron(g); await cron(g);
    expect(await vive(g)).toHaveLength(0);
    await paga(g, OGGI); await cron(g);
    expect(await netto(g)).toBe(-45_000);
    const plan = (await g.get(`/recurring?today=${OGGI}`)).json.confirmed[0];
    expect(plan.paid_on_skip).toBe(true);
    expect(plan.next_date).toBe(giorno(7));
  });

  // Audit del 19 dic 2026 (C3, C4): la data salvata dal cron era già oltre la rata saltata, e il contratto chiuso
  // lasciava le sue rate saltate a quello nuovo con lo stesso nome.
  it('N3 una rata saltata e poi ripristinata torna, anche dopo la rata prima', async () => {
    const g = await guest();
    await contratto(g);
    await g.db.prepare('UPDATE recurring SET skipped_dates = ?').bind(JSON.stringify([giorno(7)])).run();
    await cron(g);
    const read = async () => (await g.get(`/recurring?today=${OGGI}`)).json.confirmed[0];
    expect((await read()).next_date).toBe(giorno(14));
    expect((await g.put(`/recurring/${(await read()).id}/skip`, { date: giorno(7), skip: false })).status).toBe(200);
    expect((await read()).next_date).toBe(giorno(7));
  });

  // 24 dic 2026: un pagamento vero arrivato un giorno dopo spostava il calendario e la rata saltata tornava.
  it('N3 la rata saltata resta saltata se il pagamento prima arriva in ritardo, una data scritta dopo vale', async () => {
    const g = await guest();
    await contratto(g);
    const read = async () => (await g.get(`/recurring?today=${OGGI}`)).json.confirmed[0];
    await g.db.prepare('UPDATE recurring SET last_date = ?, skipped_dates = ?').bind(giorno(-1), JSON.stringify([giorno(6)])).run();
    await paga(g, OGGI);
    expect(await read()).toMatchObject({ next_date: giorno(14), skipped: [giorno(6)] });
    expect((await copia(g)).get(`/recurring?today=${OGGI}`)).toEqual((await g.get(`/recurring?today=${OGGI}`)).json);
    expect((await g.put(`/recurring/${(await read()).id}`, { next_date: giorno(5) })).status).toBe(200);
    expect(await read()).toMatchObject({ next_date: giorno(5), skipped: [] });
  });

  it('N3 il contratto nuovo dopo la chiusura del vecchio non eredita le rate saltate', async () => {
    const g = await guest();
    await contratto(g, { next_date: giorno(2) });
    const read = async () => (await g.get(`/recurring?today=${OGGI}`)).json.confirmed[0];
    const id = (await read()).id;
    expect((await g.put(`/recurring/${id}/skip`, { date: giorno(2), skip: true })).status).toBe(200);
    await g.del(`/recurring/${id}`);
    await contratto(g, { next_date: giorno(2), amount_eur: -80_000, amount: 80_000 });
    expect(await read()).toMatchObject({ next_date: giorno(2), skipped: [] });
  });

  // Audit di Codex del 19 dic 2026 (G90-12): lo stesso negozio con due nomi. L'abbonamento scritto col nome già unito,
  // o il pagamento rinominato da una regola verso un nome già unito, non si riconoscevano e la rata contava due volte.
  it.each([
    ['abbonamento scritto col nome della ricevuta, già unito', false],
    ['pagamento rinominato da una regola verso il nome unito', true],
  ])('due nomi dello stesso negozio, %s: una rata sola', async (_nome, regola) => {
    const g = await guest();
    const [scelto, ricevuta, lungo] = ['Palestra Cedro', 'Edera Gestioni', 'Edera Gestioni Est'];
    if (regola) {
      await g.post('/rules', { name: 'Nome breve', definition: { conditions: [{ field: 'merchant', op: 'contains', value: lungo }], actions: { merchant: ricevuta } } });
      await contratto(g, { merchant: ricevuta });
    }
    for (const merchant of [scelto, ricevuta]) await g.post('/transactions', { merchant, amount: 10, currency: 'EUR', occurred_at: `${giorno(-60)} 10:00` });
    expect((await g.post('/merchants/merge', { into: scelto, names: [scelto, ricevuta] })).status).toBe(200);
    if (!regola) await contratto(g, { merchant: ricevuta });
    await paga(g, OGGI, { merchant: regola ? lungo : ricevuta });
    await cron(g); await cron(g);
    expect(await netto(g)).toBe(-65_000);
  });

  // Audit del 19 dic 2026 (C2): la notifica della banca arriva dopo che il cron ha cercato i pagamenti vicini e prima
  // che scriva la rata. Nessuno dei due vedeva l'altro e restavano due uscite da 45 € per la stessa rata.
  it('la spesa vera arrivata fra il controllo del cron e la scrittura della rata resta l\u2019unica', async () => {
    const g = await guest();
    await contratto(g);
    const prepare = g.db.prepare.bind(g.db);
    let arrivata = false;
    g.db.prepare = (sql: string) => {
      const stmt = prepare(sql);
      if (arrivata || !sql.includes('external_id FROM transactions INDEXED BY tx_user_occurred')) return stmt;
      const bind = stmt.bind.bind(stmt);
      stmt.bind = (...args: unknown[]) => {
        const b = bind(...args), all = b.all.bind(b);
        b.all = (async () => { const letto = await all(); if (!arrivata) { arrivata = true; await paga(g, OGGI); } return letto; }) as typeof b.all;
        return b;
      };
      return stmt;
    };
    await cron(g);
    g.db.prepare = prepare;
    expect(arrivata).toBe(true);
    await cron(g);
    expect(await netto(g)).toBe(-45_000);
  });

  // S23, S25: il contratto copiato in un altro profilo prima della scadenza; il cron registra la rata in tutti e poi i
  // profili si riuniscono. Il codice della rata porta l'id del contratto, che in ogni profilo è diverso.
  it.each([['B entra in A con «Unisci»', true], ['C aggiunge il file di B', false]])('la stessa rata registrata dal cron in due profili, poi %s: resta una rata', async (_n, unisci) => {
    const db = memoryD1();
    const [A, B, C] = [await guest(db), await guest(db), await guest(db)];
    const login = { email: 'a@test.it', password: 'password123' };
    await A.post('/register', login);
    const conto = (await A.get('/bootstrap')).json.accounts[0].name as string;
    await contratto(A);
    await aggiungiDa(B, A);
    if (!unisci) await aggiungiDa(C, A);
    await cron(A);
    expect(await B.saldo(conto)).toBe(-45_000);
    if (unisci) expect((await B.post('/login', { ...login, choice: 'merge' })).status).toBe(200);
    else await aggiungiDa(C, B);
    expect(await (unisci ? B : C).saldo(conto)).toBe(-45_000);
  });

  // R1 (regressione della correzione del 18 dic): completando il gruppo, una quota da 21 € spostata a oggi portava con
  // sé tutti i 45 € della settimana prima, e la rata di oggi risultava già pagata. Il pagamento vale nel giorno della sua
  // parte originale: la rata di oggi si registra (una volta sola, anche con due giri del cron).
  it.each([
    ['settimanale, quota della settimana prima spostata a oggi', 'week', -7, 0, -90_000],
    ['mensile, quota del mese prima spostata a oggi', 'month', -30, 0, -90_000],
    ['controllo: pagata oggi, una quota spostata alla settimana prima', 'week', 0, -7, -45_000],
  ])('R1 %s', async (_n, period, pagata, quotaA, atteso) => {
    const g = await guest();
    expect((await contratto(g, { period })).status).toBe(200);
    const tx = (await paga(g, giorno(pagata))).json;
    expect((await g.post(`/transactions/${tx.id}/split`, { parts: [{ amount: 24 }, { amount: 21 }] })).status).toBe(200);
    expect((await g.put(`/transactions/${await quota(g, 21_000)}`, { occurred_at: `${giorno(quotaA)} 00:20` })).status).toBe(200);
    await cron(g); await cron(g);
    expect(await netto(g)).toBe(atteso);
  });

  // R2: la pagina Abbonamenti leggeva i pagamenti per negozio e fino a oggi, quindi la quota rinominata o spostata in
  // avanti restava fuori, il pagamento valeva 24 € su 45 e la rata di oggi restava «da pagare». Server e copia uguali.
  it.each([['rinominata', { merchant: 'Abbigliamento' }], ['spostata avanti di sei giorni', { occurred_at: `${giorno(6)} 00:20` }]])('R2 pagata oggi 24+21, la seconda quota %s: risulta pagata', async (_n, patch) => {
    const g = await guest();
    await contratto(g);
    const tx = (await paga(g, OGGI)).json;
    await g.post(`/transactions/${tx.id}/split`, { parts: [{ amount: 24 }, { amount: 21 }] });
    expect((await g.put(`/transactions/${await quota(g, 21_000)}`, patch)).status).toBe(200);
    const server = (await g.get(`/recurring?today=${OGGI}`)).json;
    expect(server.confirmed[0]).toMatchObject({ state: 'paid', last_date: OGGI, last_id: tx.id });
    expect((await copia(g)).get(`/recurring?today=${OGGI}`)).toEqual(server);
  });

  // R4, R5, R7, R10: la spesa vera che sostituisce una rata divisa. Quattro difetti nella stessa funzione
  // (`replaceAutoTwin`): proporzioni prese sommando valute diverse; etichette, nota e paese di una quota copiati su
  // tutte; rata non riconosciuta dopo l'eliminazione della quota col codice; categoria di entrata data a una quota di
  // spesa; spesa vera già divisa ridivisa come la rata.
  it.each<[string, (g: Guest, ids: string[]) => Promise<unknown>, number[], (rows: Record<string, any>[], g: Guest) => void]>([
    ['R4 una quota in rupie: le proporzioni contano in euro', (g, ids) => g.put(`/transactions/${ids[1]}`, { amount: 420_000, currency: 'IDR' }), [-24_000, -21_000],
      (rows, g) => expect(rows.map((r) => r.category_id)).toEqual([g.expense[0], g.expense[1]])],
    ['R4 una quota in dollari: 24 su 45, non su 47,33', (g, ids) => g.put(`/transactions/${ids[1]}`, { amount: 23.33, currency: 'USD' }), [-24_000, -21_000], () => {}],
    ['R4 nota, etichette e paese restano della loro quota', async (g, ids) => {
      await g.put(`/transactions/${ids[0]}`, { note: 'Nota A', labels: ['A'], country: 'ID' });
      await g.put(`/transactions/${ids[1]}`, { note: 'Nota B', labels: ['B'], country: 'TH' });
    }, [-24_000, -21_000], (rows) => expect(rows.map((r) => [r.note, r.labels, r.country])).toEqual([['Nota A', 'A', 'ID'], ['Nota B', 'B', 'TH']])],
    ['R5 eliminata la quota col codice della rata', (g, ids) => g.del(`/transactions/${ids[0]}`), [-45_000], () => {}],
    ['R7 una quota cambiata in entrata non dà la sua categoria a una spesa', (g, ids) => g.put(`/transactions/${ids[1]}`, { type: 'income', category_id: g.income }), [-24_000, -21_000],
      (rows) => expect(rows.map((r) => [r.type, r.kind])).toEqual([['expense', 'expense'], ['expense', null]])],
  ])('%s', async (_n, prepara, importi, controlla) => {
    const g = await guest();
    await contratto(g); await cron(g);
    const ids: string[] = (await g.post(`/transactions/${await rata(g)}/split`, { parts: [{ amount: 24, category_id: g.expense[0] }, { amount: 21, category_id: g.expense[1] }] })).json.ids;
    await prepara(g, ids);
    expect((await paga(g, OGGI)).json.replaced_auto).toBe(true);
    // A parità di millisecondo l'ordine di inserimento non identifica la quota.
    const rows = (await vive(g)).sort((a, b) => a.amount - b.amount);
    if (importi.length > 1) expect(rows.map((r) => r.amount)).toEqual(importi);
    expect(await netto(g)).toBe(-45_000);
    controlla(rows, g);
  });

  // R6: la rata già registrata resta la copia del pagamento anche se poi l'abbonamento si spegne o passa a «Dalla
  // carta». Prima contava solo `auto_add = 1` su una ricorrente qualsiasi: −90 € se era l'unica, −45 € con un'altra.
  it.each([['spento', (g: Guest, id: string) => g.del(`/recurring/${id}`)], ['passato a «Dalla carta»', (g: Guest, id: string) => g.put(`/recurring/${id}`, { auto_add: false })]])(
    'R6 abbonamento %s dopo la rata: la spesa vera la sostituisce', async (_n, cambia) => {
      const g = await guest();
      await contratto(g); await cron(g);
      expect((await cambia(g, (await g.get(`/recurring?today=${OGGI}`)).json.confirmed[0].id)).status).toBe(200);
      expect((await paga(g, OGGI)).json.replaced_auto).toBe(true);
      expect(await netto(g)).toBe(-45_000);
    });

  // R10: una spesa vera già divisa tiene la sua divisione (prima 24+21 diventava 8+16+21, come la rata 15+30).
  // R9: il «Sì» a «È il rinnovo?» si ricontrolla sul server: se la spesa è cambiata da un'altra sessione non tocca niente.
  it.each([['R10 pagamento vero già diviso 24+21', false, 200, [-24_000, -21_000], -45_000], ['R9 la spesa nel frattempo è diventata «Libreria Blu» da 5 €', true, 409, [-45_000, -5_000], -50_000]])(
    '%s', async (_n, cambiata, stato, importi, atteso) => {
      const g = await guest();
      await contratto(g, { merchant: 'Palestra Aurora', period: 'month', next_date: giorno(-8) }); await cron(g);
      expect((await g.post(`/transactions/${await rata(g)}/split`, { parts: [{ amount: 15, category_id: g.expense[0] }, { amount: 30, category_id: g.expense[1] }] })).status).toBe(200);
      if (cambiata) expect((await g.post(`/transactions/${await rata(g)}/unsplit`, {})).status).toBe(200);
      const tx = (await g.post('/transactions', { amount: 45, currency: 'EUR', merchant: 'PALESTRA AURORA SRL', occurred_at: `${OGGI} 00:10` })).json;
      const [domanda] = (await g.get(`/recurring?today=${OGGI}`)).json.checks;
      expect(domanda).toMatchObject({ tx_id: tx.id });
      if (cambiata) expect((await g.put(`/transactions/${tx.id}`, { merchant: 'Libreria Blu', amount: 5 })).status).toBe(200);
      else expect((await g.post(`/transactions/${tx.id}/split`, { parts: [{ amount: 24, category_id: g.expense[2] }, { amount: 21, category_id: g.expense[3] }] })).status).toBe(200);
      expect((await g.post(`/recurring/${domanda.id}/link`, { tx_id: domanda.tx_id, answer: 'yes' })).status).toBe(stato);
      expect((await vive(g)).map((r) => r.amount)).toEqual(importi);
      expect(await netto(g)).toBe(atteso);
    });

  // R8: un contratto confermato non si sovrascrive con POST. Dal dettaglio di una spesa senza negozio (nome scritto a
  // mano) e da una proposta rimasta aperta mentre un'altra sessione confermava il contratto: 409, il contratto resta.
  it.each([
    ['dal dettaglio di una spesa da 7 €, mensile', { period: 'month', every: 1, amount_eur: -7000, amount: -7000, currency: 'EUR', status: 'confirmed', next_date: giorno(29), auto_add: true }, 409],
    ['proposta vecchia, «Sì»', { period: 'week', every: 1, amount_eur: -7000, status: 'confirmed' }, 409],
    ['proposta vecchia, «No»', { period: 'week', every: 1, amount_eur: -7000, status: 'dismissed' }, 409],
    ['controllo: la stessa richiesta mandata due volte', { period: 'week', every: 1, amount_eur: -45_000, status: 'confirmed' }, 200],
  ])('R8 %s: il contratto da 45 € a settimana resta com’era', async (_n, richiesta, stato) => {
    const g = await guest();
    expect((await contratto(g, { new: true })).status).toBe(200);
    const prima = await g.db.prepare('SELECT * FROM recurring').all();
    expect((await g.post('/recurring', { merchant: 'palestra cedro', ...richiesta })).status).toBe(stato);
    expect((await g.db.prepare('SELECT * FROM recurring').all()).results).toEqual(prima.results);
  });
});

// Audit del 19 dic 2026: la regola iniziale «Gojek» cercava «gocar» ovunque nel nome, quindi «GoCardless» (un
// servizio di addebiti europeo) diventava Gojek, Ristoranti, confermato.
describe('regola iniziale «Gojek» (audit del 19 dic 2026)', () => {
  const nome = async (g: Guest, merchant: string) => (await g.get(`/transactions/${(await g.post('/transactions', { amount: 95, currency: 'EUR', merchant, occurred_at: '2026-12-01 09:00' })).json.id}`)).json.merchant;
  const vecchia = '"value":"go-?jek|gopay|gofood|goride|gocar"';

  it('«GoCardless» resta GoCardless, «GoCar» resta Gojek', async () => {
    const g = await guest();
    expect([await nome(g, 'GoCardless'), await nome(g, 'GOCAR 1234'), await nome(g, 'GoCar')]).toEqual(['GoCardless', 'Gojek', 'Gojek']);
  });

  it.each([['intatta', '', true], ['cambiata dall’utente', '|mia', false]])('un account di prima riceve la correzione solo sulla regola %s', async (_n, aggiunta, corretta) => {
    const g = await guest();
    const messa = vecchia.replace('gocar"', `gocar${aggiunta}"`);
    await g.db.prepare("UPDATE rules SET definition = replace(definition, ?, ?) WHERE user_id = ? AND instr(definition, 'gocar') > 0").bind('"value":"go-?jek|gopay|gofood|goride|gocar(?![a-z])"', messa, g.user).run();
    await g.db.prepare('UPDATE users SET catalog_version = 5 WHERE id = ?').bind(g.user).run();
    await g.get('/bootstrap');
    const def = (await g.db.prepare("SELECT definition AS d FROM rules WHERE user_id = ? AND instr(definition, 'gocar') > 0").bind(g.user).first<{ d: string }>())!.d;
    expect([def.includes('gocar(?![a-z])'), def.includes(messa)]).toEqual([corretta, !corretta]);
  });
});

describe('riunire una spesa divisa e cambiare carta (audit del 19 dic 2026)', () => {
  const divisa = async () => {
    const g = await guest();
    const id = (await g.post('/transactions', { amount: 60, currency: 'EUR', merchant: 'Farmacia', occurred_at: '2026-12-01 09:00' })).json.id as string;
    expect((await g.post(`/transactions/${id}/split`, { parts: [{ amount: 15 }, { amount: 45 }] })).status).toBe(200);
    const quota = (await g.db.prepare('SELECT id FROM transactions WHERE split_group = ? AND id <> ?').bind(id, id).first<{ id: string }>())!.id;
    return { g, id, quota };
  };

  // C339: la copia di una ricevuta legata a una quota restava appesa al movimento che «Riunisci» elimina.
  it('il possibile doppione legato a una quota passa alla spesa riunita', async () => {
    const { g, id, quota } = await divisa();
    const copia = (await g.post('/transactions', { amount: 60, currency: 'EUR', merchant: 'Farmacia', occurred_at: '2026-12-01 09:01' })).json.id as string;
    await g.db.prepare("UPDATE transactions SET duplicate_of = ?, status = 'review' WHERE id = ?").bind(quota, copia).run();
    expect((await g.post(`/transactions/${id}/unsplit`, {})).status).toBe(200);
    expect((await g.db.prepare('SELECT duplicate_of AS d FROM transactions WHERE id = ?').bind(copia).first<{ d: string }>())!.d).toBe(id);
  });

  // C249: una quota rinominata tornava al nome della prima senza dirlo, come già note, etichette e carte non fanno.
  it('quote con negozi diversi non si riuniscono finché non hanno lo stesso nome', async () => {
    const { g, id, quota } = await divisa();
    await g.put(`/transactions/${quota}`, { merchant: 'Libreria' });
    expect((await g.post(`/transactions/${id}/unsplit`, {})).status).toBe(400);
    await g.put(`/transactions/${quota}`, { merchant: 'farmacia' });
    expect((await g.post(`/transactions/${id}/unsplit`, {})).status).toBe(200);
  });

  // C57: la spesa usata per misurare il ricarico di una carta, passata a un'altra carta, restava il suo campione.
  it('la spesa passata a un\u2019altra carta non resta il campione della prima', async () => {
    const g = await guest();
    const id = (await g.post('/transactions', { amount: 100, currency: 'USD', merchant: 'Hotel', card: 'Blu', occurred_at: '2026-12-01 09:00' })).json.id as string;
    await g.db.prepare("UPDATE transactions SET card = 'Blu' WHERE id = ?").bind(id).run();
    await g.db.prepare("INSERT INTO card_settings (user_id, card, markup_bp, sample_tx_id, updated_at) VALUES (?, 'Blu', 200, ?, '2026-12-01T10:00:00.000Z')").bind(g.user, id).run();
    expect((await g.put(`/transactions/${id}`, { card: 'Rossa' })).status).toBe(200);
    expect((await g.db.prepare("SELECT sample_tx_id AS s FROM card_settings WHERE card = 'Blu'").first<{ s: string | null }>())!.s).toBeNull();
  });
});

// Audit del 19 dic 2026 (S13, S14, S15, S17): importazione da Wallet rifatta dopo che una riga è stata divisa a mano o
// spostata. Wallet è finto (le risposte qui sotto), le rotte sono quelle vere.
describe('Wallet riletto dopo una divisione o uno spostamento (audit del 19 dic 2026)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const base = '/import/wallet/';
  const token = 'solo-dati-di-prova';
  /** Un profilo che ha importato da Wallet una spesa da 80 € del 4 novembre sul conto A (B è vuoto). */
  const importato = async (before: string | null = null) => {
    const g = await guest();
    const riga = { id: 'w1', accountId: 'A', amount: { value: -80, currencyCode: 'EUR' }, recordDate: '2026-11-04T10:30:00Z', recordType: 'expense', counterParty: 'Mercato' };
    const wallet = { records: [riga], balances: { A: -80, B: 0 } as Record<string, number> };
    vi.stubGlobal('fetch', async (url: URL) => {
      const fino = url.searchParams.getAll('recordDate').find((x) => x.startsWith('lt.'))?.slice(3);
      const righe = wallet.records.filter((r) => !fino || r.recordDate.slice(0, 10) < fino);
      if (url.pathname.endsWith('/records')) return Response.json({ records: righe, total: righe.length });
      if (url.pathname.endsWith('/accounts')) return Response.json({ accounts: ['A', 'B'].map((id) => ({ id, name: `Wallet ${id}`, currencyCode: 'EUR', accountType: 'Cash', balance: { currentBalance: wallet.balances[id], currencyCode: 'EUR' } })) });
      return Response.json({ labels: [], categories: [] });
    });
    const conti = ['A', 'B'].map((id) => ({ id, name: `Wallet ${id}`, type: 'Cash', currency: 'EUR', target: 'new' }));
    const avvio = (accounts: unknown = conti) => g.post(`${base}start`, { accounts, labels: [] }).then((r) => r.json);
    const leggi = (start: any, prima: string | null = before) => g.post(`${base}page`, { token, accounts: start.accounts, offset: 0, categories: {}, before: prima, since: start.started_at }).then((r) => r.json);
    const start = await avvio();
    const prima = await leggi(start);
    expect(prima.imported).toBe(1);
    const id = (await g.db.prepare("SELECT id FROM transactions WHERE source = 'wallet'").first<{ id: string }>())!.id;
    const dividi = async () => {
      expect((await g.post(`/transactions/${id}/split`, { parts: [{ amount: 50 }, { amount: 30 }] })).status).toBe(200);
      return (await g.db.prepare('SELECT id FROM transactions WHERE split_group = ? AND abs(amount) = 30000').bind(id).first<{ id: string }>())!.id;
    };
    /** Rilettura, pulizia e allineamento, come fa la pagina; restituisce conflitti e aperture dei due conti. */
    const chiudi = async (s: any = start, lette: any[] = [prima]) => {
      const seconda = await leggi(s);
      await g.post(`${base}prune`, { keep: seconda.ids, created: [...lette.flatMap((x) => x.created), ...seconda.created], voided: seconda.voided, total: seconda.total });
      await g.post(`${base}finish`, { token, align: s.accounts, blocked: seconda.conflict_accounts ?? [] });
      const aperture = await Promise.all(['A', 'B'].map(async (w) => (await g.db.prepare('SELECT initial_balance AS v FROM accounts WHERE id = ?').bind(s.accounts[w]).first<{ v: number }>())!.v));
      return { conflitti: seconda.conflicts as number, aperture, seconda };
    };
    return { g, wallet, riga, start, avvio, leggi, dividi, chiudi };
  };

  it('allineare di nuovo saldi già uguali non riscrive le aperture', async () => {
    const w = await importato();
    const voci = async () => (await w.g.db.prepare("SELECT COUNT(*) AS n FROM sync_log WHERE tbl = 'accounts'").first<{ n: number }>())!.n;
    const allinea = () => w.g.post(`${base}finish`, { token, align: w.start.accounts }).then((r) => r.json.aligned);
    expect(await allinea()).toBe(2);
    const prima = await voci();
    expect(await allinea()).toBe(2);
    expect(await voci()).toBe(prima);
  });

  it('la spesa divisa che Wallet sposta su un altro conto non fa allineare nessuno dei due', async () => {
    const w = await importato();
    await w.dividi();
    Object.assign(w.riga, { accountId: 'B' });
    w.wallet.balances = { A: 0, B: -80 };
    expect(await w.chiudi()).toMatchObject({ conflitti: 1, aperture: [0, 0] });
  });

  it('una quota spostata a mano su un altro conto è un conflitto, non un\u2019apertura da correggere', async () => {
    const w = await importato();
    const quota = await w.dividi();
    expect((await w.g.put(`/transactions/${quota}`, { account_id: w.start.accounts.B })).status).toBe(200);
    expect(await w.chiudi()).toMatchObject({ conflitti: 1, aperture: [0, 0] });
  });

  it('dopo una divisione la proposta «fino al…» non ferma le spese di Wallet dei giorni dopo', async () => {
    const w = await importato();
    await w.chiudi();
    await w.dividi();
    w.wallet.records.push({ ...w.riga, id: 'w2', amount: { value: -40, currencyCode: 'EUR' }, recordDate: '2026-11-06T10:30:00Z' });
    w.wallet.balances.A = -120;
    const prep = (await w.g.post(`${base}prepare`, { token })).json;
    const { walletResume } = await import('../../shared/wallet');
    const scelta = walletResume(prep.ledgy);
    expect(scelta.filter).toBe(false);
    const start = await w.avvio(prep.accounts.map((x: any) => ({ ...x, target: x.suggest })));
    const prima = await w.leggi(start);
    expect([prima.imported, (await w.chiudi(start, [prima])).aperture]).toEqual([1, [0, 0]]);
  });

  it('la riga che Wallet sposta oltre il limite «fino al…» non resta accanto alla spesa scritta a mano', async () => {
    const g0 = await importato('2026-11-05');
    await g0.g.post('/transactions', { amount: 80, currency: 'EUR', merchant: 'Mercato', occurred_at: '2026-11-05 18:30' });
    g0.riga.recordDate = '2026-11-05T10:30:00Z';
    await g0.chiudi();
    expect((await g0.g.db.prepare('SELECT source FROM transactions WHERE deleted_at IS NULL').all<{ source: string }>()).results.map((r) => r.source)).toEqual(['manual']);
  });
});

describe('categorie e regole (audit del 20 dic 2026)', () => {
  const regola = (g: Guest, name: string, definition: unknown) => g.post('/rules', { name, definition });
  const negozio = (value: string, actions: unknown, bands?: unknown) => ({ conditions: [{ field: 'merchant', op: 'contains', value }], actions, ...(bands ? { bands } : {}) });
  const nuova = async (g: Guest, name: string) => (await g.post('/categories', { name, kind: 'expense' })).json.id as string;
  const budgetDi = async (g: Guest, id: string) => (await g.get(`/budgets?month=${OGGI.slice(0, 7)}&today=${OGGI}`)).json.categories.find((c: any) => c.category_id === id)?.amount;

  // La somma dei budget si leggeva prima di scrivere e l'aggiunta stava in un blocco diverso dalla cancellazione: 60 € + 35 €
  // diventavano 155 € (G90-1).
  it.each([
    ['un errore di D1 fra due blocchi e un secondo tentativo', 'riprova'],
    ['due richieste insieme', 'insieme'],
  ])('eliminare una categoria con un budget, %s: il budget si somma una volta', async (_nome, caso) => {
    const g = await guest();
    // Categorie nuove: nessuna regola iniziale le nomina, quindi l'aggiunta al budget era l'istruzione 50 e la cancellazione la 51.
    const [a, b] = [await nuova(g, 'Centro di prova'), await nuova(g, 'Sport di prova')];
    await g.put('/budgets', { category_id: a, amount: 60000 });
    await g.put('/budgets', { category_id: b, amount: 35000 });
    const vero = g.db.batch.bind(g.db);
    let giri = 0;
    if (caso === 'riprova') {
      for (let i = 0; i < 46; i++) await regola(g, `Regola ${i}`, negozio(`Negozio ${i}`, { category_id: a }));
      g.db.batch = async (list) => { if (++giri === 2) throw new Error('D1_ERROR: prova'); return vero(list); };
      expect((await g.del(`/categories/${a}?into=${b}`)).status).toBe(500);
    } else {
      g.db.batch = async (list) => { g.db.batch = vero; await g.del(`/categories/${a}?into=${b}`); return vero(list); };
    }
    const r = await g.del(`/categories/${a}?into=${b}`);
    g.db.batch = vero;
    expect(caso === 'riprova' ? r.status : 200).toBe(200);
    expect(await budgetDi(g, b)).toBe(95000);
  });

  it('una regola riscritta dall’eliminazione di una categoria cambia versione: «Applica al passato» di prima risponde 409 (G90-2)', async () => {
    const g = await guest();
    const [a, b, c] = g.expense;
    const tx = (await g.post('/transactions', { merchant: 'Cervo', category_id: c, amount: 20, currency: 'EUR' })).json.id;
    const r = (await regola(g, 'Cervo', negozio('Cervo', { category_id: a }))).json;
    await g.db.prepare('UPDATE rules SET updated_at = ? WHERE id = ?').bind('2026-01-01T00:00:00.000Z', r.id).run();
    await g.del(`/categories/${a}?into=${b}`);
    expect((await g.post(`/rules/${r.id}/apply`, { version: '2026-01-01T00:00:00.000Z' })).status).toBe(409);
    expect((await g.get(`/transactions/${tx}`)).json.category_id).toBe(c);
  });

  it('l’unica scelta rimasta di «Chiedimi» è una categoria spenta: non si assegna (G90-16)', async () => {
    const g = await guest();
    const [a, b] = [await nuova(g, 'Centro di prova'), await nuova(g, 'Sport di prova')];
    await regola(g, 'Scelta', negozio('Cervo', {}, [{ min: 0, actions: { ask: [a, b] } }]));
    const tx = (await g.post('/transactions', { merchant: 'Cervo', amount: 12, currency: 'EUR' })).json.id;
    await g.post(`/categories/${b}/enabled`, { enabled: false });
    await g.del(`/categories/${a}`);
    expect((await g.get(`/transactions/${tx}`)).json).toMatchObject({ category_id: null, status: 'review' });
  });

  // G90-3: una spesa divisa fra la lettura e la scrittura teneva la categoria della regola su una quota; G90-10: la
  // categoria assegnata lasciava aperta la scelta di «Chiedimi», e «Conferma i pronti» non la confermava mai.
  it('«Applica al passato»: una spesa divisa nel frattempo resta com’è e la scelta in sospeso si chiude', async () => {
    const g = await guest();
    const [a, b, c] = g.expense;
    const divisa = (await g.post('/transactions', { merchant: 'Cervo', category_id: c, amount: 20, currency: 'EUR' })).json.id;
    await regola(g, 'Da scegliere', negozio('Lince', {}, [{ min: 0, actions: { ask: [a, b] } }]));
    const sospesa = (await g.post('/transactions', { merchant: 'Lince', amount: 20, currency: 'EUR' })).json.id;
    expect((await g.get(`/transactions/${sospesa}`)).json.review_choices).toEqual([a, b]);
    const r = (await g.post('/rules', { name: 'Sposta', priority: 1, definition: { conditions: [{ field: 'currency', op: 'equals', value: 'EUR' }], actions: { category_id: a } } })).json;
    const vero = g.db.batch.bind(g.db);
    let quote: string[] = [];
    g.db.batch = async (list) => {
      g.db.batch = vero;
      quote = (await g.post(`/transactions/${divisa}/split`, { parts: [{ amount: 8, category_id: b }, { amount: 12, category_id: c }] })).json.ids;
      return vero(list);
    };
    expect((await g.post(`/rules/${r.id}/apply`, {})).json.changed).toBe(1);
    expect(await Promise.all(quote.map(async (id) => (await g.get(`/transactions/${id}`)).json.category_id))).toEqual([b, c]);
    expect((await g.get(`/transactions/${sospesa}`)).json).toMatchObject({ category_id: a, review_choices: [], status: 'confirmed' });
  });

  it('una regola sull’importo vale anche per una spesa scritta senza negozio (G90-8)', async () => {
    const g = await guest();
    await g.post('/rules', { name: 'Almeno 10 euro', definition: { conditions: [{ field: 'amount_eur', op: 'gte', value: 10 }], actions: { category_id: g.expense[1] } } });
    const tx = (await g.post('/transactions', { amount: 20, currency: 'EUR' })).json.id;
    expect((await g.get(`/transactions/${tx}`)).json.category_id).toBe(g.expense[1]);
  });
});

describe('conti e spese divise con un altro dispositivo in mezzo (audit del 20 dic 2026)', () => {
  /** Esegue `altro` subito prima della prima istruzione che corrisponde: l'altro dispositivo arriva fra lettura e scrittura. */
  const primaDi = (db: D1Database, match: RegExp, altro: () => Promise<unknown>) => {
    const prepare = db.prepare.bind(db);
    db.prepare = ((sql: string) => {
      const st = prepare(sql) as any;
      if (!match.test(sql)) return st;
      const bind = st.bind.bind(st);
      st.bind = (...args: unknown[]) => {
        const b = bind(...args);
        const all = b.all.bind(b);
        b.all = async () => { db.prepare = prepare; await altro(); return all(); };
        return b;
      };
      return st;
    }) as typeof db.prepare;
  };
  const conto = async (g: Guest, currency = 'EUR') => (await g.post('/accounts', { name: `Prova ${currency}`, currency, initial_balance: 0 })).json.id as string;
  const ora = (ore: number) => new Date(Date.now() + ore * 3600_000).toISOString();

  // O1: una spesa spostata nel futuro esce dal saldo di adesso senza cambiare i totali del conto, e la correzione valeva doppio.
  // R8: una spesa senza cambio arrivata durante il cambio di valuta spariva dal saldo.
  it.each([
    ['correzione del saldo mentre una spesa passa nel futuro', 'saldo'],
    ['cambio di valuta mentre arriva una spesa senza cambio', 'valuta'],
  ])('%s: 409, niente scritto', async (_nome, caso) => {
    const g = await guest();
    const acc = await conto(g, caso === 'saldo' ? 'EUR' : 'CHF');
    if (caso === 'saldo') {
      const tx = (await g.post('/transactions', { amount: 20, currency: 'EUR', account_id: acc, merchant: 'Prova', occurred_at: ora(-48) })).json.id;
      primaDi(g.db, /INSERT INTO transactions /, () => g.put(`/transactions/${tx}`, { occurred_at: ora(48) }));
      expect((await g.post(`/accounts/${acc}/adjust`, { balance: 170, currency: 'EUR' })).status).toBe(409);
      expect((await g.get(`/transactions?account=${acc}`)).json.items.map((t: any) => t.source)).toEqual(['manual']);
    } else {
      primaDi(g.db, /UPDATE accounts SET currency/, () => g.post('/transactions', { amount: 500, currency: 'CHF', account_id: acc, merchant: 'Prova', occurred_at: ora(-48) }));
      expect((await g.put(`/accounts/${acc}`, { currency: 'EUR' })).status).toBe(409);
      expect((await g.get('/bootstrap')).json.accounts.find((a: any) => a.id === acc)).toMatchObject({ currency: 'CHF', balance: -500_000 });
    }
  });

  // O3: riunite, le due quote prendono l'ora di una sola e il saldo di adesso cambia. O2: la quota messa in viaggio spariva.
  it.each([
    ['una quota prima di adesso e una dopo, nello stesso giorno', 'ora', 400],
    ['una quota messa in un viaggio durante la riunione', 'viaggio', 409],
  ])('«Riunisci» con %s si ferma', async (_nome, caso, stato) => {
    const g = await guest();
    const acc = await conto(g);
    // Mezzogiorno di oggi in un fuso scelto apposta: le 9 e le 19 dello stesso giorno stanno a cavallo di adesso a ogni ora.
    const scarto = 12 - new Date().getUTCHours();
    const giornoQui = new Date(Date.now() + scarto * 3600_000).toISOString().slice(0, 10);
    const alle = (hh: string) => `${giornoQui}T${hh}:00:00${scarto < 0 ? '-' : '+'}${String(Math.abs(scarto)).padStart(2, '0')}:00`;
    const tx = (await g.post('/transactions', { amount: 100, currency: 'EUR', account_id: acc, merchant: 'Prova', category_id: g.expense[0], occurred_at: alle('09') })).json.id;
    const ids = (await g.post(`/transactions/${tx}/split`, { parts: [{ amount: 60, category_id: g.expense[0] }, { amount: 40, category_id: g.expense[0] }] })).json.ids as string[];
    const altra = ids.find((x) => x !== tx)!;
    if (caso === 'ora') expect((await g.put(`/transactions/${altra}`, { occurred_at: alle('19') })).status).toBe(200);
    else {
      const trip = (await g.post('/trips', { name: 'Prova', start_date: giorno(-40), end_date: giorno(-38) })).json.id;
      const vero = g.db.batch.bind(g.db);
      g.db.batch = async (list) => { g.db.batch = vero; expect((await g.put(`/trips/of/${altra}`, { trip_id: trip })).status).toBe(200); return vero(list); };
    }
    expect((await g.post(`/transactions/${tx}/unsplit`, {})).status).toBe(stato);
    expect((await g.get(`/transactions?account=${acc}`)).json.items).toHaveLength(2);
  });
});

it('Tappe del viaggio: conserva le date, il conto e la versione anche nel backup', async () => {
  const g = await guest();
  const trip = { name: 'Due tappe', start_date: giorno(-6), end_date: giorno(1) };
  const id = (await g.post('/trips', trip)).json.id;
  const stage = { name: 'Bali', start: giorno(-4), end: giorno(0), currency: 'IDR', account_id: g.account };
  const path = `/trips/${id}`;
  const put = (stages: unknown[]) => g.put(path + '/stages', { stages, expected: null });
  expect((await put([stage, stage])).status).toBe(400);
  expect((await put([{ ...stage, account_id: 'sconosciuto' }])).status).toBe(400);
  expect((await put([stage])).status).toBe(200);
  expect((await put([])).status).toBe(409);
  expect((await g.put(path, { ...trip, start_date: giorno(-2) })).status).toBe(400);
  expect(JSON.parse((await g.get(path)).json.stages)).toEqual([stage]);
  const backup = await esporta(g);
  expect(JSON.parse(backup.tables.trips[0].stages)).toEqual([stage]);
  await g.put(path + '/stages', { stages: [], expected: backup.tables.trips[0].stages });
  await sostituisci(g, backup);
  expect(JSON.parse((await g.get(path)).json.stages)).toEqual([stage]);
  const b = await guest(g.db);
  await aggiungiDa(b, g, ['accounts', 'trips']);
  const imported = (await esporta(b)).tables;
  const [copy] = JSON.parse(imported.trips[0].stages);
  expect(copy.account_id).not.toBe(g.account);
  expect(imported.accounts.some((a) => a.id === copy.account_id)).toBe(true);
});

it('Statistiche: la somma delle carte e dei contanti torna sul gruppo, fuori i doppioni', async () => {
  const g = await guest();
  for (const [i, card] of ['Wise', null, 'Wise'].entries()) {
    const r = await g.post('/transactions', {
      amount: 10 + i,
      currency: 'EUR',
      category_id: g.expense[0],
      merchant: 'Test ' + i,
      card,
      occurred_at: giorno(0) + ' 09:00:00',
    });
    if (i === 2) await g.db.prepare('UPDATE transactions SET duplicate_of=? WHERE id=?').bind('altra', r.json.id).run();
  }
  const period = `from=${giorno(-1)}&to=${giorno(1)}`;
  const s = (await g.get('/stats?links=1&' + period)).json;
  expect(s.links).toEqual([
    { category_id: s.by_category[0].category_id, card: null, total: 11000, count: 1 },
    { category_id: s.by_category[0].category_id, card: 'Wise', total: 10000, count: 1 },
  ]);
  expect((await g.get('/transactions?counted=1&type=expense&' + period)).json.items).toHaveLength(2);
});

// Arretrati della PR 19 (debug del 10 dic, chiusa senza merge), ripresi il 20 dic 2026 sul codice pubblicato: ogni causa
// riprodotta prima di correggere. Le righe «controllo» sono i casi vicini che devono restare come sono.
describe('arretrati della PR 19 (20 dic 2026)', () => {
  const device = async (g: Guest) => new URL((await g.post('/capture/devices', { name: 'Telefono', platform: 'ios' })).json.url).pathname.replace(/^\/api/, '');
  const txs = async (g: Guest, columns: string) => (await g.db.prepare(`SELECT ${columns} FROM transactions WHERE deleted_at IS NULL ORDER BY rowid`).all<Record<string, unknown>>()).results;

  // E1: le richieste che scrivono valgono solo dalle pagine dell'app, anche sulle rotte senza sessione. Il corpo è ciò che
  // manda <form enctype="text/plain"> da un altro sito: un testo che il server legge come JSON.
  it.each([
    ['Sec-Fetch-Site: cross-site', { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }],
    ['un’altra app dello stesso account, Sec-Fetch-Site: same-site', { origin: 'https://altra.ledgy.test', 'sec-fetch-site': 'same-site' }],
    ['browser senza Sec-Fetch-Site, Origin di un altro sito', { origin: 'https://evil.example' }],
    ['pagina senza origine (Origin: null)', { origin: 'null' }],
  ])('E1 da un altro sito (%s): /login, /logout e /guest rispondono 403 senza toccare il cookie', async (_n, headers) => {
    const db = memoryD1();
    const send = (path: string, body: string, h: Record<string, string>) => worker.fetch(new Request(`https://ledgy.test/api${path}`, { method: 'POST', headers: { 'content-type': 'text/plain', ...h }, body }), env(db), ctx as never);
    const own = { origin: 'https://ledgy.test', 'sec-fetch-site': 'same-origin' };
    const form = '{"email":"altro@example.com","password":"password-di-un-altro","z":"="}';
    expect((await send('/register', form, own)).status).toBe(201);
    for (const [path, body] of [['/login', form], ['/logout', ''], ['/guest', '']]) {
      const r = await send(path, body, headers);
      expect([path, r.status, r.headers.get('set-cookie')]).toEqual([path, 403, null]);
    }
    // Passano: la pagina dell'app (anche dietro il server di sviluppo su un'altra porta) e i telefoni, che hanno il token.
    expect((await send('/login', form, own)).status).toBe(200);
    expect((await send('/logout', '', { origin: 'http://localhost:5173', 'sec-fetch-site': 'same-origin' })).status).toBe(200);
    expect((await send('/in/token-che-non-esiste', '{}', headers)).status).not.toBe(403);
  });

  // D5: stesso riferimento della banca e stesso importo: è un altro pagamento solo se il negozio è davvero un altro.
  it.each([
    ['notifica e SMS, uno con il nome più lungo', 'Pembayaran Rp 50.000 ke WARUNG MADE. Ref 123456789012', 'Pembayaran Rp 50.000 di WARUNG MADE UBUD Ref:123456789012', 'duplicate', 1],
    ['con e senza trattino e accento', 'Pagamento di 12,50 EUR presso Café Batu-Bolong. Rif. 993471028542', 'Pagamento di 12,50 EUR presso CAFE BATU BOLONG Rif. 993471028542', 'duplicate', 1],
    // Una parola generica in comune non fa lo stesso negozio (T1): due acquisti veri con il riferimento riutilizzato.
    ['controllo: due warung diversi', 'Pembayaran Rp 50.000 ke WARUNG MADE. Ref 123456789012', 'Pembayaran Rp 50.000 ke WARUNG BABI GULING. Ref 123456789012', 'created', 2],
  ])('D5 stesso riferimento e stesso importo in due avvisi (%s)', async (_n, push, sms, status, n) => {
    const g = await guest();
    const path = await device(g);
    expect((await g.post(path, { title: 'Banca', text: push, posted_at: '2026-12-01T10:00:00+08:00' })).json.transaction_id).toBeTruthy();
    // L'SMS arriva venti minuti dopo: fuori dai tre minuti in cui due spese uguali sono un possibile doppione.
    expect((await g.post(path, { title: 'Banca', text: sms, posted_at: '2026-12-01T10:20:00+08:00' })).json.status).toBe(status);
    expect(await txs(g, 'id')).toHaveLength(n);
  });

  // E2: la pulizia dell'import da Wallet toglie i movimenti del tutto, senza passare dall'eliminazione normale.
  it('E2 pulizia di Wallet: conta nel tetto delle righe del giorno e il possibile doppione del movimento tolto torna una spesa a sé', async () => {
    const g = await guest();
    const wallet = (await g.post('/transactions', { amount: 20, currency: 'EUR', merchant: 'Da Wallet', category_id: g.expense[0] })).json.id;
    const copy = (await g.post('/transactions', { amount: 20, currency: 'EUR', merchant: 'Copia', category_id: g.expense[0] })).json.id;
    await g.db.prepare("UPDATE transactions SET source = 'wallet', external_id = 'wallet:w-1' WHERE id = ?").bind(wallet).run();
    await g.db.prepare("UPDATE transactions SET duplicate_of = ?, status = 'review', review_reason = 'Possibile doppione' WHERE id = ?").bind(wallet, copy).run();
    const prune = (budget?: string) => worker.fetch(new Request('https://ledgy.test/api/import/wallet/prune', {
      method: 'POST', headers: { cookie: g.cookie, 'content-type': 'application/json', origin: 'https://ledgy.test' }, body: JSON.stringify({ keep: [], created: ['w-1'] }),
    }), { DB: g.db, GUEST_LIMITS: '1000,100000', ...(budget ? { WRITE_BUDGET: budget } : {}) } as never, ctx as never);
    const written = async () => (await g.db.prepare('SELECT COALESCE(SUM(rows), 0) AS n FROM write_quota').first<{ n: number }>())!.n;
    // Righe del giorno finite: la pulizia si ferma prima di toccare qualcosa.
    expect((await prune('3')).status).toBe(429);
    expect(await txs(g, 'id')).toHaveLength(2);
    const before = await written();
    expect(await (await prune()).json()).toEqual({ removed: 1 });
    expect(await txs(g, 'id, duplicate_of, status, review_reason')).toEqual([{ id: copy, duplicate_of: null, status: 'review', review_reason: ORPHAN }]);
    expect(await written()).toBeGreaterThan(before);
  });

  // C2: la quota di una divisione è un numero vero, come l'importo di un movimento (U18): `true` valeva 1 e `[1]` valeva 1.
  it.each([
    ['vero/falso', [{ amount: true }, { amount: true }]],
    ['elenco', [{ amount: [1] }, { amount: [1] }]],
    ['testo che non è un importo', [{ amount: '1' }, { amount: '0x1' }]],
  ])('C2 divisione con una quota %s: 400, la spesa resta intera', async (_n, parts) => {
    const g = await guest();
    const id = (await g.post('/transactions', { amount: 2, currency: 'EUR', merchant: 'Cena', category_id: g.expense[0] })).json.id;
    expect((await g.post(`/transactions/${id}/split`, { parts })).status).toBe(400);
    expect(await txs(g, 'amount, split_group')).toEqual([{ amount: -2000, split_group: null }]);
  });

  // C3: la categoria data dalla regola vale come sceglierla: restano solo i motivi che una categoria non risolve.
  it.each([
    ['senza categoria', 'capture', {}, { status: 'confirmed', review_reason: null }],
    // Controllo: «Chiedimi» si chiudeva già (G90-10, 20 dic 2026); ora vale per ogni spesa da rivedere.
    ['controllo: con le scelte di «Chiedimi»', 'ask', {}, { status: 'confirmed', review_reason: null }],
    ['possibile doppione', 'twin', {}, { status: 'review', review_reason: 'Possibile doppione' }],
    ['regola «da controllare»', 'capture', { review: true }, { status: 'review', review_reason: 'Da controllare per regola' }],
  ])('C3 «Applica al passato» su una spesa da rivedere %s', async (_n, how, actions, after) => {
    const g = await guest();
    const [a, b, wanted] = g.expense;
    const conditions = [{ field: 'merchant', op: 'contains', value: 'plork' }];
    if (how === 'ask') {
      await g.post('/rules', { name: 'Chiedimi', definition: { conditions, actions: { ask: [a, b] } } });
      await g.post('/transactions', { amount: 31, currency: 'EUR', merchant: 'Zxqv Plork' });
    } else {
      expect((await g.post(await device(g), { title: 'Revolut', text: 'Hai pagato 31,00 EUR a Zxqv Plork', posted_at: '2026-12-01T10:00:00+08:00' })).json.status).toBe('review');
    }
    if (how === 'twin') {
      const first = (await g.post('/transactions', { amount: 31, currency: 'EUR', merchant: 'Altro', category_id: a })).json.id;
      await g.db.prepare("UPDATE transactions SET duplicate_of = ?, review_reason = 'Possibile doppione · Categoria da scegliere' WHERE merchant = 'Zxqv Plork'").bind(first).run();
    }
    const before = (await txs(g, 'merchant, status, category_id, review_reason, review_choices')).find((t) => t.merchant === 'Zxqv Plork')!;
    expect(before).toMatchObject({ status: 'review', category_id: null, review_choices: how === 'ask' ? JSON.stringify([a, b]) : null });
    expect(String(before.review_reason)).toContain(how === 'ask' ? 'Scegli la categoria' : 'Categoria da scegliere');
    const rule = await g.post('/rules', { name: 'Plork', definition: { conditions, actions: { category_id: wanted, ...actions } } });
    expect((await g.post(`/rules/${rule.json.id}/apply`, { after: 0 })).json.changed).toBe(1);
    expect((await txs(g, 'merchant, status, category_id, review_reason, review_choices')).find((t) => t.merchant === 'Zxqv Plork'))
      .toEqual({ merchant: 'Zxqv Plork', category_id: wanted, review_choices: null, ...after });
  });

  // B1: un abbonamento del 29-31 finiva al 28 (o al 30) per sempre ogni volta che la data di riferimento era l'ultimo giorno
  // di un mese più corto: la data proposta (dal pannello o da «Sembra un abbonamento»), il pannello salvato di nuovo a
  // febbraio, la prima rata scritta da Ledgy senza una data scelta. Il giorno del mese ora viaggia con la data.
  const RENT = 'Affitto B1';
  type Rent = { g: Guest; at: (day: string) => void; pay: (day: string, merchant?: string, amount?: number) => Promise<void>; confirm: (extra: object) => Promise<void>; cron: () => Promise<number>; page: () => Promise<any> };
  /** «Sì, è ricorrente» rimanda la proposta com'è; poi «Automatico» dalla pagina, così le rate le scrive Ledgy. */
  const accept = async (r: Rent, wanted: object) => {
    const s = (await r.page()).suggestions.find((x: any) => x.merchant === RENT);
    expect(s).toMatchObject(wanted);
    await r.confirm({ ...s });
    expect((await r.g.put(`/recurring/${(await r.page()).confirmed[0].id}`, { auto_add: true })).status).toBe(200);
  };
  it.each<[string, (r: Rent) => Promise<void>]>([
    ['pannello aperto sul pagamento del 31 gennaio, data proposta e non toccata', async (r) => {
      r.at('2027-02-10');
      await r.pay('2027-01-31');
      await r.confirm({ next_date: nextDate('2027-01-31', 'month', 1), day: 31, auto_add: true, account_id: null });
    }],
    ['pannello salvato di nuovo a febbraio senza toccare la data', async (r) => {
      r.at('2027-01-20');
      await r.confirm({ next_date: '2027-01-31', auto_add: true, account_id: null });
      r.at('2027-01-31');
      await r.cron();
      r.at('2027-02-10');
      const item = (await r.g.get(`/recurring/of/${encodeURIComponent(RENT)}?today=2027-02-10`)).json.item;
      expect(item.next_date).toBe('2027-02-28');
      expect((await r.g.put(`/recurring/${item.id}`, { period: 'month', every: 1, next_date: item.next_date, day: item.day ?? undefined, auto_add: true, account_id: null })).status).toBe(200);
    }],
    ['proposta dopo 30 novembre, 31 dicembre e 31 gennaio', async (r) => {
      r.at('2027-02-10');
      for (const d of ['2026-11-30', '2026-12-31', '2027-01-31']) await r.pay(d);
      await accept(r, { next_date: '2027-02-28', day: 31 });
    }],
    ['proposta dopo 31 dicembre, 31 gennaio e 28 febbraio', async (r) => {
      r.at('2027-03-01');
      for (const d of ['2026-12-31', '2027-01-31', '2027-02-28']) await r.pay(d);
      // Controllo: un addebito in ritardo (28, 31, 28) non fa una serie «del 31»: resta il giorno dell'ultimo pagamento.
      for (const d of ['2026-12-28', '2027-01-31', '2027-02-28']) await r.pay(d, 'Palestra B1', 40);
      const gym = (await r.page()).suggestions.find((x: any) => x.merchant === 'Palestra B1');
      expect([gym.next_date, gym.day]).toEqual(['2027-03-28', undefined]);
      await accept(r, { next_date: '2027-03-31' });
    }],
    ['«Automatico» confermato senza data, dopo un pagamento del 31 gennaio', async (r) => {
      r.at('2027-02-10');
      await r.pay('2027-01-31');
      await r.confirm({ auto_add: true });
      // Il giorno è quello del pagamento vero, già prima che il cron lo salvi: la pagina e il pannello dicono lo stesso.
      expect((await r.page()).confirmed[0]).toMatchObject({ next_date: '2027-02-28', day: 31 });
    }],
  ])('B1 abbonamento del 31, %s: 28 febbraio, 31 marzo, 30 aprile, 31 maggio', async (_n, start) => {
    const { vi } = await import('vitest');
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      let now = '';
      const at = (day: string) => { now = day; vi.setSystemTime(new Date(`${day}T04:00:00Z`)); }; // mezzogiorno a Bali
      at('2027-01-01');
      const g = await guest();
      const r: Rent = {
        g, at,
        pay: async (day, merchant = RENT, amount = 500) => { expect((await g.post('/transactions', { amount, currency: 'EUR', merchant, occurred_at: `${day} 09:00:00` })).status).toBe(201); },
        confirm: async (extra) => { expect((await g.post('/recurring', { merchant: RENT, period: 'month', every: 1, amount_eur: -500_000, amount: -500_000, currency: 'EUR', ...extra, status: 'confirmed' })).status).toBe(200); },
        cron: () => runRecurring(env(g.db)),
        page: async () => (await g.get(`/recurring?today=${now}`)).json,
      };
      await start(r);
      if (now < '2027-02-28') { at('2027-02-28'); await r.cron(); }
      at('2027-03-01');
      expect((await r.page()).confirmed[0].next_date).toBe('2027-03-31');
      for (const day of ['2027-03-31', '2027-04-30']) { at(day); await r.cron(); }
      const paid = await g.db.prepare("SELECT substr(occurred_at, 1, 10) AS day FROM transactions WHERE merchant = ? AND deleted_at IS NULL AND occurred_at >= '2027-02' ORDER BY occurred_at").bind(RENT).all<{ day: string }>();
      expect(paid.results.map((x) => x.day)).toEqual(['2027-02-28', '2027-03-31', '2027-04-30']);
      at('2027-05-01');
      expect((await r.page()).confirmed[0].next_date).toBe('2027-05-31');
    } finally {
      vi.useRealTimers();
    }
  });
  // Il giorno mandato dall'app è un valore del browser: un altro tipo è 400; vale solo se la data è proprio quel giorno
  // accorciato dal mese, altrimenti decide la data (scelta a mano).
  it('B1 il giorno mandato con la data: solo un intero da 1 a 31, e una data che non gli corrisponde decide lei', async () => {
    const g = await guest();
    const add = (day: unknown) => g.post('/recurring', { merchant: 'Affitto', period: 'month', every: 1, amount_eur: -500_000, status: 'confirmed', next_date: '2027-02-28', day });
    for (const day of ['31', 31.5, 0, 32, true, [31]]) expect([day, (await add(day)).status]).toEqual([day, 400]);
    expect(await g.db.prepare('SELECT COUNT(*) AS n FROM recurring').first()).toEqual({ n: 0 });
    expect((await add(30)).status).toBe(200);
    const saved = () => g.db.prepare('SELECT id, last_date, day FROM recurring').first<{ id: string; last_date: string; day: number }>();
    expect(await saved()).toMatchObject({ last_date: '2027-02-28', day: 30 });
    const id = (await saved())!.id;
    expect((await g.put(`/recurring/${id}`, { next_date: '2027-04-30', day: '31' })).status).toBe(400);
    for (const [next_date, day, want] of [['2027-04-30', 31, 31], ['2027-04-30', 29, 30], ['2027-03-15', 31, 15], ['2028-02-29', 30, 30], ['2027-03-31', undefined, 31]] as const) {
      expect((await g.put(`/recurring/${id}`, { next_date, day })).status).toBe(200);
      expect(await saved()).toMatchObject({ last_date: next_date, day: want });
    }
  });
});

describe('audit del 22 dic 2026', () => {
  // «Da rivedere» chiedeva una categoria anche ai prelievi, e un dubbio risolto senza cambiare valore restava per sempre.
  it.each([
    ['importo dubbio letto bene', 'Separatore ambiguo', (r: any) => ({ amount: Math.abs(r.amount) / 1000 })],
    ['conto archiviato: va bene quello di adesso', 'Il conto scelto per questa fonte è archiviato: controlla il conto', (r: any) => ({ account_id: r.account_id })],
  ])('prelievo da rivedere, %s: si chiudono i due lati, senza categoria', async (_n, why, answer) => {
    const g = await guest();
    const to = (await g.post('/accounts', { name: 'Secondo', currency: 'EUR', initial_balance: 0 })).json.id;
    const id = (await g.post('/transactions/transfer', { from: g.account, to, amount: 50, currency: 'EUR', occurred_at: OGGI + 'T10:00', client_id: 'prelievo-22-dic' })).json.id;
    await g.db.prepare("UPDATE transactions SET status = 'review', review_reason = ? WHERE transfer_group IS NOT NULL").bind(why).run();
    const legs = async () => (await g.db.prepare('SELECT amount, account_id, status, review_reason, category_id FROM transactions ORDER BY amount').all<any>()).results;
    expect((await g.post(`/transactions/${id}/confirm`, { category_id: g.expense[0] })).json.status).toBe('review');
    expect((await legs()).map((r) => r.category_id)).toEqual([null, null]);
    expect((await g.put(`/transactions/${id}`, answer((await legs())[0]))).status).toBe(200);
    expect((await legs()).map((r) => [r.amount, r.status, r.review_reason])).toEqual([[-50000, 'confirmed', null], [50000, 'confirmed', null]]);
  });
  it('viaggi che partono lo stesso giorno: stesso ordine sul server e sul telefono, sempre', async () => {
    const { LocalDb, LOCAL_TABLES } = await import('../../shared/local');
    const g = await guest();
    for (let i = 0; i < 6; i++) await g.post('/trips', { name: `Viaggio ${i}`, start_date: giorno(-5), end_date: giorno(-1) });
    const order = (r: any) => r.items.map((x: { id: string }) => x.id);
    const server = order((await g.get('/trips')).json);
    expect(server).toEqual([...server].sort());
    const { cursor, ...extras } = (await g.get('/sync?since=0')).json;
    const tables = Object.fromEntries(LOCAL_TABLES.map((t) => [t, [] as any[]]));
    tables.trips = (await g.get('/sync/full?table=trips&after=0&limit=1000')).json.rows.reverse();
    expect(order(new LocalDb({ cursor, extras, tables } as any).get('/trips'))).toEqual(server);
  });
  // Viaggi, preferiti, lettori, telefoni e notifiche tornati dal backup dell'account passavano tutti: due di ognuno.
  it('entrando nell’account da un profilo nato dal suo backup, viaggi, preferiti, lettori, telefoni e notifiche restano uno solo', async () => {
    const TABLES = ['categories', 'accounts', 'labels', 'devices', 'transactions', 'favorites', 'trips', 'trip_items', 'parsers', 'captures'];
    const A = await guest();
    await A.post('/register', { email: 'a@test.it', password: 'password123' });
    const cat = (A.boot.categories as { id: string; kind: string; parent_id: string | null }[]).find((x) => x.kind === 'expense' && x.parent_id)!.id;
    const fuori = (await A.post('/transactions', { amount: 10, currency: 'EUR', merchant: 'Bar', occurred_at: `${giorno(-20)} 10:00:00` })).json;
    const altra = (await A.post('/transactions', { amount: 30, currency: 'EUR', merchant: 'Volo', occurred_at: `${giorno(-30)} 10:00:00` })).json;
    const bali = (await A.post('/trips', { name: 'Bali', start_date: giorno(-10), end_date: giorno(-1) })).json;
    const metti = (g: Awaited<ReturnType<typeof guest>>, viaggio: string, tx: string) => g.db.prepare("INSERT INTO trip_items (user_id, trip_id, transaction_id, mode) VALUES (?, ?, ?, 'in')").bind(g.user, viaggio, tx).run();
    await metti(A, bali.id, fuori.id);
    await A.post('/favorites', { name: 'Bar', merchant: 'Bar', amount: 2, currency: 'EUR', category_id: cat });
    expect((await A.post('/capture/parsers', { name: 'Carta X', app: 'Banca X', pattern: '(?<amount>\\d+,\\d+) EUR a (?<merchant>.+)', flags: 'i', direction: 'expense' })).status).toBe(201);
    const dev = (await A.post('/capture/devices', { name: 'iPhone', kind: 'ios' })).json;
    await A.post(`/in/${dev.token ?? String(dev.url).split('/').pop()}`, { title: 'Banca X', text: 'Hai pagato 7,00 EUR presso Bar Sport' });
    const righe = async (t: string, u: string) => (await A.db.prepare(`SELECT * FROM ${t} WHERE user_id = ?`).bind(u).all<Record<string, unknown>>()).results;
    const conta = async () => Object.fromEntries(await Promise.all(TABLES.slice(3).map(async (t) => [t, (await righe(t, A.user)).length])));
    const prima = await conta();
    expect(prima).toMatchObject({ devices: 1, favorites: 1, trips: 1, trip_items: 1, parsers: 1, captures: 1 });

    const B = await guest(A.db);
    await B.post('/backup/import/begin', { mode: 'merge', format: 'ledgy', version: 1 });
    const maps: Record<string, Record<string, string>> = {};
    for (const table of TABLES) {
      const r = await B.post('/backup/import/chunk', { mode: 'merge', table, rows: (await righe(table, A.user)).map(({ user_id: _u, ...x }) => x), maps });
      expect([table, r.status]).toEqual([table, 200]);
      maps[table] = { ...maps[table], ...r.json.map };
    }
    // Nell'ospite: un'altra spesa messa nello stesso viaggio e un viaggio nuovo. Quelli passano.
    const suo = (await righe('trips', B.user))[0].id as string;
    expect(suo).not.toBe(bali.id);
    await metti(B, suo, `${altra.id}~${B.user}`);
    await B.post('/trips', { name: 'Lombok', start_date: giorno(1), end_date: giorno(5) });
    expect((await B.post('/login', { email: 'a@test.it', password: 'password123', choice: 'merge' })).status).toBe(200);
    expect(await conta()).toEqual({ ...prima, trips: 2, trip_items: 2 });
    expect((await righe('trip_items', A.user)).map((x) => [x.trip_id, x.transaction_id]).sort()).toEqual([[bali.id, fuori.id], [bali.id, altra.id]].sort());
    expect((await righe('trips', A.user)).map((x) => x.name).sort()).toEqual(['Bali', 'Lombok']);
  });

  it('riaggiungere in euro un abbonamento chiuso in dollari non tiene l’importo di prima', async () => {
    const g = await guest();
    const add = (json: object) => g.post('/recurring', { merchant: 'Netflix', period: 'month', every: 1, status: 'confirmed', next_date: giorno(5), ...json });
    await add({ amount: 12_000, currency: 'USD', amount_eur: 11_000 });
    const riga = () => g.db.prepare('SELECT id, amount_eur, amount, currency FROM recurring').first<{ id: string }>();
    expect(await riga()).toMatchObject({ amount: -12_000, currency: 'USD' });
    await g.del(`/recurring/${(await riga())!.id}`);
    expect((await add({ amount_eur: 15_000 })).status).toBe(200);
    expect(await riga()).toMatchObject({ amount_eur: -15_000, amount: null, currency: null });
  });
});

describe('proposte del 22 dic 2026: server e copia sul telefono', () => {
  const copy = async (g: Guest) => {
    const { LocalDb, LOCAL_TABLES } = await import('../../shared/local');
    const { cursor, ...extras } = (await g.get('/sync?since=0')).json;
    const tables: Record<string, any[]> = {};
    for (const t of LOCAL_TABLES) tables[t] = (await g.get(`/sync/full?table=${t}&after=0&limit=1000`)).json.rows;
    return new LocalDb({ cursor, extras, tables } as any);
  };
  const both = async (g: Guest, path: string) => {
    const server = (await g.get(path)).json;
    const strip = (x: any): void => { if (x && typeof x === 'object') { delete x.user_id; Object.values(x).forEach(strip); } };
    strip(server);
    expect((await copy(g)).get(path)).toEqual(server);
    return server;
  };
  const spesa = async (g: Guest, merchant: string, amount: number, day: string) =>
    (await g.post('/transactions', { merchant, amount, currency: 'EUR', category_id: g.expense[0], occurred_at: `${day}T12:00:00+08:00` })).json.id as string;

  // F3: l'affitto di casa pagato durante un viaggio ne falsava totale e media al giorno.
  it('le spese fisse restano fuori dal viaggio finché non le si conta', async () => {
    const g = await guest();
    await spesa(g, 'Affitto', 600, giorno(-40));
    const affitto = await spesa(g, 'Affitto', 600, giorno(-9));
    await spesa(g, 'Ristorante', 20, giorno(-9));
    await g.post('/recurring', { merchant: 'Affitto', period: 'month', every: 1, amount_eur: -600_000, status: 'confirmed' });
    const trip = (await g.post('/trips', { name: 'Bangkok', start_date: giorno(-10), end_date: giorno(-5) })).json.id;
    const read = async () => ({
      list: (await both(g, '/trips')).items[0].spent,
      detail: await both(g, `/trips/${trip}`),
      movements: (await both(g, `/transactions?trip=${trip}&sum=1&limit=50`)).items.length,
    });
    let v = await read();
    expect([v.list, v.detail.spent, v.movements]).toEqual([20_000, 20_000, 1]);
    expect(v.detail.fixed.map((t: any) => t.id)).toEqual([affitto]);
    expect((await g.get(`/trips/of/${affitto}`)).json.trip).toBeNull();
    // Diviso in due parti resta la stessa spesa fissa.
    await g.post(`/transactions/${affitto}/split`, { parts: [{ amount: 400, category_id: g.expense[0] }, { amount: 200, category_id: g.expense[1] }] });
    v = await read();
    expect([v.list, v.detail.spent, v.movements]).toEqual([20_000, 20_000, 1]);
    // «Conta».
    await g.put(`/trips/of/${affitto}`, { trip_id: trip });
    v = await read();
    expect([v.list, v.detail.spent, v.movements]).toEqual([v.detail.spent, v.list, 2]);
    expect(v.list).toBeGreaterThan(20_000);
  });

  it('a mese in corso le statistiche portano anche gli stessi giorni del mese prima', async () => {
    const g = await guest();
    await spesa(g, 'Presto', 10, '2026-11-05');
    await spesa(g, 'Tardi', 90, '2026-11-28');
    const s = await both(g, '/stats?from=2026-12-01&to=2027-01-01&today=2026-12-22');
    expect(s.previous.spent).toBe(100_000);
    expect(s.previous_same).toMatchObject({ from: '2026-11-01', to: '2026-11-23', spent: 10_000 });
    expect((await both(g, '/stats?from=2026-11-01&to=2026-12-01&today=2026-12-22')).previous_same).toBeNull();
  });
});

// Quarto giro di proposte (24 dic 2026): la scheda di un negozio e il numero sull'icona dell'app.
describe('quarto giro di proposte: server e copia sul telefono', () => {
  it('18 · un negozio scritto in maiuscolo è lo stesso, uguale sul server e sul telefono', async () => {
    const g = await guest();
    for (const [merchant, amount] of [['Pepito Market', 10], ['PEPITO MARKET', 20], ['Pepito Market 2', 40]] as const) await g.post('/transactions', { merchant, amount, currency: 'EUR', category_id: g.expense[0] });
    const { LocalDb, LOCAL_TABLES } = await import('../../shared/local');
    const { cursor, ...extras } = (await g.get('/sync?since=0')).json;
    const tables: Record<string, any[]> = {};
    for (const t of LOCAL_TABLES) tables[t] = (await g.get(`/sync/full?table=${t}&after=0&limit=1000`)).json.rows;
    const path = `/transactions?merchant=${encodeURIComponent('pepito market')}&sum=1&limit=50`;
    const seen = [(await g.get(path)).json, new LocalDb({ cursor, extras, tables } as any).get(path) as any].map((r) => [r.items.map((t: any) => t.amount).sort(), r.total]);
    expect(seen[0][0]).toEqual([-10_000, -20_000]);
    expect(seen[1]).toEqual(seen[0]);
  });
  it('26 · con ogni notifica arriva anche quanti movimenti ci sono da rivedere', async () => {
    const g = await guest();
    const endpoint = 'https://web.push.apple.com/numero';
    await g.post('/push/subscribe', { endpoint });
    const pending = async () => (await g.post('/push-public/pending', { endpoint })).json.review;
    const id = (await g.post('/transactions', { amount: 5, currency: 'EUR', merchant: 'Da capire' })).json.id;
    expect(await pending()).toBe(0);
    await g.db.prepare("UPDATE transactions SET status = 'review' WHERE id = ?").bind(id).run();
    expect(await pending()).toBe(1);
    await g.del(`/transactions/${id}`);
    expect(await pending()).toBe(0);
  });
});

describe('audit del 22 dic 2026, secondo giro', () => {
  // Il piano gratuito concede 50 chiamate a D1 per giro del cron (un batch vale una): oltre, quello che resta non si fa.
  it('cron con 20 abbonamenti automatici, 12 in scadenza oggi (il primo del mese): poche chiamate a D1, rate registrate e pulizia fatta', async () => {
    const g = await guest();
    for (let i = 0; i < 20; i++) {
      const r = await g.post('/recurring', { merchant: `Palestra ${'abcdefghijklmnopqrst'[i].repeat(5)}`, period: 'month', every: 1, amount_eur: -10_000 - i * 1000, status: 'confirmed', auto_add: true, next_date: giorno(i < 12 ? 0 : i - 11) });
      expect(r.status).toBe(200);
    }
    await g.db.prepare("INSERT INTO write_quota (day, rows) VALUES ('2020-01-01', 1)").run();
    // Con le notifiche accese e qualcosa da dire: tre letture, gli avvisi e l'invio.
    await g.post('/transactions', { type: 'expense', amount: 3, currency: 'EUR', merchant: 'Boh Xyzz' });
    await g.db.prepare("UPDATE transactions SET status = 'review'").run();
    await g.put('/settings', { features: { sub_reminders: true } });
    await g.db.prepare("INSERT INTO push_subscriptions (id, user_id, endpoint, created_at) SELECT 'p', id, 'https://push.test/x', '2026-01-01' FROM users").run();
    const sent = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 201 }));
    const { db, stats } = countingD1(g.db);
    await worker.scheduled({} as never, env(db), ctx as never);
    expect(sent.mock.calls.filter(([u]) => u === 'https://push.test/x')).toHaveLength(1);
    sent.mockRestore();
    expect((await g.db.prepare('SELECT kind FROM notify_queue ORDER BY kind').all<{ kind: string }>()).results.map((x) => x.kind)).toEqual(['review', 'subscription']);
    expect((await g.db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE source = 'recurring' AND nature IS NULL").first<{ n: number }>())!.n).toBe(12);
    expect((await g.db.prepare('SELECT COUNT(*) AS n FROM write_quota').first<{ n: number }>())!.n).toBe(0);
    expect(stats.queries).toBeLessThanOrEqual(40);
  });

  it('Assistente: il mese più vecchio mandato all’AI è intero, non un pezzo', async () => {
    const g = await guest();
    await g.put('/ai', { gemini_key: 'chiave' });
    const first = `${shiftDay(`${OGGI.slice(0, 7)}-01`, -360).slice(0, 7)}-01`; // il 1° di dodici mesi fa
    await g.post('/transactions', { type: 'expense', amount: 100, currency: 'EUR', merchant: 'Affitto', occurred_at: `${first}T09:00:00+08:00` });
    let prompt = '';
    vi.stubGlobal('fetch', async (_u: string, init: RequestInit) => { prompt = String(init.body); return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] })); });
    try { expect((await g.post('/assistant', { mode: 'ask', text: 'Quanto ho speso?', today: OGGI })).status).toBe(200); } finally { vi.unstubAllGlobals(); }
    expect(prompt).toContain(`{\\"mese\\":\\"${first.slice(0, 7)}\\",\\"spese\\":100`);
  });

  it('Assistente: di un elenco lungo scritto o incollato arriva all’AI anche l’ultima spesa', async () => {
    const g = await guest();
    await g.put('/ai', { gemini_key: 'chiave' });
    let prompt = '';
    vi.stubGlobal('fetch', async (_u: string, init: RequestInit) => { prompt = String(init.body); return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"transactions":[]}' }] } }] })); });
    try { expect((await g.post('/assistant', { mode: 'parse', text: `${'pranzo al warung 45k, '.repeat(40)}ultima spesa farmacia 80k`, today: OGGI })).status).toBe(200); } finally { vi.unstubAllGlobals(); }
    expect(prompt).toContain('farmacia 80k');
  });
});

describe('audit del 24 dic 2026', () => {
  it('ogni chiave esterna ha un indice: eliminare una riga non rilegge i movimenti di tutti', async () => {
    // Il controllo di `categories` cercava i movimenti per sola categoria: togliere un ospite vuoto leggeva 441.803 righe.
    const db = memoryD1();
    const all = async (sql: string) => (await db.prepare(sql).all<any>()).results;
    const slow: string[] = [];
    for (const { name } of await all("SELECT name FROM sqlite_master WHERE type = 'table'")) {
      for (const fk of await all(`PRAGMA foreign_key_list(${name})`)) {
        const plan = (await all(`EXPLAIN QUERY PLAN SELECT 1 FROM ${name} WHERE ${fk.from} = 'x'`)).map((p) => p.detail).join();
        if (!plan.startsWith('SEARCH')) slow.push(`${name}.${fk.from}`);
      }
    }
    // I telefoni non si cancellano (si scollegano): un indice su ogni notifica costerebbe più di quanto rende.
    expect(slow).toEqual(['captures.device_id']);
  });

  it('Wallet, 30 conti da allineare: dentro le 50 chiamate a D1 del piano gratuito, saldi uguali a Wallet', async () => {
    const g = await guest();
    const names = Array.from({ length: 30 }, (_, i) => `w${i}`);
    const rows = names.map((id, i) => ({ id, name: `Conto ${id}`, currencyCode: i % 3 ? 'EUR' : 'IDR', accountType: 'Cash', balance: { currentBalance: 100 + i, currencyCode: i % 3 ? 'EUR' : 'IDR' } }));
    vi.stubGlobal('fetch', async () => Response.json({ accounts: rows }));
    const { accounts } = (await g.post('/import/wallet/start', { accounts: rows.map((a) => ({ id: a.id, name: a.name, type: 'Cash', currency: a.currencyCode, target: 'new' })), labels: [] })).json;
    // In un conto anche una spesa in un'altra valuta e una di domani, che oggi non conta.
    await g.post('/transactions', { amount: 20, currency: 'USD', merchant: 'Bar', account_id: accounts.w1 });
    await g.post('/transactions', { amount: 5, currency: 'EUR', merchant: 'Bar', account_id: accounts.w1, occurred_at: `${giorno(1)}T23:00:00+08:00` });
    const { db, stats } = countingD1(g.db);
    try {
      const res = await worker.fetch(new Request('https://ledgy.test/api/import/wallet/finish', {
        method: 'POST', headers: { cookie: g.cookie, 'content-type': 'application/json' }, body: JSON.stringify({ token: 'solo-dati-di-prova', align: accounts }),
      }), env(db), ctx as never);
      expect(await res.json()).toMatchObject({ aligned: 30, pending: [] });
    } finally { vi.unstubAllGlobals(); }
    expect(stats.queries).toBeLessThanOrEqual(50);
    expect(await Promise.all(['Conto w0', 'Conto w1', 'Conto w29'].map(g.saldo))).toEqual([100_000, 96_000, 129_000]);
  });

  it('NanoGPT senza richieste disponibili: il messaggio non dà la colpa a Gemini', async () => {
    const g = await guest();
    await g.put('/ai', { nanogpt_key: 'chiave' });
    vi.stubGlobal('fetch', async () => new Response('', { status: 429 }));
    try { expect((await g.post('/ai/test', {})).json.error).toBe('NanoGPT: troppe richieste, riprova tra poco.'); } finally { vi.unstubAllGlobals(); }
  });

  it('spesa scritta ma risposta di D1 persa: il reinvio ha le etichette e toglie la rata già registrata', async () => {
    const g = await guest();
    await g.post('/recurring', { merchant: 'Affitto', amount_eur: 300_000, period: 'month', next_date: giorno(-1), auto_add: true, account_id: g.account });
    await runRecurring(env(g.db));
    const invia = () => g.post('/transactions', { amount: 300, currency: 'EUR', merchant: 'Affitto', account_id: g.account, occurred_at: `${OGGI}T00:10:00+08:00`, client_id: 'persa-000001', labels: ['casa', 'villa'] });
    const togli = fermaA(g.db, /INSERT INTO transactions /, async (go) => { await go(); throw new Error('D1_ERROR: Network connection lost.'); });
    expect((await invia()).status).toBe(500);
    togli();
    const r = (await invia()).json;
    expect(r).toMatchObject({ repeated: true, replaced_auto: true });
    expect((await g.get('/transactions')).json.items.map((t: { id: string; labels: string[] }) => [t.id, [...t.labels].sort()])).toEqual([[r.id, ['casa', 'villa']]]);
  });

  // Un altro dispositivo elimina o riunisce fra la lettura e la scrittura: prima 500 (l'app dice «server irraggiungibile»).
  it.each([
    ['categoria eliminata mentre si divide', /UPDATE transactions SET split_group|INSERT INTO transactions /, 'categoria', 409],
    ['spesa riunita due volte insieme', /split_group = \? AND deleted_at IS NULL ORDER BY created_at, id/, 'riunisci', 409],
    ['viaggio eliminato mentre si toglie un movimento', /DELETE FROM trip_items WHERE transaction_id/, 'viaggio', 200],
  ] as const)('%s: nessun errore interno e niente righe orfane', async (_, punto, caso, atteso) => {
    const g = await guest();
    const cat = (await g.post('/categories', { name: 'Da togliere', kind: 'expense', parent_id: `cat_food~${g.user}` })).json.id;
    const viaggio = (await g.post('/trips', { name: 'Gita', start_date: giorno(-1), end_date: giorno(1) })).json.id;
    const id = (await g.post('/transactions', { amount: 90, currency: 'EUR', merchant: 'Market', account_id: g.account, category_id: `cat_food_groceries~${g.user}`, occurred_at: `${OGGI}T00:10:00+08:00` })).json.id;
    const dividi = () => g.post(`/transactions/${id}/split`, { parts: [{ amount: 60, category_id: cat }, { amount: 30, category_id: cat }] });
    if (caso === 'riunisci') await dividi();
    const [mia, altra] = {
      categoria: [dividi, () => g.del(`/categories/${cat}?into=cat_food_groceries~${g.user}`)],
      riunisci: [() => g.post(`/transactions/${id}/unsplit`, {}), () => g.post(`/transactions/${id}/unsplit`, {})],
      viaggio: [() => g.put(`/trips/of/${id}`, { trip_id: null }), () => g.del(`/trips/${viaggio}`)],
    }[caso];
    const togli = fermaA(g.db, punto, async (go) => { expect((await altra()).status).toBe(200); return await go() as never; });
    expect((await mia()).status).toBe(atteso);
    togli();
    expect(await g.saldo('Contanti')).toBe(-90_000);
    expect((await g.db.prepare('SELECT COUNT(*) AS n FROM trip_items').first<{ n: number }>())!.n).toBe(0);
  });

  // Una spesa e l'ingresso in un account nello stesso istante: la spesa spariva con l'ospite cancellato, o l'unione
  // restava bloccata per sempre sul suo conto (ogni nuovo tentativo falliva).
  it.each([
    ['notifica in lavorazione, poi si entra unendo', 'merge', /SELECT merchant FROM merchant_aliases/, 'entra'],
    ['notifica in lavorazione, poi si entra sostituendo', 'replace', /SELECT merchant FROM merchant_aliases/, 'entra'],
    ['unione a metà, poi arriva la notifica', 'merge', /UPDATE OR IGNORE transactions SET user_id/, 'notifica'],
  ] as const)('%s: la spesa arriva nell’account', async (_, choice, punto, dentro) => {
    const a = await guest();
    await a.post('/register', { email: 'incrocio@example.com', password: 'password-lunga-1', choice: 'keep' });
    const g = await guest(a.db);
    const tel = (await g.post('/capture/devices', { name: 'Telefono', platform: 'ios', method: 'shortcut' })).json;
    const notifica = () => g.post(`/in/${tel.token ?? tel.url.split('/').pop()}`, { title: 'BCA', text: 'Pembayaran Rp 75.000 di ALFAMART berhasil', posted_at: `${OGGI}T00:10:00+08:00` });
    const entra = () => g.post('/login', { email: 'incrocio@example.com', password: 'password-lunga-1', choice });
    const [prima, poi] = dentro === 'entra' ? [notifica, entra] : [entra, notifica];
    const togli = fermaA(g.db, punto, async (go) => { expect((await poi()).status).toBe(200); return await go() as never; });
    expect((await prima()).status).toBeLessThan(300);
    togli();
    await drainInbound(env(a.db), ctx);
    const { results } = await a.db.prepare("SELECT user_id, amount FROM transactions WHERE merchant = 'Alfamart' AND deleted_at IS NULL").all();
    expect(results).toEqual([{ user_id: a.user, amount: -75_000_000 }]);
    expect((await a.db.prepare('SELECT COUNT(*) AS n FROM users').first<{ n: number }>())!.n).toBe(1);
  });

  it('«Riprova» con la risposta di D1 persa alla fine: la notifica si può riprovare ancora e la spesa c’è una volta', async () => {
    const g = await guest();
    const tel = (await g.post('/capture/devices', { name: 'Telefono', platform: 'ios', method: 'shortcut' })).json;
    await g.post(`/in/${tel.token ?? tel.url.split('/').pop()}`, { title: 'BCA', text: 'Ciao, nuovo messaggio', posted_at: `${OGGI}T00:10:00+08:00` });
    const cap = (await g.db.prepare('SELECT id FROM captures').first<{ id: string }>())!.id;
    await g.db.prepare("UPDATE captures SET text = 'Pembayaran Rp 60.000 di HYPERMART berhasil'").run();
    const togli = fermaA(g.db, /UPDATE captures SET status/, async (go) => { await go(); throw new Error('D1_ERROR: Network connection lost.'); });
    expect((await g.post(`/capture/captures/${cap}/retry`, {})).status).toBe(500);
    togli();
    expect((await g.post(`/capture/captures/${cap}/retry`, {})).status).toBe(200);
    expect((await g.get('/transactions')).json.items.map((t: { merchant: string }) => t.merchant)).toEqual(['Hypermart']);
  });
});

describe('costi bancari da aprire e correggere (27 dic 2026)', () => {
  it('dice dove stanno i movimenti contati, mostra una commissione senza cambio e corregge il ricarico a mano', async () => {
    const g = await guest();
    const cats = (await g.db.prepare("SELECT id FROM categories WHERE id LIKE 'cat_fin_fees~%'").first<{ id: string }>())!;
    const id = (await g.post('/transactions', { amount: 3, currency: 'EUR', merchant: 'Banca', category_id: cats.id })).json.id;
    await g.db.prepare('UPDATE transactions SET amount_eur = 0, fx_rate = NULL WHERE id = ?').bind(id).run();
    const span = `from=${shiftDay(OGGI, -2)}&to=${shiftDay(OGGI, 2)}`;
    const fees = (await g.get(`/stats/fees?${span}`)).json;
    expect(fees).toMatchObject({ categories: { fees: cats.id }, cards: [{ card: '', fees: 0, fees_n: 1 }] });
    expect((await g.get(`/transactions?category=${fees.categories.fees}&type=expense&${span}`)).json.items.map((t: { id: string }) => t.id)).toEqual([id]);

    const put = async (json: unknown) => (await g.put('/cards/fx', json)).status;
    expect(await put({ card: 'Visa', markup_bp: 150 })).toBe(404);
    await g.db.prepare("INSERT INTO card_settings (user_id, card, currency, markup_bp, sample_tx_id, sample_charged, updated_at) VALUES (?, 'Visa', 'USD', 200, 'x', 5, '2026-12-01')").bind(g.user).run();
    for (const markup_bp of ['150', 1.5, null, 2001, -501]) expect(await put({ card: 'Visa', markup_bp })).toBe(400);
    expect(await put({ card: 'Visa', markup_bp: 150 })).toBe(200);
    expect(await g.db.prepare('SELECT markup_bp, sample_tx_id, currency FROM card_settings').first()).toEqual({ markup_bp: 150, sample_tx_id: null, currency: 'USD' });
  });
  it('un pagamento con la commissione scritta accanto non diventa una commissione', async () => {
    const g = await conTelefono();
    expect(await g.send('Hai inviato 998,70 USD. Commissione 4,10 USD')).toBe(200);
    expect(await g.db.prepare("SELECT amount, category_id, status FROM transactions").first()).toEqual({ amount: -998_700, category_id: null, status: 'review' });
  });
});

// 30 dic 2026: con l'app su due telefoni la stessa notifica arrivava da tutti e due. Se arrivavano nello stesso istante
// nessuna delle due vedeva l'altra e contavano entrambe; altrimenti restava una copia da rivedere.
describe('la stessa notifica da due telefoni conta una volta sola', () => {
  const TESTO = 'Hai pagato 12,50 EUR presso Bar Sole';
  const T0 = Date.UTC(2026, 11, 29, 2, 0, 0);
  const ora = (s: number) => new Date(T0 + s * 1000).toISOString();
  const phone = async (g: Guest, name: string, platform = 'ios') =>
    new URL((await g.post('/capture/devices', { name, platform })).json.url).pathname.replace(/^\/api/, '');
  const due = async () => { const g = await guest(); return { g, a: await phone(g, 'A'), b: await phone(g, 'B') }; };
  const live = async (g: Guest) => (await g.db.prepare(`SELECT merchant, amount, status, duplicate_of IS NOT NULL AS dup FROM transactions WHERE deleted_at IS NULL ORDER BY created_at`)
    .all<{ merchant: string; amount: number; status: string; dup: number }>()).results;
  /** Come il comando iPhone: titolo ripetuto nel testo. */
  const ios = (s: number, text = TESTO, title = 'Revolut') => ({ source: 'ios-shortcut', v: '7', title, text: `${title}\n\n${text}`, posted_at: ora(s) });
  /** Come MacroDroid: pacchetto dell'app, codice proprio e solo il corpo. */
  const android = (s: number, ref: string, text = TESTO, title = 'Revolut') => ({ app: 'com.revolut.revolut', title, text, ref, posted_at: ora(s) });

  it.each([
    ['due iPhone a 4 secondi', ios(0), ios(4)],
    ['due iPhone a 119 secondi', ios(0), ios(119)],
    ['il secondo ha un’ora precedente', ios(30), ios(0)],
    ['iPhone e Android', ios(0), android(6, 'x1')],
    ['due Android, codici diversi', android(0, 'x1'), android(3, 'x2')],
    ['spazi e caratteri invisibili diversi', ios(0), ios(5, 'Hai pagato 12,50\u00a0EUR  presso Bar Sole\u200e')],
    ['titolo diverso, stesso negozio e importo', ios(0), android(5, 'x1', TESTO, 'Revolut Bank')],
    ['prelievo', ios(0, 'Prelievo ATM 100,00 EUR presso ATM BCA'), ios(4, 'Prelievo ATM 100,00 EUR presso ATM BCA')],
  ])('%s, una dopo l’altra e insieme', async (_n, uno, altro) => {
    for (const insieme of [false, true]) {
      const { g, a, b } = await due();
      const r = insieme ? await Promise.all([g.post(a, uno), g.post(b, altro)]) : [await g.post(a, uno), await g.post(b, altro)];
      const nuove = r.filter((x) => x.json.status !== 'duplicate');
      expect(r.map((x) => x.status)).toEqual([200, 200]);
      expect(nuove).toHaveLength(1);
      const rows = await live(g);
      expect(new Set(rows.map((x) => x.amount)).size).toBe(rows.length); // un movimento, o i due lati di un prelievo
      expect(rows.every((x) => !x.dup)).toBe(true);
      // La copia resta fra le notifiche ricevute, legata alla spesa, e il telefono risulta attivo.
      expect((await g.db.prepare("SELECT COUNT(*) AS n FROM captures WHERE status = 'duplicate' AND transaction_id = ?").bind(nuove[0].json.transaction_id).first<{ n: number }>())!.n).toBe(1);
      expect((await g.db.prepare('SELECT COUNT(*) AS n FROM devices WHERE last_capture_at IS NOT NULL').first<{ n: number }>())!.n).toBe(2);
      expect((await g.db.prepare("SELECT COUNT(*) AS n FROM capture_claims WHERE hash LIKE 'busy|%'").first<{ n: number }>())!.n).toBe(0);
    }
  });

  it('tre telefoni insieme: una spesa sola', async () => {
    const { g, a, b } = await due();
    const c = await phone(g, 'C');
    await Promise.all([g.post(a, ios(0)), g.post(b, ios(1)), g.post(c, ios(2))]);
    expect(await live(g)).toHaveLength(1);
  });

  // Ogni telefono manda una copia di ogni acquisto: due caffè uguali restano due, in qualunque ordine arrivino.
  it.each([
    ['A1 B1 A2 B2', [['a', 0], ['b', 3], ['a', 60], ['b', 63]]],
    ['A1 A2 B1 B2', [['a', 0], ['a', 60], ['b', 3], ['b', 63]]],
    ['A1 B1, poi B2 prima di A2', [['a', 0], ['b', 3], ['b', 60], ['a', 63]]],
    ['A1 B2 (tardi) A2 B1', [['a', 0], ['b', 100], ['a', 130], ['b', 132]]],
  ] as Array<[string, Array<['a' | 'b', number]>]>)('due acquisti veri uguali da due telefoni restano due: %s', async (_n, arrivi) => {
    const { g, a, b } = await due();
    for (const [chi, s] of arrivi) await g.post(chi === 'a' ? a : b, ios(s));
    expect(await live(g)).toHaveLength(2);
  });

  it.each([
    ['un altro importo', ios(5, 'Hai pagato 13,50 EUR presso Bar Sole'), 'created|review', false],
    ['un altro negozio', ios(5, 'Hai pagato 12,50 EUR presso Farmacia Miro'), 'created|review', false],
    ['un altro negozio nel titolo', { ...ios(5), title: 'Farmacia Miro', text: '12,50 EUR con Visa ••1234' }, 'created|review', false],
    ['stesso pagamento scritto in un altro modo', ios(5, 'Pagamento di 12,50 EUR presso Bar Sole eseguito'), 'review', true],
    ['identica ma 5 minuti dopo', ios(300), 'review', true],
    ['identica ma un’ora dopo', ios(3600), 'created|review', false],
  ])('%s: resta una spesa a sé', async (_n, altra, stato, dup) => {
    const { g, a, b } = await due();
    await g.post(a, altra.title === 'Farmacia Miro' ? { ...ios(0), title: 'Bar Sole', text: '12,50 EUR con Visa ••1234' } : ios(0));
    expect((await g.post(b, altra)).json.status).toMatch(new RegExp(`^(${stato})$`));
    const rows = await live(g);
    expect(rows).toHaveLength(2);
    expect(!!rows[1].dup).toBe(dup);
  });

  // Il comando iPhone si copia da solo con iCloud: due iPhone possono usare lo stesso indirizzo.
  it('stesso indirizzo su due telefoni: vale entro 30 secondi, poi si chiede; con un codice proprio si chiede sempre', async () => {
    for (const [s, n] of [[8, 1], [45, 2]]) {
      const { g, a } = await due();
      await Promise.all([g.post(a, ios(0)), g.post(a, ios(s))]);
      const rows = await live(g);
      expect(rows).toHaveLength(n);
      expect(rows.filter((x) => !x.dup)).toHaveLength(1);
    }
    const { g, a } = await due();
    await g.post(a, android(0, 'x1'));
    await g.post(a, android(8, 'x2'));
    expect((await live(g)).map((x) => x.dup)).toEqual([0, 1]);
  });

  it('spesa già corretta o eliminata: la copia arrivata dopo non la rimette', async () => {
    for (const elimina of [false, true]) {
      const { g, a, b } = await due();
      const id = (await g.post(a, ios(0))).json.transaction_id;
      expect((elimina ? await g.del(`/transactions/${id}`) : await g.put(`/transactions/${id}`, { amount: 11 })).status).toBe(200);
      expect((await g.post(b, ios(20))).json.status).toBe('duplicate');
      expect((await live(g)).map((x) => x.amount)).toEqual(elimina ? [] : [-11_000]);
    }
  });

  it('se la prima fallisce dopo la copia, la sua ripresa dalla coda registra la spesa una volta', async () => {
    const { g, a, b } = await due();
    const id = (await g.post(a, ios(0))).json.transaction_id;
    await g.post(b, ios(3));
    // Come l'annullamento di un tentativo fallito: movimento, ricevuta e prenotazione tolti, notifica in coda.
    await g.db.prepare('DELETE FROM captures WHERE transaction_id = ? AND status <> ?').bind(id, 'duplicate').run();
    await g.db.prepare('DELETE FROM transactions WHERE id = ?').bind(id).run();
    await g.db.prepare('DELETE FROM capture_claims').run();
    expect((await g.post(a, ios(0))).json.status).not.toBe('duplicate');
    expect(await live(g)).toHaveLength(1);
  });

  it('«È un’altra spesa» registra la copia come spesa a sé, una volta sola', async () => {
    const { g, a, b } = await due();
    await g.post(a, ios(0));
    const copia = (await g.post(b, ios(3))).json.capture_id;
    expect((await g.post(`/capture/captures/${copia}/retry`, {})).status).toBe(400);
    expect((await g.post(`/capture/captures/${copia}/retry?separate=1`, {})).json.status).not.toBe('duplicate');
    expect((await live(g)).map((x) => x.dup)).toEqual([0, 0]);
    expect((await g.post(`/capture/captures/${copia}/retry?separate=1`, {})).status).toBe(400);
  });
});
