import assert from 'node:assert/strict';

// Casi 173, 180 e 181 della seconda verifica del 30 novembre 2026 nell'interfaccia vera.
export async function checkAudit161(browser, base, storageState) {
  const context = await browser.newContext({ baseURL: base, storageState, serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
  try {
    const page = await context.newPage();
    const post = async (path, data) => (await context.request.post(path, { data })).json();
    const get = async (path) => (await context.request.get(path)).json();

    // 173 · saldo vero 70 € con una spesa di 30 € domani: la correzione si fa (−30 €), non si svuota il campo in silenzio.
    const acc = (await post('/api/accounts', { name: 'Conto 173', currency: 'EUR', initial_balance: 100 })).id;
    const tomorrow = new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10);
    await post('/api/transactions', { amount: 30, currency: 'EUR', merchant: 'Domani 173', account_id: acc, occurred_at: `${tomorrow} 10:00:00` });
    await page.goto(`${base}/#/altro/conti`);
    await page.getByRole('button', { name: /Conto 173/ }).click();
    const field = page.getByLabel(/Saldo vero oggi, in EUR/);
    await field.fill('70');
    await page.getByRole('button', { name: 'Correggi' }).click();
    await page.waitForTimeout(1500);
    const adj = (await get('/api/transactions?limit=200')).items.filter((t) => t.source === 'adjustment' && t.account_id === acc);
    assert.deepEqual(adj.map((t) => t.amount), [-30_000], '173: rettifica di −30 €');

    // 180 · «1,234» nel campo Importo in EUR non diventa 1.234 €.
    const tx = (await post('/api/transactions', { amount: 12, currency: 'EUR', merchant: 'Cartoleria 180', occurred_at: '2026-11-20 10:00:00' })).id;
    await page.goto(`${base}/#/m/${tx}`);
    const amount = page.getByLabel('Importo in EUR');
    await amount.fill('1,234');
    await page.getByLabel('Descrizione').focus();
    await page.waitForTimeout(1200);
    assert.equal((await get(`/api/transactions/${tx}`)).amount, -12_000, '180: importo invariato');
    await amount.fill('1,23');
    await page.getByLabel('Descrizione').focus();
    await page.waitForTimeout(1200);
    assert.equal((await get(`/api/transactions/${tx}`)).amount, -1_230, '180: 1,23 € salvato');

    // 181 · dividere 24.000 KWD scrivendo 12000 nella seconda parte: la prima proposta «12.000» vale dodicimila.
    const kwd = (await post('/api/transactions', { amount: 24000, currency: 'KWD', merchant: 'Souq 181', occurred_at: '2026-11-20 10:00:00' })).id;
    await page.goto(`${base}/#/m/${kwd}`);
    await page.getByRole('button', { name: /Dividi in più categorie/ }).click();
    await page.getByLabel('Importo della parte 2').fill('12000');
    assert.equal(await page.getByLabel('Importo della parte 1').inputValue(), '12.000');
    await page.getByRole('status').filter({ hasText: 'Somma corretta' }).waitFor();
    await page.getByRole('button', { name: 'Dividi in 2 parti', exact: true }).click();
    await page.waitForTimeout(1500);
    const parts = (await get(`/api/transactions/${kwd}`)).split ?? [];
    assert.deepEqual(parts.map((p) => p.amount).sort(), [-12_000_000, -12_000_000], '181: due quote da 12.000 KWD');
  } finally {
    await context.close();
  }
}
