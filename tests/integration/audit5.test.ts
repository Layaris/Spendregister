// Regressioni della quinta verifica (1 dic 2026, casi 287-307, docs/verifica-287-307.md). Un test per causa; le varianti
// con la stessa causa stanno nello stesso test. Worker e D1 locali, cambi fissi dei test.
import { describe, expect, it } from 'vitest';
import { addFile, BASE, balances, Client, exportFile, guest, items, phone } from './helpers';

const acc = async (c: Client, name: string, currency: string, initial: number) => (await c.post('/api/accounts', { name, currency, initial_balance: initial })).json.id as string;
const byName = async (c: Client, name: string) => ((await c.get('/api/bootstrap')).json.accounts as any[]).filter((a) => a.name === name).map((a) => a.balance).sort((x, y) => x - y);
// Il cron usa la data del fuso del bilancio (Asia/Makassar, +8).
const local = (n = 0) => new Date(Date.now() + 8 * 3600_000 + n * 86400_000).toISOString().slice(0, 10);
const cron = async () => expect((await fetch(`${BASE}/__scheduled?cron=0+1+*+*+*`)).status).toBe(200);
const rata = (c: Client, merchant: string, eur: number, extra: Record<string, unknown> = {}) =>
  c.post('/api/recurring', { merchant, period: 'month', every: 1, amount_eur: -eur * 1000, status: 'confirmed', next_date: local(), auto_add: true, ...extra });
const live = async (c: Client) => (await items(c)).filter((t) => !t.duplicate_of);

describe('verifica 1 dic (5) · rate automatiche', () => {
  it('287 · rata portata con «Aggiungi» in un altro profilo: la spesa vera la sostituisce, saldo 400 €', async () => {
    const a = await guest();
    const casa = await acc(a, 'Casa 287', 'EUR', 500);
    await rata(a, 'Palestra 287', 100, { account_id: casa });
    await cron();
    const b = await guest();
    await addFile(b, await exportFile(a));
    const target = ((await b.get('/api/bootstrap')).json.accounts as any[]).find((x) => x.name === 'Casa 287').id;
    await b.post('/api/transactions', { amount: 100, currency: 'EUR', merchant: 'Palestra 287', account_id: target, occurred_at: `${local()} 12:00:00` });
    expect((await balances(b))['Casa 287']).toBe(400_000);
  });
  it('288 · pagato prima dal conto Ufficio, la rata del conto Casa si registra lo stesso: 450 € e 450 €', async () => {
    const c = await guest();
    const casa = await acc(c, 'Casa 288', 'EUR', 500);
    const ufficio = await acc(c, 'Ufficio 288', 'EUR', 500);
    await rata(c, 'Fornitore 288', 50, { account_id: casa });
    await c.post('/api/transactions', { amount: 50, currency: 'EUR', merchant: 'Fornitore 288', account_id: ufficio, occurred_at: `${local()} 08:00:00` });
    await cron();
    const b = await balances(c);
    expect([b['Casa 288'], b['Ufficio 288']]).toEqual([450_000, 450_000]);
  });
  it('301 · nota ed etichetta scritte sulla rata restano sulla spesa vera', async () => {
    const c = await guest();
    await rata(c, 'Assicurazione 301', 100);
    await cron();
    const r = (await items(c)).find((t) => t.source === 'recurring');
    await c.put(`/api/transactions/${r.id}`, { note: 'Pratica rimborso n. 25', labels: ['Rimborsabile'] });
    await c.post('/api/transactions', { amount: 100, currency: 'EUR', merchant: 'Assicurazione 301', occurred_at: `${local()} 12:00:00` });
    const left = await live(c);
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ amount: -100_000, note: 'Pratica rimborso n. 25' });
    expect(left[0].labels).toHaveLength(1);
  });
});

