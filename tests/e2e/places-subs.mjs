import assert from 'node:assert/strict';

// Paese di una spesa (dove eri quel giorno) e pagina Abbonamenti, nell'interfaccia vera (1 dic 2026).
export async function checkPlacesAndSubscriptions(browser, base, storageState) {
  const context = await browser.newContext({ baseURL: base, storageState, serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
  const day = (n) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
  const cleanup = [];
  try {
    const page = await context.newPage();
    const call = async (method, path, data) => {
      const r = await context.request.fetch(path, { method, data });
      assert.ok(r.ok(), `${method} ${path}: ${r.status()} ${await r.text()}`);
      return r.json();
    };

    // 1 · Una spesa in dollari di Singapore in un giorno senza altre spese: Singapore, dalle spese del giorno. Un tocco la
    // sposta in Malesia (vale per tutto il giorno), «Automatico» la riporta a Singapore.
    const sg = (await call('POST', '/api/transactions', { amount: 12.5, currency: 'SGD', merchant: 'Hawker E2E', occurred_at: '2025-03-10 12:00:00' })).id;
    cleanup.push(['DELETE', `/api/transactions/${sg}`]);
    await page.goto(`${base}/#/m/${sg}`);
    await page.reload(); // la copia sul telefono scarica la spesa appena creata
    const row = page.locator('label.lrow', { has: page.getByLabel('Paese', { exact: true }) });
    await row.getByText('Singapore', { exact: true }).waitFor();
    await row.getByText('Dalle spese di quel giorno').waitFor();
    await page.getByLabel('Paese', { exact: true }).selectOption('MY');
    await page.getByText('Malesia: vale per tutte le spese di quel giorno').waitFor();
    await row.getByText('Scelto da te: vale per tutto il giorno').waitFor();
    assert.equal((await call('GET', `/api/transactions/${sg}`)).country, 'MY');
    assert.equal((await call('GET', '/api/stats/place?day=2025-03-10')).country, 'MY');
    // La riga cambia subito (modifica mostrata prima della risposta): il server si rilegge solo dopo la risposta del PUT,
    // altrimenti su una macchina lenta rispondeva ancora «MY» (T1, 20 dic 2026).
    const saved = page.waitForResponse((r) => r.request().method() === 'PUT' && new URL(r.url()).pathname === `/api/transactions/${sg}`);
    await page.getByLabel('Paese', { exact: true }).selectOption('');
    await row.getByText('Singapore', { exact: true }).waitFor();
    assert.ok((await saved).ok(), 'il PUT del paese è riuscito');
    assert.equal((await call('GET', `/api/transactions/${sg}`)).country, null);

    // 2 · Viaggio: il paese si propone dal nome («Bangkok» → Thailandia) e si salva.
    await page.goto(`${base}/#/viaggi`);
    await page.getByRole('button', { name: 'Nuovo' }).click();
    await page.getByLabel('Nome').fill('Bangkok E2E');
    assert.equal(await page.getByLabel('Paese del viaggio').inputValue(), 'TH');
    await page.getByRole('button', { name: 'Salva' }).click();
    await page.waitForURL(/#\/viaggi\/trip/);
    const tripId = decodeURIComponent(page.url().split('#/viaggi/')[1]);
    cleanup.push(['DELETE', `/api/trips/${tripId}`]);
    await page.getByText('🇹🇭 Thailandia').waitFor();
    assert.equal((await call('GET', '/api/trips')).items.find((t) => t.id === tripId)?.country, 'TH');

    // 3 · Abbonamento pagato con un nome diverso: «È il rinnovo di…?», Sì unisce il pagamento e lo segna pagato.
    await call('POST', '/api/recurring', { new: true, merchant: 'Palestra E2E', period: 'month', every: 1, amount_eur: -30_000, amount: -30_000, currency: 'EUR',
      category_id: null, next_date: day(20), status: 'confirmed', auto_add: false, account_id: null });
    const rec = (await call('GET', `/api/recurring?today=${day(0)}`)).confirmed.find((r) => r.merchant === 'Palestra E2E');
    cleanup.push(['DELETE', `/api/recurring/${rec.id}`]);
    const pay = (await call('POST', '/api/transactions', { amount: 30, currency: 'EUR', merchant: 'PALESTRA E2E SRL', occurred_at: `${day(-3)} 12:00:00` })).id;
    cleanup.push(['DELETE', `/api/transactions/${pay}`]);
    await page.goto(`${base}/#/ricorrenti`);
    await page.reload();
    await page.getByRole('heading', { name: 'Abbonamenti' }).waitFor();
    await page.getByText('È il rinnovo di Palestra E2E?').waitFor();
    await page.getByText('All’anno').waitFor();
    await page.getByRole('button', { name: 'Sì, è il rinnovo' }).click();
    await page.getByText('Palestra E2E: pagato').waitFor();
    assert.equal(await page.getByText('È il rinnovo di Palestra E2E?').count(), 0, 'la domanda non resta dopo la risposta');
    const paid = page.locator(`a[href="#/m/${encodeURIComponent(pay)}"]`);
    await page.locator('.subscription-row').filter({ has: paid }).locator('summary').click();
    await paid.waitFor();
    assert.match(await paid.innerText(), /^Pagato (il |l’)/);
    assert.equal((await call('GET', `/api/transactions/${pay}`)).merchant, 'Palestra E2E');

    // Nell'elenco dei movimenti il pagamento ha l'icona degli abbonamenti, la spesa di Singapore no.
    await page.goto(`${base}/#/movimenti`);
    const payRow = page.locator(`a[href="#/m/${encodeURIComponent(pay)}"]`);
    await payRow.getByRole('img', { name: 'Abbonamento', exact: true }).waitFor();

    // 4 · Pannello «Ricorrente» aperto su un pagamento del 31: la data proposta è l'ultimo giorno del mese dopo, più corto, e
    // parte con il giorno del pagamento (prima si salvava 30 e l'abbonamento restava al 30 per sempre). Salvato di nuovo
    // senza toccare la data il giorno resta; una data scritta a mano decide lei (B1, PR 19 ripresa il 20 dic 2026).
    const rent = (await call('POST', '/api/transactions', { amount: 500, currency: 'EUR', merchant: 'Affitto E2E', occurred_at: '2025-10-31 09:00:00' })).id;
    cleanup.push(['DELETE', `/api/transactions/${rent}`]);
    const savedDay = async () => (await call('GET', '/api/backup/export?table=recurring&after=0&limit=100')).rows.find((r) => r.merchant === 'Affitto E2E')?.day;
    const sheet = page.locator('dialog[aria-label="Spesa ricorrente"]');
    const rowButton = page.locator('button.lrow[aria-label="Spesa ricorrente"]');
    const openSheet = async (label) => { await rowButton.getByText(label).waitFor(); await rowButton.click(); await sheet.waitFor(); };
    const saveSheet = async (button) => { await sheet.getByRole('button', { name: button, exact: true }).click(); await sheet.waitFor({ state: 'detached' }); };
    await page.goto(`${base}/#/m/${rent}`);
    await page.reload();
    await openSheet('No');
    assert.equal(await sheet.getByLabel('Prossimo addebito').inputValue(), '2025-11-30');
    await saveSheet('È ricorrente');
    cleanup.push(['DELETE', `/api/recurring/${(await call('GET', '/api/recurring/of/Affitto%20E2E')).item.id}`]);
    assert.equal(await savedDay(), 31, 'il 30 novembre proposto dopo il 31 ottobre resta «il 31»');
    await openSheet('Ogni mese');
    assert.equal(await sheet.getByLabel('Prossimo addebito').inputValue(), '2025-11-30');
    await saveSheet('Salva');
    assert.equal(await savedDay(), 31, 'salvare di nuovo senza toccare la data non cambia il giorno');
    await openSheet('Ogni mese');
    await sheet.getByLabel('Prossimo addebito').fill('2025-12-15');
    await saveSheet('Salva');
    assert.equal(await savedDay(), 15, 'una data scritta a mano decide il giorno');
  } finally {
    for (const [method, path] of cleanup.reverse()) await context.request.fetch(path, { method }).catch(() => {});
    await context.close();
  }
}
