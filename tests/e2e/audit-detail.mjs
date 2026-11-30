import assert from 'node:assert/strict';

// Casi 12, 14 e 21 dell'audit del 30 novembre 2026 nell'interfaccia vera.
export async function checkAuditDetail(browser, base, storageState) {
  const context = await browser.newContext({ baseURL: base, storageState, serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
  try {
    const page = await context.newPage();
    const create = async (json) => (await (await context.request.post('/api/transactions', { data: json })).json()).id;
    const get = async (id) => (await context.request.get(`/api/transactions/${id}`)).json();

    // 12 · entrare e uscire dal campo Importo non cambia 12.345 KWD.
    const kwd = await create({ type: 'expense', amount: 12345, currency: 'KWD', merchant: 'Souq', occurred_at: '2026-11-20 10:00:00' });
    await page.goto(`${base}/#/m/${kwd}`);
    const amount = page.getByLabel('Importo in KWD');
    await amount.waitFor();
    await amount.focus();
    await page.getByLabel('Descrizione').focus();
    await page.waitForTimeout(800);
    assert.equal((await get(kwd)).amount, -12_345_000, '12: importo invariato');

    // 14 · il primo salvataggio (negozio) torna mentre si scrive la nota: la nota resta e si salva.
    const tx = await create({ type: 'expense', amount: 5, currency: 'EUR', merchant: 'Prima', occurred_at: '2026-11-21 10:00:00' });
    await page.goto(`${base}/#/m/${tx}`);
    let release;
    const gate = new Promise((ok) => { release = ok; });
    await page.route(`**/api/transactions/${tx}`, async (r) => { if (r.request().method() === 'PUT' && r.request().postData()?.includes('merchant')) await gate; await r.continue(); });
    const merchant = page.getByPlaceholder('Negozio o persona');
    await merchant.fill('Dopo');
    const note = page.getByLabel('Descrizione');
    await note.click();
    await note.pressSequentially('nota in scrittura');
    release();
    await page.waitForTimeout(1200);
    assert.equal(await note.inputValue(), 'nota in scrittura', '14: la nota in scrittura resta');
    await merchant.click();
    await page.waitForTimeout(1200);
    const saved = await get(tx);
    assert.equal(saved.merchant, 'Dopo');
    assert.equal(saved.note, 'nota in scrittura');
    await page.unroute(`**/api/transactions/${tx}`);

    // 21 · il filtro «Entrate» della scheda Movimenti resta dopo aver visitato una categoria.
    await page.goto(`${base}/#/movimenti`);
    await page.getByRole('button', { name: 'Filtri', exact: true }).click();
    await page.getByRole('group', { name: 'Tipo' }).getByRole('button', { name: 'Entrate' }).click();
    await page.getByRole('button', { name: 'Mostra' }).click();
    await page.getByRole('button', { name: 'Togli filtro Entrate' }).waitFor();
    const cats = (await (await context.request.get('/api/bootstrap')).json()).categories;
    await page.goto(`${base}/#/movimenti/${encodeURIComponent(cats[0].id)}`);
    await page.waitForTimeout(500);
    await page.goto(`${base}/#/movimenti`);
    await page.getByRole('button', { name: 'Togli filtro Entrate' }).waitFor({ timeout: 5000 });
  } finally {
    await context.close();
  }
}
