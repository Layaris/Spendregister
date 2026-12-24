import assert from 'node:assert/strict';

// App lasciata aperta la sera e ripresa la mattina dopo (22 dic 2026): senza movimenti nuovi la Home restava al giorno e al
// mese di ieri, e Aggiungi proponeva l'ora di ieri sera.
export async function checkNewDay(browser, base, storageState) {
  const context = await browser.newContext({ baseURL: base, storageState, serviceWorkers: 'block', viewport: { width: 390, height: 844 }, timezoneId: 'Asia/Makassar' });
  try {
    const page = await context.newPage();
    await page.clock.install({ time: new Date('2027-03-31T23:50:00+08:00') });
    const awayUntil = async (time) => {
      const show = (state) => page.evaluate((v) => {
        Object.defineProperty(document, 'visibilityState', { value: v, configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      }, state);
      await show('hidden');
      await page.clock.setSystemTime(new Date(time));
      await show('visible');
    };
    await page.goto(`${base}/#/`);
    await page.getByRole('button', { name: /Marzo 2027/ }).waitFor();
    await page.waitForLoadState('networkidle');
    await awayUntil('2027-04-01T08:00:00+08:00');
    await page.getByRole('button', { name: /Aprile 2027/ }).waitFor({ timeout: 5000 });

    // Anche il giroconto, che ha la sua data (24 dic 2026).
    await page.goto(`${base}/#/aggiungi/giroconto`);
    const when = page.getByLabel('Data e ora');
    assert.equal(await when.inputValue(), '2027-04-01T08:00');
    await awayUntil('2027-04-01T19:00:00+08:00');
    assert.equal(await when.inputValue(), '2027-04-01T19:00');
    await page.goto(`${base}/#/aggiungi`);
    await page.getByRole('heading', { name: 'Nuova spesa' }).waitFor();
    assert.equal(await when.inputValue(), '2027-04-01T19:00');
    await awayUntil('2027-04-02T09:30:00+08:00');
    assert.equal(await when.inputValue(), '2027-04-02T09:30');
    // Con una spesa già iniziata l'ora resta quella in cui la stavi scrivendo.
    await page.keyboard.press('5');
    await awayUntil('2027-04-02T12:30:00+08:00');
    assert.equal(await when.inputValue(), '2027-04-02T09:30');
  } finally {
    await context.close();
  }
}
