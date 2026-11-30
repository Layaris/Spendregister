// Regressioni del registro dell'audit del 30 novembre 2026 (docs/audit-completo-2026-11-30.md).
// Ogni prova porta il numero del caso; dati sintetici, Worker e D1 locali, cambi fissi (IDR, SGD, USD, AED).
import { describe, expect, it } from 'vitest';
import { balances, Client, guest, items, own, phone, spent } from './helpers';

const send = (c: Client, url: string, b: unknown) => c.post(url, b);

describe('audit 30 nov · cattura, doppioni e notifiche', () => {
  it('108 · due consegne simultanee dello stesso riferimento: una sola spesa (anche in sequenza)', async () => {
    const c = await guest();
    const url = await phone(c);
    for (let i = 0; i < 6; i++) {
      const b = { title: 'Revolut', text: `Hai pagato ${10 + i},00 EUR a Bar Simultaneo`, ref: `rif-${i}` };
      const [r1, r2] = await Promise.all([send(c, url, b), send(c, url, b)]);
      expect([r1.status, r2.status]).toEqual([200, 200]);
      expect([r1.json.status, r2.json.status].filter((s) => s === 'duplicate')).toHaveLength(1);
    }
    expect((await send(c, url, { title: 'Revolut', text: 'Hai pagato 10,00 EUR a Bar Simultaneo', ref: 'rif-0' })).json.status).toBe('duplicate');
    expect(await items(c)).toHaveLength(6);
    expect(await spent(c)).toBe(75_000);
  });

  it('104 · due pagamenti uguali in ore diverse sono due spese; il reinvio con la stessa ora resta uno', async () => {
    const c = await guest();
    const url = await phone(c);
    const text = 'Hai pagato 8,00 EUR a Bar Centrale';
    await send(c, url, { title: 'Revolut', text, posted_at: '2026-11-20T09:00:00+08:00' });
    await send(c, url, { title: 'Revolut', text, posted_at: '2026-11-20T09:20:00+08:00' });
    await send(c, url, { title: 'Revolut', text, posted_at: '2026-11-21T09:00:00+08:00' });
    expect((await send(c, url, { title: 'Revolut', text, posted_at: '2026-11-20T09:00:00+08:00' })).json.status).toBe('duplicate');
    expect(await items(c)).toHaveLength(3);
    expect(await spent(c)).toBe(24_000);
  });

  it('97 · due reinvii simultanei della stessa spesa in coda: una riga, entrambi con successo', async () => {
    const c = await guest();
    for (let i = 0; i < 6; i++) {
      const b = { amount: 10, currency: 'EUR', merchant: `Coda ${i}`, client_id: `coda-simultanea-${i}` };
      const rs = await Promise.all([c.post('/api/transactions', b), c.post('/api/transactions', b)]);
      expect(rs.map((r) => r.status).sort()).toEqual([200, 201]);
      expect(rs[0].json.id).toBe(rs[1].json.id);
    }
    expect(await items(c)).toHaveLength(6);
  });

  it('106 · negozi cinesi diversi non sono doppioni; lo stesso nome sì', async () => {
    const c = await guest();
    const url = await phone(c);
    await send(c, url, { title: 'WeChat', text: '支付 25.00 CNY 商户 广州书店', merchant: '广州书店', amount: 25, currency: 'CNY', posted_at: '2026-11-20T10:00:00+08:00' });
    await send(c, url, { title: 'WeChat', text: '支付 25.00 CNY 商户 天河超市', merchant: '天河超市', amount: 25, currency: 'CNY', posted_at: '2026-11-20T10:02:00+08:00' });
    let list = await items(c);
    expect(list.filter((t) => t.duplicate_of)).toHaveLength(0);
    await send(c, url, { title: 'WeChat 2', text: '支付 25.00 CNY 商户 天河超市', merchant: '天河超市', amount: 25, currency: 'CNY', posted_at: '2026-11-20T10:03:00+08:00' });
    list = await items(c);
    expect(list.filter((t) => t.duplicate_of)).toHaveLength(1);
  });

  it('110 · un pagamento rifiutato non viene addebitato (italiano e inglese), quello riuscito sì', async () => {
    const c = await guest();
    const url = await phone(c);
    const before = (await balances(c)).Contanti;
    expect((await send(c, url, { title: 'Banca', text: 'Pagamento con carta rifiutato: 19,00 EUR presso Cartoleria Sole.' })).json.status).toBe('unrecognized');
    expect((await send(c, url, { title: 'Banca', text: 'Pagamento rifiutata: 19,00 EUR presso Cartoleria Sole.' })).json.status).toBe('unrecognized');
    expect((await send(c, url, { title: 'Banca', text: 'Card payment declined: 19.00 EUR at Cartoleria Sole.' })).json.status).toBe('unrecognized');
    expect((await balances(c)).Contanti).toBe(before);
    await send(c, url, { title: 'Banca', text: 'Pagamento con carta: 19,00 EUR presso Cartoleria Sole.' });
    expect((await balances(c)).Contanti).toBe(before - 19_000);
  });

  it('111 · il saldo disponibile nella notifica non è l’importo dell’acquisto', async () => {
    const c = await guest();
    const url = await phone(c);
    await send(c, url, { title: 'Banca', text: 'Available balance: 85.00 EUR. Card payment: 15.00 EUR at Cartoleria Sole.' });
    await send(c, url, { title: 'Banca', text: 'Card payment: 15.00 EUR at Cartoleria Luna. Available balance: 70.00 EUR.' });
    expect((await items(c)).map((t) => t.amount).sort()).toEqual([-15_000, -15_000]);
  });

  it('112 · ¥ seguito da CNY è yuan con i centesimi; il solo ¥ in WeChat è yuan; JPY resta yen', async () => {
    const c = await guest();
    const url = await phone(c);
    await send(c, url, { title: 'WeChat', text: 'Paid ¥28.50 CNY at WEIXIN*Cartoleria Sole.' });
    await send(c, url, { title: 'WeChat', text: 'WeChat Pay: paid ¥12.30 at WEIXIN*Libreria Est.' });
    await send(c, url, { title: 'Banca', text: 'Paid 29 JPY at Konbini.' });
    const list = await items(c);
    expect(list.map((t) => [t.currency, Math.abs(t.amount)]).sort()).toEqual([['CNY', 12_300], ['CNY', 28_500], ['JPY', 29_000]]);
  });

  it('113 · il rimborso WeChat in cinese è un’entrata; il pagamento resta un’uscita', async () => {
    const c = await guest();
    const url = await phone(c);
    await send(c, url, { title: 'WeChat', text: '退款到账：28.50 CNY。商户：百货商店。' });
    await send(c, url, { title: 'Banca', text: 'Hai ricevuto un rimborso di 28,50 CNY da Negozio' });
    await send(c, url, { title: 'WeChat', text: '支付成功：10.00 CNY。商户：百货商店。' });
    expect((await items(c)).map((t) => [t.type, t.amount]).sort()).toEqual([['expense', -10_000], ['income', 28_500], ['income', 28_500]]);
  });
});

