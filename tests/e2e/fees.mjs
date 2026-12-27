// Costi bancari (27 dic 2026): si apre sui movimenti contati, tornando da uno si ritrova aperto, e l'icona cambia la categoria.
export async function checkFees(browser, base, storageState) {
  const context = await browser.newContext({ baseURL: base, storageState, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  let id;
  try {
    const cats = (await (await context.request.get('/api/bootstrap')).json()).categories;
    const fees = cats.find((c) => c.id.startsWith('cat_fin_fees~')).id;
    id = (await (await context.request.post('/api/transactions', { data: { amount: 9, currency: 'EUR', merchant: 'Canone di prova', category_id: fees } })).json()).id;
    await page.goto(`${base}/#/statistiche/spese`);
    await page.locator('.analyses .lrow', { hasText: 'Costi bancari' }).click();
    const line = page.locator('.fee-line', { hasText: 'commission' }).first();
    await line.waitFor();
    if (await line.getAttribute('aria-expanded') === 'false') await line.click();
    const row = page.locator('.fee-rows a.txrow', { hasText: 'Canone di prova' });
    await row.click();
    await page.waitForURL(`**/#/m/${encodeURIComponent(id)}`);
    await page.goBack();
    await row.waitFor();
    await row.locator('.category-icon').click();
    await page.getByRole('dialog').locator('.cat-tile').first().click();
    await row.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Annulla' }).click();
    await row.waitFor();
  } finally {
    if (id) await context.request.delete(`/api/transactions/${encodeURIComponent(id)}`).catch(() => {});
    await context.close();
  }
}
