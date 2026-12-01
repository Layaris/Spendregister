// Paese di ogni spesa = dove eri quel giorno (shared/countries.ts, worker/places.ts) e pagina Abbonamenti
// (shared/recurring.ts, worker/recurring.ts): il vero Worker, e ogni risposta uguale a quella della copia sul telefono.
import { describe, expect, it } from 'vitest';
import { BASE, addFile, exportFile, guest, items, phone, same } from './helpers';

const OCT = 'from=2026-10-01&to=2026-11-01';

describe('paese di ogni spesa = dove eri quel giorno', () => {
  it('a Singapore: Netflix in dollari e un acquisto in dollari col fuso del telefono contano lì; senza indizi conta la valuta', async () => {
    const c = await guest();
    const url = await phone(c);
    // Casa: Indonesia (spese in rupie a settembre e a inizio ottobre).
    for (let d = 1; d <= 9; d++) await c.post('/api/transactions', { amount: 100_000, currency: 'IDR', merchant: `Warung ${d}`, occurred_at: `2026-09-0${d}T10:00:00+08:00` });
    for (let d = 1; d <= 5; d++) await c.post('/api/transactions', { amount: 100_000, currency: 'IDR', merchant: `Warung ottobre ${d}`, occurred_at: `2026-10-0${d}T10:00:00+08:00` });
    // Singapore: notifiche con il fuso del telefono.
    for (const d of ['10', '11', '19', '20']) {
      expect((await c.post(url, { title: 'Revolut', text: `Hai pagato 12,50 SGD a Hawker ${d}`, posted_at: `2026-10-${d}T12:00:00+08:00` })).json.status).toBe('created');
    }
    // Netflix, abbonamento confermato, scritto a mano il 15: i giorni vicini con spese sono a 4 giorni (oltre i 3 dello
    // «una o due spese tra giorni vicini»), quindi solo la regola degli abbonamenti lo tiene a Singapore.
    await c.post('/api/recurring', { merchant: 'Netflix', period: 'month', every: 1, amount_eur: -14_391, amount: -15_990, currency: 'USD', status: 'confirmed', next_date: '2026-11-15' });
    await c.post('/api/transactions', { amount: 15.99, currency: 'USD', merchant: 'Netflix', occurred_at: '2026-10-15T08:00:00+08:00' });
    // Il 24 un acquisto in dollari dal comando iPhone (fuso +08:00): negli Stati Uniti non può essere.
    await c.post(url, { title: 'Revolut', text: 'Hai pagato 30,00 USD a Amazon', posted_at: '2026-10-24T12:00:00+08:00' });
    // Il 28 un altro senza fuso (MacroDroid) e nessun giorno vicino: conta la valuta.
    await c.post(url, { title: 'Revolut', text: 'Hai pagato 20,00 USD a Best Buy', posted_at: '2026-10-28 12:00:00' });

    const rows = (await c.get('/api/backup/export?table=transactions&after=0&limit=1000')).json.rows as any[];
    const by = (m: string) => rows.find((t) => t.merchant === m);
    expect(by('Amazon')).toMatchObject({ phone_tz: 1, country: null });
    expect(by('Best Buy')).toMatchObject({ phone_tz: null });
    expect(by('Netflix')).toMatchObject({ phone_tz: null });

    const r = await same(c, `/stats/countries?${OCT}`);
    expect(r.home).toBe('ID');
    expect(r.countries.map((x: any) => x.country)).toEqual(['SG', 'ID', 'US']);
    expect(r.countries[0]).toMatchObject({
      country: 'SG', currency: 'SGD', home: false, spent: 4 * 8_750 + 14_390 + 27_000, count: 6, days: 6, amount: 50_000, subscriptions: 14_390, estimated_days: 0,
    });
    expect(r.countries[1]).toMatchObject({ country: 'ID', home: true, spent: 25_000, days: 5, stays: [] });
    expect(r.countries[2]).toMatchObject({ country: 'US', spent: 18_000, days: 1, subscriptions: 0 });
    expect(await same(c, '/stats/place?day=2026-10-15')).toMatchObject({ country: 'SG', how: 'neighbors' });
    expect(await same(c, '/stats/place?day=2026-10-24')).toMatchObject({ country: 'SG', how: 'neighbors' });
    expect(await same(c, '/stats/place?day=2026-10-28')).toMatchObject({ country: 'US', how: 'spending', name: 'Stati Uniti' });
    expect(await same(c, '/stats/place?day=2026-10-29')).toMatchObject({ country: null, how: null });

    // Filtri «paese» di movimenti e statistiche: gli stessi giorni.
    const sg = await same(c, `/transactions?country=SG&${OCT}&sum=1&limit=500`);
    expect(sg.items.map((t: any) => t.merchant).sort()).toEqual(['Amazon', 'Hawker 10', 'Hawker 11', 'Hawker 19', 'Hawker 20', 'Netflix']);
    expect((await same(c, '/transactions?country=US&limit=500')).items.map((t: any) => t.merchant)).toEqual(['Best Buy']);
    expect((await same(c, `/stats?${OCT}&country=SG&today=2026-10-31`)).spent).toBe(76_390);
    expect((await same(c, `/stats?${OCT}&country=ID&today=2026-10-31`)).spent).toBe(25_000);

    // Correzione a mano del paese di una spesa: vale per il suo giorno.
    const prime = by('Best Buy').id;
    expect((await c.put(`/api/transactions/${prime}`, { country: 'XX' })).status).toBe(400);
    expect((await c.put(`/api/transactions/${prime}`, { country: 'SG' })).status).toBe(200);
    expect(await same(c, '/stats/place?day=2026-10-28')).toMatchObject({ country: 'SG', how: 'manual' });
    const fixed = await same(c, `/stats/countries?${OCT}`);
    expect(fixed.countries.map((x: any) => x.country)).toEqual(['SG', 'ID']);
    expect(fixed.countries[0]).toMatchObject({ spent: 94_390, days: 7 });
    expect((await same(c, `/transactions?country=SG&${OCT}&sum=1&limit=500`)).items).toHaveLength(7);
    // Il backup porta paese scelto e fuso del telefono: un archivio aggiunto a un altro account dà gli stessi paesi.
    const d = await guest();
    await addFile(d, await exportFile(c));
    expect((await same(d, `/stats/countries?${OCT}`)).countries).toEqual(fixed.countries);
    // Tolta la scelta, torna a decidere Ledgy.
    await c.put(`/api/transactions/${prime}`, { country: null });
    expect(await same(c, '/stats/place?day=2026-10-28')).toMatchObject({ country: 'US', how: 'spending' });
  });

  it('un viaggio con il paese decide i suoi giorni; la scelta a mano su una spesa vince sul viaggio', async () => {
    const c = await guest();
    for (const day of ['01', '02', '03', '05', '09', '10']) {
      await c.post('/api/transactions', { amount: 100_000, currency: 'IDR', merchant: `Toko ${day}`, occurred_at: `2026-10-${day}T10:00:00+08:00` });
    }
    const trip = { name: 'Bangkok', place: 'Bangkok', start_date: '2026-10-04', end_date: '2026-10-07' };
    expect((await c.post('/api/trips', { ...trip, country: 'XX' })).status).toBe(400);
    const id = (await c.post('/api/trips', { ...trip, country: 'TH' })).json.id;
    expect((await same(c, '/trips')).items[0]).toMatchObject({ id, country: 'TH' });
    expect(await same(c, `/trips/${id}`)).toMatchObject({ country: 'TH' });
    // Il 5 hai pagato in rupie (carta indonesiana), ma eri in viaggio in Thailandia.
    expect(await same(c, '/stats/place?day=2026-10-05')).toMatchObject({ country: 'TH', how: 'trip', trip: 'Bangkok' });
    const r = await same(c, `/stats/countries?${OCT}`);
    expect(r.countries.find((x: any) => x.country === 'TH')).toMatchObject({ spent: 5_000, days: 1, amount: 0 });
    expect((await same(c, `/transactions?country=TH&${OCT}&limit=500`)).items.map((t: any) => t.merchant)).toEqual(['Toko 05']);
    // Una modifica senza il paese (app di prima) lo lascia; null lo toglie.
    await c.put(`/api/trips/${id}`, { ...trip, name: 'Bangkok e dintorni' });
    expect(await same(c, `/trips/${id}`)).toMatchObject({ name: 'Bangkok e dintorni', country: 'TH' });
    const toko5 = (await items(c)).find((t) => t.merchant === 'Toko 05').id;
    await c.put(`/api/transactions/${toko5}`, { country: 'MY' });
    expect(await same(c, '/stats/place?day=2026-10-05')).toMatchObject({ country: 'MY', how: 'manual' });
    expect((await c.put(`/api/trips/${id}`, { ...trip, country: 'XX' })).status).toBe(400);
    await c.put(`/api/trips/${id}`, { ...trip, country: null });
    await c.put(`/api/transactions/${toko5}`, { country: null });
    expect(await same(c, '/stats/place?day=2026-10-05')).toMatchObject({ country: 'ID', how: 'spending' });
    expect((await same(c, '/trips')).items[0].country).toBeNull();
  });
});

