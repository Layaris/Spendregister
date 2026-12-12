// Regressioni della sesta verifica (3 dic 2026, casi 308-351, docs/verifica-308-351.md). Un test per causa; le varianti
// con la stessa causa stanno nello stesso test. Worker e D1 locali, cambi fissi dei test. I casi solo dell'interfaccia
// (318, 323-327, 330, 340, 344, 350, 351) sono provati nel browser dal fascicolo (riproduci.sh), non qui.
import { describe, expect, it } from 'vitest';
import { runRestore, type Post } from '../../shared/restore';
import { BASE, balances, Client, exportFile, addFile, guest, items, own, phone, same } from './helpers';

const acc = async (c: Client, name: string, currency: string, initial: number) => (await c.post('/api/accounts', { name, currency, initial_balance: initial })).json.id as string;
const local = (n = 0) => new Date(Date.now() + 8 * 3600_000 + n * 86400_000).toISOString().slice(0, 10);
const cron = async () => expect((await fetch(`${BASE}/__scheduled?cron=0+1+*+*+*`)).status).toBe(200);
const rata = (c: Client, merchant: string, eur: number, extra: Record<string, unknown> = {}) =>
  c.post('/api/recurring', { merchant, period: 'month', every: 1, amount_eur: -eur * 1000, status: 'confirmed', next_date: local(), auto_add: true, ...extra });
const live = async (c: Client) => (await items(c)).filter((t) => !t.duplicate_of);
const subs = async (c: Client) => (await c.get(`/api/recurring?today=${local()}`)).json.confirmed as any[];

describe('verifica 3 dic (6) · ricevute con lo stesso riferimento della banca', () => {
  it.each([
    // 308: l'avviso «in attesa» non registra niente; la ricevuta contabilizzata con lo stesso RRN poi sì, una volta.
    ['308 avviso in attesa, poi ricevuta', ['Your card payment of 80.00 EUR at Tech Store is pending. RRN 805300192745', 'Card payment of 80.00 EUR at Tech Store completed. RRN 805300192745'], [-80_000]],
    // 309: due banche, stesso numero locale, acquisti diversi: due spese; la stessa ricevuta reinviata resta una.
    ['309 due banche, stesso numero', ['Hai pagato 35,00 EUR presso Cartoleria Riva. RRN 900100200300', 'Hai pagato 12,00 EUR presso Farmacia Lago. RRN 900100200300', 'Hai pagato 12,00 EUR presso Farmacia Lago. RRN 900100200300'], [-35_000, -12_000]],
    // D04 (audit del 10 dic): anche con lo stesso importo, un altro negozio è un altro acquisto; il reinvio resta uno.
    ['D04 due banche, stesso numero e stesso importo', ['Hai pagato 35,00 EUR presso Cartoleria Riva. RRN 900100200301', 'Hai pagato 35,00 EUR presso Farmacia Lago. RRN 900100200301', 'Hai pagato 35,00 EUR presso Farmacia Lago. RRN 900100200301', 'Hai pagato 35,00 EUR presso Cartoleria Riva. RRN 900100200301'], [-35_000, -35_000]],
    // Secondo giro: la lettura del telefono (importo nel corpo) sceglie un altro importo dello stesso testo; reinviata è la stessa.
    ['lettura del telefono con un altro importo, reinviata', ['Carta 1234: 12,00 EUR, cambio applicato su 35,00 EUR. RRN 900100200302', 'Carta 1234: 12,00 EUR, cambio applicato su 35,00 EUR. RRN 900100200302'], [-35_000], { amount: 35, currency: 'EUR', merchant: 'Farmacia Lago' }],
  ] as Array<[string, string[], number[], Record<string, unknown>?]>)('%s', async (_n, texts, want, extra) => {
    const c = await guest();
    const p = await phone(c);
    for (const [i, text] of texts.entries()) await c.post(p, { title: 'Banca', text, posted_at: `${local()}T1${i}:00:00+08:00`, v: '7', ...extra });
    expect((await live(c)).map((t) => t.amount).sort((a, b) => a - b)).toEqual([...want].sort((a, b) => a - b));
  });
});

describe('verifica 3 dic (6) · coda del comando iPhone (appendice)', () => {
  const rec = (ref: string, text: string) => `=====LEDGY=====\nledgy-q1\n${ref}\n${local()}T10:00:00+08:00\nBanca\n${text}\n`;
  // Audit del 12 dic 2026 (terzo giro): un pezzo illeggibile non blocca più il file. Non ha il segno o non ha testo,
  // quindi non diventerà mai una spesa, e prima toglieva «count» per sempre: i comandi v5-v7 non svuotavano il file e
  // ogni invio rimetteva in coda tutte le altre spese. Resta contato in `unreadable` (Altro › Cattura).
  it('diretto e coda con lo stesso codice: una spesa; un pezzo illeggibile non blocca il file e la v8 non lo tiene', async () => {
    const c = await guest();
    const p = await phone(c);
    await c.post(p, { title: 'Banca', text: 'Pagati 15,00 EUR a Bar Molo', ref: 'R-1', posted_at: `${local()}T10:00:00+08:00`, v: '8' });
    const rotto = '=====LEDGY=====\nledgy-q1\nR-9\n2026-12-01T10:00:00+08:00\nBanca\n';
    const file = rec('R-1', 'Pagati 15,00 EUR a Bar Molo') + rec('R-2', 'Pagati 9,00 EUR a Edicola') + rotto;
    const old = (await c.req('POST', `${p}/batch?v=7`, file, { 'content-type': 'text/plain' })).json;
    expect(old).toMatchObject({ count: 2, unreadable: 1 });
    expect(old.partial).toBeUndefined();
    const v8 = (await c.req('POST', `${p}/batch?v=8`, file, { 'content-type': 'text/plain' })).json;
    expect(v8).toMatchObject({ ok: '1', refs: ['R-1', 'R-2'], keep: '' });
    expect((await live(c)).map((t) => t.amount).sort((a, b) => a - b)).toEqual([-15_000, -9_000]);
  });
});

