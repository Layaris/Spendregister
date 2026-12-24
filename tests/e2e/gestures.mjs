import assert from 'node:assert/strict';

// Quarto giro di proposte (24 dic 2026), con il dito e la tastiera veri: pannelli, + tenuto premuto, categoria dall'icona,
// elenco percorso dal dettaglio, tasti al computer. Le regole senza browser sono in tests/web (quick-views, router, localcopy).
export async function checkGestures(browser, base) {
  const context = await browser.newContext({ baseURL: base, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, timezoneId: 'Asia/Makassar', serviceWorkers: 'block' });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const failures = [];
    page.on('pageerror', (e) => failures.push(e.message));
    const api = async (path, data) => {
      const r = await context.request.fetch(`/api${path}`, { method: data ? 'POST' : 'GET', data });
      assert.ok(r.ok(), `${path} ${r.status()}`);
      return r.json();
    };
    const url = () => page.evaluate(() => location.hash || '#/');
    const panel = page.locator('dialog[open]');
    /** Un dito che si appoggia in un punto, passa per gli altri e si alza. `held`: quanto resta fermo prima. */
    const touch = async ([first, ...rest], held = 0) => {
      const cdp = await context.newCDPSession(page);
      const at = ([x, y]) => ({ touchPoints: [{ x, y, id: 1 }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', ...at(first) });
      await page.waitForTimeout(held);
      for (const p of rest) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', ...at(p) }); await page.waitForTimeout(16); }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await cdp.detach();
    };
    const middle = async (locator) => { const b = await locator.boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };

    await page.goto(base);
    await page.waitForSelector('.tabbar');
    const { categories, accounts } = await api('/bootstrap');
    const bar = categories.find((c) => c.id.split('~')[0] === 'cat_food_bar').id;
    const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
    const ids = [];
    for (let i = 0; i < 4; i++) ids.unshift((await api('/transactions', { amount: 10 + i, currency: 'EUR', merchant: `Gesto ${i}`, account_id: accounts[0].id, occurred_at: `${today} 00:0${i}:00` })).id);
    // Sotto il + tenuto premuto, dove si alza il dito, ci sono i preferiti.
    for (let i = 0; i < 12; i++) await api('/favorites', { name: `Preferito ${i}`, type: 'expense', amount: 5 + i, currency: 'EUR', merchant: `Bar ${i}` });
    await page.reload();

    // 1 · Un pannello si chiude con «indietro» (la pagina resta) e trascinandolo giù; tirato appena torna al suo posto.
    await page.click('.tabbar a:has-text("Movimenti")');
    await page.locator('.txrow').first().waitFor();
    const filters = page.getByRole('button', { name: 'Filtri' });
    await filters.click();
    await panel.waitFor();
    // Il dito sul pannello non fa scorrere la pagina dietro: chiudendolo si resta dov'eri.
    await page.evaluate(() => { document.querySelector('.app').style.paddingBottom = '3000px'; });
    await page.waitForTimeout(300);
    const [px, py] = await middle(panel.locator('footer'));
    await touch([0, 1, 2, 3, 4, 5, 6].map((k) => [px, py - k * 50]));
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => scrollY), 0, 'con un pannello aperto la pagina dietro sta ferma');
    await page.goBack();
    await panel.waitFor({ state: 'detached' });
    assert.equal(await url(), '#/movimenti', '«indietro» chiude il pannello, non la pagina');
    await filters.click();
    await page.waitForTimeout(400); // il pannello sta ancora salendo
    const [x, y] = await middle(panel.locator('.panel-grip'));
    await touch([[x, y], [x, y + 10], [x, y + 20]], 200);
    await page.waitForTimeout(300);
    assert.equal(await panel.count(), 1);
    await touch([0, 1, 2, 3, 4, 5].map((n) => [x, y + n * 50]));
    await panel.waitFor({ state: 'detached' });
    await page.goBack();
    assert.equal(await url(), '#/', 'nessuna voce rimasta dai pannelli chiusi');

    // 21 · + tenuto premuto: si aprono gli altri modi e alzando il dito non si tocca il preferito che ora sta lì sotto.
    const plus = page.getByRole('link', { name: 'Aggiungi spesa' });
    await touch([await middle(plus)], 900);
    await panel.getByText('Preferito 0').waitFor();
    await page.waitForTimeout(500);
    assert.deepEqual([await url(), await panel.count()], ['#/', 1], 'il pannello resta aperto e non si apre un preferito');
    await panel.getByText('Preferito 3', { exact: true }).click();
    await page.waitForURL('**/#/aggiungi/preferito-*');
    assert.equal(await page.inputValue('input[placeholder="Negozio o persona"]'), 'Bar 3');
    // 11 · Mentre una pagina entra il browser non le fa arrivare i tocchi: la prima cifra scritta subito non si perde.
    const seven = await middle(page.locator('.pad').getByRole('button', { name: '7', exact: true }));
    await page.goBack();
    await touch([await middle(plus)], 60);
    await page.waitForURL('**/#/aggiungi'); // comincia a entrare adesso: prima il dito toccherebbe ancora la Home
    await touch([seven], 30);
    await page.locator('.amount-card .amount').filter({ hasText: '−7' }).waitFor();
    await page.goBack();

    // 21 · Lo scontrino scelto dal + con l'Assistente già aperto parte subito: restava da parte fino alla volta dopo.
    await page.evaluate(() => { location.hash = '#/assistente'; });
    await page.getByLabel('Domanda').waitFor();
    await page.waitForTimeout(500); // la pagina sta ancora entrando
    await touch([await middle(plus)], 900);
    await page.waitForTimeout(200); // appena alzato il dito i tocchi non valgono ancora (`ignoreLift`)
    const buffer = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    await panel.locator('input[type=file]').setInputFiles({ name: 'scontrino.png', mimeType: 'image/png', buffer });
    await page.locator('.bubble.user').filter({ hasText: 'Scontrino o screenshot' }).waitFor();
    await panel.waitFor({ state: 'detached' });

    // 14 · Dall'icona si cambia categoria senza lasciare l'elenco; con «Annulla» il server non sa niente.
    await page.click('.tabbar a:has-text("Movimenti")');
    const row = page.locator('.txrow').filter({ hasText: 'Gesto 3' });
    const pick = async () => { await row.locator('.category-icon').click(); await panel.getByRole('button', { name: 'Bar e caffè', exact: true }).first().click(); await row.getByText('Bar e caffè').waitFor(); };
    await pick();
    await page.getByRole('button', { name: 'Annulla' }).click();
    await row.getByText('Bar e caffè').waitFor({ state: 'detached' });
    assert.equal(await url(), '#/movimenti');
    await page.waitForTimeout(7500);
    assert.equal((await api(`/transactions/${ids[0]}`)).category_id, null);
    await pick();
    // Aprendo il dettaglio la scelta c'è già, e una modifica lì non le passa davanti.
    await row.locator('.ld-title').click();
    await page.locator('.lrow').filter({ hasText: /^Categoria.*Bar e caffè/ }).waitFor();
    await page.getByRole('group', { name: 'Natura della spesa' }).getByRole('button', { name: 'Voglio' }).click();
    for (let i = 0; i < 20 && (await api(`/transactions/${ids[0]}`)).nature !== 'want'; i++) await page.waitForTimeout(250);
    const saved = await api(`/transactions/${ids[0]}`);
    assert.deepEqual([saved.category_id, saved.nature], [bar, 'want']);

    // 22 · Il dettaglio dice il posto nell'elenco; le frecce scorrono e «indietro» torna una volta sola all'elenco.
    await page.getByText('1 di 4').waitFor();
    await page.getByRole('button', { name: 'Movimento dopo' }).click();
    await page.getByRole('button', { name: 'Movimento dopo' }).click();
    await page.getByText('3 di 4').waitFor();
    assert.equal(await url(), `#/m/${ids[2]}`);
    await page.goBack();
    assert.equal(await url(), '#/movimenti');
    // L'indirizzo cambia ancora mentre la pagina sta entrando (la spesa appena salvata che prende quello vero): vale l'ultimo.
    await page.evaluate(([first, second]) => {
      window.addEventListener('hashchange', () => location.replace(`#/m/${second}`), { once: true });
      location.hash = `#/m/${first}`;
    }, ids);
    await page.waitForTimeout(700);
    assert.equal(await page.getByLabel('Dove').inputValue(), 'Gesto 2');
    await page.goBack();

    // 17 · Dal conto si vedono e si cambiano valuta e saldo, senza passare da altre pagine.
    await page.click('.tabbar a:has-text("Home")');
    await page.locator('.accounts .tile').first().click();
    await page.waitForURL('**/#/conto/*');
    await page.getByText('Valuta del conto').waitFor();
    await page.getByText('Saldo vero oggi, in').waitFor();
    await page.getByText('Gesto 3').first().waitFor();
    assert.deepEqual(failures, []);

    // 28 · Al computer: N, / e le frecce; Invio apre accanto, Esc chiude.
    const desk = await browser.newContext({ baseURL: base, viewport: { width: 1360, height: 860 }, storageState: await context.storageState(), serviceWorkers: 'block' });
    try {
      const wide = await desk.newPage();
      await wide.goto(base);
      await wide.locator('.sidenav').waitFor();
      await wide.keyboard.press('n');
      await wide.getByRole('heading', { name: 'Nuova spesa' }).waitFor();
      await wide.goBack();
      await wide.waitForFunction(() => location.hash.length < 3); // tornati davvero: `goBack` può rispondere un attimo prima
      await wide.keyboard.press('/');
      await wide.waitForURL('**/#/movimenti');
      await wide.getByRole('searchbox', { name: 'Cerca movimenti' }).waitFor();
      await wide.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Cerca movimenti');
      await wide.keyboard.type('n');
      assert.ok(wide.url().endsWith('#/movimenti'), 'scrivendo nella ricerca N è una lettera');
      await wide.keyboard.press('Backspace');
      await wide.evaluate(() => document.activeElement.blur());
      await wide.locator('.txrow').first().waitFor();
      for (const key of ['ArrowDown', 'ArrowDown', 'Enter']) await wide.keyboard.press(key);
      const side = wide.getByRole('complementary', { name: 'Dettaglio del movimento' });
      await side.getByText('Gesto 2').first().waitFor();
      await wide.keyboard.press('ArrowDown');
      await side.getByText('Gesto 1').first().waitFor();
      await wide.keyboard.press('Escape');
      await side.waitFor({ state: 'detached' });
    } finally { await desk.close(); }
  } finally { await context.close(); }
}
