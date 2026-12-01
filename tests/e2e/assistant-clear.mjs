import assert from 'node:assert/strict';

// «Svuota la chat» dell'Assistente: chiede conferma, avvisa delle bozze non salvate e cancella la conversazione
// (che vive solo in sessionStorage, mai sul server).
export async function checkAssistantClear(browser, base, storageState) {
  const context = await browser.newContext({ baseURL: base, storageState, serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
  try {
    const page = await context.newPage();
    await page.goto(`${base}/#/altro`);
    await page.evaluate(() => sessionStorage.setItem('ledgy-chat', JSON.stringify([
      { role: 'user', text: 'ojek 25k stamattina' },
      { role: 'assistant', drafts: [{ type: 'expense', amount: 50000, currency: 'IDR', merchant: 'Taxi', date: '2026-11-30', time: null, note: null, category_id: null }] },
    ])));
    await page.goto(`${base}/#/assistente`);
    await page.getByText('ojek 25k stamattina').waitFor();
    await page.getByRole('button', { name: 'Svuota la chat' }).click();
    await page.getByText('Un movimento trovato non è ancora salvato').waitFor();
    await page.getByRole('button', { name: 'Annulla', exact: true }).click();
    assert.equal(await page.getByText('ojek 25k stamattina').count(), 1, 'Annulla lascia la conversazione');
    await page.getByRole('button', { name: 'Svuota la chat' }).click();
    await page.getByRole('button', { name: 'Svuota', exact: true }).click();
    await page.getByText('Chiedimi delle tue spese').waitFor();
    assert.equal(await page.getByText('ojek 25k stamattina').count(), 0);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('ledgy-chat')), '[]');
    assert.equal(await page.getByRole('button', { name: 'Svuota la chat' }).count(), 0, 'senza messaggi il tasto non c’è');
  } finally {
    await context.close();
  }
}
