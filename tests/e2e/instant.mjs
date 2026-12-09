import assert from 'node:assert/strict';

// Modifiche mostrate subito (8 dic 2026): con il server lento il tocco si vede prima della risposta; se il server
// rifiuta, la schermata torna com'era e lo dice. La logica è provata in tests/web/optimistic.test.ts: qui i gesti veri.
export async function checkInstant(browser, base, storageState) {
  const context = await browser.newContext({ baseURL: base, storageState, serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
  try {
    const page = await context.newPage();
    const post = async (path, data) => (await context.request.post(path, { data })).json();
    const get = async (path) => (await context.request.get(path)).json();
    const id = (await post('/api/transactions', { amount: 31, currency: 'EUR', merchant: 'Subito 31', occurred_at: '2026-11-21 12:00:00' })).id;
    await page.goto(`${base}/#/movimenti`); // la copia sul telefono scarica il movimento appena creato
    await page.getByText('Subito 31').first().click();
    const want = page.getByRole('group', { name: 'Natura della spesa' }).getByRole('button', { name: 'Voglio' });
    await want.waitFor();
    await page.waitForLoadState('networkidle');

    // Ogni scrittura su questo movimento resta ferma 2,5 secondi: la schermata non la aspetta.
    const slow = async (route) => { if (route.request().method() === 'GET') return route.continue(); await new Promise((r) => setTimeout(r, 2500)); await route.continue(); };
    await page.route(`**/api/transactions/${id}`, slow);
    let t0 = Date.now();
    await want.click();
    await page.waitForFunction(() => [...document.querySelectorAll('[aria-label="Natura della spesa"] button')].some((b) => b.textContent === 'Voglio' && b.getAttribute('aria-pressed') === 'true'), null, { polling: 'raf', timeout: 1500 });
    assert.ok(Date.now() - t0 < 1500, 'la natura scelta si vede prima della risposta del server');
    await page.getByText('Salvato').waitFor(); // il server ha risposto: nessun passo indietro
    assert.equal(await want.getAttribute('aria-pressed'), 'true');
    assert.equal((await get(`/api/transactions/${id}`)).nature, 'want');

    // Il server rifiuta: la scelta torna quella di prima e l'errore si legge.
    await page.unroute(`**/api/transactions/${id}`, slow);
    await page.waitForLoadState('networkidle');
    const refuse = async (route) => { if (route.request().method() !== 'PUT') return route.continue(); await new Promise((r) => setTimeout(r, 600)); await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'Il movimento è cambiato nel frattempo: riaprilo e riprova' }) }); };
    await page.route(`**/api/transactions/${id}`, refuse);
    await page.getByRole('group', { name: 'Natura della spesa' }).getByRole('button', { name: 'Devo' }).click();
    await page.getByRole('alert').filter({ hasText: 'cambiato nel frattempo' }).waitFor();
    assert.equal(await want.getAttribute('aria-pressed'), 'true', 'dopo il rifiuto resta la natura salvata');
    await page.unroute(`**/api/transactions/${id}`, refuse);

    // Eliminare: si torna subito all'elenco, senza il movimento, mentre il server deve ancora rispondere.
    await page.route(`**/api/transactions/${id}`, slow);
    await page.getByRole('button', { name: 'Elimina movimento' }).click();
    t0 = Date.now();
    await page.getByRole('button', { name: 'Elimina davvero' }).click();
    await page.waitForURL('**/#/movimenti', { timeout: 1500 });
    await page.locator('.tx-description').first().waitFor({ timeout: 1500 }).catch(() => {});
    assert.equal(await page.getByText('Subito 31').count(), 0, 'il movimento eliminato non è più in elenco');
    assert.ok(Date.now() - t0 < 2000, 'elenco aggiornato prima della risposta del server');
    await page.getByText('Movimento eliminato').waitFor();
    assert.equal((await context.request.get(`/api/transactions/${id}`)).status(), 404);
    assert.equal(await page.getByText('Subito 31').count(), 0);
    await page.unroute(`**/api/transactions/${id}`, slow);

    // Spesa nuova da Aggiungi col server fermo 2,5 secondi: il dettaglio compare prima della risposta (riga provvisoria),
    // poi passa al movimento vero, che in elenco c'è una volta sola.
    const pad = (k) => page.locator('.pad').getByRole('button', { name: k, exact: true }).click();
    const fill = async (merchant, keys) => {
      await page.goto(`${base}/#/aggiungi`);
      await page.getByLabel('Valuta', { exact: true }).selectOption('EUR');
      for (const k of keys) await pad(k);
      await page.getByPlaceholder('Negozio o persona').fill(merchant);
      await page.locator('.pad').waitFor({ state: 'detached' }).catch(() => {});
    };
    const saveBtn = () => page.locator('.padsheet').getByRole('button', { name: 'Salva spesa', exact: true });
    const slowPost = async (route) => { if (route.request().method() !== 'POST') return route.continue(); await new Promise((r) => setTimeout(r, 2500)); await route.continue(); };
    await fill('Subito nuova 42', ['4', '2']);
    await page.route('**/api/transactions', slowPost);
    t0 = Date.now();
    await saveBtn().click();
    await page.waitForFunction(() => location.hash.startsWith('#/m/attesa-') && document.body.textContent.includes('Subito nuova 42'), null, { polling: 'raf', timeout: 1500 });
    assert.ok(Date.now() - t0 < 1500, 'il dettaglio della spesa nuova compare prima della risposta del server');
    await page.waitForFunction(() => /^#\/m\/tx_/.test(location.hash), null, { timeout: 15000 });
    const realId = decodeURIComponent(new URL(page.url()).hash.split('/').pop());
    assert.equal((await get(`/api/transactions/${realId}`)).amount, -42_000);
    await page.unroute('**/api/transactions', slowPost);
    await page.goto(`${base}/#/movimenti`);
    await page.getByText('Subito nuova 42').first().waitFor();
    await page.waitForTimeout(500);
    assert.equal(await page.getByText('Subito nuova 42').count(), 1, 'la riga vera sostituisce quella provvisoria, senza doppioni');

    // Rifiutata dal server mentre il dettaglio provvisorio è aperto: si torna ad Aggiungi con l'errore, si corregge e
    // si salva una volta sola con lo stesso codice.
    await fill('Rifiutata 43', ['4', '3']);
    const refusePost = async (route) => { if (route.request().method() !== 'POST') return route.continue(); await new Promise((r) => setTimeout(r, 600)); await route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'Categoria non valida' }) }); };
    await page.route('**/api/transactions', refusePost);
    await saveBtn().click();
    await page.waitForFunction(() => location.hash.startsWith('#/m/attesa-'), null, { timeout: 1500 });
    await page.waitForFunction(() => location.hash.startsWith('#/aggiungi/attesa-'), null, { timeout: 10000 });
    await page.getByRole('alert').filter({ hasText: 'Categoria non valida' }).waitFor();
    await page.unroute('**/api/transactions', refusePost);
    await page.getByRole('button', { name: 'Salva spesa', exact: true }).click();
    await page.waitForFunction(() => /^#\/m\/tx_/.test(location.hash), null, { timeout: 15000 });
    assert.equal((await get('/api/transactions?limit=200&q=Rifiutata%2043')).items.length, 1, 'corretta e registrata una volta sola');
  } finally {
    await context.close();
  }
}