/** Inserisce movimenti con importi e cambi scelti (come un backup), per i casi con cambi storici. */
async function importTx(c: Client, rows: Array<Record<string, unknown>>) {
  await c.post('/api/backup/import/begin', { mode: 'merge', format: 'ledgy-backup', version: 1 });
  const r = await c.post('/api/backup/import/chunk', { mode: 'merge', table: 'transactions', rows, maps: {} });
  expect(r.status).toBe(200);
}
const total = async (c: Client) => (await c.get('/api/bootstrap')).json.accounts.reduce((a: number, x: any) => a + (x.balance_eur ?? 0), 0);
const tx = async (c: Client, id: string) => (await c.get(`/api/transactions/${id}`)).json;

describe('audit 30 nov · importi, cambi, saldi e revisione', () => {
  it('13 · spesa e rimborso identici hanno controvalori opposti', async () => {
    const c = await guest();
    const a = (await c.post('/api/transactions', { amount: 10100, currency: 'IDR', merchant: 'Toko', occurred_at: '2026-11-20T10:00:00+08:00' })).json.id;
    const b = (await c.post('/api/transactions', { amount: 10100, currency: 'IDR', merchant: 'Toko', type: 'income', occurred_at: '2026-11-20T10:00:00+08:00' })).json.id;
    expect((await tx(c, a)).amount_eur + (await tx(c, b)).amount_eur).toBe(0);
    expect((await tx(c, a)).amount_eur).toBe(-510);
  });

  it('17 · cambiare l’importo riusa il cambio dello stesso giorno; senza cambio il controvalore manca e si dice', async () => {
    const c = await guest();
    await importTx(c, [
      { id: 'tx_chf_audit17', type: 'expense', amount: -100_000, currency: 'CHF', amount_eur: -105_000, fx_rate: 1.05, fx_date: '2026-11-10', occurred_at: '2026-11-10T10:00:00+08:00', merchant: 'Bern', source: 'import', status: 'confirmed' },
      { id: 'tx_eur_audit17', type: 'expense', amount: -50_000, currency: 'EUR', amount_eur: -50_000, fx_rate: 1, occurred_at: '2026-11-10T11:00:00+08:00', merchant: 'Roma', source: 'import', status: 'confirmed' },
    ]);
    const chf = (await items(c)).find((t) => t.merchant === 'Bern');
    await c.put(`/api/transactions/${chf.id}`, { amount: 200 });
    expect(await tx(c, chf.id)).toMatchObject({ amount: -200_000, amount_eur: -210_000, fx_rate: 1.05, status: 'confirmed' });
    const eur = (await items(c)).find((t) => t.merchant === 'Roma');
    await c.put(`/api/transactions/${eur.id}`, { amount: 200, currency: 'CHF' });
    const after = await tx(c, eur.id);
    expect(after).toMatchObject({ amount: -200_000, currency: 'CHF', amount_eur: 0, fx_rate: null, status: 'review' });
    expect(after.review_reason).toContain('Cambio non disponibile');
  });

  it('16 · riunire parti su conti diversi o di tipo diverso si rifiuta; sullo stesso conto conserva i totali', async () => {
    const c = await guest();
    const o = await own(c);
    const casa = (await c.post('/api/accounts', { name: 'Casa', currency: 'EUR', initial_balance: 0 })).json.id;
    const id = (await c.post('/api/transactions', { amount: 100, currency: 'EUR', merchant: 'Ikea', account_id: o.acc_cash })).json.id;
    const parts = (await c.post(`/api/transactions/${id}/split`, { parts: [{ amount: 40, category_id: o.cat_home }, { amount: 60, category_id: o.cat_food }] })).json.ids;
    await c.put(`/api/transactions/${parts[1]}`, { account_id: casa });
    expect((await c.post(`/api/transactions/${id}/unsplit`)).status).toBe(400);
    await c.put(`/api/transactions/${parts[1]}`, { account_id: o.acc_cash, type: 'income' });
    expect((await c.post(`/api/transactions/${id}/unsplit`)).status).toBe(400);
    await c.put(`/api/transactions/${parts[1]}`, { type: 'expense' });
    const before = await total(c);
    expect((await c.post(`/api/transactions/${id}/unsplit`)).status).toBe(200);
    expect(await total(c)).toBe(before);
    expect((await tx(c, id)).amount).toBe(-100_000);
  });

  it('56 · le parti di uno scontrino in valuta tornano al centesimo e non cambiano segno', async () => {
    const c = await guest();
    const id = (await c.post('/api/transactions', { amount: 0.2, currency: 'SGD', merchant: 'Kopi' })).json.id; // 0,14 €
    const total0 = (await tx(c, id)).amount_eur;
    const ids = (await c.post(`/api/transactions/${id}/split`, { parts: [{ amount: 0.1 }, { amount: 0.1 }] })).json.ids;
    const eurs = await Promise.all(ids.map(async (x: string) => (await tx(c, x)).amount_eur));
    expect(eurs.reduce((a: number, b: number) => a + b, 0)).toBe(total0);
    expect(eurs.every((e: number) => e % 10 === 0 && e <= 0)).toBe(true);
    for (let i = 0; i < 3; i++) {
      const s = (await c.post('/api/transactions', { amount: 200, currency: 'IDR', merchant: `Parkir ${i}` })).json.id;
      const p = (await c.post(`/api/transactions/${s}/split`, { parts: [...Array(6).fill({ amount: 31 }), { amount: 14 }] })).json.ids;
      const e = await Promise.all(p.map(async (x: string) => (await tx(c, x)).amount_eur));
      expect(e.every((v: number) => v <= 0)).toBe(true);
      expect(e.reduce((a: number, b: number) => a + b, 0)).toBe(-10);
    }
    const st = (await c.get('/api/stats?from=2000-01-01&to=2100-01-01')).json;
    expect(st.income).toBe(0);
  });

  it('55 · due divisioni simultanee: sempre due righe per l’importo originale', async () => {
    const c = await guest();
    for (let i = 0; i < 10; i++) {
      const id = (await c.post('/api/transactions', { amount: 10, currency: 'EUR', merchant: `Split ${i}` })).json.id;
      const body = { parts: [{ amount: 4 }, { amount: 6 }] };
      const rs = await Promise.all([c.post(`/api/transactions/${id}/split`, body), c.post(`/api/transactions/${id}/split`, body)]);
      expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
      const rows = (await items(c, `&q=Split ${i}`));
      expect(rows.map((t) => t.amount).sort((a, b) => a - b)).toEqual([-6000, -4000]);
    }
  });

  it('54 · un sospetto doppione non si divide prima della decisione', async () => {
    const c = await guest();
    const p1 = await phone(c);
    const p2 = await phone(c);
    const text = 'Hai pagato 10,00 EUR a Bar Doppio';
    await c.post(p1, { title: 'Revolut', text, posted_at: '2026-11-20T10:00:00+08:00' });
    await c.post(p2, { title: 'Revolut', text, posted_at: '2026-11-20T10:00:30+08:00' });
    const dup = (await items(c)).find((t) => t.duplicate_of);
    expect((await c.post(`/api/transactions/${dup.id}/split`, { parts: [{ amount: 4 }, { amount: 6 }] })).status).toBe(400);
    expect(await spent(c)).toBe(10_000);
  });

  it('39 · scegliere la categoria non cancella il cambio mancante né il doppione', async () => {
    const c = await guest();
    const o = await own(c);
    const p1 = await phone(c);
    const p2 = await phone(c);
    const r = await c.post(p1, { title: 'Banca', text: 'Pagamento 18,00 CHF presso Zurigo Bar', posted_at: '2026-11-20T10:00:00+08:00' });
    await c.post(`/api/transactions/${r.json.transaction_id}/confirm`, { category_id: o.cat_food });
    const chf = await tx(c, r.json.transaction_id);
    expect(chf.status).toBe('review');
    expect(chf.review_reason).toContain('Cambio non disponibile');
    expect((await c.post('/api/transactions/confirm-ready')).json.confirmed).toBe(0);
    const text = 'Hai pagato 10,00 EUR a Bar Gemello';
    await c.post(p1, { title: 'Revolut', text, posted_at: '2026-11-21T10:00:00+08:00' });
    await c.post(p2, { title: 'Revolut', text, posted_at: '2026-11-21T10:00:20+08:00' });
    const dup = (await items(c)).find((t) => t.duplicate_of);
    await c.post(`/api/transactions/${dup.id}/confirm`, { category_id: o.cat_food });
    expect((await tx(c, dup.id)).duplicate_of).toBeTruthy();
    expect((await c.get('/api/stats?from=2026-11-21&to=2026-11-22')).json.spent).toBe(10_000);
    // Scegliere esplicitamente "sono due spese" li conta entrambi.
    await c.post(`/api/transactions/${dup.id}/not-duplicate`);
    expect((await c.get('/api/stats?from=2026-11-21&to=2026-11-22')).json.spent).toBe(20_000);
  });

  it('38 · la conferma in blocco conferma solo i movimenti mostrati', async () => {
    const c = await guest();
    const o = await own(c);
    await importTx(c, [1, 2, 3].map((i) => ({ id: `tx_rev_${i}_a38`, type: 'expense', amount: -i * 1000, currency: 'EUR', amount_eur: -i * 1000, fx_rate: 1, occurred_at: `2026-11-1${i}T10:00:00+08:00`, merchant: `R${i}`, category_id: o.cat_food, source: 'import', status: 'review', review_reason: 'Da controllare per regola' })));
    const ids = (await items(c, '&status=review')).map((t) => t.id).slice(0, 2);
    expect((await c.post('/api/transactions/confirm-ready', { ids })).json.confirmed).toBe(2);
    expect(await items(c, '&status=review')).toHaveLength(1);
  });

  it('105 · «Unisci» non cancella l’ultimo movimento se l’originale non c’è più', async () => {
    const c = await guest();
    const p1 = await phone(c);
    const p2 = await phone(c);
    const text = 'Hai pagato 10,00 EUR a Bar Unico';
    const first = await c.post(p1, { title: 'Revolut', text, posted_at: '2026-11-20T10:00:00+08:00' });
    await c.post(p2, { title: 'Revolut', text, posted_at: '2026-11-20T10:00:10+08:00' });
    const dup = (await items(c)).find((t) => t.duplicate_of);
    await c.del(`/api/transactions/${first.json.transaction_id}`);
    // L'unico rimasto non è più proposto come doppione e «Unisci» non lo cancella.
    expect((await tx(c, dup.id)).duplicate_of).toBeNull();
    expect((await c.post(`/api/transactions/${dup.id}/merge`)).status).toBeGreaterThanOrEqual(400);
    expect(await items(c)).toHaveLength(1);
    expect(await spent(c)).toBe(10_000);
  });

  it('42 · modificare o eliminare un lato del prelievo non cambia il patrimonio', async () => {
    const c = await guest();
    const url = await phone(c);
    const start = await total(c);
    await c.post(url, { title: '💳 Cash withdrawal', text: '💳 Cash withdrawal\n\n1,000,000.00 IDR | ATM BCA CANGGU | Cash withdrawal' });
    expect(await total(c)).toBe(start);
    const legIn = (await items(c)).find((t) => t.type === 'transfer' && t.amount > 0);
    await c.put(`/api/transactions/${legIn.id}`, { amount: 800_000 });
    const legs = (await items(c)).filter((t) => t.type === 'transfer');
    expect(legs.map((t) => t.amount).sort((a, b) => a - b)).toEqual([-800_000_000, 800_000_000]);
    expect(await total(c)).toBe(start);
    await c.del(`/api/transactions/${legIn.id}`);
    expect(await items(c)).toHaveLength(0);
    expect(await total(c)).toBe(start);
  });

  it('43 · modificare una rettifica positiva ne conserva il verso', async () => {
    const c = await guest();
    const o = await own(c);
    await c.post(`/api/accounts/${o.acc_cash}/adjust`, { balance: 100 });
    await c.post(`/api/accounts/${o.acc_cash}/adjust`, { balance: 120 });
    const adj = (await items(c)).find((t) => t.amount === 20_000);
    await c.put(`/api/transactions/${adj.id}`, { amount: 10 });
    expect((await balances(c)).Contanti).toBe(110_000);
  });

  it('44 · due correzioni simultanee verso lo stesso saldo ne scrivono una (in sequenza: +10 e niente)', async () => {
    for (let i = 0; i < 10; i++) {
      const c = await guest();
      const o = await own(c);
      await c.post(`/api/accounts/${o.acc_cash}/adjust`, { balance: 100 });
      await Promise.all([c.post(`/api/accounts/${o.acc_cash}/adjust`, { balance: 110 }), c.post(`/api/accounts/${o.acc_cash}/adjust`, { balance: 110 })]);
      expect((await balances(c)).Contanti).toBe(110_000);
    }
    const c = await guest();
    const o = await own(c);
    expect((await c.post(`/api/accounts/${o.acc_cash}/adjust`, { balance: 110 })).json.diff).toBe(110_000);
    expect((await c.post(`/api/accounts/${o.acc_cash}/adjust`, { balance: 110 })).json.diff).toBe(0);
  });

  it('58 · la correzione di oggi non conta una spesa datata domani', async () => {
    const c = await guest();
    const o = await own(c);
    await c.post(`/api/accounts/${o.acc_cash}/adjust`, { balance: 100 });
    const tomorrow = new Date(Date.now() + 36 * 3600_000).toISOString().slice(0, 10);
    await c.post('/api/transactions', { amount: 30, currency: 'EUR', merchant: 'Domani', occurred_at: `${tomorrow}T12:00:00+08:00` });
    expect((await c.post(`/api/accounts/${o.acc_cash}/adjust`, { balance: 100 })).json.diff).toBe(0);
    expect((await balances(c)).Contanti).toBe(70_000);
  });

  it('60 · confermare il saldo proposto non crea rettifiche frazionarie (sotto la precisione della valuta)', async () => {
    const c = await guest();
    // 0,01 € su un conto in dollari di Singapore (0,7 €/SGD) vale 0,0142… SGD: il saldo si mostra al centesimo.
    const sgd = (await c.post('/api/accounts', { name: 'Kopi SGD', currency: 'SGD', initial_balance: 0 })).json.id;
    await c.post('/api/transactions', { amount: 0.01, currency: 'EUR', type: 'income', merchant: 'Centesimo', account_id: sgd });
    const shown = (await balances(c))['Kopi SGD'];
    expect(shown % 10).toBe(0);
    expect((await c.post(`/api/accounts/${sgd}/adjust`, { balance: shown / 1000 })).json.diff).toBe(0);
  });

  it('47 · cambiare valuta senza cambio non azzera i movimenti; i conti senza cambio si riconoscono', async () => {
    const c = await guest();
    const id = (await c.post('/api/accounts', { name: 'Viaggio', currency: 'EUR', initial_balance: 0 })).json.id;
    await c.post('/api/transactions', { amount: 100, currency: 'EUR', type: 'income', merchant: 'Versamento', account_id: id });
    expect((await c.put(`/api/accounts/${id}`, { currency: 'VND' })).status).toBe(400);
    expect((await balances(c)).Viaggio).toBe(100_000);
    const vnd = (await c.post('/api/accounts', { name: 'Hanoi', currency: 'VND', initial_balance: 500_000 })).json.id;
    await c.post('/api/transactions', { amount: 10, currency: 'EUR', merchant: 'Pho', account_id: vnd });
    const acc = (await c.get('/api/bootstrap')).json.accounts.find((a: any) => a.name === 'Hanoi');
    expect(acc).toMatchObject({ balance: 500_000_000, balance_eur: null, unconverted_eur: -10_000 });
  });

  it('62 · modifiche simultanee a campi diversi convivono (importo e conto; nome e valuta del conto)', async () => {
    for (let i = 0; i < 6; i++) {
      const c = await guest();
      const b = (await c.post('/api/accounts', { name: 'B', currency: 'EUR', initial_balance: 0 })).json.id;
      const id = (await c.post('/api/transactions', { amount: 10, currency: 'EUR', merchant: 'Doppia modifica' })).json.id;
      const rs = await Promise.all([c.put(`/api/transactions/${id}`, { amount: 40 }), c.put(`/api/transactions/${id}`, { account_id: b })]);
      expect(rs.map((r) => r.status)).toEqual([200, 200]);
      expect(await tx(c, id)).toMatchObject({ amount: -40_000, account_id: b });
      const ra = await Promise.all([c.put(`/api/accounts/${b}`, { name: 'Nuovo nome' }), c.put(`/api/accounts/${b}`, { currency: 'SGD' })]);
      expect(ra.map((r) => r.status)).toEqual([200, 200]);
      expect((await c.get('/api/bootstrap')).json.accounts.find((a: any) => a.id === b)).toMatchObject({ name: 'Nuovo nome', currency: 'SGD' });
    }
  });

  it('61 · un prelievo senza cambio resta da rivedere, senza addebito nascosto', async () => {
    const c = await guest();
    const url = await phone(c);
    await c.post(url, { title: '💳 Cash withdrawal', text: '💳 Cash withdrawal\n\n500,000 VND | ATM HANOI | Cash withdrawal' });
    const legs = (await items(c)).filter((t) => t.type === 'transfer');
    expect(legs).toHaveLength(2);
    expect(legs.every((t) => t.status === 'review' && t.review_reason.includes('Cambio non disponibile'))).toBe(true);
  });

  it('51 · due prelievi veri a un minuto restano prelievi; «sono due» costruisce entrambe le coppie', async () => {
    const c = await guest();
    const url = await phone(c);
    await c.post(url, { title: '💳 Cash withdrawal', text: '💳 Cash withdrawal\n\n1,000,000.00 IDR | ATM BCA | Cash withdrawal', ref: 'atm-1' });
    await c.post(url, { title: '💳 Cash withdrawal', text: '💳 Cash withdrawal\n\n1,000,000.00 IDR | ATM BCA | Cash withdrawal', ref: 'atm-2' });
    const dup = (await items(c)).find((t) => t.duplicate_of);
    expect(dup.type).toBe('transfer');
    await c.post(`/api/transactions/${dup.id}/not-duplicate`);
    expect((await balances(c))['Contanti IDR']).toBe(2_000_000_000);
    expect(await spent(c)).toBe(0);
  });

  it('52 · un prelievo da una fonte nuova non entra ed esce dallo stesso contante', async () => {
    const c = await guest();
    const url = await phone(c);
    const banca = (await c.post('/api/accounts', { name: 'Banca', currency: 'EUR', initial_balance: 800 })).json.id;
    await c.post(url, { title: 'Nuova banca', text: 'Cash withdrawal 40.00 EUR ATM CENTRO', ref: 'atm-eur' });
    const legs = (await items(c)).filter((t) => t.type === 'transfer');
    const out = legs.find((t) => t.amount < 0);
    expect(out.account_id).toBeNull();
    expect(out.review_reason).toContain('Scegli il conto');
    await c.put(`/api/transactions/${out.id}`, { account_id: banca });
    expect(await balances(c)).toMatchObject({ Contanti: 40_000, Banca: 760_000 });
    expect((await items(c)).filter((t) => t.status === 'review')).toHaveLength(0);
  });

  it('53 · cambiare il conto che riceve il prelievo non sposta i pagamenti futuri', async () => {
    const c = await guest();
    const url = await phone(c);
    const banca = (await c.post('/api/accounts', { name: 'Banca', currency: 'EUR', initial_balance: 100 })).json.id;
    const wallet = (await c.post('/api/accounts', { name: 'Portafoglio', currency: 'IDR', initial_balance: 0 })).json.id;
    const pay = await c.post(url, { title: 'Revolut', text: 'Hai pagato 5,00 EUR a Primo Bar', ref: 'p1' });
    await c.put(`/api/transactions/${pay.json.transaction_id}`, { account_id: banca });
    await c.post(url, { title: 'Revolut', text: '1,000,000.00 IDR | ATM BCA | Cash withdrawal', ref: 'atm-r' });
    const legIn = (await items(c)).find((t) => t.type === 'transfer' && t.amount > 0);
    await c.put(`/api/transactions/${legIn.id}`, { account_id: wallet });
    const next = await c.post(url, { title: 'Revolut', text: 'Hai pagato 12,00 EUR a Secondo Bar', ref: 'p2' });
    expect((await tx(c, next.json.transaction_id)).account_id).toBe(banca);
  });

  it('116 · «a tutte le spese» non cambia le entrate dello stesso negozio', async () => {
    const c = await guest();
    const o = await own(c);
    const refund = (await c.post('/api/transactions', { amount: 15, currency: 'EUR', type: 'income', merchant: 'Coop Luna', category_id: o.cat_income_refunds ?? null })).json.id;
    await c.post('/api/transactions', { amount: 30, currency: 'EUR', merchant: 'Coop Luna' });
    const r = await c.post('/api/transactions/recategorize', { merchant: 'Coop Luna', category_id: o.cat_transport });
    expect(r.json.changed).toBe(1);
    expect((await tx(c, refund)).category_id).not.toBe(o.cat_transport);
    // Un rimborso nuovo dello stesso negozio non eredita la categoria della spesa.
    const later = (await c.post('/api/transactions', { amount: 5, currency: 'EUR', type: 'income', merchant: 'Coop Luna' })).json.id;
    expect((await tx(c, later)).category_id).not.toBe(o.cat_transport);
  });
});
