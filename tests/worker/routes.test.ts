// Rotte del Worker sopra il D1 in memoria: controlli dei valori mandati dal browser (revisione dell'8 dic 2026, confronto
// fra quattro audit). Più veloce dell'integrazione: niente wrangler, cambi fissi.
import { describe, expect, it } from 'vitest';
import worker from '../../worker/index';
import { memoryD1 } from './d1mem';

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
