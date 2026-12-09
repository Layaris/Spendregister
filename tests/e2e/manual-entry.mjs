import assert from 'node:assert/strict';

// Usa lo stesso account del percorso principale. Le richieste interrotte sono intenzionali
// e questo contesto non installa il service worker, così il test può osservarle.
export async function checkManualEntry(browser, base, storageState) {
  const context = await browser.newContext({
    baseURL: base, storageState, serviceWorkers: 'block', timezoneId: 'Europe/Rome',
    viewport: { width: 390, height: 844 },
  });
  try {
    const page = await context.newPage();
    const open = async () => {
      await page.goto(`${base}/#/aggiungi`);
      await page.getByLabel('Valuta', { exact: true }).selectOption('EUR');
    };
    const press = (name) => page.locator('.pad').getByRole('button', { name, exact: true }).click();
    const save = () => page.getByRole('button', { name: 'Salva spesa', exact: true }).click();
    const detail = async () => {
      // Prima la riga provvisoria (#/m/attesa-…), poi il movimento registrato.
      await page.waitForURL((u) => /^#\/m\/tx_/.test(u.hash));
      const id = new URL(page.url()).hash.split('/').at(-1);
      const response = await context.request.get(`/api/transactions/${id}`);
      assert.equal(response.status(), 200);
      return response.json();
    };
    const queue = () => page.evaluate(() => JSON.parse(localStorage.getItem('ledgy-outbox') ?? '[]'));
    const post = (route, handler) => route.request().method() === 'POST' ? handler(route) : route.continue();

    await open();
    for (const key of ['1', 'Virgola dei decimali', '2', '3', '4']) await press(key);
    assert.equal(await page.locator('.hero-amount').textContent(), '−1,23');
    await page.getByLabel('Data e ora', { exact: true }).fill('2025-07-12T09:47');
    await save();
    const oldExpense = await detail();
    assert.equal(oldExpense.amount, -1230);
    assert.equal(oldExpense.occurred_at, '2025-07-12T09:47:00+02:00');

    await open();
    for (const key of ['1', 'Virgola dei decimali', '9']) await press(key);
    const currency = page.getByLabel('Valuta', { exact: true });
    await currency.selectOption('IDR');
    assert.equal(await page.getByLabel('Virgola dei decimali').isDisabled(), true);
    assert.equal(await page.locator('.hero-amount').textContent(), '−2');
    await currency.selectOption('EUR');
    await page.getByRole('button', { name: 'Salva anche nei preferiti' }).click();
    const favoriteRoute = '**/api/favorites';
    await page.route(favoriteRoute, (route) => post(route, (r) => r.fulfill({
      status: 503, contentType: 'application/json', body: '{"error":"Preferito temporaneamente indisponibile"}',
    })));
    await save();
    assert.equal((await detail()).amount, -2000);
    await page.locator('.toast', { hasText: /[Vv]erifica il preferito/ }).waitFor();
    assert.deepEqual(await queue(), []);
    await page.unroute(favoriteRoute);

    // Il server registra la spesa, la risposta si perde e il telefono ha esaurito lo spazio.
    // Il tasto Riprova deve usare lo stesso identificatore e aprire la sola spesa registrata.
    await open();
    await press('7');
    await page.evaluate(() => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === 'ledgy-outbox') throw new DOMException('Spazio esaurito', 'QuotaExceededError');
        return original.call(this, key, value);
      };
    });
    let confirmed;
    const txRoute = '**/api/transactions';
    await page.route(txRoute, (route) => post(route, async (r) => {
      const response = await r.fetch();
      assert.equal(response.status(), 201);
      confirmed = await response.json();
      await r.abort();
    }));
    await save();
    await page.getByRole('alert').filter({ hasText: 'Lascia aperta questa schermata' }).waitFor();
    assert.equal(new URL(page.url()).hash, '#/aggiungi');
    assert.equal(await page.locator('.hero-amount').textContent(), '−7');
    assert.deepEqual(await queue(), []);
    await page.unroute(txRoute);
    await save();
    assert.equal((await detail()).id, confirmed.id);

    // Vecchie voci ancora presenti quando si aggiorna la PWA. Un 429 è temporaneo.
    await page.reload(); // Il nuovo documento riottiene lo spazio di archiviazione normale.
    const clientId = `e2e-legacy-${Date.now()}`;
    await page.evaluate((id) => {
      const item = { client_id: id, at: '2025-07-13T08:00:00Z',
        json: { type: 'expense', amount: 9, currency: 'EUR', occurred_at: '2025-07-13T10:00:00:42+02:00' } };
      localStorage.setItem('ledgy-outbox', JSON.stringify([item]));
    }, clientId);
    await page.route(txRoute, (route) => post(route, (r) => r.fulfill({ status: 429, body: '' })));
    const blocked = page.waitForResponse((r) => r.url().endsWith('/api/transactions') && r.status() === 429);
    await page.reload();
    await blocked;
    assert.deepEqual((await queue()).map((item) => item.client_id), [clientId]);
    await page.unroute(txRoute);
    const replay = page.waitForResponse((r) => r.url().endsWith('/api/transactions') && r.request().method() === 'POST' && r.ok());
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    const { id } = await (await replay).json();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('ledgy-outbox') ?? '[]').length === 0);
    const replayed = await (await context.request.get(`/api/transactions/${id}`)).json();
    assert.equal(replayed.occurred_at, '2025-07-13T10:00:00+02:00');
  } finally {
    await context.close();
  }
}
