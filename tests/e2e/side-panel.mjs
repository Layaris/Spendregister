import assert from 'node:assert/strict';

// Movimenti sul computer: il dettaglio si apre accanto all'elenco (22 dic 2026). Qui la cronologia e i gesti veri.
export async function checkSidePanel(browser, base, storageState) {
  const context = await browser.newContext({ baseURL: base, storageState, serviceWorkers: 'block', viewport: { width: 1360, height: 860 } });
  const made = [];
  try {
    const page = await context.newPage();
    for (const n of [1, 2]) made.push((await (await context.request.post('/api/transactions', { data: { amount: 60 + n, currency: 'EUR', merchant: `Accanto ${n}`, occurred_at: `${new Date().toISOString().slice(0, 10)} 00:00:00` } })).json()).id);
    await page.goto(`${base}/#/statistiche`);
    await page.goto(`${base}/#/movimenti`);
    const panel = page.getByRole('complementary', { name: 'Dettaglio del movimento' });
    const row = (n) => page.locator('.movement-list .txrow').filter({ hasText: `Accanto ${n}` });
    await row(1).click();
    await panel.getByText('Accanto 1').first().waitFor();
    await row(2).click();
    await panel.getByText('Accanto 2').first().waitFor();
    assert.equal(await panel.getByText('Accanto 1').count(), 0, 'il pannello segue la riga scelta');
    assert.equal(await row(2).getAttribute('aria-current'), 'true');
    assert.ok(page.url().endsWith('#/movimenti'), 'l’elenco resta aperto');

    // «Indietro» chiude il pannello, qualunque sia il numero di righe guardate, e non lascia Movimenti.
    await page.goBack();
    await panel.waitFor({ state: 'detached' });
    assert.ok(page.url().endsWith('#/movimenti'));

    // Eliminando dal pannello si resta nell'elenco e il pannello si chiude.
    await row(2).click();
    await panel.getByRole('button', { name: 'Elimina movimento' }).click();
    await panel.waitFor({ state: 'detached' });
    await row(2).waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Annulla' }).click();
    await row(2).waitFor();

    // Eliminato da «Seleziona» mentre è aperto accanto: il pannello non resta su un movimento che non c'è più.
    await row(2).click();
    await panel.getByText('Accanto 2').first().waitFor();
    await page.getByRole('button', { name: 'Seleziona', exact: true }).click();
    await row(2).click();
    await page.getByRole('button', { name: 'Elimina', exact: true }).click();
    await panel.waitFor({ state: 'detached' });
    await row(2).waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Annulla' }).click();
    await row(2).waitFor();

    // «Apri a tutta pagina» porta al dettaglio intero.
    await row(1).click();
    await panel.getByRole('link', { name: 'Apri a tutta pagina' }).click();
    await page.waitForURL(`**/#/m/${encodeURIComponent(made[0])}`);
    assert.equal(await panel.count(), 0);
  } finally {
    for (const id of made) await context.request.delete(`/api/transactions/${encodeURIComponent(id)}`).catch(() => {});
    await context.close();
  }
}
