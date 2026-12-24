import assert from 'node:assert/strict';

// Casi 222, 225 e 230 della terza verifica (1 dic 2026) nell'interfaccia vera.
export async function checkAudit196(browser, base, storageState) {
  const context = await browser.newContext({ baseURL: base, storageState, serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
  try {
    const page = await context.newPage();
    const post = async (path, data) => (await context.request.post(path, { data })).json();
    const get = async (path) => (await context.request.get(path)).json();
    const put = async (path, data) => (await context.request.put(path, { data })).json();

    // 225 · A scrive 90 nel campo in EUR, B passa il conto in IDR, A conferma: rifiutato, nessuna correzione.
    const acc = (await post('/api/accounts', { name: 'Conto 225', currency: 'EUR', initial_balance: 100 })).id;
    await page.goto(`${base}/#/altro/conti`);
    await page.getByRole('link', { name: /Conto 225/ }).click();
    await page.getByLabel(/Saldo vero oggi, in EUR/).fill('90');
    // La pagina non deve ancora sapere del cambio (su un computer lento la sincronizzazione arrivava prima del tocco):
    // si fermano le letture finché non si è premuto Correggi.
    const hold = (r) => r.abort();
    await page.route(/\/api\/(sync|bootstrap)/, hold);
    await put(`/api/accounts/${acc}`, { currency: 'IDR' }); // l'altro telefono
    await page.getByRole('button', { name: 'Correggi' }).click();
    await page.waitForTimeout(1500);
    await page.unroute(/\/api\/(sync|bootstrap)/, hold);
    const adj = (await get('/api/transactions?limit=200')).items.filter((t) => t.source === 'adjustment' && t.account_id === acc);
    assert.equal(adj.length, 0, '225: nessuna correzione nella valuta vecchia');
    assert.ok(await page.getByText(/Il conto ora è in IDR/).isVisible(), '225: messaggio con la valuta nuova');
    // R7 (20 dic 2026) · arrivato il cambio di valuta, il «90» scritto in euro è ancora nel campo: non parte come 90 Rp.
    await page.evaluate(() => window.dispatchEvent(new Event('online'))); // la copia chiede subito i cambi al server
    await page.getByLabel(/Saldo vero oggi, in IDR/).waitFor();
    await page.waitForTimeout(300);
    assert.equal(await page.getByLabel(/Saldo vero oggi, in IDR/).inputValue(), '', 'R7: il campo si svuota quando il conto cambia valuta');
    const adj2 = (await get('/api/transactions?limit=200')).items.filter((t) => t.source === 'adjustment' && t.account_id === acc);
    assert.equal(adj2.length, 0, 'R7: il saldo scritto in euro non diventa una correzione in rupie');

    // 222 · budget del mese: «1,234» e «-100» non si salvano.
    const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Makassar' }).format(new Date()).slice(0, 7);
    const before = (await get(`/api/budgets?month=${month}`)).total?.amount ?? null;
    await page.goto(`${base}/#/budget`);
    await page.getByRole('heading', { name: 'Budget', exact: true }).waitFor(); // anche la scheda del conto ha un «Modifica»
    const field = page.getByLabel('Budget totale del mese');
    await page.getByRole('heading', { name: 'Budget totale del mese' }).or(page.getByRole('button', { name: 'Modifica' }).first()).first().waitFor();
    if (!(await field.isVisible())) await page.getByRole('button', { name: 'Modifica' }).first().click();
    for (const text of ['1,234', '-100']) {
      await field.fill(text);
      await page.getByRole('button', { name: 'Salva', exact: true }).click();
      await page.waitForTimeout(800);
      const b = await get(`/api/budgets?month=${month}`);
      assert.equal(b.total?.amount ?? null, before, `222: «${text}» non cambia il budget`);
      assert.ok(await page.getByText(/non è un importo|importo positivo/).isVisible(), `222: «${text}» segnalato`);
    }

    // 230 · scelto un backup valido e poi un file illeggibile, «Sostituisci» non ripristina il primo.
    await page.goto(`${base}/#/altro/backup`);
    const input = page.locator('input[type=file][accept*="json"]');
    const valid = { format: 'ledgy-backup', version: 1, exported_at: new Date().toISOString(), tables: { accounts: [], categories: [], transactions: [] } };
    await input.setInputFiles({ name: 'A.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(valid)) });
    await page.getByText('Come vuoi importarlo?').waitFor();
    await input.setInputFiles({ name: 'B.json', mimeType: 'application/json', buffer: Buffer.from('{ non è json') });
    await page.getByText(/non è un JSON valido/).waitFor();
    assert.equal(await page.getByText('Come vuoi importarlo?').count(), 0, '230: il file di prima non resta pronto');
  } finally {
    await context.close();
  }
}
