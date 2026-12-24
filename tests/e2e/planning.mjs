import assert from 'node:assert/strict';

// Un bilancio sintetico, separato dai movimenti dei test di importazione.
export async function checkPlanning(browser, base, width = 390) {
  const ctx = await browser.newContext({ baseURL: base, viewport: { width, height: 850 }, timezoneId: 'Asia/Shanghai', serviceWorkers: 'block' });
  try {
    const p = await ctx.newPage();
    p.setDefaultTimeout(12000);
    const failures = [];
    p.on('pageerror', err => failures.push(err.message));
    const api = async (path, data, method = data ? 'POST' : 'GET') => {
      const r = await ctx.request.fetch('/api' + path, { method, data });
      assert.ok(r.ok(), path + ' ' + r.status());
      return r.json();
    };
    const go = route => p.goto(base + '/#/' + route);
    const button = name => p.getByRole('button', { name, exact: typeof name === 'string' });
    await go('');
    await p.waitForSelector('.tabbar', { state: 'attached' });
    const add = name => api('/accounts', { name, currency: 'EUR', initial_balance: 100 });
    const a = await add('Conto Verde'), b = await add('Conto Mare');
    const day = n => new Date(Date.now() + (n * 24 + 8) * 3600000).toISOString().slice(0, 10);
    const tx = await api('/transactions', { amount: 10.01, currency: 'EUR', merchant: 'Colazione', account_id: a.id, occurred_at: day(0) + ' 10:30' });
    await api('/recurring', { merchant: 'Piscina', period: 'week', every: 1, amount_eur: -30000, amount: 30000, currency: 'EUR', status: 'confirmed', next_date: day(2), auto_add: true });
    await api('/budgets', { category_id: '*', amount: 500000 }, 'PUT');
    await p.reload();
    await p.locator('.accounts .tile').filter({ hasText: 'Conto Verde' }).click();
    await p.getByRole('heading', { name: 'Conto Verde' }).waitFor();
    await p.getByText('Colazione', { exact: true }).first().waitFor();
    await go('aggiungi');
    await button('Giroconto').click();
    await p.getByLabel('Da', { exact: true }).selectOption(a.id);
    await p.getByLabel('A', { exact: true }).selectOption(b.id);
    for (const key of ['2', '5', 'Virgola dei decimali', '0', '4']) await p.locator('.pad').getByRole('button', { name: key, exact: true }).click();
    // Il saldo di ogni conto dopo lo spostamento, ancora prima di confermare.
    await p.getByText('64,95').first().waitFor();
    await p.getByText('125,04').first().waitFor();
    // Il server esegue il giroconto ma il telefono non riceve la prima risposta.
    await p.route('**/api/transactions/transfer', async route => {
      const r = await route.fetch();
      assert.ok(r.ok());
      await route.abort('failed');
    }, { times: 1 });
    await button('Sposta').click();
    await button('Riprova').click();
    await p.waitForURL('**/#/m/*');
    const moves = (await api('/transactions')).items.filter(t => t.type === 'transfer');
    assert.deepEqual(moves.map(x => x.amount).sort((x, y) => x - y), [-25040, 25040]);
    await go('m/' + tx.id);
    await p.getByText('Dividi in più categorie').click();
    await button('Percentuali').click();
    await p.getByLabel('Percentuale della parte 2').fill('50');
    assert.equal(await p.getByLabel('Percentuale della parte 1').inputValue(), '50');
    await button('Importi').click();
    await button('Percentuali').click();
    await p.getByLabel('Percentuale della parte 2').fill('35');
    assert.equal(await p.getByLabel('Percentuale della parte 1').inputValue(), '65');
    await p.getByLabel('Percentuale della parte 2').fill('50');
    await button('Dividi in 2 parti').click();
    await p.getByText('Spesa divisa in 2 parti', { exact: true }).first().waitFor();
    assert.deepEqual((await api('/transactions')).items.filter(t => t.split_group === tx.id).map(t => t.amount).sort(), [-5000, -5010]);
    await go('ricorrenti');
    await p.locator('summary').filter({ hasText: 'Piscina' }).click();
    await button(/^Salta (il |l’)/).click();
    await button('Conferma su Ledgy').click();
    await p.getByText(/^Saltata (il |l’)/).first().waitFor();
    assert.equal((await api('/recurring?today=' + day(0))).confirmed[0].next_date, day(9));
    await button(/^Ripristina (il |l’)/).click();
    await button('Conferma su Ledgy').click();
    await p.getByText(/^Saltata (il |l’)/).first().waitFor({ state: 'detached' });
    assert.equal((await api('/recurring?today=' + day(0))).confirmed[0].next_date, day(2));
    await go('budget');
    await button('Dopo gli impegni').click();
    await p.getByText(/Residuo dopo i rinnovi/).first().waitFor();
    await go('statistiche/saldo');
    await button('Spiegami la differenza').click();
    await p.getByText('Partenza ricostruita').first().waitFor();
    await p.evaluate(date => sessionStorage.setItem('ledgy-chat', JSON.stringify([{ role: 'assistant', drafts: [
      { type: 'expense', amount: 15, currency: 'EUR', merchant: 'Treno', date, time: null, category_id: null, note: null },
    ] }])), day(0));
    await go('assistente');
    await button(/^Modifica bozza/).click();
    await p.getByLabel(/Importo · EUR/).fill('12,40');
    await button('Aggiorna la bozza').click();
    assert.equal((await api('/transactions?q=Treno')).items.length, 0);
    await button('Salva il movimento').click();
    await p.getByText(/Salvato ✓/).waitFor();
    assert.deepEqual((await api('/transactions?q=Treno')).items.map(t => t.amount), [-12400]);
    assert.deepEqual(failures, []);
  } finally {
    await ctx.close();
  }
}
