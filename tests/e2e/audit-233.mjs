import assert from 'node:assert/strict';

// Casi 250, 260, 261, 263 e 271 della quarta verifica (1 dic 2026) nell'interfaccia vera.
export async function checkAudit233(browser, base, storageState) {
  // Il telefono ora è a Londra: la spesa in attesa era stata scritta a Guangzhou (+08:00).
  const context = await browser.newContext({ baseURL: base, storageState, serviceWorkers: 'block', viewport: { width: 390, height: 844 }, timezoneId: 'Europe/London' });
  try {
    const page = await context.newPage();
    const post = async (path, data) => (await context.request.post(path, { data })).json();
    const get = async (path) => (await context.request.get(path)).json();

    // 250 · «Correggi» cambiando solo il negozio: l'istante resta le 00:30 di Guangzhou (16:30 UTC del giorno prima).
    const me = await get('/api/me');
    await page.goto(`${base}/#/movimenti`);
    const cid = `c250-${Date.now()}`;
    await page.evaluate(([cid, owner]) => localStorage.setItem('ledgy-outbox', JSON.stringify([{
      client_id: cid, owner, at: '2026-11-19T16:31:00Z', rejected: 'Categoria non valida',
      json: { type: 'expense', amount: 30, currency: 'EUR', merchant: 'Dim sum', occurred_at: '2026-11-20T00:30:00+08:00', client_id: cid },
    }])), [cid, me.id ?? me.user?.id]);
    await page.goto(`${base}/#/aggiungi/attesa-${cid}`);
    await page.getByPlaceholder('Negozio o persona').fill('Dim sum Canton');
    await page.getByRole('button', { name: 'Salva spesa', exact: true }).click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('ledgy-outbox') ?? '[]').length === 0, null, { timeout: 15000 });
    const saved = (await get('/api/transactions?limit=200&q=Dim%20sum%20Canton')).items[0];
    assert.equal(saved?.occurred_utc?.slice(0, 16), '2026-11-19T16:30', `250: istante originale (era ${saved?.occurred_utc})`);

    // 263 · spesa in due viaggi sovrapposti: scegliere il primo dal menu lo tiene solo lì.
    const a = (await post('/api/trips', { name: 'Primo 263', start_date: '2026-05-01', end_date: '2026-05-10' })).id;
    const b = (await post('/api/trips', { name: 'Secondo 263', start_date: '2026-05-05', end_date: '2026-05-15' })).id;
    const tx = (await post('/api/transactions', { amount: 90, currency: 'EUR', merchant: 'Hotel 263', occurred_at: '2026-05-06 10:00:00' })).id;
    await page.goto(`${base}/#/m/${tx}`);
    await page.reload(); // la copia sul telefono scarica i viaggi appena creati
    const select = page.getByLabel('Viaggio');
    await select.waitFor();
    // Nessuno dei due è già «scelto»: anche il primo si conferma con lo stesso gesto (prima il menu mostrava il primo).
    assert.equal(await select.inputValue(), '__more', '263: il menu non parte dal primo viaggio');
    await select.selectOption(a);
    await page.waitForTimeout(1500);
    assert.deepEqual([(await get(`/api/trips/${a}`)).spent, (await get(`/api/trips/${b}`)).spent], [90_000, 0], '263: solo nel primo viaggio');

    // 261 · tolto il budget totale, il budget di una categoria si vede ancora (e si può togliere).
    const put = async (path, data) => (await context.request.put(path, { data })).json();
    const boot = await get('/api/bootstrap');
    const cat = boot.categories.find((c) => c.kind === 'expense' && c.parent_id && !c.archived);
    await put('/api/budgets', { category_id: '*', amount: 500_000 });
    await put('/api/budgets', { category_id: cat.id, amount: 100_000 });
    await put('/api/budgets', { category_id: '*', amount: null });
    await page.goto(`${base}/#/budget`);
    await page.reload();
    // Ripartizione a schede dall'11 dic 2026 (tavola 04): senza totale le categorie con budget restano visibili.
    await page.getByText('Ripartizione del budget', { exact: true }).waitFor({ timeout: 10000 });
    assert.ok(await page.locator('.sheet', { hasText: cat.name }).first().isVisible(), '261: categoria con budget visibile senza totale');
    await put('/api/budgets', { category_id: cat.id, amount: null });

    // 260 · una categoria senza movimenti ma con un budget: il dialogo chiede dove spostarlo.
    const g260 = (await post('/api/categories', { name: 'Club 260', kind: 'expense' })).id;
    await put('/api/budgets', { category_id: g260, amount: 50_000 });
    await page.goto(`${base}/#/categorie`);
    await page.reload();
    await page.getByRole('button', { name: /Club 260/ }).first().click();
    await page.getByLabel('Nome di Club 260').locator('xpath=../..').getByRole('button', { name: 'Elimina', exact: true }).click();
    const dialog = page.getByRole('alertdialog');
    await dialog.waitFor();
    assert.ok(await dialog.getByText('Non ha movimenti.').isVisible(), '260: senza movimenti');
    assert.ok(await dialog.getByRole('button', { name: 'Elimina senza spostare' }).isVisible(), '260: si dice che non sposta');
    assert.ok(await dialog.getByText(/i budget si sommano/).isVisible(), '260: spiega cosa succede ai budget');
    await dialog.getByRole('button', { name: 'Annulla' }).click();

    // 271 · «2,5» come limite di una fascia vale €2,50, non 25.
    await page.goto(`${base}/#/regole/nuova`);
    await page.getByPlaceholder('Es. Grab').first().fill('Parcheggio 271');
    await page.getByLabel('Valore').first().fill('parcheggio 271');
    await page.getByRole('switch', { name: 'Usa fasce di importo' }).click();
    const top = page.getByLabel('A euro', { exact: true }).first();
    await top.fill('');
    await top.pressSequentially('2,5');
    await page.getByRole('button', { name: 'Salva regola' }).click();
    await page.waitForTimeout(1500);
    const r271 = (await get('/api/rules')).items.find((r) => r.name === 'Parcheggio 271');
    assert.equal(r271?.definition?.bands?.[0]?.max, 2.5, `271: fascia fino a 2,5 € (salvato ${JSON.stringify(r271?.definition?.bands)})`);
  } finally {
    await context.close();
  }
}