// Svuotamento con spese in coda (314): in tests/worker/routes.test.ts, con le varianti dell'audit del 10 dic (D27).

describe('verifica 3 dic (6) · abbonamenti', () => {
  it('316 · risposto «No» al rinnovo: il cron registra lo stesso la rata (420 €), e la pagina non conta quel pagamento', async () => {
    const c = await guest();
    const conto = await acc(c, 'Conto 316', 'EUR', 500);
    await rata(c, 'Circolo Faro', 40, { account_id: conto });
    const tx = (await c.post('/api/transactions', { amount: 40, currency: 'EUR', merchant: 'CIRCOLO FARO SRL', account_id: conto, occurred_at: `${local()} 08:00:00` })).json.id;
    const rec = (await subs(c)).find((r) => r.merchant === 'Circolo Faro');
    expect((await c.post(`/api/recurring/${rec.id}/link`, { tx_id: tx, answer: 'no' })).status).toBe(200);
    await cron();
    expect((await balances(c))['Conto 316']).toBe(420_000);
  });
  it('319 e 336 · la rata del conto Casa non è pagata da un acquisto omonimo su Ufficio; senza conto vale il principale', async () => {
    const c = await guest();
    const casa = await acc(c, 'Casa 319', 'EUR', 500);
    const ufficio = await acc(c, 'Ufficio 319', 'EUR', 500);
    await rata(c, 'Cinema Faro', 50, { account_id: casa });
    await c.post('/api/transactions', { amount: 50, currency: 'EUR', merchant: 'Cinema Faro', account_id: ufficio, occurred_at: `${local()} 08:00:00` });
    expect((await subs(c)).find((r) => r.merchant === 'Cinema Faro').state).not.toBe('paid');
    await cron();
    const b = await balances(c);
    expect([b['Casa 319'], b['Ufficio 319']]).toEqual([450_000, 450_000]);
  });
  it('320 · rata automatica con la prima data due giorni fa e nessuno storico: la pagina la dà da pagare a quella data', async () => {
    const c = await guest();
    await rata(c, 'Corso 320', 70, { next_date: local(-2) });
    const r = (await subs(c)).find((x) => x.merchant === 'Corso 320');
    expect(r.next_date).toBe(local(-2));
  });
  it('335 · un pagamento con il nome esatto di un altro abbonamento non sostituisce la rata di un nome simile', async () => {
    const c = await guest();
    const conto = await acc(c, 'Conto 335', 'EUR', 500);
    await rata(c, 'Netflix', 12, { account_id: conto, auto_add: false });
    await rata(c, 'Netflix Kids', 12, { account_id: conto });
    await cron();
    await c.post('/api/transactions', { amount: 12, currency: 'EUR', merchant: 'Netflix', account_id: conto, occurred_at: `${local()} 12:00:00` });
    expect((await live(c)).map((t) => t.merchant).sort()).toEqual(['Netflix', 'Netflix Kids']);
  });
  it('337 · unendo i nomi resta la rata confermata, anche se il nome scelto era quello di una proposta scartata', async () => {
    const c = await guest();
    await rata(c, 'Fibra Casa', 30);
    await c.post('/api/recurring', { merchant: 'FIBRA CASA SPA', period: 'month', every: 1, amount_eur: -30_000, status: 'dismissed' });
    await c.post('/api/merchants/merge', { into: 'FIBRA CASA SPA', names: ['Fibra Casa', 'FIBRA CASA SPA'] });
    const left = (await c.get(`/api/recurring?today=${local()}`)).json.confirmed as any[];
    expect(left.map((r) => [r.merchant, r.auto_add])).toEqual([['FIBRA CASA SPA', 1]]);
  });
  it.each([['lo stesso conto', false], ['un altro conto (carta cambiata)', true]])('D05 · «Sì» al rinnovo pagato da %s: pagato e collegato alla ricevuta, una spesa sola (audit del 10 dic)', async (_n, other) => {
    const c = await guest();
    const main = (await c.get('/api/bootstrap')).json.accounts[0].id;
    const second = await acc(c, 'Personale B', 'EUR', 100);
    await rata(c, 'Palestra Aurora', 45, { next_date: local(-8), account_id: main });
    await cron();
    const real = (await c.post('/api/transactions', { amount: 45, currency: 'EUR', merchant: 'PALESTRA AURORA SRL', account_id: other ? second : main, occurred_at: `${local()} 08:00:00` })).json.id;
    const check = (await c.get(`/api/recurring?today=${local()}`)).json.checks[0];
    expect(check.tx_id).toBe(real);
    expect((await c.post(`/api/recurring/${check.id}/link`, { tx_id: real, answer: 'yes' })).json).toMatchObject({ ok: true, replaced: true });
    await cron();
    const sub = (await subs(c)).find((r) => r.merchant === 'Palestra Aurora');
    expect([sub.state, sub.last_id]).toEqual(['paid', real]);
    expect((await live(c)).map((t) => t.amount)).toEqual([-45_000]);
  });
  it('343 · «Sì» al rinnovo non unisce i nomi per sempre se un pagamento con quel nome era stato rifiutato', async () => {
    const c = await guest();
    await rata(c, 'Palazzo Sport', 40, { auto_add: false });
    const no = (await c.post('/api/transactions', { amount: 40, currency: 'EUR', merchant: 'PALAZZO SPORT SRL', occurred_at: `${local(-20)} 08:00:00` })).json.id;
    const yes = (await c.post('/api/transactions', { amount: 40, currency: 'EUR', merchant: 'PALAZZO SPORT SRL', occurred_at: `${local()} 08:00:00` })).json.id;
    const rec = (await subs(c)).find((r) => r.merchant === 'Palazzo Sport');
    await c.post(`/api/recurring/${rec.id}/link`, { tx_id: no, answer: 'no' });
    await c.post(`/api/recurring/${rec.id}/link`, { tx_id: yes, answer: 'yes' });
    expect((await c.get('/api/merchants')).json.aliases).toEqual([]);
  });
});

