import assert from 'node:assert/strict';

// Casi 02, 03, 10 e 11 dell'audit del 30 novembre 2026: spese in attesa nell'interfaccia vera.
// Stesso account del percorso principale; le risposte del server sono cambiate con page.route.
export async function checkAuditOffline(browser, base, storageState) {
  const context = await browser.newContext({
    baseURL: base, storageState, serviceWorkers: 'block', timezoneId: 'Asia/Makassar', viewport: { width: 390, height: 844 },
  });
  try {
    const page = await context.newPage();
    const txRoute = '**/api/transactions';
    const queue = () => page.evaluate(() => JSON.parse(localStorage.getItem('ledgy-outbox') ?? '[]'));
    const press = (name) => page.locator('.pad').getByRole('button', { name, exact: true }).click();
    const typeAmount = async (keys) => {
      await page.getByLabel('Valuta', { exact: true }).selectOption('EUR');
      for (const k of keys) await press(k);
    };
    const onPost = (fn) => page.route(txRoute, (route) => (route.request().method() === 'POST' ? fn(route) : route.continue()));
    const count = async (eur) => (await (await context.request.get('/api/transactions?limit=500')).json()).items.filter((t) => t.amount === -Math.round(eur * 1000)).length;
    const settle = async (eur) => { for (let i = 0; i < 60 && !(await count(eur)); i++) await page.waitForTimeout(250); };
    const flush = () => page.evaluate(() => window.dispatchEvent(new Event('online')));

    // 11 · sessione scaduta al primo «Salva»: la spesa resta sul telefono a nome dell'account e parte una volta sola.
    await page.goto(`${base}/#/aggiungi`);
    await typeAmount(['1', '8', 'Virgola dei decimali', '7', '1']);
    let first = true;
    await onPost((r) => {
      if (!first) return r.continue();
      first = false;
      return r.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"Sessione scaduta"}' });
    });
    await page.getByRole('button', { name: 'Salva spesa', exact: true }).click();
    await settle(18.71);
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('ledgy-outbox') ?? '[]').length === 0, null, { timeout: 15000 });
    await page.unroute(txRoute);
    await flush();
    await page.waitForTimeout(1000);
    assert.equal(await count(18.71), 1, '11: registrata una volta sola nel proprio account');

    // 03 e 10 · entrata in coda senza server: l'avviso dice «entrata», il dettaglio provvisorio si apre e passa al movimento vero.
    await page.goto(`${base}/#/aggiungi/entrata`);
    await typeAmount(['4', '2']);
    await onPost((r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Server non raggiungibile"}' }));
    await page.getByRole('button', { name: 'Salva entrata', exact: true }).click();
    await page.locator('.conn', { hasText: '1 entrata in attesa' }).waitFor();
    const [held] = await queue();
    await page.goto(`${base}/#/m/attesa-${held.client_id}`);
    await page.locator('text=Non trovato').waitFor({ state: 'detached', timeout: 2000 }).catch(() => {});
    assert.equal(await page.isVisible('text=Non trovato'), false, '03: il dettaglio della spesa in attesa si apre');
    await page.unroute(txRoute);
    await flush();
    await page.waitForURL((u) => /#\/m\/tx_/.test(u.hash), { timeout: 15000 });

    // 02 · rifiutata dal server: resta, si corregge con lo stesso codice, non si duplica.
    await page.goto(`${base}/#/aggiungi`);
    await typeAmount(['9', '3']);
    await onPost((r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Server non raggiungibile"}' }));
    await page.getByRole('button', { name: 'Salva spesa', exact: true }).click();
    // Prima la risposta 503 (la spesa è in attesa), poi il rifiuto. Un «online» arrivato mentre un altro invio è ancora in
    // corso non manda niente fino al giro dei 30 secondi: si ripete finché la spesa non parte.
    await page.locator('.conn', { hasText: 'in attesa' }).waitFor();
    await page.unroute(txRoute);
    await onPost((r) => r.fulfill({ status: 400, contentType: 'application/json', body: '{"error":"Categoria non valida"}' }));
    const refusedShown = page.locator('.conn', { hasText: 'Non accettata' });
    for (let i = 0; i < 20 && !(await refusedShown.isVisible()); i++) { await flush(); await page.waitForTimeout(500); }
    await refusedShown.waitFor();
    assert.equal((await queue()).length, 1, '02: la spesa rifiutata resta sul telefono');
    await page.unroute(txRoute);
    const [rejected] = await queue();
    await page.locator('.conn').getByRole('button', { name: 'Correggi' }).click();
    await page.waitForURL(`**/#/aggiungi/attesa-${rejected.client_id}`);
    await page.getByRole('button', { name: 'Salva spesa', exact: true }).click();
    await settle(93);
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('ledgy-outbox') ?? '[]').length === 0, null, { timeout: 15000 });
    assert.equal(await count(93), 1, '02: corretta e registrata una volta sola');

    // Caso 350 e audit del 10 dic (D11) · senza rete, carta e nota cambiate e rimesse come prima: alla riconnessione
    // non parte il valore temporaneo (la carta seguiva un altro percorso e tornava «Carta B»).
    const made = await (await context.request.post('/api/transactions', { data: { amount: 17, currency: 'EUR', merchant: 'Officina', note: 'Nota A' } })).json();
    await context.request.put(`/api/transactions/${made.id}`, { data: { card: 'Carta A' } });
    await page.goto(`${base}/#/m/${made.id}`);
    const cardField = page.getByLabel('Carta o banca', { exact: true });
    for (let i = 0; i < 40 && (await cardField.inputValue().catch(() => '')) !== 'Carta A'; i++) await page.waitForTimeout(250);
    await page.route('**/api/**', (r) => r.abort('internetdisconnected'));
    for (const [label, temp, orig] of [['Carta o banca', 'Carta B', 'Carta A'], ['Descrizione', 'Nota B', 'Nota A']]) {
      const field = page.getByLabel(label, { exact: true });
      assert.equal(await field.inputValue(), orig);
      await field.fill(temp);
      await field.press('Tab');
      await page.waitForFunction((x) => (localStorage.getItem('ledgy-edits') ?? '').includes(x), temp);
      await field.fill(orig);
      await field.press('Tab');
    }
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('ledgy-edits') ?? '[]').length === 0, null, { timeout: 5000 });
    await page.unroute('**/api/**');
    await flush();
    await page.waitForTimeout(500);
    const back = await (await context.request.get(`/api/transactions/${made.id}`)).json();
    assert.deepEqual([back.card, back.note], ['Carta A', 'Nota A'], 'D11: carta e nota rimesse senza rete restano quelle di prima');
  } finally {
    await context.close();
  }
}