describe('pagina Abbonamenti', () => {
  // Il cron usa la data del fuso del bilancio (Asia/Makassar, +8).
  const local = (n = 0) => new Date(Date.now() + 8 * 3600_000 + n * 86400_000).toISOString().slice(0, 10);
  const cron = async () => expect((await fetch(`${BASE}/__scheduled?cron=0+1+*+*+*`)).status).toBe(200);
  const sub = (v: any, merchant: string) => v.confirmed.find((x: any) => x.merchant === merchant);
  const expenses = async (c: Awaited<ReturnType<typeof guest>>) => (await items(c)).filter((t) => t.type === 'expense');

  it('automatico: la spesa vera arrivata con un altro nome toglie la copia di Ledgy e prende il nome; la pagina lo dice', async () => {
    const c = await guest();
    const today = local();
    // Nomi che nessuna regola predefinita pulisce: «NETFLIX.COM» diventerebbe «Netflix» già con le regole.
    await c.post('/api/recurring', { merchant: 'Palestra Aurora', period: 'month', every: 1, amount_eur: -45_000, status: 'confirmed', next_date: today, auto_add: true });
    await cron();
    let v = await same(c, `/recurring?today=${today}`);
    const copy = (await expenses(c))[0];
    expect(copy).toMatchObject({ source: 'recurring', merchant: 'Palestra Aurora' });
    expect(sub(v, 'Palestra Aurora')).toMatchObject({ state: 'paid', last_id: copy.id, last_auto: true, replaced: null, per_month: -45_000, per_year: -540_000 });
    expect(v).toMatchObject({ per_month: -45_000, per_year: -540_000, checks: [] });
    const r = await c.post('/api/transactions', { amount: 46, currency: 'EUR', merchant: 'PALESTRA AURORA SRL', occurred_at: `${today}T10:00:00+08:00` });
    expect(r.json.replaced_auto).toBe(true);
    // Niente doppione: resta solo la spesa vera, con il nome dell'abbonamento (il testo della banca resta).
    expect((await expenses(c)).map((t) => t.id)).toEqual([r.json.id]);
    expect((await c.get(`/api/transactions/${r.json.id}`)).json).toMatchObject({ merchant: 'Palestra Aurora', merchant_raw: 'PALESTRA AURORA SRL', amount: -46_000 });
    v = await same(c, `/recurring?today=${today}`);
    expect(sub(v, 'Palestra Aurora')).toMatchObject({ state: 'paid', last_id: r.json.id, last_auto: false, replaced: today });
    expect(v.checks).toEqual([]);
    // Una spesa scritta a mano che non c'entra non dice niente.
    expect((await c.post('/api/transactions', { amount: 3, currency: 'EUR', merchant: 'Caffè', occurred_at: `${today}T11:00:00+08:00` })).json.replaced_auto).toBeUndefined();
  });

  it('dalla carta: «È il rinnovo di Cinema Pass?» per «CINEMA PASS 0042»; «Sì» unisce il nome anche per le prossime notifiche', async () => {
    const c = await guest();
    const url = await phone(c);
    await c.post('/api/transactions', { amount: 5.99, currency: 'EUR', merchant: 'Cinema Pass', occurred_at: `${local(-31)}T08:00:00+08:00` });
    await c.post('/api/recurring', { merchant: 'Cinema Pass', period: 'month', every: 1, amount_eur: -5_990, status: 'confirmed', next_date: local(), auto_add: false });
    // Il nome della banca diventa «Cinema Pass 0042» (maiuscole sistemate), non uguale a quello dell'abbonamento.
    await c.post(url, { title: 'Revolut', text: 'Hai pagato 5,99 EUR a CINEMA PASS 0042', posted_at: `${local()}T08:00:00+08:00` });
    let v = await same(c, `/recurring?today=${local()}`);
    const rec = sub(v, 'Cinema Pass').id;
    expect(sub(v, 'Cinema Pass').state).toBe('due');
    expect(v.checks).toEqual([{ id: rec, merchant: 'Cinema Pass', tx_id: expect.any(String), tx_merchant: 'Cinema Pass 0042', day: local(), amount_eur: -5_990, amount: -5_990, currency: 'EUR' }]);
    const tx = v.checks[0].tx_id;
    expect((await c.post(`/api/recurring/${rec}/link`, { tx_id: tx, answer: 'forse' })).status).toBe(400);
    expect((await c.post(`/api/recurring/${rec}/link`, { tx_id: tx, answer: 'yes' })).json).toEqual({ ok: true, merged: true, replaced: false });
    v = await same(c, `/recurring?today=${local()}`);
    expect(sub(v, 'Cinema Pass')).toMatchObject({ state: 'paid', last_id: tx, last_auto: false });
    expect(v.checks).toEqual([]);
    // La notifica dopo arriva già con il nome dell'abbonamento.
    await c.post(url, { title: 'Revolut', text: 'Hai pagato 6,49 EUR a CINEMA PASS 0042', posted_at: `${local(-3)}T08:00:00+08:00` });
    expect((await expenses(c)).filter((t) => t.merchant_raw === 'CINEMA PASS 0042').map((t) => t.merchant)).toEqual(['Cinema Pass', 'Cinema Pass']);
  });

  it('«No» non si richiede più; con importi diversi sotto lo stesso nome cambia solo quella spesa', async () => {
    const c = await guest();
    await c.post('/api/recurring', { merchant: 'Google Play Pass', period: 'month', every: 1, amount_eur: -4_990, status: 'confirmed', next_date: local(-2), auto_add: false });
    const add = async (amount: number, n: number) => (await c.post('/api/transactions', { amount, currency: 'EUR', merchant: 'GOOGLE PLAY', occurred_at: `${local(n)}T08:00:00+08:00` })).json.id;
    await add(49.99, -20); // app e giochi: importi diversi, non sono il rinnovo
    await add(19.99, -10);
    const first = await add(4.99, -2);
    let v = await same(c, `/recurring?today=${local()}`);
    const rec = sub(v, 'Google Play Pass').id;
    expect(v.checks.map((x: any) => x.tx_id)).toEqual([first]);
    expect((await c.post(`/api/recurring/${rec}/link`, { tx_id: first, answer: 'no' })).json).toEqual({ ok: true });
    expect((await c.post(`/api/recurring/${rec}/link`, { tx_id: first, answer: 'no' })).json).toEqual({ ok: true }); // due volte: una sola nella lista
    v = await same(c, `/recurring?today=${local()}`);
    expect(v.checks).toEqual([]);
    expect((await c.get('/api/backup/export?table=recurring&after=0&limit=10')).json.rows[0].rejected_tx).toBe(JSON.stringify([first]));
    // Il pagamento dopo è un'altra domanda: «Sì» rinomina solo quella spesa («Google Play» resta per le altre).
    const second = await add(4.99, 0);
    v = await same(c, `/recurring?today=${local()}`);
    expect(v.checks.map((x: any) => x.tx_id)).toEqual([second]);
    expect((await c.post(`/api/recurring/${rec}/link`, { tx_id: second, answer: 'yes' })).json).toEqual({ ok: true, merged: false, replaced: false });
    const names = (await expenses(c)).map((t) => [t.id, t.merchant]);
    expect(names.filter(([, m]) => m === 'Google Play Pass').map(([id]) => id)).toEqual([second]);
    expect(names.filter(([, m]) => m === 'Google Play')).toHaveLength(3);
    expect(sub(await same(c, `/recurring?today=${local()}`), 'Google Play Pass')).toMatchObject({ state: 'paid', last_id: second });
    // Il nome di un'altra spesa ricorrente non si unisce a questa.
    await c.post('/api/recurring', { merchant: 'iCloud', period: 'month', every: 1, amount_eur: -2_990, status: 'confirmed', next_date: local(10) });
    const icloud = await c.post('/api/transactions', { amount: 2.99, currency: 'EUR', merchant: 'iCloud', occurred_at: `${local()}T09:00:00+08:00` });
    expect((await c.post(`/api/recurring/${rec}/link`, { tx_id: icloud.json.id, answer: 'yes' })).status).toBe(409);
  });

  it('automatico: il rinnovo arrivato 8 giorni dopo la rata, confermato con «Sì», toglie la rata (niente doppione)', async () => {
    const c = await guest();
    await c.post('/api/recurring', { merchant: 'Palestra Aurora', period: 'month', every: 1, amount_eur: -45_000, status: 'confirmed', next_date: local(-8), auto_add: true });
    await cron();
    const real = (await c.post('/api/transactions', { amount: 45, currency: 'EUR', merchant: 'PALESTRA AURORA SRL', occurred_at: `${local()}T08:00:00+08:00` })).json;
    expect(real.replaced_auto).toBeUndefined(); // 8 giorni: troppo lontana per sostituirla da sola
    expect(await expenses(c)).toHaveLength(2);
    let v = await same(c, `/recurring?today=${local()}`);
    const rec = sub(v, 'Palestra Aurora').id;
    expect(sub(v, 'Palestra Aurora')).toMatchObject({ state: 'paid', last_auto: true });
    expect(v.checks).toEqual([expect.objectContaining({ id: rec, tx_id: real.id })]);
    expect((await c.post(`/api/recurring/${rec}/link`, { tx_id: real.id, answer: 'yes' })).json).toEqual({ ok: true, merged: true, replaced: true });
    expect((await expenses(c)).map((t) => [t.id, t.merchant])).toEqual([[real.id, 'Palestra Aurora']]);
    v = await same(c, `/recurring?today=${local()}`);
    expect(sub(v, 'Palestra Aurora')).toMatchObject({ state: 'paid', last_id: real.id, last_auto: false, replaced: local(-8) });
    expect(v.checks).toEqual([]);
  });
});