describe('verifica 3 dic (6) · giroconti e spese divise', () => {
  it('338 · cambiare solo l’ora di un giroconto −65/+70 € tiene i due cambi salvati', async () => {
    const c = await guest();
    const a = await acc(c, 'SGD A 338', 'SGD', 0);
    const b = await acc(c, 'SGD B 338', 'SGD', 0);
    expect((await c.post('/api/backup/import/begin', { mode: 'merge', format: 'ledgy-backup', version: 1 })).status).toBe(200);
    const leg = (id: string, account: string, amount: number, eur: number) => ({
      id, type: 'transfer', account_id: account, amount, currency: 'SGD', amount_eur: eur, fx_rate: eur / amount, fx_date: '2026-11-20', occurred_at: '2026-11-20T10:00:00+08:00',
      occurred_utc: '2026-11-20T02:00:00Z', source: 'manual', status: 'confirmed', transfer_group: 'g338', created_at: '2026-11-20T02:00:00Z', updated_at: '2026-11-20T02:00:00Z',
    });
    expect((await c.post('/api/backup/import/chunk', { mode: 'merge', table: 'transactions', rows: [leg('t338-out', a, -100_000, -65_000), leg('t338-in', b, 100_000, 70_000)], maps: {} })).status).toBe(200);
    const out = (await items(c)).find((t) => t.amount === -100_000);
    expect((await c.put(`/api/transactions/${out.id}`, { occurred_at: '2026-11-20 11:30:00' })).status).toBe(200);
    expect((await items(c)).map((t) => t.amount_eur).sort((x, y) => x - y)).toEqual([-65_000, 70_000]);
  });
  it('339 · eliminando insieme le ultime due quote di più ricevute ogni copia torna una spesa a sé', async () => {
    const c = await guest();
    const p = await phone(c);
    const n = 6;
    for (let i = 0; i < n; i++) {
      for (const m of ['00', '03']) await c.post(p, { title: 'Banca', text: `Hai pagato 138,00 EUR presso Mobili ${i}`, posted_at: `${local()}T1${i}:${m}:00+08:00` });
    }
    const heads = (await items(c)).filter((t) => !t.duplicate_of);
    const parts = (await Promise.all(heads.map((h) => c.post(`/api/transactions/${h.id}/split`, { parts: [{ amount: 100 }, { amount: 38 }] })))).flatMap((r) => r.json.ids as string[]);
    await Promise.all(parts.map((id) => c.del(`/api/transactions/${id}`)));
    const left = await items(c);
    expect(left.map((t) => [t.amount, t.duplicate_of ?? null])).toEqual(Array(n).fill([-138_000, null]));
  });
  it.each([0, 1])('347 · riunendo le quote il campione della carta (quota %i) non resta sulla spesa intera né su una riga tolta', async (k) => {
    const c = await guest();
    const t = (await c.post('/api/transactions', { amount: 100, currency: 'SGD', merchant: 'Negozio 347', occurred_at: `${local()} 10:00:00` })).json.id;
    await c.put(`/api/transactions/${t}`, { card: 'Visa 347' });
    const ids = (await c.post(`/api/transactions/${t}/split`, { parts: [{ amount: 60 }, { amount: 40 }] })).json.ids as string[];
    expect((await c.post('/api/cards/calibrate', { tx_id: ids[k], charged: k ? 27.3 : 40.95, currency: 'EUR' })).status).toBe(200);
    expect((await c.post(`/api/transactions/${ids[0]}/unsplit`)).status).toBe(200);
    expect((await c.get(`/api/transactions/${ids[0]}`)).json.card_fx?.sample_tx_id ?? null).toBeNull();
  });
  it('346 · un importo ambiguo non si chiude dividendolo; la correzione esplicita dell’importo lo chiude', async () => {
    const c = await guest();
    const p = await phone(c);
    await c.post(p, { title: 'Banca', text: 'Pembayaran 1.234 EUR di Toko Kayu berhasil', posted_at: `${local()}T10:00:00+08:00` });
    const t = (await items(c))[0];
    expect(t.review_reason).toContain('Separatore ambiguo');
    const k = await own(c);
    expect((await c.post(`/api/transactions/${t.id}/split`, { parts: [{ amount: 1233, category_id: k.cat_home }, { amount: 1, category_id: k.cat_home }] })).status).toBe(400);
    await c.put(`/api/transactions/${t.id}`, { amount: 1.23 });
    await c.post(`/api/transactions/${t.id}/confirm`, { category_id: k.cat_home });
    const after = (await items(c))[0];
    expect([after.status, after.review_reason ?? null]).toEqual(['confirmed', null]);
  });
});

