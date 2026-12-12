// Rotte del Worker sopra il D1 in memoria: controlli dei valori mandati dal browser (revisione dell'8 dic 2026, confronto
// fra quattro audit). Più veloce dell'integrazione: niente wrangler, cambi fissi.
import { describe, expect, it } from 'vitest';
import worker from '../../worker/index';
import { runRecurring } from '../../worker/recurring';
import { memoryD1 } from './d1mem';
import { nextDate } from '../../shared/recurring';
import { AMBIGUOUS, ORPHAN, readyToConfirm } from '../../shared/review';

const ctx = { waitUntil: () => {}, passThroughOnException: () => {} };
const env = (db: D1Database) => ({ DB: db, FX_FIXED: 'IDR:0.00005,USD:0.9', GUEST_LIMITS: '1000,100000' }) as never;

type Guest = Awaited<ReturnType<typeof guest>>;

/** Un ospite nuovo su un database in memoria, con le richieste già firmate dal suo cookie. */
async function guest(db = memoryD1()) {
  const res = await worker.fetch(new Request('https://ledgy.test/api/guest', { method: 'POST' }), env(db), ctx as never);
  const cookie = res.headers.get('set-cookie')!.split(';')[0];
  const call = async (method: string, path: string, json?: unknown) => {
    const r = await worker.fetch(new Request(`https://ledgy.test/api${path}`, {
      method, headers: { cookie, 'content-type': 'application/json', origin: 'https://ledgy.test' }, body: json === undefined ? undefined : JSON.stringify(json),
    }), env(db), ctx as never);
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
  };
}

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
    vi.stubGlobal('fetch', async () => new Response(null, { status: 201 }));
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

describe('debug del 10 dic (cinque agenti)', () => {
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
    ['notifica e SMS, uno con il nome più lungo', 'Pembayaran Rp 50.000 ke WARUNG MADE. Ref 123456789012', 'Pembayaran Rp 50.000 di WARUNG MADE UBUD Ref:123456789012'],
    ['con e senza trattino e accento', 'Pagamento di 12,50 EUR presso Café Batu-Bolong. Rif. 993471028542', 'Pagamento di 12,50 EUR presso CAFE BATU BOLONG Rif. 993471028542'],
  ])('D5 la stessa ricevuta in due avvisi (%s) è un movimento solo', async (_n, push, sms) => {
    const g = await guest();
    const path = await device(g);
    expect((await g.post(path, { title: 'Banca', text: push, posted_at: '2026-12-01T10:00:00+08:00' })).json.transaction_id).toBeTruthy();
    // L'SMS arriva venti minuti dopo: fuori dai tre minuti in cui due spese uguali sono un possibile doppione.
    expect((await g.post(path, { title: 'Banca', text: sms, posted_at: '2026-12-01T10:20:00+08:00' })).json.status).toBe('duplicate');
    expect(await txs(g, 'id')).toHaveLength(1);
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
    ['con le scelte di «Chiedimi»', 'ask', {}, { status: 'confirmed', review_reason: null }],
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
