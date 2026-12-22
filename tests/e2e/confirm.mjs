import assert from 'node:assert/strict';

// «Scollega» toglieva il telefono al primo tocco, senza modo di tornare indietro (22 dic 2026): ora chiede conferma nel
// pulsante. Un doppio tocco veloce non è una conferma.
export async function checkConfirm(browser, base, storageState) {
  const context = await browser.newContext({ baseURL: base, storageState, serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
  try {
    const { id } = await (await context.request.post('/api/capture/devices', { data: { name: 'Da scollegare', platform: 'android' } })).json();
    const linked = async () => (await (await context.request.get('/api/capture/devices')).json()).items.some((d) => d.id === id);
    const page = await context.newPage();
    await page.goto(`${base}/#/cattura`);
    const device = page.locator('.capture-device', { hasText: 'Da scollegare' });
    await device.getByText('Gestisci dispositivo').click();
    await device.getByRole('button', { name: 'Scollega' }).dblclick();
    await device.getByRole('button', { name: 'Scollegare?' }).waitFor();
    assert.ok(await linked(), 'il primo tocco non scollega');
    await page.waitForTimeout(450);
    await device.getByRole('button', { name: 'Scollegare?' }).click();
    await device.waitFor({ state: 'detached' });
    assert.ok(!await linked(), 'dopo la conferma il telefono è scollegato');
  } finally { await context.close(); }
}