describe('verifica 3 dic (6) · categorie e conti da rivedere', () => {
  it('341 · scegliere solo la categoria non approva il conto archiviato di ripiego', async () => {
    const c = await guest();
    const vecchio = await acc(c, 'Vecchio 341', 'EUR', 0);
    await c.post('/api/rules', { name: 'Bar 341', definition: { conditions: [{ field: 'merchant', op: 'equals', value: 'Bar 341' }], actions: { account_id: vecchio } } });
    await c.put(`/api/accounts/${vecchio}`, { archived: true });
    const id = (await c.post('/api/transactions', { amount: 60, currency: 'EUR', merchant: 'Bar 341' })).json.id;
    const k = await own(c);
    await c.post(`/api/transactions/${id}/confirm`, { category_id: k.cat_home });
    await c.post('/api/transactions/recategorize', { merchant: 'Bar 341', category_id: k.cat_home });
    const t = (await c.get(`/api/transactions/${id}`)).json;
    expect([t.status, t.review_reason]).toEqual(['review', expect.stringContaining('archiviato')]);
  });
  it('348 · una regola predefinita non dà a un rimborso una categoria di spesa', async () => {
    const c = await guest();
    const id = (await c.post('/api/transactions', { type: 'income', amount: 12, currency: 'EUR', merchant: 'Spotify' })).json.id;
    const t = (await c.get(`/api/transactions/${id}`)).json;
    const cats = (await c.get('/api/bootstrap')).json.categories as any[];
    const kind = cats.find((x) => x.id === t.category_id)?.kind ?? null;
    expect(kind === null || kind === 'income').toBe(true);
  });
  it('349 · separare «Emporio%20Isola» toglie quel nome e non «Emporio Isola»', async () => {
    const c = await guest();
    await c.post('/api/merchants/merge', { into: 'Negozio A', names: ['Emporio%20Isola'] });
    await c.post('/api/merchants/merge', { into: 'Negozio B', names: ['Emporio Isola'] });
    expect((await c.del(`/api/merchants/alias/${encodeURIComponent('emporio%20isola')}`)).json.deleted).toBe(1);
    expect((await c.get('/api/merchants')).json.aliases.map((a: any) => a.alias)).toEqual(['emporio isola']);
  });
});

describe('verifica 3 dic (6) · paesi e viaggi', () => {
  it('328 · due viaggi omonimi negli stessi giorni in paesi diversi restano due', async () => {
    const c = await guest();
    await c.post('/api/trips', { name: 'Sopralluogo', start_date: local(), end_date: local(), country: 'TH' });
    await c.post('/api/trips', { name: 'Sopralluogo', start_date: local(), end_date: local(), country: 'MY' });
    expect((await c.get('/api/trips')).json.items.map((t: any) => t.country).sort()).toEqual(['MY', 'TH']);
  });
  it('345 · una spesa divisa in tre categorie è un pagamento solo, non un soggiorno', async () => {
    const c = await guest();
    for (let i = 1; i <= 4; i++) await c.post('/api/transactions', { amount: 10, currency: 'EUR', merchant: `Bar ${i}`, occurred_at: `${local(-10 - i)} 10:00:00` });
    const t = (await c.post('/api/transactions', { amount: 90, currency: 'SGD', merchant: 'Hawker 345', occurred_at: `${local(-2)} 12:00:00`, country: 'SG' })).json.id;
    await c.put(`/api/transactions/${t}`, { country: 'SG' });
    await c.post(`/api/transactions/${t}/split`, { parts: [{ amount: 30 }, { amount: 25 }, { amount: 35 }] });
    const sg = (await c.get(`/api/stats/countries?from=${local(-30)}&to=${local(1)}`)).json.countries.find((x: any) => x.country === 'SG');
    expect([sg.count, sg.stays]).toEqual([1, []]);
  });
});

describe('verifica 3 dic (6) · regole sullo storico (331)', () => {
  it('una regola che cambia solo la natura la applica anche allo storico', async () => {
    const c = await guest();
    const id = (await c.post('/api/transactions', { amount: 20, currency: 'EUR', merchant: 'Libreria 331', nature: 'need' })).json.id;
    const r = (await c.post('/api/rules', { name: 'Libreria 331', definition: { conditions: [{ field: 'merchant', op: 'equals', value: 'Libreria 331' }], actions: { nature: 'want' } } })).json;
    const rule = (await c.get('/api/rules')).json.items.find((x: any) => x.id === r.id);
    for (let after: number | null = 0; after != null;) after = (await c.post(`/api/rules/${r.id}/apply`, { after, version: rule.updated_at })).json.next;
    expect((await c.get(`/api/transactions/${id}`)).json.nature).toBe('want');
  });
});