describe('verifica 1 dic (5) · ricevute', () => {
  const text = 'Hai pagato 80,00 EUR a Elettronica Sud. RRN 805300192745';
  it('289 e 304 · stessa ricevuta diretta e dalla coda di un altro telefono: un addebito; il rimborso che la cita è un’entrata', async () => {
    const c = await guest();
    const a = await phone(c);
    const b = await phone(c);
    await c.post(a, { title: 'Revolut', text, posted_at: `${local()}T10:00:00+08:00`, v: '7' });
    const record = (code: string) => `=====LEDGY=====\nledgy-q1\n${code}\n${local()}T10:12:00+08:00\nRevolut\n${text}\n`;
    await c.req('POST', `${b}/batch?v=7`, record('2026-12-01T10:12:00+08:00-111111111'), { 'content-type': 'text/plain' });
    await c.req('POST', `${b}/batch?v=7`, record('2026-12-01T10:13:00+08:00-222222222'), { 'content-type': 'text/plain' });
    await c.post(a, { title: 'Revolut', text: 'Rimborso di 30,00 EUR da Elettronica Sud. Original transaction ID 805300192745', posted_at: `${local()}T12:00:00+08:00`, v: '7' });
    expect((await live(c)).map((t) => t.amount).sort((x, y) => x - y)).toEqual([-80_000, 30_000]);
  });
  it('305 · dopo «Sostituisci» col backup di prima, la stessa ricevuta reinviata si registra', async () => {
    const { runRestore } = await import('../../shared/restore');
    const c = await guest();
    const url = await phone(c);
    const file = await exportFile(c);
    await c.post(url, { title: 'Revolut', text, posted_at: `${local()}T10:00:00+08:00` });
    const post = (async (path: string, json: any) => { const r = await c.post(`/api${path}`, json); if (r.status !== 200) throw new Error(r.json?.error ?? `HTTP ${r.status}`); return r.json; }) as any;
    await runRestore(file as any, (await exportFile(c)) as any, post, () => {}, () => exportFile(c) as any);
    expect(await live(c)).toHaveLength(0);
    const again = await c.post(url, { title: 'Revolut', text, posted_at: `${local()}T10:00:00+08:00` });
    expect(again.json.status).not.toBe('duplicate');
    expect((await live(c)).map((t) => t.amount)).toEqual([-80_000]);
  });
  it('300 · due carte della stessa banca sullo stesso iPhone: ognuna sul suo conto', async () => {
    const c = await guest();
    const personale = await acc(c, 'Personale 300', 'EUR', 500);
    const lavoro = await acc(c, 'Lavoro 300', 'EUR', 500);
    const url = await phone(c);
    const pay = async (eur: number, shop: string, end: string, day: number) =>
      (await c.post(url, { title: 'Banco Aurora', text: `You paid ${eur}.00 EUR to ${shop} using card ending ${end}.`, posted_at: `2026-11-${day}T10:00:00+08:00` })).json.transaction_id as string;
    await c.put(`/api/transactions/${await pay(5, 'Cartoleria Sole', '1111', 20)}`, { account_id: personale });
    await c.put(`/api/transactions/${await pay(6, 'Ferramenta Luna', '2222', 22)}`, { account_id: lavoro });
    const x = await pay(40, 'Panetteria Centro', '1111', 25);
    const y = await pay(60, 'Ristorante Fiera', '2222', 27);
    const list = await items(c);
    expect([list.find((t) => t.id === x).account_id, list.find((t) => t.id === y).account_id]).toEqual([personale, lavoro]);
  });
});

