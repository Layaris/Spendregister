import assert from 'node:assert/strict';

// Subito dopo il primo avvio da ospite, prima di una seconda visita online.
export async function checkOfflineStart(page) {
  const context = page.context();
  const originalCurrency = await page.evaluate(() => localStorage.getItem('ledgy-currency'));
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  const cached = await page.evaluate(async () => {
    const assets = [...document.querySelectorAll('script[src*="/assets/"], link[href*="/assets/"]')].map((el) => el.src || el.href);
    return Promise.all(assets.map(async (url) => (await caches.match(url))?.ok === true));
  });
  assert.ok(cached.length > 0 && cached.every(Boolean), 'il codice e gli stili della prima visita sono disponibili offline');

  const offline = await context.newPage();
  try {
    await context.setOffline(true);
    await offline.goto(new URL('/#/aggiungi', page.url()).href);
    await offline.getByRole('heading', { name: 'Nuova spesa' }).waitFor();
    // Il tastierino usa lo stesso sprite esterno della navigazione. Deve disegnarsi anche al primo avvio offline.
    await offline.waitForFunction(() => document.querySelector('button[aria-label="Cancella cifra"] use')?.getBBox().width > 0);
    await offline.getByLabel('Valuta', { exact: true }).selectOption('EUR');
    await offline.locator('.pad').getByRole('button', { name: '5', exact: true }).click();
    await offline.getByRole('button', { name: 'Salva spesa', exact: true }).click();
    // Il dettaglio provvisorio si apre subito; senza rete la spesa resta in coda sul telefono.
    await offline.waitForFunction(() => location.hash.startsWith('#/m/attesa-') && JSON.parse(localStorage.getItem('ledgy-outbox') ?? '[]').length === 1);
    await offline.getByText('Movimento in attesa sul telefono').waitFor();
    await context.setOffline(false);
    // Due tab ricevono lo stesso evento "online". La spesa arriva sul server una volta sola.
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await offline.waitForFunction(() => JSON.parse(localStorage.getItem('ledgy-outbox') ?? '[]').length === 0);
    const expenses = await (await context.request.get(new URL('/api/transactions', page.url()).href)).json();
    assert.equal(expenses.items.length, 1);
    assert.equal(expenses.items[0].amount, -5000);
    const cleanup = await context.request.delete(new URL(`/api/transactions/${expenses.items[0].id}`, page.url()).href);
    assert.ok(cleanup.ok());
  } finally {
    await context.setOffline(false);
    await offline.close();
    await page.evaluate((currency) => {
      if (currency) localStorage.setItem('ledgy-currency', currency);
      else localStorage.removeItem('ledgy-currency');
    }, originalCurrency);
  }
}