describe('verifica 3 dic (6) · unione di archivi (315, 333)', () => {
  it.each(['unione', 'backup'])('329 · stessa ricevuta (stesso RRN) nei due profili, %s: un addebito da 80 € (420 €); ricevute diverse restano due', async (way) => {
    const text = (rrn: string) => `Hai pagato 80,00 EUR presso Elettronica Nord. RRN ${rrn}`;
    const owner = await guest();
    const email = `v6-329-${way}-${Date.now()}@example.com`;
    expect((await owner.post('/api/register', { email, password: 'password-329-ok', choice: 'keep' })).status).toBe(201);
    const conto = await acc(owner, 'Banca 329', 'EUR', 500);
    await owner.put(`/api/accounts/${conto}`, { is_default: true });
    const po = await phone(owner);
    await owner.post(po, { title: 'Banca', text: text('329000111222'), posted_at: `${local()}T10:00:00+08:00` });
    const g = await guest();
    const pg = await phone(g);
    await g.post(pg, { title: 'Banca', text: text('329000111222'), posted_at: `${local()}T10:05:00+08:00` });
    await g.post(pg, { title: 'Banca', text: text('329999888777'), posted_at: `${local()}T11:00:00+08:00` });
    if (way === 'unione') expect((await g.post('/api/login', { email, password: 'password-329-ok', choice: 'merge' })).status).toBe(200);
    else await addFile(owner, await exportFile(g));
    const who = way === 'unione' ? g : owner;
    expect((await live(who)).map((t) => t.amount)).toEqual([-80_000, -80_000]);
  });
  // Audit dell'11 dic 2026: il movimento del file che l'account aveva già con lo stesso id esterno non si riscrive, e
  // chi lo nomina deve puntare alla riga già presente. Notifiche e campione del ricarico della carta non lo facevano:
  // restavano attaccati a un id che non esiste e in Cattura la spesa collegata spariva.
  it('«Aggiungi»: la notifica del file resta attaccata al movimento che l’account aveva già', async () => {
    const code = `aggiungi-11dic-${Date.now()}`;
    const a = await guest();
    const tx = (await a.post('/api/transactions', { amount: 42, currency: 'EUR', merchant: 'Ferramenta Nord', client_id: code })).json.id;
    const file = await exportFile(a);
    file.tables.captures = [{ id: `cap-${code}`, device_id: null, received_at: new Date().toISOString(), posted_at: null, app: null,
      title: 'Banca', text: 'Hai pagato 42,00 EUR presso Ferramenta Nord', hint: null, hash: `h-${code}`, status: 'created', detail: null, transaction_id: tx }];
    const b = await guest();
    await b.post('/api/transactions', { amount: 42, currency: 'EUR', merchant: 'Ferramenta Nord', client_id: code });
    await addFile(b, file);
    const cap = ((await b.get('/api/capture/captures')).json.items as any[]).find((x) => x.hash === `h-${code}`);
    expect(cap.tx_merchant).toBe('Ferramenta Nord');
  });
  it('315 · un conto archiviato omonimo non assorbe il conto attivo del file', async () => {
    const a = await guest();
    await acc(a, 'Fondo viaggi', 'EUR', 500);
    const b = await guest();
    const old = await acc(b, 'Fondo viaggi', 'EUR', 0);
    await b.put(`/api/accounts/${old}`, { archived: true });
    await addFile(b, await exportFile(a));
    expect((await balances(b))['Fondo viaggi']).toBe(500_000);
  });
  it('333 · la spesa è intera nell’account e divisa nel file: aggiungendo il file resta un pagamento da 100 €', async () => {
    const a = await guest();
    const t = (await a.post('/api/transactions', { amount: 100, currency: 'EUR', merchant: 'Ottica 333', occurred_at: `${local()} 10:00:00` })).json.id;
    const intero = await exportFile(a);
    await a.post(`/api/transactions/${t}/split`, { parts: [{ amount: 60 }, { amount: 40 }] });
    const diviso = await exportFile(a);
    // Come «Sostituisci» col primo file: lo stesso id, la spesa di nuovo intera e la quota da 40 € che non c'è più.
    expect((await a.post('/api/account/wipe-transactions', { confirm: 'SVUOTA' })).status).toBe(200);
    await addFile(a, intero);
    await addFile(a, diviso);
    expect((await live(a)).reduce((s, x) => s + x.amount_eur, 0)).toBe(-100_000);
  });
});

