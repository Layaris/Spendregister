// Statistiche › Ripartizione del reddito (9 dic 2026): server e copia sul telefono danno la stessa risposta, il piano si
// salva nell'account, passa dalla sincronizzazione e dal backup, e non cambia Budget né le altre statistiche.
// I conti in sé (esempio da 4.000 €, centesimi, giroconti) sono in tests/logic.test.ts.
import { describe, expect, it } from 'vitest';
import { Client, exportFile, guest, own, same } from './helpers';

const DEFAULT = { home: 2500, food: 1000, ess: 1000, fun: 2500, save: 1000, inv: 2000 };
const tx = async (c: Client, body: Record<string, unknown>) => {
  const r = await c.post('/api/transactions', { currency: 'EUR', ...body });
  expect(r.status).toBe(201);
  return r.json.id as string;
};
const leg = (id: string, account: string, amount: number, at: string, group: string) => ({
  id, type: 'transfer', account_id: account, amount: amount * 1000, currency: 'EUR', amount_eur: amount * 1000, fx_rate: 1, occurred_at: at, merchant: 'Giroconto', source: 'wallet', status: 'confirmed', transfer_group: group,
});

/** Un account con stipendio, spese in più mesi, una cancellata, una divisa, giroconti verso risparmio e broker. */
async function fixture() {
  const c = await guest();
  const o = await own(c);
  const main = o.acc_main ?? (await c.get('/api/bootstrap')).json.accounts[0].id;
  const save = (await c.post('/api/accounts', { name: 'Conto deposito', currency: 'EUR', type: 'savings' })).json.id as string;
  const broker = (await c.post('/api/accounts', { name: 'Broker', currency: 'EUR', type: 'investment' })).json.id as string;
  for (const [day, m] of [['2025-12-27', 12], ['2026-01-27', 1]] as const) {
    await tx(c, { type: 'income', amount: 4000, category_id: o.cat_income_salary, occurred_at: `${day} 09:00:00`, account_id: main, merchant: `Stipendio ${m}` });
    await tx(c, { type: 'income', amount: 50, category_id: o.cat_income_refund, occurred_at: `${day} 10:00:00`, account_id: main, merchant: 'Rimborso' });
    await tx(c, { amount: 1100, category_id: o.cat_home_rent, occurred_at: `${day} 11:00:00`, account_id: main, merchant: 'Affitto' });
    await tx(c, { amount: 350, category_id: o.cat_food_groceries, occurred_at: `${day} 12:00:00`, account_id: main, merchant: 'Supermercato' });
    await tx(c, { amount: 500, category_id: o.cat_invest, occurred_at: `${day} 13:00:00`, account_id: main, merchant: 'Piano di accumulo' });
  }
  const gone = await tx(c, { amount: 999, category_id: o.cat_shopping ?? o.cat_food_restaurant, occurred_at: '2026-01-05 10:00:00', account_id: main, merchant: 'Annullata' });
  expect((await c.del(`/api/transactions/${gone}`)).status).toBe(200);
  // Interessi arrivati sul conto deposito e una spesa pagata da lì (escono da quanto messo via).
  await tx(c, { type: 'income', amount: 15, category_id: o.cat_income_interest, occurred_at: '2026-01-20 08:00:00', account_id: save, merchant: 'Interessi' });
  await tx(c, { amount: 40, category_id: o.cat_shop_clothes, occurred_at: '2026-01-21 18:00:00', account_id: save, merchant: 'Negozio' });
  const split = await tx(c, { amount: 90, category_id: o.cat_food_restaurant, occurred_at: '2026-01-06 20:00:00', account_id: main, merchant: 'Cena' });
  expect((await c.post(`/api/transactions/${split}/split`, { parts: [{ amount: 60, category_id: o.cat_food_restaurant }, { amount: 30, category_id: o.cat_food_groceries }] })).status).toBe(200);
  // Giroconti: 300 al conto deposito, poi 200 dal deposito al broker; uno fra conti normali (non conta).
  const rows = [
    leg('g1a', main, -300, '2026-01-28 09:00:00', 'g1'), leg('g1b', save, 300, '2026-01-28 09:00:00', 'g1'),
    leg('g2a', save, -200, '2026-01-29 09:00:00', 'g2'), leg('g2b', broker, 200, '2026-01-29 09:00:00', 'g2'),
  ];
  expect((await c.post('/api/backup/import/begin', { mode: 'merge', format: 'ledgy-backup', version: 1 })).status).toBe(200);
  expect((await c.post('/api/backup/import/chunk', { mode: 'merge', table: 'transactions', rows, maps: {} })).status).toBe(200);
  return { c, o, main, save, broker };
}

