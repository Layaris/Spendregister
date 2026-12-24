import assert from 'node:assert/strict';

// L'account temporaneo dello smoke viene svuotato dopo questa prova. Si blocca solo la sincronizzazione
// in questo contesto per esercitare anche il primo avvio, quando le ricerche leggono ancora dal Worker.
export async function checkMovementsAndBudget(browser, base, storageState) {
  const context = await browser.newContext({ baseURL: base, storageState, serviceWorkers: 'block', timezoneId: 'Asia/Shanghai', viewport: { width: 390, height: 844 } });
  const api = async (method, path, data) => {
    const res = await context.request[method](`/api${path}`, { data });
    assert.ok(res.ok(), `${method} ${path}: ${res.status()}`);
    return res.json();
  };
  const settings = await api('get', '/settings');
  const budget = (await api('get', '/budgets')).total?.amount ?? null;
  try {
    await api('put', '/settings', { display_currency: 'EUR' });
    const add = (merchant, occurred_at, amount = 1) => api('post', '/transactions', { merchant: `Elenco E2E ${merchant}`, occurred_at, amount, currency: 'EUR' });
    await add('occidente', '2026-08-01T21:00:00-10:00', 2);
    await add('oriente A', '2026-08-02T18:00:00+08:00');
    await add('oriente B', '2026-08-02T01:00:00+08:00', 3);
    for (let i = 0; i < 65; i++) await add(`riga ${i}`, '2026-07-25T12:30:00+08:00');
    await context.route((url) => url.pathname === '/api/sync', (route) => route.fulfill({ status: 503, json: {} }));
    const page = await context.newPage();
    await page.goto(`${base}/#/movimenti`);
    const search = page.getByRole('searchbox', { name: 'Cerca movimenti' });
    await search.fill('Elenco E2E');
    const day = (date) => page.locator(`.movement-day:has(time[datetime="${date}"])`);
    await page.waitForFunction(() => document.querySelectorAll('.movement-list .txrow').length === 60 && document.body.innerText.includes('68 movimenti'));
    assert.equal(await day('2026-08-02').count(), 1);
    assert.equal(await day('2026-08-02').locator('.txrow').count(), 2);
    assert.equal(await day('2026-07-25').locator('header .money').innerText(), '−65,00\u00a0€');
    // L'elenco va avanti da solo arrivando in fondo (24 dic 2026).
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForFunction(() => document.querySelectorAll('.movement-list .txrow').length === 68);
    assert.equal(await day('2026-07-25').locator('header .money').innerText(), '−65,00\u00a0€');
    await page.evaluate(() => window.scrollTo(0, 0));

    // La ricerca precedente è già stata eseguita, ma la sua risposta arriva dopo quella nuova.
    const slow = (url) => url.pathname === '/api/transactions' && url.searchParams.get('q') === 'Elenco E2E oriente';
    const held = Promise.withResolvers();
    const release = Promise.withResolvers();
    await page.route(slow, async (route) => {
      const response = await route.fetch();
      held.resolve();
      await release.promise;
      await route.fulfill({ response });
    });
    await search.fill('Elenco E2E oriente');
    await held.promise;
    await search.fill('Elenco E2E occidente');
    await page.waitForFunction(() => document.querySelectorAll('.txrow').length === 1 && document.querySelector('.txrow')?.textContent.includes('occidente'));
    const delivered = page.waitForResponse((response) => slow(new URL(response.url())));
    release.resolve();
    await (await delivered).finished();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator('.txrow').count(), 1);
    assert.match(await page.locator('.txrow').innerText(), /occidente/);

    await page.getByRole('button', { name: 'Filtri', exact: true }).click();
    const filters = page.getByRole('dialog', { name: 'Filtri', exact: true });
    const category = filters.locator('.catbtn');
    await category.click();
    const picker = page.getByRole('dialog', { name: 'Scegli la categoria' });
    await page.keyboard.press('Tab');
    assert.ok(await picker.evaluate((p) => p.contains(document.activeElement)));
    await page.keyboard.press('Escape');
    await picker.waitFor({ state: 'detached' });
    assert.ok(await category.evaluate((button) => button === document.activeElement));
    await page.keyboard.press('Escape');
    await filters.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Filtri');

    const rate = (await api('get', '/fx?currency=SGD')).eurPerUnit;
    assert.ok(rate > 0, 'Occorre un tasso SGD nel Worker di prova');
    await api('put', '/settings', { display_currency: 'SGD' });
    // Un valore con millesimi aggiuntivi verifica anche l'arrotondamento della cifra visibile.
    await api('put', '/budgets', { category_id: '*', amount: 130_001 });
    const calendar = await context.newPage();
    await calendar.clock.setFixedTime(new Date('2028-02-28T16:05:00Z'));
    await calendar.goto(`${base}/#/budget`);
    await calendar.getByRole('button', { name: 'Modifica', exact: true }).click();
    const expected = (Math.round(130_001 / rate) / 1000).toFixed(2).replace('.', ',');
    assert.equal(await calendar.getByRole('textbox', { name: 'Budget totale del mese' }).inputValue(), expected);
    await calendar.getByRole('button', { name: 'Salva', exact: true }).click();
    await calendar.getByRole('button', { name: 'Modifica', exact: true }).waitFor();
    assert.equal((await api('get', '/budgets')).total.amount, 130_001);
    await calendar.goto(`${base}/#/`);
    await calendar.locator('.hero-card .ld-pace').filter({ hasText: 'Giorno' }).waitFor();
    assert.match(await calendar.locator('.hero-card').innerText(), /Giorno 29 di 29/);
    assert.equal(await calendar.locator('.periodpill-sub').innerText(), 'Ultimo giorno');
    await calendar.clock.setFixedTime(new Date('2028-02-29T16:05:00Z'));
    await calendar.reload();
    await calendar.locator('.hero-card .ld-pace').filter({ hasText: 'Giorno' }).waitFor();
    assert.match(await calendar.locator('.hero-card').innerText(), /giorno 1 di 31/i);
    // Nel periodo futuro il saldo storico rimane vuoto. Un solo giorno valido ha comunque un saldo.
    const selectRange = async (from, to) => {
      await calendar.evaluate(([from, to]) => sessionStorage.setItem('ledgy-period', JSON.stringify({ kind: 'custom', offset: 0, from, to })), [from, to]);
      await calendar.goto(`${base}/#/statistiche/saldo`);
      await calendar.reload();
    };
    await selectRange('2028-03-02', '2028-03-04');
    await calendar.getByText('Nessun saldo disponibile per questo periodo.').waitFor();
    assert.equal(await calendar.locator('.big.money').count(), 0);
    await selectRange('2028-02-29', '2028-02-29');
    await calendar.locator('.big.money').waitFor();
    assert.equal(await calendar.getByText('Nessun saldo disponibile per questo periodo.').count(), 0);
    // Una copia già in memoria e una /sync in ritardo non devono annullare un PUT confermato.
    await context.unrouteAll({ behavior: 'wait' });
    const prefs = await context.newPage();
    await prefs.goto(`${base}/#/`);
    await prefs.waitForFunction(async () => {
      const db = await new Promise((resolve) => { const r = indexedDB.open('ledgy-copy'); r.onsuccess = () => resolve(r.result); });
      try {
        const snapshot = await new Promise((resolve) => { const r = db.transaction('copy').objectStore('copy').get('v1'); r.onsuccess = () => resolve(r.result); });
        return !!snapshot?.tables?.accounts?.length;
      } finally { db.close(); }
    });
    await prefs.route((url) => url.pathname === '/api/sync', (route) => route.fulfill({ status: 503, json: {} }));
    await prefs.getByRole('button', { name: 'Personalizza la Home' }).click();
    const theme = settings.theme === 'navy' ? 'blue' : 'navy';
    await prefs.locator(`button[data-preview="${theme}"]`).click();
    await prefs.getByText('Tema salvato', { exact: true }).waitFor();
    assert.equal((await api('get', '/settings')).theme, theme);
    assert.equal(await prefs.locator('.theme-picker [aria-pressed=true]').getAttribute('data-preview'), theme);
    assert.equal(await prefs.locator('html').getAttribute('data-theme'), theme);
  } finally {
    try {
      await api('put', '/settings', { display_currency: settings.display_currency, theme: settings.theme });
      await api('put', '/budgets', { category_id: '*', amount: budget });
    } finally {
      await context.close();
    }
  }
}
