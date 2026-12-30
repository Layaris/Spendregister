// Regressioni del registro dell'audit del 30 novembre 2026 (docs/audit-completo-2026-11-30.md).
// Ogni prova porta il numero del caso; dati sintetici, Worker e D1 locali, cambi fissi (IDR, SGD, USD, AED).
import { describe, expect, it } from 'vitest';
import { RESTORE_ORDER, runRestore } from '../../shared/restore';
import { balances, BASE, Client, guest, items, own, phone, same, spent } from './helpers';
import { TEST_DB_DOWN } from './server';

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
  // 30 dic 2026: la stessa notifica da due telefoni nello stesso istante (codici e ore diversi) contava due volte.
  it('due telefoni mandano insieme la stessa notifica: una sola spesa', async () => {
    const c = await guest();
    const phones = [await phone(c), await phone(c)];
    for (let i = 0; i < 6; i++) {
      const r = await Promise.all(phones.map((url, k) => send(c, url, { title: 'Revolut', text: `Hai pagato ${10 + i},00 EUR a Bar Due Telefoni`, ref: `tel${k}-${i}`, posted_at: `2026-11-2${i}T10:00:0${k * 3}+08:00` })));
      expect(r.map((x) => x.status)).toEqual([200, 200]);
      expect(r.filter((x) => x.json.status === 'duplicate')).toHaveLength(1);
    }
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
    // Come fa l'app: cambiando il tipo toglie la categoria di spesa (tenerla ora si rifiuta, caso 107).
    await c.put(`/api/transactions/${parts[1]}`, { account_id: o.acc_cash, type: 'income', category_id: null });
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
    await c.post(p2, { title: 'Revolut', text: `Avviso: ${text}`, posted_at: '2026-11-20T10:00:30+08:00' }); // identica si conterebbe una volta sola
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
    await c.post(p2, { title: 'Revolut', text: `Avviso: ${text}`, posted_at: '2026-11-21T10:00:20+08:00' });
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
    await c.post(p2, { title: 'Revolut', text: `Avviso: ${text}`, posted_at: '2026-11-20T10:00:10+08:00' });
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

describe('audit 30 nov · spese ricorrenti', () => {
  const tz = 'Asia/Makassar';
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
  const day = (n: number) => new Date(Date.parse(`${today}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
  const at = (n: number, h = '10:00') => `${day(n)}T${h}:00+08:00`;
  const cron = async () => expect((await fetch(`${BASE}/__scheduled?cron=0+1+*+*+*`)).status).toBe(200);
  const of = async (c: Client, m: string) => (await items(c, `&q=${encodeURIComponent(m)}`));
  const view = async (c: Client) => (await c.get(`/api/recurring?today=${today}`)).json;
  const auto = (c: Client, merchant: string, amount_eur: number, extra: Record<string, unknown> = {}) =>
    c.post('/api/recurring', { merchant, period: 'month', every: 1, amount_eur, status: 'confirmed', next_date: today, auto_add: true, ...extra });

  it('65 · un acquisto diverso nello stesso negozio non cancella la rata; un vero addebito uguale sì', async () => {
    const c = await guest();
    await auto(c, 'Prime Studio', -9_900, { period: 'week' });
    await cron();
    await c.post('/api/transactions', { amount: 899, currency: 'EUR', merchant: 'Prime Studio', occurred_at: at(1) });
    expect((await of(c, 'Prime Studio')).map((t) => t.amount).sort((a, b) => a - b)).toEqual([-899_000, -9_900]);
    await c.post('/api/transactions', { amount: 9.9, currency: 'EUR', merchant: 'Prime Studio', occurred_at: at(1, '12:00') });
    expect((await of(c, 'Prime Studio')).filter((t) => t.source === 'recurring')).toHaveLength(0);
  });

  it('66 · un acquisto diverso il giorno prima non impedisce la rata', async () => {
    const c = await guest();
    await c.post('/api/transactions', { amount: 300, currency: 'EUR', merchant: 'Cloud Box', occurred_at: at(-1) });
    await auto(c, 'Cloud Box', -12_990);
    await cron();
    expect((await of(c, 'Cloud Box')).map((t) => t.amount).sort((a, b) => a - b)).toEqual([-300_000, -12_990]);
  });

  it('67 · aggiornare il prezzo conserva la valuta originale della rata', async () => {
    const c = await guest();
    await c.post('/api/recurring', { merchant: 'Gym SG', period: 'month', every: 1, amount_eur: -70_000, amount: -100_000, currency: 'SGD', status: 'confirmed', next_date: day(20) });
    await c.post('/api/transactions', { amount: 120, currency: 'SGD', merchant: 'Gym SG', occurred_at: at(0) });
    const r = (await view(c)).confirmed.find((x: any) => x.merchant === 'Gym SG');
    expect(r).toMatchObject({ new_amount_original: -120_000, new_currency: 'SGD' });
    await c.put(`/api/recurring/${r.id}`, { amount_eur: r.new_amount, amount: r.new_amount_original, currency: r.new_currency });
    expect((await view(c)).confirmed.find((x: any) => x.merchant === 'Gym SG')).toMatchObject({ amount: -120_000, currency: 'SGD' });
  });

  it('68 · una rata da registrare senza data e senza storico si rifiuta; con la data si salva', async () => {
    const c = await guest();
    const base = { merchant: 'Senza data', period: 'month', every: 1, amount_eur: -12_000, status: 'confirmed', auto_add: true };
    expect((await c.post('/api/recurring', base)).status).toBe(400);
    expect((await c.post('/api/recurring', { ...base, next_date: today })).status).toBe(200);
  });

  it('69 · le maiuscole non raddoppiano un abbonamento', async () => {
    const c = await guest();
    const base = { period: 'month', every: 1, amount_eur: -17_000, status: 'confirmed', next_date: day(5) };
    await c.post('/api/recurring', { ...base, merchant: 'Cinema Riviera' });
    await c.post('/api/recurring', { ...base, merchant: 'CINEMA RIVIERA' });
    const v = await view(c);
    expect(v.confirmed).toHaveLength(1);
    expect(v.per_month).toBe(-17_000);
  });

  it('70 · scegliere «Conto principale» azzera il conto scelto prima', async () => {
    const c = await guest();
    const b = (await c.post('/api/accounts', { name: 'Secondario', currency: 'EUR', initial_balance: 0 })).json.id;
    await auto(c, 'Palestra', -30_000, { account_id: b, next_date: day(3) });
    const id = (await view(c)).confirmed[0].id;
    await c.put(`/api/recurring/${id}`, { account_id: null });
    expect((await view(c)).confirmed[0].account_id).toBeNull();
    await auto(c, 'Palestra', -30_000, { account_id: b, next_date: day(3) });
    await auto(c, 'Palestra', -30_000, { account_id: null, next_date: day(3) });
    expect((await view(c)).confirmed[0].account_id).toBeNull();
  });

  it('71 · con un nome cinese la rata e il pagamento vero restano una spesa', async () => {
    const c = await guest();
    await auto(c, '广州地铁月票', -18_000);
    await cron();
    await c.post('/api/transactions', { amount: 18, currency: 'EUR', merchant: '广州地铁月票', occurred_at: at(1) });
    expect(await of(c, '广州地铁月票')).toHaveLength(1);
  });

  it('72 · un pagamento futuro non salta la rata di adesso', async () => {
    const c = await guest();
    await c.post('/api/transactions', { amount: 15, currency: 'EUR', merchant: 'Rivista', occurred_at: at(-30) });
    await c.post('/api/transactions', { amount: 15, currency: 'EUR', merchant: 'Rivista', occurred_at: at(180) });
    await auto(c, 'Rivista', -15_000);
    expect((await view(c)).confirmed[0].next_date).toBe(today);
    await cron();
    expect((await of(c, 'Rivista')).filter((t) => t.source === 'recurring' && t.occurred_at.startsWith(today))).toHaveLength(1);
  });

  it('73 · la prima rata già scaduta si registra anche se il cron arriva il giorno dopo', async () => {
    const c = await guest();
    await auto(c, 'Prima rata', -16_000, { next_date: day(-1) });
    await cron();
    expect((await of(c, 'Prima rata')).map((t) => t.occurred_at.slice(0, 10))).toEqual([day(-1)]);
  });

  it('74 · un pagamento il giorno prima della data prevista non risulta mai arrivato', async () => {
    const c = await guest();
    await c.post('/api/recurring', { merchant: 'Fibra', period: 'month', every: 1, amount_eur: -30_000, status: 'confirmed', next_date: today });
    await c.post('/api/transactions', { amount: 30, currency: 'EUR', merchant: 'Fibra', occurred_at: at(-1) });
    const r = (await view(c)).confirmed[0];
    expect(r.late).toBe(false);
    expect(r.next_date > today).toBe(true);
  });

  it('76 · una rata senza cambio resta da rivedere', async () => {
    const c = await guest();
    await auto(c, 'Assicurazione CH', -90_000, { amount: -100_000, currency: 'CHF' });
    await cron();
    const t = (await of(c, 'Assicurazione CH'))[0];
    expect(t).toMatchObject({ status: 'review', currency: 'CHF', amount: -100_000 });
    expect(t.review_reason).toContain('Cambio non disponibile');
  });

  it('77 · un cambio mancante non propone di azzerare il prezzo; zero non è un prezzo', async () => {
    const c = await guest();
    await c.post('/api/recurring', { merchant: 'Abbonamento CH', period: 'month', every: 1, amount_eur: -75_000, amount: -90_000, currency: 'CHF', status: 'confirmed', next_date: day(20) });
    await c.post('/api/transactions', { amount: 90, currency: 'CHF', merchant: 'Abbonamento CH', occurred_at: at(-10) });
    const r = (await view(c)).confirmed[0];
    expect(r.new_amount).toBeNull();
    expect((await c.put(`/api/recurring/${r.id}`, { amount_eur: 0 })).status).toBe(400);
  });

  it('78 · un possibile doppione non sposta la scadenza', async () => {
    const c = await guest();
    const p1 = await phone(c);
    const p2 = await phone(c);
    await c.post('/api/recurring', { merchant: 'Abbonamento Doppio', period: 'month', every: 1, amount_eur: -14_000, status: 'confirmed' });
    await c.post(p1, { title: 'Banca', text: 'Pagamento 14,00 EUR presso Abbonamento Doppio', merchant: 'Abbonamento Doppio', amount: 14, currency: 'EUR', posted_at: at(-1, '23:59') });
    await c.post(p2, { title: 'Banca', text: 'Pagamento 14,00 EUR presso Abbonamento Doppio', merchant: 'Abbonamento Doppio', amount: 14, currency: 'EUR', posted_at: at(0, '00:01') });
    expect((await view(c)).confirmed[0].last_date).toBe(day(-1));
  });

  it('79 · accettare una proposta in valuta estera riprende valuta, importo e conto dello storico', async () => {
    const c = await guest();
    const sg = (await c.post('/api/accounts', { name: 'Conto Singapore', currency: 'SGD', initial_balance: 1000 })).json.id;
    for (const n of [-90, -60, -30]) await c.post('/api/transactions', { amount: 120, currency: 'SGD', merchant: 'Corso SG', account_id: sg, occurred_at: at(n) });
    const s = (await view(c)).suggestions.find((x: any) => x.merchant === 'Corso SG');
    await c.post('/api/recurring', { ...s, status: 'confirmed', auto_add: true });
    expect((await view(c)).confirmed[0]).toMatchObject({ amount: -120_000, currency: 'SGD', account_id: sg });
  });

  it('80 · le parti di un pagamento diviso si sommano prima del confronto sul prezzo', async () => {
    const c = await guest();
    await c.post('/api/recurring', { merchant: 'Scuola', period: 'month', every: 1, amount_eur: -100_000, status: 'confirmed', next_date: day(20) });
    const id = (await c.post('/api/transactions', { amount: 100, currency: 'EUR', merchant: 'Scuola', occurred_at: at(-10) })).json.id;
    await c.post(`/api/transactions/${id}/split`, { parts: [{ amount: 60 }, { amount: 40 }] });
    expect((await view(c)).confirmed[0].new_amount).toBeNull();
  });

  it('81 · la spesa vera toglie tutta la rata automatica anche se era stata divisa', async () => {
    const c = await guest();
    await auto(c, 'Affitto Box', -100_000);
    await cron();
    const rata = (await of(c, 'Affitto Box'))[0];
    await c.post(`/api/transactions/${rata.id}/split`, { parts: [{ amount: 60 }, { amount: 40 }] });
    await c.post('/api/transactions', { amount: 100, currency: 'EUR', merchant: 'Affitto Box', occurred_at: at(0, '18:30') });
    expect((await of(c, 'Affitto Box')).map((t) => t.amount)).toEqual([-100_000]);
  });

  it('82 · «Non è più ricorrente» non ripropone subito lo stesso abbonamento', async () => {
    const c = await guest();
    for (const n of [-60, -30, 0]) await c.post('/api/transactions', { amount: 25, currency: 'EUR', merchant: 'Cinema Arancio', occurred_at: at(n) });
    const s = (await view(c)).suggestions.find((x: any) => x.merchant === 'Cinema Arancio');
    await c.post('/api/recurring', { ...s, status: 'confirmed' });
    const id = (await view(c)).confirmed[0].id;
    await c.del(`/api/recurring/${id}`);
    const v = await view(c);
    expect(v.confirmed).toHaveLength(0);
    expect(v.suggestions.some((x: any) => x.merchant === 'Cinema Arancio')).toBe(false);
  });

  it('83 · gli addebiti ogni 4 mesi si riconoscono', async () => {
    const c = await guest();
    for (const n of [-240, -120, 0]) await c.post('/api/transactions', { amount: 41, currency: 'EUR', merchant: 'Quadrimestre', occurred_at: at(n) });
    expect((await view(c)).suggestions.find((x: any) => x.merchant === 'Quadrimestre')).toMatchObject({ period: 'month', every: 4 });
  });

  it('84 · cambiare solo il conto non riporta prezzo e categoria di una fattura vecchia', async () => {
    const c = await guest();
    const o = await own(c);
    const b = (await c.post('/api/accounts', { name: 'Nuovo conto', currency: 'EUR', initial_balance: 0 })).json.id;
    await c.post('/api/recurring', { merchant: 'Corsi', period: 'month', every: 1, amount_eur: -40_000, category_id: o.cat_edu ?? null, status: 'confirmed', next_date: day(10), auto_add: true });
    const r = (await view(c)).confirmed[0];
    await c.put(`/api/recurring/${r.id}`, { account_id: b, auto_add: true, period: 'month', every: 1, next_date: day(10) });
    expect((await view(c)).confirmed[0]).toMatchObject({ amount_eur: -40_000, category_id: r.category_id, account_id: b });
  });

  it('85 · tanti movimenti di altri negozi nei giorni vicini non fanno ricontare la rata', async () => {
    const c = await guest();
    await c.post('/api/transactions', { amount: 20, currency: 'EUR', merchant: 'Sport Cedro Premium', occurred_at: at(-1) });
    await c.post('/api/backup/import/begin', { mode: 'merge', format: 'ledgy-backup', version: 1 });
    for (let k = 0; k < 2; k++) {
      const rows = Array.from({ length: 255 }, (_, i) => ({ id: `tx_altro_${k}_${i}_a85`, type: 'expense', amount: -5_000, currency: 'EUR', amount_eur: -5_000, fx_rate: 1,
        occurred_at: `${day(-4 + (i % 3))}T0${i % 10}:00:00+08:00`, merchant: `Negozio ${i}`, source: 'import', status: 'confirmed' }));
      expect((await c.post('/api/backup/import/chunk', { mode: 'merge', table: 'transactions', rows, maps: {} })).status).toBe(200);
    }
    await auto(c, 'Sport Cedro', -20_000);
    await cron();
    expect(await of(c, 'Sport Cedro')).toHaveLength(1);
  });

  it('86 · due abbonamenti dello stesso marchio vengono registrati entrambi', async () => {
    const c = await guest();
    const b = (await c.post('/api/accounts', { name: 'Altro conto', currency: 'EUR', initial_balance: 0 })).json.id;
    await auto(c, 'Apple Music', -10_990);
    await auto(c, 'Apple TV', -7_990, { account_id: b });
    await cron();
    expect((await items(c)).map((t) => t.amount).sort((a, b) => a - b)).toEqual([-10_990, -7_990]);
  });
});

describe('audit 30 nov · backup, ripristino e passaggio fra profili', () => {
  const exportAll = async (c: Client) => {
    const tables: Record<string, any[]> = {};
    for (const t of RESTORE_ORDER) {
      tables[t] = [];
      for (let after = 0; ;) {
        const r = (await c.get(`/api/backup/export?table=${t}&after=${after}&limit=1000`)).json;
        tables[t].push(...r.rows);
        if (r.next == null) break;
        after = r.next;
      }
    }
    return { format: 'ledgy-backup', version: 1, exported_at: new Date().toISOString(), tables };
  };
  const post = (c: Client) => (async (path: string, json: unknown) => {
    const r = await c.post(`/api${path}`, json);
    if (r.status !== 200) throw new Error(r.json?.error ?? `HTTP ${r.status}`);
    return r.json;
  }) as any;
  const merge = async (c: Client, b: any) => {
    await c.post('/api/backup/import/begin', { mode: 'merge', format: b.format, version: b.version });
    const maps: Record<string, Record<string, string>> = {};
    for (const table of RESTORE_ORDER) {
      const rows = b.tables[table] ?? [];
      if (!rows.length) continue;
      const r = await c.post('/api/backup/import/chunk', { mode: 'merge', table, rows, maps });
      expect(r.status).toBe(200);
      if (r.json.map) maps[table] = { ...(maps[table] ?? {}), ...r.json.map };
    }
  };

  it('07 · «Sostituisci» con controllo finale: i movimenti attivi sono esattamente quelli del file', async () => {
    const c = await guest();
    await c.post('/api/transactions', { amount: 5, currency: 'EUR', merchant: 'Nel file', occurred_at: '2026-11-20 10:00:00' });
    const file = await exportAll(c);
    await c.post('/api/transactions', { amount: 6, currency: 'EUR', merchant: 'Dopo il file', occurred_at: '2026-11-21 10:00:00' });
    await c.post('/api/transactions', { amount: 7, currency: 'EUR', merchant: 'Anche dopo', occurred_at: '2026-11-22 10:00:00' });
    // Lettura dei dati attuali con una pagina mancante: non si parte.
    const broken = await exportAll(c) as any;
    delete broken.tables.transactions;
    await expect(runRestore(file as any, broken, post(c))).rejects.toThrow('incompleta');
    expect((await items(c))).toHaveLength(3);
    await runRestore(file as any, await exportAll(c) as any, post(c), () => {}, () => exportAll(c) as any);
    expect((await items(c)).map((t) => t.merchant)).toEqual(['Nel file']);
  });

  it('05 · «Svuota il bilancio» toglie anche le notifiche in coda sul server: dopo non ritornano', async () => {
    const c = await guest();
    const url = await phone(c);
    const r = await c.post(url, { title: 'Jago', text: `Pembayaran Rp 85.000 di WARUNG CODA ${TEST_DB_DOWN}`, posted_at: '2026-11-29T12:30:00+08:00' });
    expect(r.json.status).toBe('queued');
    const w = await c.post('/api/account/wipe-transactions', { confirm: 'SVUOTA' });
    expect(w.json.queued).toBe(1);
    await c.get('/api/bootstrap'); // all'apertura la coda si svuota: non c'è più niente
    await new Promise((ok) => setTimeout(ok, 500));
    expect(await items(c)).toEqual([]);
    expect((await c.get('/api/me')).json.id).toMatch(/^usr_/);
  });

  it('89 · conti omonimi in valute diverse restano due conti con i loro saldi (backup e ospite)', async () => {
    const a = await guest();
    const v = (await a.post('/api/accounts', { name: 'Viaggio', currency: 'SGD', initial_balance: 100 })).json.id;
    await a.post('/api/transactions', { amount: 10, currency: 'SGD', merchant: 'Kopi', account_id: v });
    const b = await guest();
    await b.post('/api/accounts', { name: 'Viaggio', currency: 'EUR', initial_balance: 100 });
    await merge(b, await exportAll(a));
    const accs = (await b.get('/api/bootstrap')).json.accounts.filter((x: any) => x.name === 'Viaggio');
    expect(accs.map((x: any) => [x.currency, x.balance]).sort()).toEqual([['EUR', 100_000], ['SGD', 90_000]]);
  });

  it('90 · le preferenze predefinite del file tornano predefinite con «Sostituisci»', async () => {
    const c = await guest();
    const file = await exportAll(c);
    expect(file.tables.settings.find((r: any) => r.key === 'home_layout').value).toBeNull();
    await c.put('/api/settings', { home_layout: ['hero'], features: { weekly_summary: true } });
    await runRestore(file as any, await exportAll(c) as any, post(c));
    const s = (await c.get('/api/bootstrap')).json.settings;
    expect(s.home_layout).toBeNull();
    expect(s.features.weekly_summary).toBeFalsy();
  });

  it('91 · scelte di categoria e regole applicate seguono il movimento in un altro profilo', async () => {
    const a = await guest();
    const url = await phone(a);
    const o = await own(a);
    const rule = (await a.post('/api/rules', { name: 'Grab fascia', definition: { conditions: [{ field: 'merchant', op: 'contains', value: 'Grab' }], actions: { ask: [o.cat_food_restaurant, o.cat_food_bar] } } })).json.id;
    await a.post(url, { title: 'Grab', text: 'Hai pagato Rp45.000 a Grab* A-91', ref: 'g91' });
    const b = await guest();
    await runRestore(await exportAll(a) as any, await exportAll(b) as any, post(b));
    const t = (await items(b)).find((x) => x.merchant?.startsWith('Grab'));
    const cats = new Set((await b.get('/api/bootstrap')).json.categories.map((x: any) => x.id));
    expect(t.review_choices.length).toBe(2);
    expect(t.review_choices.every((x: string) => cats.has(x))).toBe(true);
    expect((await b.post(`/api/transactions/${t.id}/confirm`, { category_id: t.review_choices[0] })).status).toBe(200);
    expect(rule).toBeTruthy();
    const ruleIds = new Set((await b.get('/api/rules')).json.items.map((x: any) => x.id));
    expect(t.rule_ids.length > 0 && t.rule_ids.every((x: string) => ruleIds.has(x))).toBe(true);
  });

  it('92 · aggiungere il backup di un altro profilo non duplica le regole iniziali', async () => {
    const a = await guest();
    const b = await guest();
    const before = (await b.get('/api/rules')).json.items.length;
    await a.post('/api/rules', { name: 'Mia regola', definition: { conditions: [{ field: 'merchant', op: 'contains', value: 'Zeta' }], actions: { category_id: null, labels: ['zeta'] } } });
    await merge(b, await exportAll(a));
    expect((await b.get('/api/rules')).json.items.length).toBe(before + 1);
  });

  it('93 · rimettere due volte lo stesso backup di un altro profilo non riscrive niente la seconda volta', async () => {
    const a = await guest();
    await a.post('/api/transactions', { amount: 7, currency: 'EUR', merchant: 'Una spesa', labels: ['etichetta'] });
    const file = await exportAll(a);
    const b = await guest();
    await runRestore(file as any, await exportAll(b) as any, post(b));
    const second = await runRestore(file as any, await exportAll(b) as any, post(b));
    expect(second).toMatchObject({ inserted: 0, updated: 0, removed: 0 });
  });

  it('94 · un ospite con conto, budget e preferito ma senza movimenti deve scegliere prima di entrare', async () => {
    const owner = new Client('10.161.0.1');
    expect((await owner.post('/api/register', { email: `a94-${Date.now()}@example.com`, password: 'password-lunga-94' })).status).toBe(201);
    const email = (await owner.get('/api/me')).json.email;
    const g = await guest();
    await g.post('/api/accounts', { name: 'Risparmi', currency: 'EUR', initial_balance: 250 });
    await g.put('/api/budgets', { category_id: '*', amount: 80_000 });
    const r = await g.post('/api/login', { email, password: 'password-lunga-94' });
    expect(r.status).toBe(409);
  });

  it('95 · aggiungere un backup aggancia etichette e viaggi ai movimenti Wallet già presenti', async () => {
    const rows = [1, 2, 3].map((i) => ({ id: `tx_w${i}_${Date.now()}`, type: 'expense', amount: -i * 1000, currency: 'EUR', amount_eur: -i * 1000, fx_rate: 1, occurred_at: `2026-10-0${i}T10:00:00+08:00`, merchant: `W${i}`, source: 'wallet', status: 'confirmed', external_id: `wallet:rec${i}-95` }));
    const a = await guest();
    const b = await guest();
    for (const c of [a, b]) {
      await c.post('/api/backup/import/begin', { mode: 'merge', format: 'ledgy-backup', version: 1 });
      await c.post('/api/backup/import/chunk', { mode: 'merge', table: 'transactions', rows: rows.map((r) => ({ ...r, id: `${r.id}_${c.ip}` })), maps: {} });
    }
    const t = (await items(a)).find((x) => x.merchant === 'W1');
    await a.put(`/api/transactions/${t.id}`, { labels: ['Rimborso lavoro'] });
    const trip = (await a.post('/api/trips', { name: 'Fiera', start_date: '2026-11-01', end_date: '2026-11-03' })).json.id;
    await a.put(`/api/trips/of/${t.id}`, { trip_id: trip });
    await merge(b, await exportAll(a));
    const mine = (await items(b)).find((x) => x.merchant === 'W1');
    expect(await items(b)).toHaveLength(3);
    expect(mine.labels).toEqual(['Rimborso lavoro']);
    const bt = (await b.get('/api/trips')).json.items.find((x: any) => x.name === 'Fiera');
    expect(bt.spent).toBe(1000);
  });
});

describe('audit 30 nov · importazione da Wallet', () => {
  const all = { 'aa-eur': 'new', 'aa-chf': 'new', ...Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`aa-${i}`, 'new'])) };
  const start = async (c: Client, token: string, targets: Record<string, string>) => {
    const prep = (await c.post('/api/import/wallet/prepare', { token })).json;
    const accounts = prep.accounts.map((a: any) => ({ id: a.id, name: a.name, currency: a.currency, type: a.type, target: targets[a.id] ?? 'skip' }));
    return (await c.post('/api/import/wallet/start', { accounts, labels: ['CAFFÈ'] })).json.accounts as Record<string, string>;
  };
  const pages = async (c: Client, token: string, accounts: Record<string, string>, before: string | null = null) => {
    const out = { imported: 0, already: 0, skipped: 0, unmapped: 0 };
    for (let offset: number | null = 0; offset != null;) {
      const r: any = (await c.post('/api/import/wallet/page', { token, offset, accounts, categories: {}, before })).json;
      for (const k of Object.keys(out) as Array<keyof typeof out>) out[k] += r[k] ?? 0;
      offset = r.next;
    }
    return out;
  };

  it('101 e 102 · etichette accentate collegate e conti oltre il duecentesimo importati con il loro conto', async () => {
    const c = await guest();
    const map = await start(c, 'wallet-audit', all);
    expect(Object.keys(map)).toHaveLength(202);
    await pages(c, 'wallet-audit', map);
    const list = await items(c);
    expect(list.find((t) => t.merchant === 'Bar').labels).toEqual(['CAFFÈ']);
    expect(list.find((t) => t.merchant === 'Conto lontano').account_id).toBe(map['aa-199']);
    expect(list.every((t) => t.account_id)).toBe(true);
  });

  it('100 · «fino al 4 nov» esclude tutto il 4 nel fuso del bilancio, anche la sera UTC del 3', async () => {
    const c = await guest();
    const map = await start(c, 'wallet-audit', all);
    await pages(c, 'wallet-audit', map, '2026-11-04');
    expect((await items(c)).map((t) => t.merchant).sort()).toEqual(['Bar', 'Conto lontano']);
  });

  it('103 · un blocco già importato si attraversa senza stimare scritture', async () => {
    const c = await guest();
    const map = await start(c, 'wallet-audit', all);
    await pages(c, 'wallet-audit', map);
    const again = await pages(c, 'wallet-audit', map);
    expect(again).toMatchObject({ imported: 0, already: 4 });
  });

  it('98 · senza il cambio di una valuta il saldo del conto non si sovrascrive e si dice quale manca', async () => {
    const c = await guest();
    const target = (await c.post('/api/accounts', { name: 'Destinazione', currency: 'EUR', initial_balance: 250 })).json.id;
    const map = await start(c, 'wallet-audit', { 'aa-eur': target, 'aa-chf': target });
    const f = (await c.post('/api/import/wallet/finish', { token: 'wallet-audit', align: map })).json;
    expect(f.aligned).toBe(0);
    expect(f.pending).toEqual([{ account_id: target, currencies: ['CHF'], missing: [] }]);
    expect((await balances(c)).Destinazione).toBe(250_000);
  });

  it('165 · un conto Wallet senza saldo non fa scrivere una somma incompleta: il saldo resta e si dice quale manca', async () => {
    const c = await guest();
    const target = (await c.post('/api/accounts', { name: 'Destinazione', currency: 'EUR', initial_balance: 250 })).json.id;
    const map = await start(c, 'wallet-audit', { 'aa-eur': target, 'aa-nobal': target });
    const f = (await c.post('/api/import/wallet/finish', { token: 'wallet-audit', align: map })).json;
    expect(f.aligned).toBe(0);
    expect(f.pending).toEqual([{ account_id: target, currencies: [], missing: ['Senza saldo'] }]);
    expect((await balances(c)).Destinazione).toBe(250_000);
  });

  it('166 · allineare a Wallet non anticipa a oggi una spesa già segnata per domani', async () => {
    const c = await guest();
    const target = (await c.post('/api/accounts', { name: 'Destinazione', currency: 'EUR', initial_balance: 80 })).json.id;
    const tomorrow = new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10);
    await c.post('/api/transactions', { amount: 30, currency: 'EUR', merchant: 'Domani', account_id: target, occurred_at: `${tomorrow} 10:00:00` });
    const map = await start(c, 'wallet-audit', { 'aa-eur': target });
    expect((await c.post('/api/import/wallet/finish', { token: 'wallet-audit', align: map })).json.aligned).toBe(1);
    // Wallet dice 80 € adesso: il saldo di oggi resta 80, quello dopo la spesa di domani 50.
    const acc = (await c.get('/api/bootstrap')).json.accounts.find((a: any) => a.id === target);
    expect(acc.initial_balance).toBe(80_000);
    expect(acc.balance).toBe(50_000);
  });

  it('198 · allineare a Wallet si rifiuta se un movimento del conto non ha ancora il cambio', async () => {
    const c = await guest();
    const target = (await c.post('/api/accounts', { name: 'Destinazione', currency: 'EUR', initial_balance: 100 })).json.id;
    await c.post('/api/transactions', { amount: 20, currency: 'CHF', merchant: 'Senza cambio', account_id: target });
    const map = await start(c, 'wallet-audit', { 'aa-eur': target });
    const f = (await c.post('/api/import/wallet/finish', { token: 'wallet-audit', align: map })).json;
    expect(f.aligned).toBe(0);
    expect(f.pending[0]).toMatchObject({ account_id: target, incomplete: expect.stringContaining('cambio') });
    expect((await c.get('/api/bootstrap')).json.accounts.find((a: any) => a.id === target).initial_balance).toBe(100_000);
  });

  it('99 · una pausa di Wallet alla fine non è un «fatto»: si riprova e i saldi si allineano', async () => {
    const c = await guest();
    const map = await start(c, 'wallet-pausa', { 'aa-eur': 'new' });
    await pages(c, 'wallet-pausa', map);
    const first = (await c.post('/api/import/wallet/finish', { token: 'wallet-pausa', align: map })).json;
    expect(first.retry_after).toBeGreaterThan(0);
    const second = (await c.post('/api/import/wallet/finish', { token: 'wallet-pausa', align: map })).json;
    expect(second.aligned).toBe(1);
    expect((await balances(c))['Audit EUR']).toBe(80_000);
    expect(await items(c)).toHaveLength(3);
  });
});

describe('audit 30 nov · carte', () => {
  it('48 · il riepilogo carte conta solo le spese', async () => {
    const c = await guest();
    const url = await phone(c);
    await c.post(url, { title: 'Revolut', text: 'Hai pagato 10,00 EUR a Libreria', ref: 'c48a' });
    await c.post(url, { title: 'Revolut', text: 'Hai ricevuto 75,00 EUR da Cliente', ref: 'c48b' });
    await c.post(url, { title: 'Revolut', text: '💳 Cash withdrawal\n\n55.00 EUR | ATM CENTRO | Cash withdrawal', ref: 'c48c' });
    // Mese nel fuso del bilancio (+8): subito dopo la mezzanotte locale il mese UTC è ancora quello prima.
    const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Makassar' }).format(new Date()).slice(0, 7);
    const card = (await c.get(`/api/cards?month=${month}`)).json.items.find((x: any) => x.name === 'Revolut');
    expect(card).toMatchObject({ count: 1, month_spent: 10_000 });
  });

  it('49 · unendo due carte calibrate il vecchio nome non conserva il ricarico', async () => {
    const c = await guest();
    const a = (await c.post('/api/transactions', { amount: 100, currency: 'SGD', merchant: 'Nord shop' })).json.id;
    const b = (await c.post('/api/transactions', { amount: 100, currency: 'SGD', merchant: 'Sud shop' })).json.id;
    await c.put(`/api/transactions/${a}`, { card: 'Nord' });
    await c.put(`/api/transactions/${b}`, { card: 'Sud' });
    await c.post('/api/cards/calibrate', { tx_id: a, charged: 73.5, currency: 'EUR' });
    await c.post('/api/cards/calibrate', { tx_id: b, charged: 77, currency: 'EUR' });
    await c.post('/api/cards/rename', { from: 'Nord', to: 'Sud' });
    const fx = (await c.get('/api/cards')).json.items.find((x: any) => x.name === 'Sud').fx;
    expect(fx.markup_bp).toBe(1000);
    const n = (await c.post('/api/transactions', { amount: 50, currency: 'SGD', merchant: 'Nuova Nord' })).json.id;
    await c.put(`/api/transactions/${n}`, { card: 'Nord' });
    expect((await c.get(`/api/transactions/${n}`)).json.card_fx).toBeNull();
  });

  it('50 · «questo mese» è il mese del telefono', async () => {
    const c = await guest();
    await c.post('/api/transactions', { amount: 12, currency: 'EUR', merchant: 'Fine mese', occurred_at: '2026-11-30T23:30:00+08:00' });
    await c.post('/api/transactions', { amount: 34, currency: 'EUR', merchant: 'Inizio mese', occurred_at: '2026-12-01T04:40:00+08:00' });
    const ids = (await items(c)).map((t) => t.id);
    for (const id of ids) await c.put(`/api/transactions/${id}`, { card: 'Locale' });
    const dec = (await c.get('/api/cards?month=2026-12')).json.items.find((x: any) => x.name === 'Locale');
    expect(dec.month_spent).toBe(34_000);
  });

  it('57 · una spesa campione modificata, divisa o tolta non è più indicata come prova del ricarico', async () => {
    const c = await guest();
    const id = (await c.post('/api/transactions', { amount: 100, currency: 'SGD', merchant: 'Campione' })).json.id;
    await c.put(`/api/transactions/${id}`, { card: 'Carta FX' });
    await c.post('/api/cards/calibrate', { tx_id: id, charged: 73.5, currency: 'EUR' });
    await c.put(`/api/transactions/${id}`, { amount: 110 });
    expect((await c.get(`/api/transactions/${id}`)).json.card_fx.sample_tx_id).toBeNull();
  });

  it('63 · cambiare la carta della fonte la cambia anche alle quote di una spesa divisa', async () => {
    const c = await guest();
    const url = await phone(c);
    const r = await c.post(url, { title: 'Revolut', text: 'Hai pagato 50,00 EUR a Market Uno', ref: 'c63a' });
    await c.post(`/api/transactions/${r.json.transaction_id}/split`, { parts: [{ amount: 20 }, { amount: 30 }] });
    const r2 = await c.post(url, { title: 'Revolut', text: 'Hai pagato 10,00 EUR a Market Due', ref: 'c63b' });
    await c.put(`/api/transactions/${r2.json.transaction_id}`, { card: 'Carta gialla' });
    expect((await items(c)).map((t) => t.card)).toEqual(['Carta gialla', 'Carta gialla', 'Carta gialla']);
  });

  it('64 · la carta scelta per un titolo vale solo per quel titolo; «nessuna carta» dura', async () => {
    const c = await guest();
    const url = await phone(c);
    const p1 = await c.post(url, { app: 'com.revolut.revolut', title: 'Carta personale 1111', text: 'Hai pagato 5,00 EUR a Uno', ref: 'c64a' });
    await c.post(url, { app: 'com.revolut.revolut', title: 'Carta aziendale 2222', text: 'Hai pagato 6,00 EUR a Due', ref: 'c64b' });
    await c.post(`/api/capture/captures/${p1.json.capture_id}/card`, { card: 'Personale' });
    const n1 = await c.post(url, { app: 'com.revolut.revolut', title: 'Carta personale 1111', text: 'Hai pagato 7,00 EUR a Tre', ref: 'c64c' });
    const n2 = await c.post(url, { app: 'com.revolut.revolut', title: 'Carta aziendale 2222', text: 'Hai pagato 8,00 EUR a Quattro', ref: 'c64d' });
    expect((await c.get(`/api/transactions/${n1.json.transaction_id}`)).json.card).toBe('Personale');
    expect((await c.get(`/api/transactions/${n2.json.transaction_id}`)).json.card).not.toBe('Personale');
    await c.post(`/api/capture/captures/${p1.json.capture_id}/card`, { card: null });
    const n3 = await c.post(url, { app: 'com.revolut.revolut', title: 'Carta personale 1111', text: 'Hai pagato 9,00 EUR a Cinque', ref: 'c64e' });
    expect((await c.get(`/api/transactions/${n3.json.transaction_id}`)).json.card).toBeNull();
  });
});

describe('audit 30 nov · negozi e viaggi', () => {
  it('131 · un’unione con due ricorrenti va fino in fondo: storico, ricorrente e alias insieme', async () => {
    const c = await guest();
    for (const m of ['Libreria Uno', 'Libreria Due']) {
      await c.post('/api/transactions', { amount: m.endsWith('Uno') ? 20 : 27, currency: 'EUR', merchant: m });
      await c.post('/api/recurring', { merchant: m, period: 'month', every: 1, amount_eur: -20_000, status: 'confirmed', next_date: '2026-12-15' });
    }
    expect((await c.post('/api/merchants/merge', { into: 'Libreria', names: ['Libreria Uno', 'Libreria Due'] })).status).toBe(200);
    expect((await items(c)).map((t) => t.merchant)).toEqual(['Libreria', 'Libreria']);
    const rec = (await c.get('/api/recurring?today=2026-11-30')).json.confirmed;
    expect(rec.map((r: any) => r.merchant)).toEqual(['Libreria']);
    expect((await c.get('/api/merchants')).json.aliases).toHaveLength(2);
    const next = (await c.post('/api/transactions', { amount: 5, currency: 'EUR', merchant: 'Libreria Uno' })).json.id;
    expect((await c.get(`/api/transactions/${next}`)).json.merchant).toBe('Libreria');
  });

  it('132 · un nome con il segno di percentuale si separa', async () => {
    const c = await guest();
    await c.post('/api/transactions', { amount: 5, currency: 'EUR', merchant: 'Emporio 50%' });
    await c.post('/api/transactions', { amount: 6, currency: 'EUR', merchant: 'Emporio' });
    await c.post('/api/merchants/merge', { into: 'Emporio', names: ['Emporio', 'Emporio 50%'] });
    expect((await c.del(`/api/merchants/alias/${encodeURIComponent('emporio 50%')}`)).json.deleted).toBe(1);
    const next = (await c.post('/api/transactions', { amount: 7, currency: 'EUR', merchant: 'Emporio 50%' })).json.id;
    expect((await c.get(`/api/transactions/${next}`)).json.merchant).toBe('Emporio 50%');
  });

  it('133, 136, 137 e 135 · viaggio: doppioni a parte, cambio mancante segnalato, viaggi sovrapposti, dettaglio uguale sul telefono', async () => {
    const c = await guest();
    const p1 = await phone(c);
    const p2 = await phone(c);
    const t1 = (await c.post('/api/trips', { name: 'Primo viaggio', start_date: '2026-11-27', end_date: '2026-11-29' })).json.id;
    const t2 = (await c.post('/api/trips', { name: 'Secondo viaggio', start_date: '2026-11-27', end_date: '2026-11-29' })).json.id;
    await c.post(p1, { title: 'Revolut', text: 'Hai pagato 30,00 EUR a Taxi Zurigo', posted_at: '2026-11-28T10:00:00+08:00' });
    await c.post(p2, { title: 'Revolut', text: 'Avviso: Hai pagato 30,00 EUR a Taxi Zurigo', posted_at: '2026-11-28T10:00:30+08:00' });
    await c.post('/api/transactions', { amount: 50, currency: 'CHF', merchant: 'Biglietto', occurred_at: '2026-11-28T12:00:00+08:00' });
    const v = (await c.get(`/api/trips/${t1}`)).json;
    expect(v).toMatchObject({ count: 2, duplicates: 1, missing: 1, spent: 30_000 });
    expect(v.by_currency.find((x: any) => x.currency === 'CHF')).toMatchObject({ amount: 50_000, missing: 1 });
    expect((await c.get('/api/trips')).json.items.find((x: any) => x.id === t1).missing).toBe(1);
    const taxi = (await items(c)).find((t) => t.merchant === 'Taxi Zurigo' && !t.duplicate_of);
    expect((await c.get(`/api/trips/of/${taxi.id}`)).json.trips.map((t: any) => t.id).sort()).toEqual([t1, t2].sort());
    // 135: dettaglio dalla copia sul telefono uguale a quello del server.
    const { LocalDb, LOCAL_TABLES } = await import('../../shared/local');
    const first = (await c.get('/api/sync?since=0')).json;
    const tables: Record<string, any[]> = {};
    for (const t of LOCAL_TABLES) {
      tables[t] = [];
      for (let after = 0; ;) { const r = (await c.get(`/api/sync/full?table=${t}&after=${after}&limit=1000`)).json; tables[t].push(...r.rows); if (r.next == null) break; after = r.next; }
    }
    const { cursor, reset, changes, removed, ...extras } = first;
    void reset; void changes; void removed;
    const db = new LocalDb({ cursor, extras, tables } as any);
    expect(db.get(`/trips/${t1}`)).toEqual(v);
  });

  it('134 · due tocchi su Salva creano un solo viaggio; due viaggi voluti restano due', async () => {
    const c = await guest();
    const body = { name: 'Fiera di novembre', start_date: '2026-11-10', end_date: '2026-11-12' };
    const [a, b] = await Promise.all([c.post('/api/trips', body), c.post('/api/trips', body)]);
    expect(a.json.id).toBe(b.json.id);
    await c.post('/api/trips', { ...body, name: 'Fiera di novembre (2)' });
    expect((await c.get('/api/trips')).json.items).toHaveLength(2);
  });
});

describe('audit 30 nov · assistente', () => {
  const eco = async (c: Client, today = '2026-11-30') => {
    const r = await c.post('/api/assistant', { mode: 'ask', text: 'ECO_DATI', today });
    expect(r.status).toBe(200);
    return JSON.parse(r.json.answer);
  };
  it('156 · doppio tocco, risposta persa e successo parziale non registrano due volte una bozza', async () => {
    const c = await guest();
    const a = { type: 'expense', amount: 12, currency: 'EUR', merchant: 'Bozza 12', occurred_at: '2026-11-29 12:00:00', client_id: 'bozza-a-156' };
    const b = { ...a, amount: 7, merchant: 'Bozza 7', client_id: 'bozza-b-156' };
    // Doppio tocco: due invii insieme della stessa bozza.
    const [x, y] = await Promise.all([c.post('/api/transactions', a), c.post('/api/transactions', a)]);
    expect(x.json.id).toBe(y.json.id);
    // Secondo invio interrotto (risposta persa), poi «Salva 2 movimenti» di nuovo: si rimandano tutte e due.
    await c.post('/api/transactions', b);
    await c.post('/api/transactions', a);
    await c.post('/api/transactions', b);
    const mine = (await items(c)).filter((t) => t.merchant?.startsWith('Bozza'));
    expect(mine).toHaveLength(2);
    expect(-mine.reduce((s, t) => s + t.amount_eur, 0)).toBe(19000);
  });
  it('157 · il saldo passato all’Assistente è quello della Home anche con spese in altre valute', async () => {
    const c = await guest();
    const acc = (await c.post('/api/accounts', { name: 'Carta EUR', currency: 'EUR', initial_balance: 100 })).json.id;
    await c.post('/api/transactions', { amount: 10, currency: 'SGD', merchant: 'Hawker', occurred_at: '2026-11-28 12:00:00', account_id: acc });
    await c.post('/api/transactions', { amount: 8, currency: 'EUR', merchant: 'Bar', occurred_at: '2026-11-29 12:00:00', account_id: acc });
    await c.put('/api/ai', { gemini_key: 'gemini-ok' });
    const home = (await c.get('/api/bootstrap')).json.accounts.find((a: any) => a.id === acc).balance;
    expect(home).toBe(85000);
    const d = await eco(c);
    expect(d.conti.find((x: any) => x.conto === 'Carta EUR').saldo).toBe('85 EUR');
  });
  it('158 · senza cambio per la valuta scelta i dati restano in euro e lo dicono; col cambio si convertono', async () => {
    const c = await guest();
    await c.post('/api/transactions', { amount: 14.5, currency: 'EUR', merchant: 'Pranzo', occurred_at: '2026-11-29 12:00:00' });
    await c.put('/api/ai', { gemini_key: 'gemini-ok' });
    expect((await c.put('/api/settings', { display_currency: 'CNY' })).status).toBe(200);
    const d = await eco(c);
    expect(d.valuta).toBe('EUR');
    expect(d.nota_valuta).toContain('CNY');
    expect(d.mesi.find((m: any) => m.mese === '2026-11').spese).toBe(14.5);
    await c.put('/api/settings', { display_currency: 'USD' });
    const u = await eco(c);
    expect(u.valuta).toBe('USD');
    expect(u.nota_valuta).toBeUndefined();
    expect(u.mesi.find((m: any) => m.mese === '2026-11').spese).toBe(16.11);
  });
  it('159 · le spese con data futura sono pianificate, non tra i negozi pagati né tra i mesi', async () => {
    const c = await guest();
    await c.post('/api/transactions', { amount: 10, currency: 'EUR', merchant: 'Caffè Pagato', occurred_at: '2026-11-29 12:00:00' });
    await c.post('/api/transactions', { amount: 400, currency: 'EUR', merchant: 'Manutenzione', occurred_at: '2027-01-20 09:00:00' });
    await c.put('/api/ai', { gemini_key: 'gemini-ok' });
    const d = await eco(c);
    expect(d.negozi_ultimi_90_giorni.map((m: any) => m.negozio)).toEqual(['Caffè Pagato']);
    expect(d.mesi.map((m: any) => m.mese)).not.toContain('2027-01');
    expect(d.ultimi_movimenti.map((m: any) => m.negozio)).not.toContain('Manutenzione');
    expect(d.pianificati).toEqual([expect.objectContaining({ giorno: '2027-01-20', negozio: 'Manutenzione', importo: -400 })]);
  });
});

describe('audit 30 nov · filtri, statistiche e budget', () => {
  it('19 · «Senza categoria» restituisce solo i movimenti senza categoria (server e telefono)', async () => {
    const c = await guest();
    const o = await own(c);
    await c.post('/api/transactions', { amount: 5, currency: 'EUR', merchant: 'Con categoria', category_id: o.cat_food_restaurant, occurred_at: '2026-11-20 10:00:00' });
    await c.post('/api/transactions', { amount: 6, currency: 'EUR', merchant: 'Xyzzy senza', occurred_at: '2026-11-20 11:00:00' });
    const r = await same(c, '/transactions?category=-&sum=1');
    expect(r.items.map((t: any) => t.merchant)).toEqual(['Xyzzy senza']);
    expect(r.summary.count).toBe(1);
  });
  it('22 · novembre si confronta con tutto ottobre (e marzo di un anno bisestile con febbraio intero)', async () => {
    const c = await guest();
    await c.post('/api/transactions', { amount: 300, currency: 'EUR', merchant: 'Ottobre 1', occurred_at: '2026-10-01 10:00:00' });
    await c.post('/api/transactions', { amount: 300, currency: 'EUR', merchant: 'Novembre', occurred_at: '2026-11-10 10:00:00' });
    const r = await same(c, '/stats?from=2026-11-01&to=2026-12-01&today=2026-11-30');
    expect(r.previous).toMatchObject({ from: '2026-10-01', to: '2026-11-01', spent: 300_000 });
    const leap = await same(c, '/stats?from=2028-03-01&to=2028-04-01&today=2028-03-15');
    expect(leap.previous).toMatchObject({ from: '2028-02-01', to: '2028-03-01' });
    const q = await same(c, '/stats?from=2026-10-01&to=2027-01-01&today=2026-11-30');
    expect(q.previous).toMatchObject({ from: '2026-07-01', to: '2026-10-01' });
  });
  it('23 e 24 · con un cambio mancante budget e statistiche lo dicono, e il filtro per importo non lo prende per zero', async () => {
    const c = await guest();
    await c.put('/api/budgets', { category_id: '*', amount: 100_000 });
    await c.post('/api/transactions', { amount: 20, currency: 'EUR', merchant: 'Nota', occurred_at: '2026-11-10 10:00:00' });
    await c.post('/api/transactions', { amount: 300, currency: 'CHF', merchant: 'Senza cambio', occurred_at: '2026-11-11 10:00:00' });
    const b = await same(c, '/budgets?month=2026-11&today=2026-11-15');
    expect(b.total.left).toBe(80_000);
    expect(b.missing_fx).toBe(1);
    expect((await same(c, '/stats?from=2026-11-01&to=2026-12-01&today=2026-11-15')).missing_fx).toBe(1);
    const f = await same(c, '/transactions?max=1000&sum=1');
    expect(f.items).toEqual([]);
    const all = await same(c, '/transactions?from=2026-11-01&sum=1');
    expect(all.summary.missing_fx).toBe(1);
  });
  it('25 · l’avviso dei totali parziali c’è dalla prima pagina, anche se il movimento senza cambio è in terza', async () => {
    const c = await guest();
    await c.post('/api/transactions', { amount: 9, currency: 'CHF', merchant: 'Vecchio senza cambio', occurred_at: '2026-01-02 10:00:00' });
    for (let i = 0; i < 12; i++) await c.post('/api/transactions', { amount: 1 + i, currency: 'EUR', merchant: `Spesa ${i}`, occurred_at: `2026-11-${String(10 + i).padStart(2, '0')} 10:00:00` });
    const p1 = await same(c, '/transactions?from=2026-01-01&sum=1&limit=5');
    expect(p1.items.some((t: any) => t.currency === 'CHF')).toBe(false);
    expect(p1.summary.missing_fx).toBe(1);
  });
  it('28 · «spesa finora» è fino a oggi; la previsione non scende sotto le spese già fissate', async () => {
    const c = await guest();
    await c.post('/api/transactions', { amount: 10, currency: 'EUR', merchant: 'Oggi', occurred_at: '2026-11-15 10:00:00' });
    await c.post('/api/transactions', { amount: 90, currency: 'EUR', merchant: 'Il 29', occurred_at: '2026-11-29 10:00:00' });
    const s = await same(c, '/stats?from=2026-11-01&to=2026-12-01&today=2026-11-15');
    expect(s).toMatchObject({ spent: 100_000, spent_to_date: 10_000, planned: 90_000, forecast: 100_000 });
  });
  it('35 · in SGD riga, netto, totale e filtro usano la stessa base (server e telefono)', async () => {
    const c = await guest();
    await c.put('/api/settings', { display_currency: 'SGD' });
    await c.post('/api/transactions', { amount: 100, currency: 'SGD', merchant: 'Hawker', occurred_at: '2026-11-20 10:00:00' });
    await c.post('/api/transactions', { amount: 7, currency: 'EUR', merchant: 'Caffè', occurred_at: '2026-11-20 11:00:00' });
    const r = await same(c, '/transactions?from=2026-11-01&sum=1&day_net=1&dcur=SGD&today=2026-11-30');
    expect(r.currency).toBe('SGD');
    // 100 SGD restano 100 SGD; 7 € al cambio di oggi (0,7 €/SGD) sono 10 SGD.
    expect(r.summary.spent).toBe(110_000);
    expect(r.day_net['2026-11-20']).toBe(-110_000);
    const max = await same(c, '/transactions?max=100000&dcur=SGD&today=2026-11-30');
    expect(max.items.map((t: any) => t.merchant).sort()).toEqual(['Caffè', 'Hawker']);
    const min = await same(c, '/transactions?min=100001&dcur=SGD&today=2026-11-30');
    expect(min.items).toEqual([]);
  });
  it('36 · la quota al giorno per i giorni rimasti non supera il residuo', async () => {
    const c = await guest();
    await c.put('/api/budgets', { category_id: '*', amount: 160 });
    const b = await same(c, '/budgets?month=2026-11&today=2026-11-01');
    expect(b.total.per_day * 30).toBeLessThanOrEqual(b.total.left);
    expect(b.total.per_day).toBe(0);
    await c.put('/api/budgets', { category_id: '*', amount: 100_000 });
    const d = await same(c, '/budgets?month=2026-11&today=2026-11-01');
    expect(d.total.per_day).toBe(3_330);
  });
  it('37 · «CAFFÈ» trova «Caffè Flora» sul server e sul telefono', async () => {
    const c = await guest();
    await c.post('/api/transactions', { amount: 4, currency: 'EUR', merchant: 'Caffè Flora', occurred_at: '2026-11-20 10:00:00' });
    for (const q of ['CAFFÈ', 'caffè', 'CaFfÈ fl']) {
      const r = await same(c, `/transactions?q=${encodeURIComponent(q)}`);
      expect(r.items.map((t: any) => t.merchant)).toEqual(['Caffè Flora']);
    }
  });
});

describe('audit 30 nov · saldo della Home', () => {
  it('59 · valore, curva e variazione della Home sugli stessi conti attivi; Statistiche tengono lo storico', async () => {
    const c = await guest();
    const a = (await c.post('/api/accounts', { name: 'Attivo', currency: 'EUR', initial_balance: 100 })).json.id;
    const b = (await c.post('/api/accounts', { name: 'Da archiviare', currency: 'EUR', initial_balance: 500 })).json.id;
    await c.post('/api/transactions', { type: 'income', amount: 100, currency: 'EUR', merchant: 'Entrata', account_id: b, occurred_at: '2026-11-25 10:00:00' });
    await c.put(`/api/accounts/${b}`, { archived: true });
    const boot = (await c.get('/api/bootstrap')).json;
    const cash = boot.accounts.find((x: any) => x.name === 'Contanti');
    const total = boot.accounts.filter((x: any) => !x.archived).reduce((s: number, x: any) => s + x.balance_eur, 0);
    const home = await same(c, '/stats/balance?days=30&scope=active&today=2026-11-30');
    expect(home.series.at(-1).balance).toBe(total);
    expect(home.series[0].balance).toBe(home.series.at(-1).balance); // nessuna variazione dovuta al conto escluso
    const hist = await same(c, '/stats/balance?days=30&today=2026-11-30');
    expect(hist.series.at(-1).balance - hist.series[0].balance).toBe(100_000);
    void a; void cash;
  });
});

describe('audit 30 nov · regole e revisione', () => {
  const preview = async (c: Client, definition: unknown) => (await c.post('/api/rules/preview', { definition })).json;
  it('107 · un’entrata senza cambio accetta solo categorie di entrata', async () => {
    const c = await guest();
    const o = await own(c);
    const t = (await c.post('/api/transactions', { type: 'income', amount: 18, currency: 'CHF', merchant: 'Rimborso' })).json.id;
    const wrong = await c.post(`/api/transactions/${t}/confirm`, { category_id: o.cat_food_restaurant });
    expect(wrong.status).toBe(400);
    expect((await c.post(`/api/transactions/${t}/confirm`, { category_id: o.cat_income_refund })).status).toBe(200);
    // Lo stesso creando o modificando a mano (prima solo la conferma controllava): né con una categoria nuova, né
    // cambiando il tipo e tenendo quella di prima.
    expect((await c.post('/api/transactions', { type: 'income', amount: 5, currency: 'EUR', merchant: 'Rimborso', category_id: o.cat_food_restaurant })).status).toBe(400);
    expect((await c.put(`/api/transactions/${t}`, { category_id: o.cat_food_restaurant })).status).toBe(400);
    expect((await c.put(`/api/transactions/${t}`, { type: 'expense' })).status).toBe(400);
    expect((await c.get(`/api/transactions/${t}`)).json).toMatchObject({ type: 'income', category_id: o.cat_income_refund });
  });
  it('114 · «testo della notifica» e «app o carta» danno lo stesso esito dal vivo e sullo storico', async () => {
    const c = await guest();
    const url = await phone(c);
    await send(c, url, { app: 'com.revolut.revolut', title: 'Revolut', text: 'Paid 12.00 EUR at TesseraNord Bar', ref: 'r114a' });
    const byText = { conditions: [{ field: 'text', op: 'contains', value: 'TesseraNord' }], actions: {} };
    expect((await preview(c, byText)).matched).toBe(1);
    const byApp = { conditions: [{ field: 'app', op: 'equals', value: 'com.revolut.revolut' }], actions: {} };
    expect((await preview(c, byApp)).matched).toBe(1);
    const card = (await items(c))[0].card;
    expect((await preview(c, { conditions: [{ field: 'app', op: 'equals', value: card }], actions: {} })).matched).toBe(1);
  });
  it('115 · la regola che rinomina il negozio vale anche per l’inserimento a mano', async () => {
    const c = await guest();
    const o = await own(c);
    await c.post('/api/rules', { name: 'Zoe', definition: { conditions: [{ field: 'merchant', op: 'contains', value: 'zoe' }], actions: { merchant: 'Libreria Zoe', category_id: o.cat_shop, labels: ['libri'] } } });
    const id = (await c.post('/api/transactions', { amount: 9, currency: 'EUR', merchant: 'zoe srl', occurred_at: '2026-11-20 10:00:00' })).json.id;
    const t = (await c.get(`/api/transactions/${id}`)).json;
    expect(t).toMatchObject({ merchant: 'Libreria Zoe', category_id: o.cat_shop });
    expect(t.labels).toEqual(['libri']);
  });
  it('117 · una soglia non numerica si rifiuta; «maggiore di 2,50» esclude 2,50', async () => {
    const c = await guest();
    const o = await own(c);
    for (const value of [null, 'quattro', '']) {
      expect((await c.post('/api/rules', { name: 'X', definition: { conditions: [{ field: 'amount_eur', op: 'gt', value }], actions: { category_id: o.cat_shop } } })).status).toBe(400);
    }
    for (const a of [1, 2.5, 3]) await c.post('/api/transactions', { amount: a, currency: 'EUR', merchant: `Soglia ${a}`, category_id: o.cat_food_bar, occurred_at: '2026-11-20 10:00:00' });
    const r = await preview(c, { conditions: [{ field: 'amount_eur', op: 'gt', value: 2.5 }, { field: 'merchant', op: 'starts', value: 'Soglia' }], actions: { category_id: o.cat_shop } });
    expect(r.matched).toBe(1);
  });
  it('118 · con il cambio ignoto le soglie in euro non scattano; con uno zero vero sì', async () => {
    const c = await guest();
    const o = await own(c);
    await c.post('/api/rules', { name: 'Piccole', definition: { conditions: [{ field: 'amount_eur', op: 'lt', value: 2 }], actions: { category_id: o.cat_shop } } });
    const vnd = (await c.post('/api/transactions', { amount: 1_000_000, currency: 'VND', merchant: 'Pho 118', occurred_at: '2026-11-20 10:00:00' })).json.id;
    const idr = (await c.post('/api/transactions', { amount: 10, currency: 'IDR', merchant: 'Parcheggio 118', occurred_at: '2026-11-20 10:00:00' })).json.id;
    expect((await c.get(`/api/transactions/${vnd}`)).json.category_id).not.toBe(o.cat_shop);
    expect((await c.get(`/api/transactions/${idr}`)).json.category_id).toBe(o.cat_shop);
    const r = await preview(c, { conditions: [{ field: 'amount_eur', op: 'lt', value: 2 }, { field: 'merchant', op: 'contains', value: '118' }], actions: { category_id: o.cat_shop } });
    expect(r.matched).toBe(1);
  });
  it('125 · «il negozio è uguale a» trova lo stesso negozio, dal vivo e sullo storico', async () => {
    const c = await guest();
    const o = await own(c);
    await c.post('/api/transactions', { amount: 3, currency: 'EUR', merchant: 'Modulo Qilin', occurred_at: '2026-11-20 10:00:00' });
    const def = { conditions: [{ field: 'merchant', op: 'equals', value: 'Modulo Qilin' }], actions: { category_id: o.cat_food_bar } };
    expect((await preview(c, def)).matched).toBe(1);
    await c.post('/api/rules', { name: 'Qilin', definition: def });
    const id = (await c.post('/api/transactions', { amount: 4, currency: 'EUR', merchant: 'Modulo Qilin', occurred_at: '2026-11-21 10:00:00' })).json.id;
    expect((await c.get(`/api/transactions/${id}`)).json.category_id).toBe(o.cat_food_bar);
  });
});

describe('audit 30 nov · preferiti e categorie', () => {
  it('119 · un movimento nuovo non va su un conto archiviato', async () => {
    const c = await guest();
    const acc = (await c.post('/api/accounts', { name: 'Vecchio', currency: 'EUR', initial_balance: 0 })).json.id;
    await c.put(`/api/accounts/${acc}`, { archived: true });
    expect((await c.post('/api/transactions', { amount: 18.75, currency: 'EUR', merchant: 'Preferito', account_id: acc })).status).toBe(400);
  });
  it('123 · eliminando una categoria seguono la sostituta preferiti, budget, ricorrenti e scelte da rivedere', async () => {
    const c = await guest();
    const o = await own(c);
    const old = (await c.post('/api/categories', { name: 'Da togliere', kind: 'expense' })).json.id;
    await c.post('/api/favorites', { name: 'Fav', type: 'expense', amount: 5, currency: 'EUR', category_id: old });
    await c.put('/api/budgets', { category_id: old, amount: 50_000 });
    await c.post('/api/recurring', { merchant: 'Rata 123', period: 'month', every: 1, amount_eur: -15_000, category_id: old, last_date: '2026-11-01' });
    await c.post('/api/rules', { name: 'Chiedi', definition: { conditions: [{ field: 'merchant', op: 'contains', value: 'scelta123' }], actions: { ask: [old, o.cat_food_bar] } } });
    const t = (await c.post('/api/transactions', { amount: 14, currency: 'EUR', merchant: 'scelta123' })).json.id;
    expect((await c.del(`/api/categories/${old}?into=${o.cat_shop}`)).status).toBe(200);
    expect((await c.get('/api/favorites')).json.items[0].category_id).toBe(o.cat_shop);
    expect((await c.get('/api/budgets?month=2026-11&today=2026-11-15')).json.categories.map((b: any) => b.category_id)).toEqual([o.cat_shop]);
    const rec = (await c.get('/api/recurring')).json.confirmed.find((r: any) => r.merchant === 'Rata 123');
    expect(rec.category_id).toBe(o.cat_shop);
    const tx = (await c.get(`/api/transactions/${t}`)).json;
    expect(tx.review_choices.includes(old)).toBe(false);
  });
  it('124 · le categorie spente e i conti archiviati tengono il nome per lo storico (server e telefono)', async () => {
    const c = await guest();
    const cat = (await c.post('/api/categories', { name: 'Farmacia locale', kind: 'expense' })).json.id;
    await c.put(`/api/categories/${cat}`, { archived: true });
    const acc = (await c.post('/api/accounts', { name: 'Conto chiuso', currency: 'EUR', initial_balance: 0 })).json.id;
    await c.put(`/api/accounts/${acc}`, { archived: true });
    const b = await same(c, '/bootstrap');
    expect(b.archived_categories.find((x: any) => x.id === cat).name).toBe('Farmacia locale');
    expect(b.archived_accounts.find((x: any) => x.id === acc).name).toBe('Conto chiuso');
  });
  it('127 · due «Crea» insieme fanno una sola categoria; un nome diverso ne fa un’altra', async () => {
    const c = await guest();
    const [a, b] = await Promise.all([c.post('/api/categories', { name: 'Doppio orto', kind: 'expense' }), c.post('/api/categories', { name: 'Doppio orto', kind: 'expense' })]);
    expect(a.json.id).toBe(b.json.id);
    const cats = (await c.get('/api/bootstrap')).json.categories.filter((x: any) => x.name === 'Doppio orto');
    expect(cats).toHaveLength(1);
  });
  it('128 · «CAFFÈ» e «caffè» sono la stessa etichetta', async () => {
    const c = await guest();
    const t1 = (await c.post('/api/transactions', { amount: 1, currency: 'EUR', merchant: 'A', labels: ['CAFFÈ', 'SPORT'] })).json.id;
    const t2 = (await c.post('/api/transactions', { amount: 1, currency: 'EUR', merchant: 'B', labels: ['caffè', 'sport'] })).json.id;
    const labels = (await c.get('/api/bootstrap')).json.labels;
    expect(labels).toHaveLength(2);
    void t1; void t2;
  });
  it('129 · una sottocategoria attiva non si sposta sotto un gruppo spento', async () => {
    const c = await guest();
    const off = (await c.post('/api/categories', { name: 'Gruppo spento', kind: 'expense' })).json.id;
    await c.put(`/api/categories/${off}`, { archived: true });
    const on = (await c.post('/api/categories', { name: 'Gruppo acceso', kind: 'expense' })).json.id;
    const child = (await c.post('/api/categories', { name: 'Manuali dei corsi', kind: 'expense', parent_id: on })).json.id;
    expect((await c.put(`/api/categories/${child}`, { parent_id: off })).status).toBe(400);
    expect((await c.post('/api/categories', { name: 'Figlia', kind: 'expense', parent_id: off })).status).toBe(400);
  });
});

describe('audit 30 nov · avvisi, impostazioni e paesi', () => {
  const inFuture = (days: number) => new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10);
  it('139 · due modifiche insieme a funzioni diverse restano entrambe (anche in sequenza)', async () => {
    const c = await guest();
    for (let i = 0; i < 5; i++) {
      await c.put('/api/settings', { features: { alerts: true, forecast: true } });
      await Promise.all([c.put('/api/settings', { features: { alerts: false } }), c.put('/api/settings', { features: { forecast: false } })]);
      const f = (await c.get('/api/bootstrap')).json.settings.features;
      expect([f.alerts, f.forecast]).toEqual([false, false]);
    }
  });
  it('140 · le due metà di una spesa divisa non sono doppioni; due pagamenti uguali sì', async () => {
    const c = await guest();
    const today = inFuture(0);
    const id = (await c.post('/api/transactions', { amount: 100, currency: 'EUR', merchant: 'Scontrino 140', occurred_at: `${today} 10:00:00` })).json.id;
    await c.post(`/api/transactions/${id}/split`, { parts: [{ amount: 50 }, { amount: 50 }] });
    let a = await same(c, `/insights?today=${today}`);
    expect(a.alerts.filter((x: any) => x.kind === 'duplicate')).toEqual([]);
    await c.post('/api/transactions', { amount: 7, currency: 'EUR', merchant: 'Caffè 140', occurred_at: `${today} 11:00:00` });
    await c.post('/api/transactions', { amount: 7, currency: 'EUR', merchant: 'Caffè 140', occurred_at: `${today} 11:10:00` });
    a = await same(c, `/insights?today=${today}`);
    expect(a.alerts.filter((x: any) => x.kind === 'duplicate')).toHaveLength(1);
  });
  it('141 · l’avviso commissioni del mese non conta quelle con data futura (server e telefono)', async () => {
    const c = await guest();
    const o = await own(c);
    await c.post('/api/transactions', { amount: 12, currency: 'EUR', merchant: 'Banca', category_id: o.cat_fin_fees, occurred_at: '2026-12-17 10:00:00' });
    const a = await same(c, '/insights?today=2026-12-10');
    expect(a.alerts.filter((x: any) => x.kind === 'fees')).toEqual([]);
    const later = await same(c, '/insights?today=2026-12-20');
    expect(later.alerts.filter((x: any) => x.kind === 'fees')).toHaveLength(1);
  });
  it('D28 D29 · movimenti con data futura: la spesa insolita di oggi resta e la previsione parte dal saldo di oggi (server e telefono)', async () => {
    const c = await guest();
    const today = inFuture(0);
    const at = (d: string) => `${d} 10:00:00`;
    for (const n of [-40, -30, -20]) await c.post('/api/transactions', { amount: 5, currency: 'EUR', merchant: 'Warung D28', occurred_at: at(inFuture(n)) });
    const odd = (await c.post('/api/transactions', { amount: 60, currency: 'EUR', merchant: 'Warung D28', occurred_at: at(today) })).json.id;
    for (let i = 1; i <= 40; i++) await c.post('/api/transactions', { amount: 3, currency: 'EUR', merchant: `Futuro D28 ${i}`, occurred_at: at(inFuture(i)) });
    await c.post('/api/transactions', { type: 'income', amount: 450, currency: 'EUR', merchant: 'Entrata D29', occurred_at: at(inFuture(60)) });
    const a = await same(c, `/insights?today=${today}`);
    expect(a.alerts.filter((x: any) => x.kind === 'unusual').map((x: any) => x.tx)).toEqual([odd]);
    expect(a.forecast.after_today).toBe(-120_000 + 450_000);
  });
  it('D30 · la settimana con una spesa senza cambio la conta a parte (server e telefono)', async () => {
    const c = await guest();
    await c.put('/api/settings', { features: { weekly_summary: true } });
    const today = inFuture(0);
    await c.post('/api/transactions', { amount: 40, currency: 'EUR', merchant: 'Settimana prima', occurred_at: `${inFuture(-10)} 10:00:00` });
    await c.post('/api/transactions', { amount: 100, currency: 'CHF', merchant: 'Senza cambio D30', occurred_at: `${today} 10:00:00` });
    expect((await same(c, `/insights?today=${today}`)).week).toMatchObject({ spent: 0, count: 1, previous: 40_000, missing_fx: 1, previous_missing_fx: 0 });
  });
  it('142 · ogni telefono fermo ha il suo avviso, anche se un altro manda spese (server e telefono)', async () => {
    const c = await guest();
    const u1 = (await c.post('/api/capture/devices', { name: 'Telefono A', platform: 'android', method: 'macrodroid' })).json.url.replace(BASE, '');
    const u2 = (await c.post('/api/capture/devices', { name: 'Telefono B', platform: 'ios', method: 'shortcut' })).json.url.replace(BASE, '');
    await send(c, u1, { title: 'Revolut', text: 'Paid 3.00 EUR at Uno 142', ref: 'a142' });
    await send(c, u2, { title: 'Revolut', text: 'Paid 4.00 EUR at Due 142', ref: 'b142' });
    const a = await same(c, `/insights?today=${inFuture(5)}`);
    expect(a.alerts.filter((x: any) => x.kind === 'capture_silent').map((x: any) => x.device).sort()).toEqual(['Telefono A', 'Telefono B']);
  });
  it('144 · la prova delle notifiche dice se è arrivata davvero (iscrizione scaduta: no)', async () => {
    const c = await guest();
    const { AI_PORT } = await import('./server');
    await c.post('/api/push/subscribe', { endpoint: `http://127.0.0.1:${AI_PORT}/push/scaduta` });
    const t = (await c.post('/api/push/test')).json;
    expect(t).toMatchObject({ ok: false, sent: 0, subscriptions: 0 });
    await c.post('/api/push/subscribe', { endpoint: `http://127.0.0.1:${AI_PORT}/push/telefono-144` });
    expect((await c.post('/api/push/test')).json).toMatchObject({ ok: true, sent: 1, subscriptions: 1 });
  });
  it('155 · una spesa in yuan senza cambio si vede nel paese con l’importo originale (server e telefono)', async () => {
    const c = await guest();
    await c.post('/api/transactions', { amount: 300, currency: 'CNY', merchant: 'Guangzhou', occurred_at: '2026-11-20 10:00:00' });
    const r = await same(c, '/stats/countries?from=2026-11-01&to=2026-12-01');
    expect(r.countries.find((x: any) => x.currency === 'CNY')).toMatchObject({ spent: 0, amount: 300_000, missing: 1 });
    expect((await same(c, '/stats?from=2026-11-01&to=2026-12-01&today=2026-11-30')).missing_fx).toBe(1);
  });
});

describe('audit 30 nov · budget in percentuale e disposizione della Home', () => {
  it('31 · budget del mese = percentuale delle entrate del mese prima (server e telefono); fisso torna fisso', async () => {
    const c = await guest();
    const o = await own(c);
    await c.post('/api/transactions', { type: 'income', amount: 1500, currency: 'EUR', merchant: 'Stipendio', category_id: o.cat_income_salary, occurred_at: '2026-10-27 09:00:00' });
    await c.post('/api/transactions', { type: 'income', amount: 500, currency: 'EUR', merchant: 'Lavoretto', category_id: o.cat_income_freelance, occurred_at: '2026-10-10 09:00:00' });
    await c.post('/api/transactions', { type: 'income', amount: 9999, currency: 'EUR', merchant: 'Novembre', occurred_at: '2026-11-02 09:00:00' });
    await c.post('/api/transactions', { amount: 100, currency: 'EUR', merchant: 'Spesa', occurred_at: '2026-11-05 09:00:00' });
    expect((await c.put('/api/budgets', { category_id: '*', percent: 20 })).status).toBe(200);
    const nov = await same(c, '/budgets?month=2026-11&today=2026-11-15');
    expect(nov.total).toMatchObject({ amount: 400_000, spent: 100_000, left: 300_000, percent: 2000, base_month: '2026-10', base_income: 2_000_000 });
    // Il mese dopo usa le entrate di novembre.
    const dec = await same(c, '/budgets?month=2026-12&today=2026-12-01');
    expect(dec.total.amount).toBe(1_999_800);
    expect((await c.put('/api/budgets', { category_id: '*', percent: 150 })).status).toBe(400);
    expect((await c.put('/api/budgets', { category_id: o.cat_shop, percent: 10 })).status).toBe(400);
    await c.put('/api/budgets', { category_id: '*', amount: 300_000 });
    expect((await same(c, '/budgets?month=2026-11&today=2026-11-15')).total).toMatchObject({ amount: 300_000, percent: null });
  });
  it('145 · una disposizione scelta su un telefono è segnata nell’account e non si rimigra altrove', async () => {
    const c = await guest();
    expect((await c.get('/api/bootstrap')).json.settings.home_layout_v).toBeNull();
    await c.put('/api/settings', { home_layout: ['hero', 'accounts'] });
    const s = (await same(c, '/bootstrap')).settings;
    expect(s).toMatchObject({ home_layout: ['hero', 'accounts'], home_layout_v: 3 });
  });
});

describe('registro delle richieste del telefono (30 nov 2026)', () => {
  it('ogni richiesta del comando si vede con percorso, versione, corpo e risposta; il token no', async () => {
    const c = await guest();
    const url = await phone(c);
    const dev = (await c.get('/api/capture/devices')).json.items[0].id;
    const body = '=====LEDGY=====\nledgy-q1\n2026-11-30T21:00:00+08:00-123456789\n2026-11-30T21:00:00+08:00\nRevolut\nRevolut\n\nPaid 12.00 EUR at Log Bar\n';
    expect((await c.req('POST', `${url}/batch?v=5`, body, { 'content-type': 'text/plain' })).json.count).toBe(1);
    await c.post(`${url}/ping`);
    await c.post(url, { title: 'Revolut', text: 'Paid 3.00 EUR at Diretto', v: '6' });
    await new Promise((ok) => setTimeout(ok, 300));
    const log = (await c.get(`/api/capture/devices/${dev}/log`)).json.items;
    expect(log.map((r: any) => r.path)).toEqual(['notifica', 'ping', 'batch']);
    expect(log[2]).toMatchObject({ version: '5', status: 200, bytes: body.length });
    expect(log[2].result).toContain('1 lette');
    expect(JSON.stringify(log)).not.toContain(url.split('/').pop());
    // Le spese arrivano lo stesso: il registro legge il corpo senza toglierlo al resto.
    expect((await items(c)).map((t) => t.merchant).sort()).toEqual(['Diretto', 'Log Bar']);
  });
});
