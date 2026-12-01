import assert from 'node:assert/strict';

// Caso 307 della quinta verifica (1 dic 2026) nell'interfaccia vera.
export async function checkAudit287(browser, base, storageState) {
  const context = await browser.newContext({ baseURL: base, storageState, serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
  try {
    const page = await context.newPage();
    const post = async (path, data) => (await context.request.post(path, { data })).json();
    const get = async (path) => (await context.request.get(path)).json();

    // 307 · dalla prima quota si apre la seconda su rete lenta e si scrive subito 35: la prima resta 60 €.
    const id = (await post('/api/transactions', { amount: 100, currency: 'EUR', merchant: 'Cena 307', occurred_at: '2026-11-20 20:00:00' })).id;
    const [, second] = (await post(`/api/transactions/${id}/split`, { parts: [{ amount: 60 }, { amount: 40 }] })).ids;
    await page.goto(`${base}/#/m/${id}`);
    await page.reload(); // la copia sul telefono scarica la divisione appena fatta
    const amount = page.getByLabel('Importo in EUR');
    await amount.waitFor();
    const puts = []; page.on('request', (r) => { if (r.method() === 'PUT') puts.push(r.url().split('/api/')[1] + ' ' + r.postData()); });
    const slow = async (route) => { await new Promise((r) => setTimeout(r, 2500)); await route.continue(); };
    await page.route(`**/api/transactions/${second}`, slow);
    await page.locator(`a[href="#/m/${second}"]`).first().click();
    // Indirizzo già della seconda quota, come nel caso segnalato; poi si scrive subito.
    await page.waitForURL(`**/#/m/${second}`);
    // La pagina ha disegnato il cambio d'indirizzo (due fotogrammi): il campo che si vede ora è quello che l'app mostra per la seconda quota.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.waitForTimeout(100);
    await amount.fill('35');
    await page.getByLabel('Descrizione').focus();
    await page.waitForTimeout(3500);
    await page.unroute(`**/api/transactions/${second}`, slow);
    const [a, b] = [(await get(`/api/transactions/${id}`)).amount, (await get(`/api/transactions/${second}`)).amount];
    assert.deepEqual([a, b], [-60_000, -35_000], `307: prima quota intatta, seconda 35 € (erano ${a} e ${b}; PUT ${JSON.stringify(puts)}; campo ${await amount.inputValue().catch(() => '?')})`);
  } finally {
    await context.close();
  }
}