describe('revisione del 6 dic · valori non validi mandati all’API', () => {
  it('valori non validi dal browser: errore chiaro, mai tutto lo storico né una spesa diventata spostamento', async () => {
    const c = await guest();
    const ids: string[] = [];
    for (const m of ['Uno', 'Due', 'Tre']) ids.push((await c.post('/api/transactions', { amount: 5, merchant: m })).json.id);
    // «LIMIT -1» per SQLite vuol dire tutte le righe: un limite negativo vale il minimo, sul server e sulla copia.
    expect((await c.get('/api/transactions?limit=-1')).json.items).toHaveLength(1);
    await same(c, '/transactions?limit=-1&offset=-2');
    for (const bad of [{ type: 'transfer' }, { type: 'boh' }, { nature: 'boh' }, { labels: 'Cena' }, { note: { a: 1 } }]) {
      expect((await c.put(`/api/transactions/${ids[0]}`, bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await c.post('/api/transactions', { amount: 5, merchant: 'Quattro', labels: [1] })).status).toBe(400);
    expect((await c.get(`/api/transactions/${ids[0]}`)).json.type).toBe('expense');
  });

  it('altri valori non validi (date impossibili, gruppi, regole, lettori, corpo non oggetto): 400 e dati come prima', async () => {
    const c = await guest();
    const o = await own(c);
    const rule = (nature: unknown, actions?: unknown) => ({ name: 'Regola rotta', definition: { conditions: [{ field: 'merchant', op: 'contains', value: 'x' }], actions: actions === undefined ? { nature } : actions } });
    await c.post('/api/recurring', { new: true, merchant: 'Palestra rev', period: 'month', every: 1, amount_eur: -30_000, next_date: '2026-12-20' });
    const sub = (await c.get('/api/recurring?today=2026-12-06')).json.confirmed[0];
    const tx = (await c.post('/api/transactions', { amount: 30, merchant: 'Rev da dividere', category_id: o.cat_food })).json.id;
    const tries: Array<[string, string, unknown?]> = [
      ['GET', '/api/fx?currency=SGD&date=2026-12-05.esempio.test'],
      ['GET', '/api/stats?from=abc&to=def'],
      ['GET', '/api/stats/fees?from=2026-13-40&to=2026-14-01'],
      ['GET', '/api/stats/countries?from=2026-13-40&to=2026-14-01'],
      ['POST', '/api/transactions', null],
      ['POST', '/api/accounts', { name: 5 }],
      ['POST', '/api/categories', { name: 'Con natura', nature: 'boh' }],
      // Un gruppo sotto sé stesso, o un gruppo con sottocategorie sotto un altro: sparivano dalle scelte.
      ['PUT', `/api/categories/${o.cat_food}`, { parent_id: o.cat_food }],
      ['PUT', `/api/categories/${o.cat_food}`, { parent_id: o.cat_shop }],
      // Una natura sconosciuta nella regola faceva rifiutare al database ogni spesa che la regola prendeva.
      ['POST', '/api/rules', rule('boh')],
      ['POST', '/api/rules', rule(null, null)],
      ['POST', '/api/trips', { name: 'Viaggio', start_date: '2026-02-31', end_date: '2026-03-02' }],
      ['PUT', `/api/recurring/${sub.id}`, { next_date: '2026-02-31' }],
      ['POST', '/api/capture/parsers', { name: 'Banca', app: 'banca', pattern: '(?<amount>\\d+)', direction: 'boh' }],
      ['POST', '/api/merchants/merge', { into: 'A', names: 'B' }],
      ['POST', '/api/cards/rename', { from: 5 }],
      // Un oggetto, un numero o un elenco al posto di un codice, di una valuta o di una lista (prova a tappeto del 7 dic):
      // il database o il codice si fermavano con un errore interno.
      ['POST', '/api/transactions', { amount: 5, currency: 5 }],
      ['POST', '/api/transactions', { amount: 5, account_id: {} }],
      ['PUT', `/api/transactions/${tx}`, { category_id: [1] }],
      ['POST', '/api/transactions/recategorize', { merchant: 5, category_id: o.cat_food }],
      ['POST', `/api/transactions/${tx}/split`, { parts: 5 }],
      ['POST', `/api/transactions/${tx}/split`, { parts: [null] }],
      ['POST', `/api/transactions/${tx}/confirm`, { category_id: {} }],
      ['PUT', '/api/budgets', { category_id: {}, amount: 100 }],
      ['POST', `/api/accounts/${o.acc_cash}/adjust`, { balance: 10, currency: 5 }],
      ['POST', '/api/recurring', { merchant: 'Altra rev', period: 'month', every: 1, amount_eur: -5000, category_id: {} }],
      ['PUT', `/api/recurring/${sub.id}`, { account_id: {} }],
      ['POST', '/api/import/wallet/start', { accounts: 5 }],
      ['POST', '/api/backup/import/chunk', { mode: 'merge', table: 'labels', rows: [null] }],
    ];
    for (const [method, path, json] of tries) expect((await c.req(method, path, json)).status, `${method} ${path} ${JSON.stringify(json ?? '')}`).toBe(400);
    // Dal telefono (8 dic): un corpo che non è una notifica è un errore subito, non una richiesta in coda che si riprova;
    // un oggetto al posto del titolo non ferma la spesa.
    const p = await phone(c);
    expect((await c.req('POST', p, 'null', { 'content-type': 'application/json' })).status).toBe(400);
    expect((await c.post(p, { title: { a: 1 }, text: 'Hai pagato 15,00 EUR presso Bar Rev' })).json.transaction_id).toBeTruthy();
    // Codice di recupero che non è un testo: «codice errato», non un errore interno.
    const reg = new Client('10.96.0.8');
    await reg.post('/api/guest');
    await reg.post('/api/register', { email: 'rev8dic@example.com', password: 'password-di-prova-123' });
    await reg.post('/api/recovery-code', { password: 'password-di-prova-123' });
    expect((await new Client('10.96.0.9').post('/api/password/recover', { email: 'rev8dic@example.com', code: 123456, password: 'nuova-password-123' })).status).toBe(401);
    const cats = (await c.get('/api/categories')).json.items;
    expect(cats.find((k: any) => k.id === o.cat_food)).toMatchObject({ parent_id: null, archived: 0 });
    expect(cats.find((k: any) => k.id === o.cat_food_bar).parent_id).toBe(o.cat_food);
    expect((await c.get('/api/recurring?today=2026-12-06')).status).toBe(200);
    // Conto e categoria vuoti valgono «nessuno»: la spesa si salva sul conto principale.
    expect((await c.post('/api/transactions', { amount: 5, merchant: 'Rev conto vuoto', account_id: '', category_id: '' })).status).toBe(201);
    expect((await c.get(`/api/transactions/${tx}`)).json).toMatchObject({ category_id: o.cat_food, split_group: null });
  });

  // D1 rifiuta i modelli LIKE oltre 50 byte: il testo dell'utente si confronta con instr o «=», mai con LIKE.
  it('testi lunghi nei confronti: regola su un negozio dal nome lungo, codice del modulo e conto di Wallet', async () => {
    const c = await guest();
    const o = await own(c);
    const name = 'PT Gojek Indonesia Tokopedia Goto Financial Services Jakarta Selatan';
    await c.post('/api/transactions', { amount: 12, merchant: name, category_id: o.cat_shop });
    for (const [op, value] of [['equals', name], ['starts', name.slice(0, 55)], ['contains', name.slice(3)]]) {
      const r = await c.post('/api/rules/preview', { definition: { conditions: [{ field: 'merchant', op, value }], actions: { category_id: o.cat_food } } });
      expect([r.status, r.json.matched], op).toEqual([200, 1]);
    }
    const account = { name: 'Rev conto lungo', currency: 'EUR', client_id: 'c'.repeat(64) };
    const first = await c.post('/api/accounts', account);
    expect(first.status).toBe(201);
    expect((await c.post('/api/accounts', account)).json).toMatchObject({ id: first.json.id, repeated: true });
    const wallet = { accounts: [{ id: `-Account_${'w'.repeat(36)}`, name: 'Rev Wallet lungo', currency: 'EUR', target: 'new' }] };
    const start = await c.post('/api/import/wallet/start', wallet);
    expect(start.status).toBe(200);
    expect((await c.post('/api/import/wallet/start', wallet)).json.accounts).toEqual(start.json.accounts);
  });

  // Vuota, non JSON, con le fasce o le scelte del tipo sbagliato: le ultime tre facevano fallire il blocco del backup (500).
  it.each(['{}', '{non è json', '{"bands":5}', '{"actions":{"ask":7}}'])('una regola rovinata arrivata da un backup (%s) non si applica e non blocca le spese nuove', async (definition) => {
    const c = await guest();
    const now = new Date().toISOString();
    await addFile(c, { tables: { rules: [{ id: 'rule_rotta', name: 'Rotta', enabled: 1, priority: 1, definition, created_at: now, updated_at: now }] } });
    expect((await c.post('/api/transactions', { amount: 5, merchant: 'Dopo la regola rotta' })).status).toBe(201);
  });

  it('regola rovinata che nomina la categoria eliminata e numeri non interi nelle richieste: mai un errore del server', async () => {
    const c = await guest();
    const o = await own(c);
    const now = new Date().toISOString();
    // Non è JSON ma contiene l'id: l'eliminazione provava a leggerla e falliva con un 500.
    await addFile(c, { tables: { rules: [{ id: 'rule_rotta_cat', name: 'Rotta', enabled: 1, priority: 1, definition: `{"actions":{"category_id":"${o.cat_shop}"`, created_at: now, updated_at: now }] } });
    // Mai dentro una categoria dell'altro tipo: le spese diventerebbero entrate per le statistiche.
    expect((await c.del(`/api/categories/${o.cat_shop}?into=${o.cat_income_salary}`)).status).toBe(400);
    expect((await c.del(`/api/categories/${o.cat_shop}`)).status).toBe(200);
    // «LIMIT 1.5» è un errore per SQLite; «new Array(2.5)» per JavaScript.
    expect((await c.get('/api/sync/full?table=categories&limit=1.5')).status).toBe(200);
    expect((await same(c, '/stats/months?months=2.5')).months).toHaveLength(2);
    const tx = await c.post('/api/transactions', { amount: 3, merchant: 'Etichetta lunga', labels: ['x'.repeat(5000)] });
    expect((await c.get(`/api/transactions/${tx.json.id}`)).json.labels).toEqual(['x'.repeat(60)]);
  });

  it('la password chiesta per conferma ha il limite di tentativi dell’accesso', async () => {
    const c = await guest();
    expect((await c.post('/api/register', { email: `rev-pw-${Date.now()}@example.com`, password: 'password-giusta-1', choice: 'keep' })).status).toBe(201);
    for (let i = 0; i < 10; i++) expect((await c.put('/api/password', { current: `sbagliata-${i}`, next: 'password-nuova-1' })).status).toBe(400);
    // Dopo dieci errori non si prova più per un quarto d'ora, nemmeno con quella giusta: una sessione aperta non basta
    // a indovinare la password a tentativi (cambio password, codice di recupero, eliminazione dell'account).
    expect((await c.put('/api/password', { current: 'password-giusta-1', next: 'password-nuova-1' })).status).toBe(429);
    expect((await c.post('/api/recovery-code', { password: 'password-giusta-1' })).status).toBe(429);
  });
});

describe('revisione dell’8 dic · categorie iniziali arrivate da un altro profilo', () => {
  const poster = (c: Client): Post => (async (path: string, json: unknown) => {
    const r = await c.post(`/api${path}`, json);
    if (r.status !== 200) throw Object.assign(new Error(r.json?.error ?? `HTTP ${r.status}`), { status: r.status, data: r.json });
    return r.json;
  }) as Post;
  // Le categorie iniziali hanno l'id col suffisso del profilo in cui sono nate: in questi due casi non è quello dell'account.
  const fromBackup = async () => {
    const [a, b] = [await guest(), await guest()];
    await runRestore((await exportFile(a)) as any, (await exportFile(b)) as any, poster(b));
    return b;
  };
  const fromGuest = async () => {
    const email = `rev8-${Date.now()}@example.com`;
    expect((await (await guest()).post('/api/register', { email, password: 'password-prova-1', choice: 'keep' })).status).toBe(201);
    const g = await guest();
    await g.post('/api/transactions', { amount: 7, currency: 'EUR', merchant: 'Solo questa' });
    expect((await g.post('/api/login', { email, password: 'password-prova-1', choice: 'replace' })).status).toBe(200);
    return g;
  };

  it.each([
    ['«Sostituisci» col backup di un altro profilo', fromBackup],
    ['accesso con i dati dell’ospite al posto di quelli dell’account', fromGuest],
  ] as Array<[string, () => Promise<Client>]>)('%s: parole chiave, prelievi e commissioni funzionano ancora', async (_n, make) => {
    const c = await make();
    const o = await own(c);
    expect(o.cat_fin_atm).not.toBe(`cat_fin_atm~${(await c.get('/api/me')).json.id}`);
    // Parole chiave: la categoria si trova anche se il suo id porta un altro suffisso.
    const kw = await c.post('/api/transactions', { amount: 30, currency: 'EUR', merchant: 'Ristorante da Mario' });
    expect((await c.get(`/api/transactions/${kw.json.id}`)).json.category_id).toBe(o.cat_food_restaurant);
    // Prelievo: resta uno spostamento verso i contanti, non una spesa da rivedere.
    await c.post(await phone(c), { title: '💳 Cash withdrawal', text: '💳 Cash withdrawal\n\n1,000,000.00 IDR | ATM BCA CANGGU | Cash withdrawal' });
    expect((await items(c)).filter((t) => t.type === 'transfer').map((t) => t.amount).sort((x, y) => x - y)).toEqual([-1_000_000_000, 1_000_000_000]);
    // Commissioni: contate nei costi bancari e nell'avviso, dal server e dalla copia sul telefono.
    await c.post('/api/transactions', { amount: 2, currency: 'EUR', merchant: 'Commissione bancaria' });
    expect((await same(c, '/stats/fees?from=2000-01-01&to=2100-01-01')).fees).toBe(2000);
    expect((await same(c, `/insights?today=${local()}`)).alerts.map((a: any) => a.kind)).toContain('fees');
  });

  it('le rate automatiche passate da due profili (id con due suffissi) vengono ancora registrate alla loro data', async () => {
    const a = await guest();
    await rata(a, 'Palestra Due Profili', 30);
    // Una seconda rata negli stessi giorni: registrandola si guardano le rate vicine, e lì serviva l'id lungo.
    await rata(a, 'Rivista Due Profili', 9);
    const [b, c] = [await guest(), await guest()];
    await runRestore((await exportFile(a)) as any, (await exportFile(b)) as any, poster(b));
    await runRestore((await exportFile(b)) as any, (await exportFile(c)) as any, poster(c));
    expect((await subs(c))[0].id.split('~')).toHaveLength(3);
    await cron();
    expect((await live(c)).filter((t) => /Due Profili/.test(t.merchant)).map((t) => t.amount).sort((x, y) => x - y)).toEqual([-30_000, -9_000]);
  });
});

describe('revisione dell’8 dic · categoria chiesta all’AI', () => {
  it('per un’entrata senza cambio (zero euro) propone una categoria di entrata, non di spesa', async () => {
    const c = await guest();
    await c.put('/api/ai', { gemini_key: 'gemini-ok' });
    const id = (await c.post('/api/transactions', { type: 'income', amount: 5000, currency: 'THB', merchant: 'Cliente Sconosciuto Xyz' })).json.id;
    expect((await c.get(`/api/transactions/${id}`)).json).toMatchObject({ type: 'income', amount_eur: 0 });
    const r = await c.post(`/api/transactions/${id}/ai`);
    const kinds = Object.fromEntries((await c.get('/api/bootstrap')).json.categories.map((x: any) => [x.id, x.kind]));
    expect(kinds[r.json.category_id]).toBe('income');
  });
});

describe('audit del 12 dic 2026, terzo giro · backup e unione dell’ospite', () => {
  const poster = (c: Client): Post => (async (path: string, json: unknown) => {
    const r = await c.post(`/api${path}`, json);
    if (r.status !== 200) throw Object.assign(new Error(r.json?.error ?? `HTTP ${r.status}`), { status: r.status, data: r.json });
    return r.json;
  }) as Post;

  // `devices.token_hash` è unico su tutto il database: ripristinando il backup di un profilo che esiste ancora, il
  // telefono veniva scartato in silenzio (INSERT OR IGNORE) e le notifiche del file restavano senza telefono.
  it('un telefono del backup entra anche se il suo indirizzo è ancora in uso altrove', async () => {
    const a = await guest('10.113.0.1');
    const url = await phone(a);
    expect((await a.post(url, { title: 'Jago', text: 'Pembayaran Rp 85.000 di WARUNG X', posted_at: '2026-11-04T12:30:00+08:00' })).status).toBe(200);
    const b = await guest('10.113.0.2');
    await runRestore((await exportFile(a)) as any, (await exportFile(b)) as any, poster(b));
    const file = (await exportFile(b)) as any;
    expect(file.tables.devices).toHaveLength(1);
    expect(file.tables.captures[0].device_id).toBe(file.tables.devices[0].id);
    expect((await b.get('/api/capture/devices')).json.devices ?? (await b.get('/api/capture/devices')).json).toBeTruthy();
    // L'indirizzo del profilo di partenza resta suo e continua a funzionare.
    expect((await a.post(url, { title: 'Jago', text: 'Pembayaran Rp 12.000 di WARUNG Y', posted_at: '2026-11-05T12:30:00+08:00' })).status).toBe(200);
  });

  // Le quote di una spesa divisa il cui originale l'account ha già restano all'ospite e si cancellano con lui, ma le
  // loro voci di viaggio erano già passate all'account: restava una riga che punta a un movimento inesistente.
  it('l’unione dell’ospite non lascia voci di viaggio senza movimento', async () => {
    const ext = `wallet:dupe-${Date.now()}`;
    const tx = async (c: Client) => {
      expect((await c.post('/api/backup/import/begin', { mode: 'merge', format: 'ledgy-backup', version: 1 })).status).toBe(200);
      const id = `tx_${Math.random().toString(36).slice(2, 10)}`;
      expect((await c.post('/api/backup/import/chunk', { mode: 'merge', table: 'transactions', rows: [{
        id, type: 'expense', amount: -100_000, currency: 'EUR', amount_eur: -100_000, fx_rate: 1, occurred_at: '2026-10-05T10:00:00+08:00',
        occurred_utc: '2026-10-05T02:00:00.000Z', merchant: 'Cena condivisa', source: 'wallet', status: 'confirmed', external_id: ext,
        created_at: '2026-10-05T02:00:00.000Z', updated_at: '2026-10-05T02:00:00.000Z' }] })).status).toBe(200);
      return (await items(c)).find((x) => x.merchant === 'Cena condivisa')!.id as string;
    };
    const acct = new Client('10.113.0.3');
    const email = `t3-${Date.now()}@example.com`;
    expect((await acct.post('/api/register', { email, password: 'password-lunghissima' })).status).toBeLessThan(300);
    await tx(acct);

    const g = await guest('10.113.0.4');
    const mine = await tx(g);
    expect((await g.post(`/api/transactions/${mine}/split`, { parts: [{ amount: 40 }, { amount: 60 }] })).status).toBe(200);
    const trip = (await g.post('/api/trips', { name: 'Viaggio quote', place: 'Bali', start_date: '2026-10-01', end_date: '2026-10-10' })).json;
    for (const q of (await items(g)).filter((x) => x.split_group)) expect((await g.put(`/api/trips/of/${q.id}`, { trip_id: trip.id })).status).toBe(200);
    expect((await g.post('/api/login', { email, password: 'password-lunghissima', choice: 'merge' })).status).toBe(200);

    const file = (await exportFile(g)) as any;
    const ids = new Set(file.tables.transactions.map((x: any) => x.id));
    expect(file.tables.trip_items.filter((x: any) => !ids.has(x.transaction_id))).toEqual([]);
  });
});