describe('ripartizione del reddito (9 dic 2026)', () => {
  it('server e copia sul telefono uguali; giroconti, cancellate e divise contate una volta', async () => {
    const { c } = await fixture();
    const v = await same(c, '/stats/income?from=2025-12-01&to=2026-02-01&today=2026-12-09');
    expect(v.saved_plan).toBe(false);
    expect(v.months.map((m: any) => m.month)).toEqual(['2025-12', '2026-01']);
    expect(v.total.income).toBe(8_015_000);
    expect(v.total.income_out).toHaveLength(1); // i rimborsi
    const g = Object.fromEntries(v.total.groups.map((x: any) => [x.id, x]));
    expect(g.home.amount).toBe(2_200_000);
    expect(g.food.amount).toBe(730_000); // 2 × 350 + la parte divisa da 30
    expect(g.fun.amount).toBe(100_000); // la cena divisa (60) e la spesa dal deposito (40)
    expect(g.save.amount).toBe(75_000); // 300 versati − 200 passati al broker + 15 di interessi − 40 spesi da lì
    expect(g.inv.amount).toBe(1_200_000); // 2 × 500 dalla categoria + 200 dal deposito
    expect(v.total.saved).toBe(1_275_000);
    // Periodo in corso: la stessa risposta, fino a oggi compreso.
    await same(c, '/stats/income?from=2026-01-01&to=2026-02-01&today=2026-01-27');
    await same(c, '/stats/income?from=2025-12-15&to=2026-12-10&today=2026-12-09');
    expect((await c.get('/api/stats/income?from=2026-02-01&to=2026-01-01')).status).toBe(400);
    expect((await c.get('/api/stats/income?from=2026-02-31&to=2026-03-01')).status).toBe(400);
  });

  it('D08 · con 91 conti scelti «Messo via» conta i giroconti di tutti, in qualunque ordine (audit del 10 dic)', async () => {
    const c = await guest();
    const main = (await c.get('/api/bootstrap')).json.accounts[0].id as string;
    const ids: string[] = [];
    for (let i = 0; i < 91; i++) ids.push((await c.post('/api/accounts', { name: `Riserva ${i}`, currency: 'EUR', type: 'savings' })).json.id);
    const rows = [
      leg('d8a', main, -11, '2026-01-10 09:00:00', 'd8x'), leg('d8b', ids[89], 11, '2026-01-10 09:00:00', 'd8x'),
      leg('d8c', main, -23, '2026-01-11 09:00:00', 'd8y'), leg('d8d', ids[90], 23, '2026-01-11 09:00:00', 'd8y'),
    ];
    expect((await c.post('/api/backup/import/begin', { mode: 'merge', format: 'ledgy-backup', version: 1 })).status).toBe(200);
    expect((await c.post('/api/backup/import/chunk', { mode: 'merge', table: 'transactions', rows, maps: {} })).status).toBe(200);
    for (const order of [ids, [...ids].reverse()]) {
      expect((await c.put('/api/settings', { income_plan: { pct: DEFAULT, accounts: Object.fromEntries(order.map((a) => [a, 'save'])) } })).status).toBe(200);
      const v = await same(c, '/stats/income?from=2026-01-01&to=2026-02-01&today=2026-12-09');
      expect(v.total.groups.find((g: any) => g.id === 'save').amount).toBe(34_000);
    }
  });
  it('D09 · l’elenco di una categoria messa via lascia fuori gli acquisti dentro i conti scelti (audit del 10 dic)', async () => {
    const { c, o, broker } = await fixture();
    await tx(c, { amount: 200, category_id: o.cat_invest, occurred_at: '2026-01-15 10:00:00', account_id: broker, merchant: 'ETF nel broker' });
    const v = await same(c, '/stats/income?from=2026-01-01&to=2026-02-01&today=2026-12-09');
    const cat = v.total.groups.find((g: any) => g.id === 'inv').cats.find((x: any) => x.category_id === o.cat_invest);
    const not = encodeURIComponent(Object.keys(v.plan.accounts).join(' '));
    const list = await same(c, `/transactions?category=${encodeURIComponent(o.cat_invest)}&exact=1&type=expense&from=2026-01-01&to=2026-02-01&sum=1&notacc=${not}`);
    expect([list.summary.count, list.summary.spent]).toEqual([cat.count, cat.amount]);
  });
  it.each(['replace', 'merge'])('D07 · il piano dell’ospite resta entrando in un account senza piano con «%s» (audit del 10 dic)', async (choice) => {
    const email = `d07-${choice}-${Date.now()}@example.com`;
    expect((await (await guest()).post('/api/register', { email, password: 'password-prova-1', choice: 'fresh' })).status).toBe(201);
    const g = await guest();
    const main = (await g.get('/api/bootstrap')).json.accounts[0].id as string;
    const spare = (await g.post('/api/accounts', { name: 'Conto riserva', currency: 'EUR' })).json.id as string;
    expect((await g.post('/api/backup/import/begin', { mode: 'merge', format: 'ledgy-backup', version: 1 })).status).toBe(200);
    const rows = [leg('d7a', main, -71, '2026-11-05 09:00:00', 'd7x'), leg('d7b', spare, 71, '2026-11-05 09:00:00', 'd7x')];
    expect((await g.post('/api/backup/import/chunk', { mode: 'merge', table: 'transactions', rows, maps: {} })).status).toBe(200);
    expect((await g.put('/api/settings', { income_plan: { pct: DEFAULT, accounts: { [spare]: 'save' } } })).status).toBe(200);
    const path = '/api/stats/income?from=2026-11-01&to=2026-12-01&today=2026-12-09';
    expect((await g.get(path)).json.total.saved).toBe(71_000);
    expect((await g.post('/api/login', { email, password: 'password-prova-1', choice })).status).toBe(200);
    const v = (await g.get(path)).json;
    expect([v.saved_plan, v.total.saved]).toEqual([true, 71_000]);
  });
  it('il piano si salva, torna dopo la rilettura e dal backup; Budget e Statistiche non cambiano', async () => {
    const { c, o, save } = await fixture();
    const path = '/stats/income?from=2026-01-01&to=2026-02-01&today=2026-12-09';
    const statsBefore = (await c.get('/api/stats?from=2026-01-01&to=2026-02-01')).json;
    const budgetsBefore = (await c.get('/api/budgets?month=2026-01&today=2026-12-09')).json;
    const before = (await c.get(`/api${path}`)).json;
    // Quote sbagliate: 400, niente salvato.
    expect((await c.put('/api/settings', { income_plan: { pct: { ...DEFAULT, home: 2250 } } })).json.error).toMatch(/97,5%/);
    expect((await c.put('/api/settings', { income_plan: { pct: { ...DEFAULT, home: 25.5 } } })).status).toBe(400);
    expect((await c.put('/api/settings', { income_plan: 'tutto' })).status).toBe(400);
    const plan = { ...before.plan, pct: { ...DEFAULT, home: 3000, fun: 2000 }, cats: { ...before.plan.cats, [o.cat_food_restaurant]: 'ess' }, accounts: { [save]: 'save' } };
    expect((await c.put('/api/settings', { income_plan: plan })).status).toBe(200);
    const boot = (await c.get('/api/bootstrap')).json.settings.income_plan;
    expect(boot).toMatchObject({ pct: plan.pct, accounts: { [save]: 'save' } });
    expect(typeof boot.updated_at).toBe('string');
    const sync = (await c.get('/api/sync?since=0')).json;
    expect(sync.extras?.settings?.income_plan ?? sync.settings?.income_plan).toMatchObject({ pct: plan.pct });
    const after = await same(c, path);
    expect(after.saved_plan).toBe(true);
    expect(after.plan_newer).toBe(true);
    const g = Object.fromEntries(after.total.groups.map((x: any) => [x.id, x]));
    expect(g.home.target).toBe(1_204_500); // 30% di 4.015 € (stipendio e interessi)
    expect(g.ess.amount).toBe(60_000); // la cena ora è negli essenziali
    expect(g.inv.amount).toBe(500_000); // il broker non è più scelto: il giroconto dal deposito è un prelievo
    expect(g.save.amount).toBe(75_000);
    // Le altre statistiche e il budget non dipendono dal piano.
    expect((await c.get('/api/stats?from=2026-01-01&to=2026-02-01')).json).toEqual(statsBefore);
    expect((await c.get('/api/budgets?month=2026-01&today=2026-12-09')).json).toEqual(budgetsBefore);
    // Nel backup; «Sostituisci» lo rimette, null torna al piano consigliato senza toccare i movimenti.
    const file = await exportFile(c);
    expect(JSON.stringify(file.tables)).toContain('income_plan');
    const count = (await c.get('/api/stats?from=2000-01-01&to=2100-01-01')).json;
    expect((await c.put('/api/settings', { income_plan: null })).status).toBe(200);
    expect((await c.get('/api/bootstrap')).json.settings.income_plan).toBeNull();
    expect((await c.get(`/api${path}`)).json).toMatchObject({ saved_plan: false });
    expect((await c.get('/api/stats?from=2000-01-01&to=2100-01-01')).json).toEqual(count);
  });
});