describe('verifica 1 dic (5) · conti', () => {
  it('290 · stesso modulo rimandato: un conto; archiviato e ricreato: un conto attivo', async () => {
    const c = await guest();
    const form = { name: 'Risparmi 290', currency: 'EUR', initial_balance: 1000, client_id: 'conto-290-modulo-a' };
    const first = (await c.post('/api/accounts', form)).json.id;
    expect((await c.post('/api/accounts', form)).json.id).toBe(first);
    await c.put(`/api/accounts/${first}`, { archived: true });
    const again = (await c.post('/api/accounts', { name: 'Archivio 290', currency: 'EUR', initial_balance: 0 })).json.id;
    await c.put(`/api/accounts/${again}`, { archived: true });
    await c.post('/api/accounts', { name: 'Archivio 290', currency: 'EUR', initial_balance: 0 });
    const active = ((await c.get('/api/bootstrap')).json.accounts as any[]).map((a) => a.name);
    expect(active.filter((n) => n === 'Risparmi 290')).toHaveLength(0);
    expect(active.filter((n) => n === 'Archivio 290')).toHaveLength(1);
  });
  it('291 e 302 · «Aggiungi» un backup: omonimi in blocchi diversi e categorie omonime di tipo diverso restano distinti', async () => {
    const acct = (id: string, name: string, initial: number) => ({ id, name, type: 'bank', currency: 'EUR', initial_balance: initial, archived: 0, position: 1, created_at: '2026-11-01T00:00:00Z' });
    const tx = (id: string, account: string, amount: number, category: string | null = null) => ({
      id, type: amount < 0 ? 'expense' : 'income', account_id: account, amount, currency: 'EUR', amount_eur: amount, fx_rate: 1,
      occurred_at: '2026-11-20 10:00:00', merchant: `M ${id}`, source: 'manual', status: 'confirmed', category_id: category,
    });
    const file = { tables: {
      accounts: [acct('a291-1', 'Banca 291', 100_000), ...Array.from({ length: 200 }, (_, i) => acct(`a291-f${i}`, `Riempitivo ${i}`, 0)), acct('a291-2', 'Banca 291', 200_000)],
      categories: [{ id: 'c302-in', name: 'Consulenza 302', kind: 'income', parent_id: null, archived: 0, position: 1, created_at: '2026-11-01T00:00:00Z' }, { id: 'c302-out', name: 'Consulenza 302', kind: 'expense', parent_id: null, archived: 0, position: 2, created_at: '2026-11-01T00:00:00Z' }],
      transactions: [tx('t291-1', 'a291-1', -10_000), tx('t291-2', 'a291-2', -20_000), tx('t302-in', 'a291-1', 180_000, 'c302-in'), tx('t302-out', 'a291-1', -40_000, 'c302-out')],
    } };
    const c = await guest();
    await addFile(c, file);
    expect(await byName(c, 'Banca 291')).toEqual([180_000, 230_000]);
    const cats = ((await c.get('/api/bootstrap')).json.categories as any[]).filter((x) => x.name === 'Consulenza 302');
    expect(cats.map((x) => x.kind).sort()).toEqual(['expense', 'income']);
    const income = (await items(c)).find((t) => t.amount === 180_000);
    expect(cats.find((x) => x.id === income.category_id)?.kind).toBe('income');
  });
  it('292 · «Unisci» l’ospite: due conti «Banca» dell’ospite non finiscono nello stesso conto', async () => {
    const owner = await guest();
    const email = `v5-292-${Date.now()}@example.com`;
    expect((await owner.post('/api/register', { email, password: 'password-292-ok', choice: 'keep' })).status).toBe(201);
    const ob = await acc(owner, 'Banca 292', 'EUR', 100);
    await owner.post('/api/transactions', { amount: 10, currency: 'EUR', merchant: 'Spesa A', account_id: ob });
    const g = await guest();
    const g1 = await acc(g, 'Banca 292', 'EUR', 100);
    const g2 = (await g.post('/api/accounts', { name: 'Banca 292', currency: 'EUR', initial_balance: 200, client_id: 'conto-292-secondo' })).json.id;
    await g.post('/api/transactions', { amount: 20, currency: 'EUR', merchant: 'Spesa B', account_id: g1 });
    await g.post('/api/transactions', { amount: 30, currency: 'EUR', merchant: 'Spesa C', account_id: g2 });
    expect((await g.post('/api/login', { email, password: 'password-292-ok', choice: 'merge' })).status).toBe(200);
    // Audit dell'11 dic 2026: il conto assorbito porta con sé il suo saldo iniziale (prima 70.000: i 100 € dell'ospite
    // sparivano). 100 + 100 iniziali − 10 − 20 di spese = 170; il secondo conto resta a parte con 200 − 30.
    expect(await byName(g, 'Banca 292')).toEqual([170_000, 170_000]);
  });
  it('296 · conto della regola archiviato: la bozza confermata va sul conto principale, da rivedere', async () => {
    const c = await guest();
    const carta = await acc(c, 'Carta trasferte 296', 'EUR', 500);
    await c.post('/api/rules', { name: 'Cartoleria 296', definition: { conditions: [{ field: 'merchant', op: 'contains', value: 'cartoleria gialla' }], actions: { account_id: carta } } });
    await c.put(`/api/accounts/${carta}`, { archived: true });
    const id = (await c.post('/api/transactions', { amount: 10, currency: 'EUR', merchant: 'Cartoleria Gialla', client_id: 'bozza-296-assistente' })).json.id;
    const t = (await c.get(`/api/transactions/${id}`)).json;
    expect(t.account_id).not.toBe(carta);
    expect(t.status).toBe('review');
  });
  it('295 · cambiare solo l’importo dell’uscita non sposta l’ora dell’accredito (06:00 e 22:00)', async () => {
    const c = await guest();
    const from = await acc(c, 'Uscita 295', 'EUR', 500);
    const to = await acc(c, 'Arrivo 295', 'EUR', 0);
    const leg = (id: string, account: string, amount: number, at: string) => ({ id, type: 'transfer', account_id: account, amount, currency: 'EUR', amount_eur: amount, fx_rate: 1, occurred_at: at, merchant: 'Giroconto', source: 'wallet', status: 'confirmed', transfer_group: 'g295' });
    expect((await c.post('/api/backup/import/begin', { mode: 'merge', format: 'ledgy-backup', version: 1 })).status).toBe(200);
    expect((await c.post('/api/backup/import/chunk', { mode: 'merge', table: 'transactions', rows: [leg('t295-out', from, -40_000, '2026-11-20T06:00:00+08:00'), leg('t295-in', to, 40_000, '2026-11-20T22:00:00+08:00')], maps: {} })).status).toBe(200);
    await c.put('/api/transactions/t295-out', { amount: 45 });
    const after = (await c.get('/api/transactions/t295-in')).json;
    expect(after).toMatchObject({ amount: 45_000, occurred_at: '2026-11-20T22:00:00+08:00' });
  });
});

