import assert from 'node:assert/strict';

// Casi 12, 14, 21, 151 e 152 dell'audit del 30 novembre 2026 nell'interfaccia vera.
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

    // 152 · la tastiera fisica scrive l'importo; 151 · Preferiti si chiude con Escape e con Indietro senza perdere la bozza.
    await page.goto(`${base}/#/aggiungi`);
    await page.getByLabel('Valuta', { exact: true }).selectOption('EUR');
    await page.getByRole('button', { name: "Scrivi l'importo" }).focus();
    await page.keyboard.type('25,50');
    assert.equal(await page.locator('.hero-amount').textContent(), '−25,50', '152: importo dalla tastiera');
    await page.getByRole('button', { name: 'Preferiti', exact: true }).click();
    await page.getByRole('heading', { name: 'Preferiti' }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('heading', { name: 'Preferiti' }).waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Preferiti', exact: true }).click();
    await page.getByRole('heading', { name: 'Preferiti' }).waitFor();
    await page.goBack();
    await page.getByRole('heading', { name: 'Preferiti' }).waitFor({ state: 'hidden' });
    assert.equal(new URL(page.url()).hash, '#/aggiungi', '151: Indietro chiude i preferiti e resta in Aggiungi');
    assert.equal(await page.locator('.hero-amount').textContent(), '−25,50', '151: la bozza resta');

    // Audit del 10 dic 2026 · D17: il riepilogo delle ultime 24 ore di Cattura si ricalcola a ogni lettura dell'elenco
    // (la pagina lasciata aperta contava ancora le notifiche più vecchie); P04: all'apertura si chiede una volta sola.
    const device = await (await context.request.post('/api/capture/devices', { data: { name: 'Telefono D17', platform: 'ios', method: 'shortcut' } })).json();
    await context.request.post(new URL(device.url).pathname, { data: { title: 'Banca D17', text: 'Paid 27.90 EUR at Officina D17' } });
    const hour = 3_600_000;
    const start = Date.now();
    const summaryCalls = [];
    const capture = await context.newPage();
    capture.on('request', (r) => { if (new URL(r.url()).pathname === '/api/capture/summary') summaryCalls.push(r.url()); });
    await capture.clock.setFixedTime(new Date(start + 23 * hour));
    await capture.goto(`${base}/#/altro`);
    await capture.getByText('Cattura automatica', { exact: true }).first().waitFor();
    await capture.waitForTimeout(500);
    summaryCalls.length = 0;
    await capture.goto(`${base}/#/cattura`);
    const notice = capture.locator('details.capture-notification').filter({ hasText: 'Officina D17' }).first();
    await notice.locator('summary').click();
    await capture.waitForFunction(() => Number(document.querySelector('.capture-totals b')?.textContent) >= 1);
    await capture.waitForTimeout(650);
    assert.equal(summaryCalls.length, 1, 'P04: una sola richiesta del riepilogo');
    // Secondo giro dell'audit del 10 dic: l'indirizzo del riepilogo cambia a ogni lettura, la risposta non si copia.
    const kept = () => capture.evaluate(() => Object.keys(localStorage).filter((k) => k.includes('/capture/summary')));
    assert.deepEqual(await kept(), [], 'il riepilogo di Cattura non lascia chiavi in localStorage');
    await capture.clock.setFixedTime(new Date(start + 25 * hour));
    await notice.getByRole('button', { name: /^Carta della notifica/ }).click();
    await capture.getByPlaceholder('Nuova carta, es. Xplace').fill('Carta D17');
    await capture.locator('[aria-label="Carta o banca"] button:has-text("Usa")').click();
    await capture.waitForFunction(() => document.querySelector('.capture-totals b')?.textContent === '0', null, { timeout: 5000 })
      .catch(() => assert.fail('D17: dopo 25 ore il riepilogo conta ancora le notifiche di ieri'));
    assert.deepEqual(await kept(), [], 'il riepilogo di Cattura non lascia chiavi in localStorage nemmeno alla seconda lettura');
    await capture.close();
  } finally {
    await context.close();
  }
}
