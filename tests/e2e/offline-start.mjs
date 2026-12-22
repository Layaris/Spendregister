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

// La copia sul telefono in IndexedDB (audit del 10 dic 2026, P03): una nota cambiata scrive una voce di diario accanto
// alla base, senza riscrivere tutti i movimenti, e riaprendo senza rete la nota c'è.
export async function checkSavedCopy(page) {
  const context = page.context();
  const origin = new URL(page.url()).origin;
  const created = await (await context.request.post(`${origin}/api/transactions`, { data: { type: 'expense', amount: 7, currency: 'EUR', merchant: 'Diario P03' } })).json();
  const stored = () => page.evaluate(() => new Promise((ok, no) => {
    const open = indexedDB.open('ledgy-copy');
    open.onerror = () => no(open.error);
    open.onsuccess = () => {
      const st = open.result.transaction('copy').objectStore('copy');
      const keys = st.getAllKeys();
      const values = st.getAll();
      values.onsuccess = () => { open.result.close(); ok(keys.result.map((key, i) => ({ key, value: values.result[i] }))); };
    };
  }));
  const until = async (test, what) => {
    for (let i = 0; i < 50; i++) { const all = await stored(); if (test(all)) return all; await page.waitForTimeout(100); }
    assert.fail(what);
  };
  try {
    await page.goto(`${origin}/#/m/${created.id}`);
    await page.reload();
    const note = page.getByLabel('Descrizione');
    await note.waitFor();
    // La copia salvata ha già il movimento (nella base o in una voce): da qui si contano le scritture.
    await until((all) => JSON.stringify(all).includes(created.id) && all.some((x) => x.key === 'head'), 'P03: la copia salvata non ha il movimento nuovo');
    await page.evaluate(() => {
      window.__puts = [];
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, key) { window.__puts.push(JSON.stringify(key)); return put.call(this, value, key); };
    });
    await note.fill('Nota del diario');
    await page.getByPlaceholder('Negozio o persona').focus();
    await page.getByText('Nota salvata').waitFor();
    const all = await until((rows) => rows.some((x) => Array.isArray(x.key) && JSON.stringify(x.value.deltas).includes('Nota del diario')), 'P03: la nota non è arrivata nel diario della copia');
    const puts = await page.evaluate(() => window.__puts);
    assert.ok(puts.length > 0 && !puts.includes('"v1"'), `P03: una nota non riscrive la base (scritture: ${puts.join(' ')})`);
    assert.ok(!JSON.stringify(all.find((x) => x.key === 'v1').value).includes('Nota del diario'), 'P03: la base resta quella di prima');
    await context.setOffline(true);
    await page.reload();
    await page.waitForFunction(() => document.querySelector('textarea[aria-label="Descrizione"]')?.value === 'Nota del diario', null, { timeout: 8000 })
      .catch(() => assert.fail('P03: riaperta senza rete, la nota non c’è'));
  } finally {
    await context.setOffline(false);
    await context.request.delete(`${origin}/api/transactions/${created.id}`);
    await page.goto(origin);
    await page.reload();
    await page.waitForSelector('.tabbar');
  }
}

// Riaprendo l'app le schermate partono dalla copia sul telefono: con `/me` fermo (rete debole) restava «Caricamento…»
// fino alla risposta, anche per un minuto (22 dic 2026).
export async function checkFastStart(page) {
  const origin = new URL(page.url()).origin;
  const tab = await page.context().newPage();
  let free;
  const gate = new Promise((ok) => { free = ok; });
  try {
    await tab.route('**/api/me', async (route) => { await gate; await route.continue().catch(() => {}); });
    await tab.goto(`${origin}/#/movimenti`);
    await tab.getByRole('heading', { name: 'Movimenti' }).waitFor({ timeout: 5000 }).catch(() => assert.fail('con /me fermo l’app non si apre dalla copia'));
    // Sessione controllata dopo: la schermata aperta non si rifà da capo e resta quella.
    await tab.evaluate(() => { document.querySelector('main').dataset.same = '1'; });
    const answered = tab.waitForResponse((r) => r.url().endsWith('/api/me'));
    free();
    await answered;
    await tab.waitForTimeout(300);
    assert.equal(await tab.evaluate(() => document.querySelector('main').dataset.same), '1', 'la risposta di /me non rifà la schermata');
  } finally {
    free();
    await tab.close();
  }
}