describe('verifica 1 dic (5) · Wallet', () => {
  const run = async (c: Client, token: string, targets: Record<string, string>) => {
    const p = (await c.post('/api/import/wallet/prepare', { token })).json;
    const accounts = p.accounts.map((a: any) => ({ id: a.id, name: a.name, currency: a.currency, type: a.type, target: targets[a.id] ?? 'skip' }));
    const map = (await c.post('/api/import/wallet/start', { accounts, labels: [] })).json.accounts as Record<string, string>;
    for (let offset: number | null = 0, n = 0; offset != null && n < 20; n++) offset = (await c.post('/api/import/wallet/page', { token, offset, accounts: map, categories: {}, before: null })).json.next;
    return p;
  };
  it('294 · due conti Wallet nello stesso conto Ledgy: alla seconda importazione si propongono entrambi lì', async () => {
    const c = await guest();
    const famiglia = await acc(c, 'Famiglia 294', 'EUR', 0);
    await run(c, 'wallet-v3', { 'v3-sgd': famiglia, 'v3-usd': famiglia });
    const again = await run(c, 'wallet-v3', {});
    expect(again.accounts.filter((a: any) => a.id === 'v3-sgd' || a.id === 'v3-usd').map((a: any) => a.suggest)).toEqual([famiglia, famiglia]);
  });
});
