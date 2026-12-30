// Test d'integrazione: il vero Worker con D1 locale e tassi fissi (IDR 0.00005, SGD 0.7).
// I test sono in ordine e condividono il database. Il database parte con qualche ospite e account
// creati "a gennaio" (vedi server.ts), per la pulizia notturna.
import { beforeAll, describe, expect, it } from 'vitest';
import { suggestPattern } from '../../shared/notification';
import { AI_PORT, OLD, TEST_DB_DOWN, V1_CATEGORIES } from './server';
import { LOCAL_TABLES, LocalDb } from '../../shared/local';
import { RESTORE_ORDER, runRestore, type Post } from '../../shared/restore';
import { BASE, Client, exportFile, guest as newGuest } from './helpers';

const EMAIL = 'anna@example.com';
const PASSWORD = 'password-di-prova-123';
const NEW_PASSWORD = 'nuova-password-sicura-456';


const me = new Client();
let deviceUrl = '';
// Le categorie e i conti iniziali di ogni account hanno il suffisso dell'account (cat_food~usr_…).
const own: Record<string, string> = {};
const C = (base: string) => own[base] ?? `${base}?`;
async function loadOwn(c: Client, into: Record<string, string>) {
  const b = (await c.get('/api/bootstrap')).json;
  for (const x of [...b.categories, ...b.accounts]) into[x.id.split('~')[0]] = x.id;
}
let device2Url = '';
const ids: Record<string, string> = {};

async function capture(url: string, payload: unknown, type: 'json' | 'form' | 'text' = 'json') {
  const path = url.replace(BASE, '');
  if (type === 'form') return me.req('POST', path, new URLSearchParams(payload as Record<string, string>));
  if (type === 'text') return me.req('POST', path, payload as string, { 'content-type': 'text/plain' });
  return me.post(path, payload);
}

async function tx(id: string) {
  return (await me.get(`/api/transactions/${id}`)).json;
}

async function newDevice(c: Client) {
  return (await c.post('/api/capture/devices', { name: 'Telefono', platform: 'ios', method: 'shortcut' })).json.url.replace(BASE, '') as string;
}
const count = async (c: Client, q = '') => (await c.get(`/api/transactions?limit=500${q}`)).json.items.length as number;

describe('uso senza account', () => {
  let guest: Client;
  let guestPhone = '';
  it('senza sessione si usa subito l’app come ospite', async () => {
    const c = new Client('10.20.0.1');
    expect((await c.get('/api/bootstrap')).status).toBe(401);
    expect((await c.post('/api/guest')).status).toBe(201);
    expect((await c.get('/api/me')).json).toEqual({ id: expect.stringMatching(/^usr_/), email: null, guest: true });
    const b = (await c.get('/api/bootstrap')).json;
    expect(b.account.email).toBeNull();
    expect(b.categories.length).toBeGreaterThan(50);
    expect(b.accounts.map((a: any) => a.name)).toEqual(['Contanti']);
    // Con la sessione già aperta non crea un altro ospite.
    expect((await c.post('/api/guest')).status).toBe(200);
    guest = c;
  });
  it('l’ospite registra spese e collega un telefono', async () => {
    expect((await guest.post('/api/transactions', { amount: 2, currency: 'EUR', merchant: 'Caffè da ospite' })).status).toBe(201);
    guestPhone = await newDevice(guest);
    expect((await guest.post(guestPhone, { text: 'Hai pagato Rp20.000 a Warung Ospite', posted_at: '2026-11-03T12:00:00+08:00' })).json.transaction_id).toBeTruthy();
    expect(await count(guest)).toBe(2);
  });
  it('l’ospite non ha password da cambiare né codice di recupero', async () => {
    expect((await guest.put('/api/password', { current: '', next: 'nuova-password-123' })).status).toBe(400);
    expect((await guest.post('/api/recovery-code', { password: '' })).status).toBe(400);
  });
  it('creando un account con dati chiede cosa farne', async () => {
    const r = await guest.post('/api/register', { email: 'ospite@example.com', password: 'password-ospite-1' });
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ choice: 'register', local: { transactions: 2, devices: 1 } });
    expect((await guest.get('/api/me')).json.guest).toBe(true);
  });
  it('"porta i dati" li tiene nel nuovo account, telefono compreso', async () => {
    expect((await guest.post('/api/register', { email: 'ospite@example.com', password: 'password-ospite-1', choice: 'keep' })).status).toBe(201);
    expect((await guest.get('/api/me')).json).toEqual({ id: expect.stringMatching(/^usr_/), email: 'ospite@example.com', guest: false });
    expect(await count(guest)).toBe(2);
    await guest.post(guestPhone, { text: 'Hai pagato Rp25.000 a Dopo la registrazione', posted_at: '2026-11-04T12:00:00+08:00' });
    const other = new Client('10.20.0.2');
    expect((await other.post('/api/login', { email: 'ospite@example.com', password: 'password-ospite-1' })).status).toBe(200);
    expect(await count(other)).toBe(3);
  });
  it('"inizia vuoto" crea un account nuovo e cancella i dati dell’ospite', async () => {
    const g = await newGuest('10.20.1.1');
    await g.post('/api/transactions', { amount: 2, currency: 'EUR', merchant: 'Da buttare' });
    const phone = await newDevice(g);
    expect((await g.post('/api/register', { email: 'vuoto@example.com', password: 'password-vuoto-1', choice: 'fresh' })).status).toBe(201);
    expect((await g.get('/api/me')).json.email).toBe('vuoto@example.com');
    expect(await count(g)).toBe(0);
    expect((await g.get('/api/bootstrap')).json.categories.length).toBeGreaterThan(50);
    expect((await g.post(`${phone}/ping`, {})).status).toBe(401);
  });
  it('un ospite senza dati crea l’account senza domande', async () => {
    const g = await newGuest('10.20.1.2');
    expect((await g.post('/api/register', { email: 'senza-dati@example.com', password: 'password-senza-1' })).status).toBe(201);
  });
});

describe('entrare in un account con i dati di questo dispositivo', () => {
  const maria = new Client('10.21.0.1');
  const mOwn: Record<string, string> = {};
  let mariaPhone = '';
  let mariaTx = '';
  beforeAll(async () => {
    await maria.post('/api/register', { email: 'maria@example.com', password: 'password-maria-1' });
    await loadOwn(maria, mOwn);
    mariaTx = (await maria.post('/api/transactions', { amount: 4, currency: 'EUR', merchant: 'Bar di Maria', category_id: mOwn.cat_food_bar, labels: ['Bali'] })).json.id;
    await maria.post('/api/categories', { name: 'Palestra', kind: 'expense' });
    mariaPhone = await newDevice(maria);
  });
  const login = (c: Client, choice?: string) => c.post('/api/login', { email: 'maria@example.com', password: 'password-maria-1', choice });

  it('un ospite senza dati entra subito', async () => {
    const g = await newGuest('10.21.1.1');
    expect((await login(g)).status).toBe(200);
    expect(await count(g)).toBe(1);
  });
  it.each([
    ['un movimento', '10.21.1.2', (g: Client) => g.post('/api/transactions', { amount: 1, currency: 'EUR', merchant: 'x' }), { transactions: 1, devices: 0 }],
    // Audit del 10 dic, D22: un lettore per banca salvato senza telefono spariva entrando.
    ['un lettore per banca', '10.21.1.9', (g: Client) => g.post('/api/capture/parsers', { name: 'Banca Ospite', app: 'Banca Ospite', pattern: 'Rp(?<amount>[\\d.]+)' }), { transactions: 0, other: 1 }],
  ] as Array<[string, string, (g: Client) => Promise<unknown>, object]>)('un ospite con %s deve scegliere, e senza scelta non entra', async (_n, ip, make, local) => {
    const g = await newGuest(ip);
    await make(g);
    const r = await login(g);
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ choice: 'login', local });
    expect((await g.get('/api/me')).json.guest).toBe(true);
    expect((await login(g, 'boh')).status).toBe(409);
  });
  it('"aggiungi" unisce i dati: categorie, etichette e regole uguali non si doppiano', async () => {
    const g = await newGuest('10.21.1.3');
    const gOwn: Record<string, string> = {};
    await loadOwn(g, gOwn);
    const yoga = (await g.post('/api/categories', { name: 'Yoga', kind: 'expense', parent_id: gOwn.cat_food })).json.id;
    await g.post('/api/categories', { name: 'Palestra', kind: 'expense' });
    const t1 = (await g.post('/api/transactions', { amount: 3, currency: 'EUR', merchant: 'Bar ospite', category_id: gOwn.cat_food_bar, labels: ['Bali', 'Nuova'] })).json.id;
    const t2 = (await g.post('/api/transactions', { amount: 9, currency: 'EUR', merchant: 'Lezione', category_id: yoga })).json.id;
    const ask = await (async () => { const p = await newDevice(g); return { p, r: await g.post(p, { text: 'Hai pagato Rp55.600 a Grab* A-X', posted_at: '2026-11-05T12:00:00+08:00' }) }; })();
    expect(ask.r.json.status).toBe('review');
    expect((await login(g, 'merge')).status).toBe(200);
    expect((await g.get('/api/me')).json.email).toBe('maria@example.com');
    expect(await count(g)).toBe(4);
    expect((await g.get(`/api/transactions/${t1}`)).json).toMatchObject({ category_id: mOwn.cat_food_bar, account_id: mOwn.acc_cash });
    expect((await g.get(`/api/transactions/${t1}`)).json.labels.sort()).toEqual(['Bali', 'Nuova']);
    expect((await g.get(`/api/transactions/${t2}`)).json.category_id).toBe(yoga);
    const grab = (await g.get(`/api/transactions/${ask.r.json.transaction_id}`)).json;
    expect(grab.review_choices).toEqual([mOwn.cat_food_restaurant, mOwn.cat_transport_taxi]);
    expect(grab.rules.map((r: any) => r.name)).toEqual(['Grab']);
    const b = (await g.get('/api/bootstrap')).json;
    expect(b.categories.filter((c: any) => c.name === 'Palestra').length).toBe(1);
    expect(b.categories.find((c: any) => c.id === yoga).parent_id).toBe(mOwn.cat_food);
    expect(b.categories.every((c: any) => !c.id.includes(gOwn.cat_food.split('~')[1]) || c.id === yoga)).toBe(true);
    expect(b.accounts.map((a: any) => a.name)).toEqual(['Contanti']);
    expect(b.labels.map((l: any) => l.name).sort()).toEqual(['Bali', 'Nuova']);
    expect((await g.get('/api/rules')).json.items.filter((r: any) => r.name === 'Grab').length).toBe(1);
    // Il telefono collegato dall'ospite ora scrive nell'account; anche quello di Maria funziona ancora.
    const r = await g.post(ask.p, { text: 'Hai pagato Rp30.000 a Dopo l’unione', posted_at: '2026-11-06T12:00:00+08:00' });
    expect((await maria.get(`/api/transactions/${r.json.transaction_id}`)).status).toBe(200);
    expect((await maria.post(`${mariaPhone}/ping`, {})).status).toBe(200);
    expect((await maria.get(`/api/transactions/${mariaTx}`)).status).toBe(200);
  });
  it('"usa solo i dati dell’account" cancella quelli dell’ospite', async () => {
    const before = await count(maria);
    const g = await newGuest('10.21.1.4');
    const phone = await newDevice(g);
    await g.post('/api/transactions', { amount: 1, currency: 'EUR', merchant: 'Da dimenticare' });
    expect((await login(g, 'account')).status).toBe(200);
    expect(await count(g)).toBe(before);
    expect(await count(g, '&q=dimenticare')).toBe(0);
    expect((await g.post(`${phone}/ping`, {})).status).toBe(401);
  });
  it('il recupero password con dati chiede la stessa scelta', async () => {
    const code = (await maria.post('/api/recovery-code', { password: 'password-maria-1' })).json.code;
    const g = await newGuest('10.21.1.5');
    await g.post('/api/transactions', { amount: 1, currency: 'EUR', merchant: 'y' });
    const body = { email: 'maria@example.com', code, password: 'password-maria-1' };
    expect((await g.post('/api/password/recover', body)).json.choice).toBe('login');
    expect((await g.post('/api/password/recover', { ...body, choice: 'account' })).status).toBe(200);
    expect((await g.get('/api/me')).json.email).toBe('maria@example.com');
    await maria.post('/api/login', { email: 'maria@example.com', password: 'password-maria-1' });
  });
  it('"sostituisci" cancella i dati dell’account e mette quelli dell’ospite', async () => {
    const g = await newGuest('10.21.1.6');
    await g.post('/api/transactions', { amount: 7, currency: 'EUR', merchant: 'Solo questa' });
    expect((await login(g, 'replace')).status).toBe(200);
    const items = (await g.get('/api/transactions?limit=500')).json.items;
    expect(items.map((t: any) => t.merchant)).toEqual(['Solo questa']);
    expect((await g.post(`${mariaPhone}/ping`, {})).status).toBe(401);
    expect((await g.get('/api/bootstrap')).json.categories.length).toBeGreaterThan(50);
    expect((await g.get('/api/rules')).json.items.map((r: any) => r.name)).toContain('Grab');
  });
});

describe('accesso', () => {
  it('risponde allo stato di salute', async () => {
    expect((await me.get('/api/health')).json).toEqual({ ok: true });
  });
  it('rifiuta le richieste senza sessione', async () => {
    expect((await me.get('/api/bootstrap')).status).toBe(401);
  });
  it('il sito è aperto: la pagina si carica senza password', async () => {
    const r = await fetch(`${BASE}/`);
    expect(r.status).toBe(200);
    expect(await r.text()).toContain('<title>');
  });
  it('crea un account con email e password e i dati iniziali', async () => {
    expect((await new Client('10.1.1.2').post('/api/register', { email: 'non-una-email', password: PASSWORD })).status).toBe(400);
    expect((await new Client('10.1.1.2').post('/api/register', { email: 'x@example.com', password: 'corta' })).status).toBe(400);
    expect((await me.post('/api/register', { email: ' Anna@Example.com ', password: PASSWORD })).status).toBe(201);
    expect((await me.get('/api/me')).status).toBe(200);
    const b = (await me.get('/api/bootstrap')).json;
    expect(b.account.email).toBe(EMAIL);
    expect(b.accounts.map((a: any) => a.name)).toEqual(['Contanti']);
    expect(b.categories.length).toBeGreaterThan(50);
    expect(b.settings.timezone).toBe('Asia/Makassar');
    expect(b.settings.recovery_created_at).toBeNull();
    expect((await me.get('/api/rules')).json.items.map((r: any) => r.name)).toContain('Grab');
    expect((await me.get('/api/transactions')).json.items).toEqual([]);
    await loadOwn(me, own);
    expect(C('cat_food_restaurant')).toMatch(/^cat_food_restaurant~usr_/);
  });
  it('non accetta due account con la stessa email', async () => {
    expect((await new Client('10.1.1.3').post('/api/register', { email: EMAIL, password: 'altra-password-123' })).status).toBe(409);
  });
  it('esce ed entra con email e password', async () => {
    const c = new Client('10.1.1.4');
    expect((await c.post('/api/login', { email: EMAIL, password: 'sbagliata-123' })).status).toBe(401);
    expect((await c.post('/api/login', { email: 'nessuno@example.com', password: PASSWORD })).status).toBe(401);
    expect((await c.post('/api/login', { email: 'ANNA@example.com', password: PASSWORD })).status).toBe(200);
    expect((await c.post('/api/logout')).status).toBe(200);
    expect((await c.get('/api/me')).status).toBe(401);
    expect((await me.get('/api/me')).status).toBe(200);
  });
});

describe('telefoni collegati', () => {
  it('crea un indirizzo privato e accetta il segnale', async () => {
    const r = await me.post('/api/capture/devices', { name: 'iPhone test', platform: 'ios', method: 'shortcut' });
    expect(r.status).toBe(201);
    deviceUrl = r.json.url;
    expect(deviceUrl).toContain('/api/in/');
    expect((await capture(`${deviceUrl}/ping`, {})).json.ok).toBe(true);
    device2Url = (await me.post('/api/capture/devices', { name: 'Android test', platform: 'android', method: 'macrodroid' })).json.url;
    const list = (await me.get('/api/capture/devices')).json.items;
    expect(list.find((d: any) => d.name === 'iPhone test').last_seen_at).toBeTruthy();
  });
  it('rifiuta un indirizzo inventato', async () => {
    expect((await me.post('/api/in/inventato', { text: 'x' })).status).toBe(401);
  });
});

describe('cattura delle notifiche', () => {
  it('Grab tra 2 e 6 € va in "da rivedere" con la scelta', async () => {
    const r = await capture(deviceUrl, { title: 'Revolut', text: 'Hai pagato Rp55.600 a Grab* A-A359GUFW36UCAV', posted_at: '2026-11-10T14:32:08+08:00' });
    expect(r.json.status).toBe('review');
    expect(r.json.notify).toBe('Da rivedere: Grab −2,78\u00a0€');
    const t = await tx(r.json.transaction_id);
    expect(t.amount).toBe(-55600000);
    expect(t.amount_eur).toBe(-2780);
    expect(t.merchant).toBe('Grab');
    expect(t.card).toBe('Revolut');
    expect(t.review_choices).toEqual([C('cat_food_restaurant'), C('cat_transport_taxi')]);
    expect(t.capture.text).toContain('Rp55.600');
    ids.grabAsk = t.id;
  });
  it('la stessa notifica reinviata è un doppione', async () => {
    const r = await capture(deviceUrl, { title: 'Revolut', text: 'Hai pagato Rp55.600 a Grab* A-A359GUFW36UCAV', posted_at: '2026-11-10T14:32:08+08:00' });
    expect(r.json).toMatchObject({ status: 'duplicate', transaction_id: ids.grabAsk });
  });
  it('Grab sotto 2 € diventa Taxi da sola', async () => {
    const r = await capture(deviceUrl, { text: 'Hai pagato Rp25.000 a Grab* A-B1', posted_at: '2026-11-10T16:00:00+08:00' });
    expect(r.json.status).toBe('created');
    expect(r.json.notify).toBeUndefined();
    const t = await tx(r.json.transaction_id);
    expect(t.category_id).toBe(C('cat_transport_taxi'));
    expect(t.nature).toBe('need');
    ids.grabTaxi = t.id;
  });
  it('la stessa spesa dal secondo telefono è un possibile doppione', async () => {
    const r = await capture(device2Url, { app: 'com.revolut.revolut', text: 'You paid IDR 25,000 at Grab* A-B1', posted_at: '2026-11-10T16:00:04+08:00' });
    expect(r.json.status).toBe('review');
    const t = await tx(r.json.transaction_id);
    expect(t.duplicate_of).toBe(ids.grabTaxi);
    ids.dup = t.id;
  });
  it('accetta il formato modulo di MacroDroid e usa il fuso scelto', async () => {
    const r = await capture(device2Url, { app: 'com.bca', title: 'BCA', text: 'Transaksi berhasil Rp 48.500 di INDOMARET SEMINYAK', posted_at: '2026-11-11 07:15:00' }, 'form');
    expect(r.json.status).toBe('created');
    const t = await tx(r.json.transaction_id);
    expect(t.occurred_at).toBe('2026-11-11T07:15:00+08:00');
    expect(t.category_id).toBe(C('cat_food_groceries'));
    expect(t.card).toBe('BCA');
  });
  it('accetta il testo semplice e senza ora usa adesso nel fuso scelto', async () => {
    const r = await capture(device2Url, 'Pembayaran Rp 32.000 ke KOPI KENANGAN berhasil', 'text');
    const t = await tx(r.json.transaction_id);
    expect(t.occurred_at).toMatch(/\+08:00$/);
  });
  it('scarta la lettura del telefono se l’importo non è nel testo', async () => {
    const r = await capture(deviceUrl, { title: 'Wise', text: 'You spent 12.50 SGD at Ya Kun Kaya Toast', amount: '99.00', currency: 'SGD', merchant: 'Ya Kun', posted_at: '2026-11-11T19:30:00+08:00' });
    const t = await tx(r.json.transaction_id);
    expect(t.amount).toBe(-12500);
    expect(t.amount_eur).toBe(-8750);
    expect(t.card).toBe('Wise');
  });
  it('usa la lettura del telefono quando il testo non basta', async () => {
    const r = await capture(deviceUrl, { title: 'Bank', text: 'Pembayaran QRIS 150.000 berhasil', amount: '150.000', currency: 'IDR', merchant: 'Warung Babi Guling', posted_at: '2026-11-12T13:00:00+08:00' });
    const t = await tx(r.json.transaction_id);
    expect(t.amount).toBe(-150000000);
    expect(t.merchant).toBe('Warung Babi Guling');
  });
  it('ignora i codici di verifica', async () => {
    expect((await capture(deviceUrl, { text: 'Il tuo codice di verifica è 482913' })).json.status).toBe('unrecognized');
  });
  it('riconosce le entrate', async () => {
    const r = await capture(deviceUrl, { title: 'Revolut', text: 'Hai ricevuto 250,00 € da Mario Rossi', posted_at: '2026-11-12T09:00:00+08:00' });
    const t = await tx(r.json.transaction_id);
    expect(t.type).toBe('income');
    expect(t.amount_eur).toBe(250000);
  });
  it('rifiuta una notifica vuota', async () => {
    expect((await capture(deviceUrl, { text: '   ' })).status).toBe(400);
  });
});

describe('lettori per banca', () => {
  it('rifiuta un modello non valido', async () => {
    expect((await me.post('/api/capture/parsers', { name: 'x', app: 'x', pattern: '(?<amount>[' })).status).toBe(400);
    expect((await me.post('/api/capture/parsers', { name: 'x', app: 'x', pattern: '(\\d+)' })).status).toBe(400);
  });
  it('prova, salva e usa un lettore, poi rielabora una notifica non riconosciuta', async () => {
    const pattern = 'Debit (?<amount>[\\d.]+) for (?<merchant>.+?) ok';
    // Come lo manda il modulo quando si prova il modello prima di dargli un nome: nome e app vuoti.
    const test = await me.post('/api/capture/parsers/test', { name: '', app: '', pattern, default_currency: 'IDR', text: 'Debit 70.000 for SATE MADURA ok' });
    expect(test.json.parsed).toMatchObject({ amount: 70000, merchant: 'SATE MADURA' });
    const before = await capture(deviceUrl, { title: 'MyBank', text: 'Debit 70.000 for SATE MADURA ok' });
    expect(before.json.status).toBe('unrecognized');
    expect((await me.post('/api/capture/parsers', { name: 'MyBank', app: 'MyBank', pattern, default_currency: 'IDR' })).status).toBe(201);
    const retry = await me.post(`/api/capture/captures/${before.json.capture_id}/retry`);
    expect(['created', 'review']).toContain(retry.json.status);
    const t = await tx(retry.json.transaction_id);
    expect(t.amount).toBe(-70000000);
  });
});

describe('da rivedere', () => {
  it('conferma la scelta della fascia "chiedimi"', async () => {
    expect((await me.post(`/api/transactions/${ids.grabAsk}/confirm`, { category_id: C('cat_food_restaurant') })).status).toBe(200);
    const t = await tx(ids.grabAsk);
    expect(t.status).toBe('confirmed');
    expect(t.review_choices).toEqual([]);
    expect(t.nature).toBe('want');
  });
  it('il possibile doppione non conta nelle statistiche finché non si decide', async () => {
    const s = (await me.get('/api/stats?from=2026-11-10&to=2026-11-11')).json;
    // Grab 2,78 + Grab 1,25 (il doppione da 1,25 è escluso)
    expect(s.spent).toBe(4030);
  });
  it('"sono due spese" tiene il doppione come spesa a sé', async () => {
    const r = await me.post(`/api/transactions/${ids.dup}/not-duplicate`);
    expect(r.json.status).toBe('confirmed');
    const s = (await me.get('/api/stats?from=2026-11-10&to=2026-11-11')).json;
    expect(s.spent).toBe(5280);
  });
  it('unire un doppione cancella il secondo', async () => {
    const r = await capture(device2Url, { app: 'com.revolut.revolut', text: 'You paid Rp55.600 at Grab* A-A359GUFW36UCAV', posted_at: '2026-11-10T14:32:10+08:00' });
    const t = await tx(r.json.transaction_id);
    expect(t.duplicate_of).toBe(ids.grabAsk);
    expect((await me.post(`/api/transactions/${t.id}/merge`)).json.kept).toBe(ids.grabAsk);
    expect((await me.get(`/api/transactions/${t.id}`)).status).toBe(404);
  });
});

describe('movimenti', () => {
  it('crea una spesa a mano in rupie e la converte', async () => {
    const r = await me.post('/api/transactions', { amount: 45000, currency: 'IDR', merchant: 'Warung Nasi Goreng', category_id: C('cat_food_restaurant'), occurred_at: '2026-11-12T20:10:00+08:00', labels: ['Bali', 'Cena'] });
    expect(r.status).toBe(201);
    const t = await tx(r.json.id);
    expect(t.amount_eur).toBe(-2250);
    expect(t.account_id).toBe(C('acc_cash'));
    expect(t.labels.sort()).toEqual(['Bali', 'Cena']);
    ids.manual = t.id;
  });
  it('senza categoria usa quella dello storico per lo stesso merchant', async () => {
    const r = await me.post('/api/transactions', { amount: 30000, currency: 'IDR', merchant: 'Warung Nasi Goreng', occurred_at: '2026-11-13T20:10:00+08:00' });
    expect((await tx(r.json.id)).category_id).toBe(C('cat_food_restaurant'));
  });
  it('modifica importo, valuta, categoria ed etichette', async () => {
    await me.put(`/api/transactions/${ids.manual}`, { amount: 3.5, currency: 'EUR', category_id: C('cat_food_bar'), labels: ['Bali'] });
    const t = await tx(ids.manual);
    expect(t.amount).toBe(-3500);
    expect(t.amount_eur).toBe(-3500);
    expect(t.category_id).toBe(C('cat_food_bar'));
    expect(t.labels).toEqual(['Bali']);
  });
  it('filtra per testo, categoria e stato', async () => {
    expect((await me.get('/api/transactions?q=nasi')).json.items.length).toBe(2);
    const food = (await me.get(`/api/transactions?category=${C('cat_food')}`)).json.items;
    expect(food.every((t: any) => t.category_id?.startsWith('cat_food'))).toBe(true);
    expect((await me.get('/api/transactions?status=review')).json.items.every((t: any) => t.status === 'review')).toBe(true);
  });
  it('rifiuta valute non valide e trasferimenti', async () => {
    expect((await me.post('/api/transactions', { amount: 1, currency: 'EURO' })).status).toBe(400);
    expect((await me.post('/api/transactions', { amount: 1, type: 'transfer' })).status).toBe(400);
    expect((await me.post('/api/transactions', { amount: 0 })).status).toBe(400);
  });
  it('elimina un movimento', async () => {
    const r = await me.post('/api/transactions', { amount: 1, currency: 'EUR', merchant: 'Da cancellare' });
    await me.del(`/api/transactions/${r.json.id}`);
    expect((await me.get('/api/transactions?q=Da cancellare')).json.items.length).toBe(0);
  });
  it('conferma in blocco i movimenti pronti', async () => {
    const r = await me.post('/api/transactions/confirm-ready');
    expect(r.status).toBe(200);
  });
});

describe('statistiche', () => {
  it('riassume il periodo', async () => {
    const s = (await me.get('/api/stats?from=2026-11-01&to=2026-12-01')).json;
    expect(s.spent).toBeGreaterThan(0);
    expect(s.income).toBe(250000);
    expect(s.by_category.length).toBeGreaterThan(0);
    expect(s.by_merchant[0].merchant).toBeTruthy();
    expect(s.daily.length).toBeGreaterThan(0);
    expect(s.days.total).toBe(30);
  });
  it('dà l’andamento del saldo', async () => {
    const r = (await me.get('/api/stats/balance?days=10')).json;
    expect(r.series.length).toBe(10);
  });
  it('previsioni e saldo seguono il giorno civile del dispositivo a cavallo di mese', async () => {
    const period = '/api/stats?from=2028-02-01&to=2028-03-01&today=';
    expect((await me.get(`${period}2028-02-28`)).json.days).toEqual({ total: 29, elapsed: 28 });
    expect((await me.get(`${period}2028-02-29`)).json.days).toEqual({ total: 29, elapsed: 29 });
    expect((await me.get(`${period}2028-01-31`)).json.days.elapsed).toBe(0);
    const s = (await me.get('/api/stats/balance?days=2&today=2028-03-01')).json;
    expect(s.series.map((d: any) => d.day)).toEqual(['2028-02-29', '2028-03-01']);
  });
  it('il saldo storico conserva entrambe le estremità e le variazioni nei giorni fra i campioni', async () => {
    const endpoint = '/api/stats/balance';
    const today = '2026-11-30';
    const { series } = (await me.get(`${endpoint}?from=2010-01-01&to=2028-01-01&today=${today}`)).json;
    expect(series).toHaveLength(1100);
    expect(series[0].day).toBe('2010-01-01');
    expect(series.at(-1).day).toBe(today);
    const lastDay = (await me.get(`${endpoint}?days=1&today=${today}`)).json.series[0];
    expect(series.at(-1)).toEqual(lastDay);
    expect((await me.get(`${endpoint}?from=2026-12-01&to=2027-01-01&today=${today}`)).json.series).toEqual([]);
    expect((await me.get(`${endpoint}?from=2026-11-30&to=2026-11-30&today=${today}`)).json.series).toEqual([]);
  });
  it('chiede le date', async () => {
    expect((await me.get('/api/stats')).status).toBe(400);
  });
});

describe('regole', () => {
  it('rifiuta una regex non valida', async () => {
    expect((await me.post('/api/rules', { name: 'x', definition: { conditions: [{ field: 'merchant', op: 'regex', value: '(' }], actions: {} } })).status).toBe(400);
  });
  it('crea una regola, la prova sullo storico e la applica', async () => {
    const definition = { conditions: [{ field: 'merchant', op: 'contains', value: 'kopi' }], actions: { category_id: C('cat_fun_going_out'), labels: ['Caffè'] } };
    const preview = (await me.post('/api/rules/preview', { definition })).json;
    expect(preview.matched).toBe(1);
    expect(preview.changed).toBe(1);
    expect(preview.next).toBeNull();
    const r = await me.post('/api/rules', { name: 'Kopi', priority: 5, definition });
    const applied = (await me.post(`/api/rules/${r.json.id}/apply`, { after: 0 })).json;
    expect(applied.changed).toBe(1);
    const kopi = (await me.get('/api/transactions?q=kopi')).json.items[0];
    expect(kopi.category_id).toBe(C('cat_fun_going_out'));
    ids.rule = r.json.id;
  });
  it('la regola nuova vale per le notifiche successive', async () => {
    const r = await capture(deviceUrl, { text: 'Hai pagato Rp28.000 a KOPI KENANGAN', posted_at: '2026-11-14T08:00:00+08:00' });
    const t = await tx(r.json.transaction_id);
    expect(t.category_id).toBe(C('cat_fun_going_out'));
    expect(t.labels).toEqual(['Caffè']);
  });
  it('disattiva ed elimina una regola', async () => {
    await me.put(`/api/rules/${ids.rule}`, { enabled: false });
    expect((await me.get('/api/rules')).json.items.find((r: any) => r.id === ids.rule).enabled).toBe(false);
    await me.del(`/api/rules/${ids.rule}`);
    expect((await me.get('/api/rules')).json.items.find((r: any) => r.id === ids.rule)).toBeUndefined();
  });
});

describe('conti', () => {
  it('un conto in rupie mostra il saldo in rupie e conta nel saldo totale in euro', async () => {
    const before = (await me.get('/api/stats/balance?days=2')).json.series.at(-1).balance;
    const r = await me.post('/api/accounts', { name: 'Contanti IDR', currency: 'IDR', initial_balance: 1000000 });
    expect(r.status).toBe(201);
    const acc = (await me.get('/api/bootstrap')).json.accounts.find((a: any) => a.id === r.json.id);
    expect(acc.balance).toBe(1000000000);
    const after = (await me.get('/api/stats/balance?days=2')).json.series.at(-1).balance;
    expect(after - before).toBe(50000);
    await me.put(`/api/accounts/${r.json.id}`, { archived: true });
    expect((await me.get('/api/bootstrap')).json.accounts.find((a: any) => a.id === r.json.id)).toBeUndefined();
  });
  it('rifiuta un conto senza nome', async () => {
    expect((await me.post('/api/accounts', { name: '  ' })).status).toBe(400);
  });
});

describe('impostazioni', () => {
  it('cambia il fuso orario e rifiuta quelli inventati', async () => {
    expect((await me.put('/api/settings', { timezone: 'Europe/Rome' })).status).toBe(200);
    expect((await me.get('/api/settings')).json.timezone).toBe('Europe/Rome');
    expect((await me.put('/api/settings', { timezone: 'Marte/Base' })).status).toBe(400);
    await me.put('/api/settings', { timezone: 'Asia/Makassar' });
  });
  it('dà il tasso per la conversione dal vivo', async () => {
    expect((await me.get('/api/fx?currency=IDR')).json.eurPerUnit).toBe(0.00005);
  });
});

async function exportAll(c: Client) {
  const tables: Record<string, any[]> = {};
  for (const t of ['settings', 'accounts', 'categories', 'labels', 'rules', 'parsers', 'devices', 'transactions', 'transaction_labels', 'captures']) {
    tables[t] = [];
    let after = 0;
    for (;;) {
      const r = (await c.get(`/api/backup/export?table=${t}&after=${after}&limit=7`)).json;
      tables[t].push(...r.rows);
      if (r.next == null) break;
      after = r.next;
    }
  }
  return { format: 'ledgy-backup', version: 1, exported_at: new Date().toISOString(), tables };
}

const poster = (c: Client): Post => (async (path: string, json: unknown) => {
  const r = await c.post(`/api${path}`, json);
  if (r.status !== 200) throw Object.assign(new Error(r.json?.error ?? `HTTP ${r.status}`), { status: r.status, data: r.json });
  return r.json;
}) as Post;

/** "Aggiungi" a blocchi; "sostituisci" come fa l'app, a differenze (shared/restore.ts). */
async function importAll(c: Client, b: any, mode: 'merge' | 'replace') {
  if (mode === 'replace') {
    const r = await runRestore(b, await exportFile(c), poster(c));
    return { status: 200, json: { inserted: r.inserted } };
  }
  const begin = await c.post('/api/backup/import/begin', { mode, format: b.format, version: b.version });
  if (begin.status !== 200) return begin;
  const maps: Record<string, Record<string, string>> = {};
  let inserted = 0;
  for (const table of Object.keys(b.tables)) {
    const rows = b.tables[table];
    for (let i = 0; i < rows.length; i += 5) {
      const r = await c.post('/api/backup/import/chunk', { mode, table, rows: rows.slice(i, i + 5), maps });
      if (r.status !== 200) return r;
      if (r.json.map) maps[table] = { ...(maps[table] ?? {}), ...r.json.map };
      inserted += r.json.inserted;
    }
  }
  return { status: 200, json: { inserted } };
}

describe('backup', () => {
  let backup: any;
  it('esporta tutte le tabelle a pagine, senza la password', async () => {
    backup = await exportAll(me);
    expect(backup.tables.transactions.length).toBeGreaterThan(10);
    expect(backup.tables.categories.length).toBeGreaterThan(50);
    expect(backup.tables.devices.length).toBe(2);
    expect(JSON.stringify(backup.tables.settings)).not.toContain('password');
  });
  it('rifiuta file che non sono backup di Ledgy', async () => {
    expect((await me.post('/api/backup/import/begin', { mode: 'merge', format: 'altro', version: 1 })).status).toBe(400);
    expect((await me.post('/api/backup/import/begin', { mode: 'boh', format: 'ledgy-backup', version: 1 })).status).toBe(400);
  });
  it('"aggiungi" con lo stesso backup non duplica nulla', async () => {
    const before = (await me.get('/api/transactions?limit=500')).json.items.length;
    const r = await importAll(me, backup, 'merge');
    expect(r.status).toBe(200);
    expect(r.json.inserted).toBe(0);
    expect((await me.get('/api/transactions?limit=500')).json.items.length).toBe(before);
  });
  it('"aggiungi" riconosce le categorie per nome e collega i movimenti nuovi', async () => {
    const other = JSON.parse(JSON.stringify(backup));
    other.tables = {
      categories: [{ id: 'cat_altro_bar', name: 'Bar e caffè', parent_id: 'cat_altro_food', kind: 'expense' }, { id: 'cat_altro_food', name: 'Cibo e bevande', parent_id: null, kind: 'expense' }],
      accounts: [{ id: 'acc_altro', name: 'Contanti', currency: 'EUR', type: 'cash', initial_balance: 0, created_at: '2026-01-01T00:00:00Z' }],
      labels: [{ id: 'lab_altro', name: 'Bali' }],
      transactions: [{ id: 'tx_da_altro_backup', type: 'expense', account_id: 'acc_altro', amount: -4000, currency: 'EUR', amount_eur: -4000, occurred_at: '2026-11-09T10:00:00+08:00', merchant: 'Revolver Espresso', category_id: 'cat_altro_bar', source: 'import', status: 'confirmed' }],
      transaction_labels: [{ transaction_id: 'tx_da_altro_backup', label_id: 'lab_altro' }],
    };
    const r = await importAll(me, other, 'merge');
    expect(r.status).toBe(200);
    const t = await tx('tx_da_altro_backup');
    expect(t.category_id).toBe(C('cat_food_bar'));
    expect(t.account_id).toBe(C('acc_cash'));
    expect(t.labels).toEqual(['Bali']);
    const cats = (await me.get('/api/bootstrap')).json.categories;
    expect(cats.filter((c: any) => c.name === 'Bar e caffè').length).toBe(1);
  });
  it('"sostituisci" rimette esattamente i dati del backup', async () => {
    const r = await importAll(me, backup, 'replace');
    expect(r.status).toBe(200);
    const again = await exportAll(me);
    expect(again.tables.transactions.length).toBe(backup.tables.transactions.length);
    expect(again.tables.categories.length).toBe(backup.tables.categories.length);
    expect(again.tables.devices.length).toBe(2);
    expect((await me.get('/api/transactions/tx_da_altro_backup')).status).toBe(404);
    // I telefoni del backup funzionano ancora.
    expect((await capture(`${deviceUrl}/ping`, {})).json.ok).toBe(true);
  });
});

describe('password', () => {
  const other = new Client();
  beforeAll(async () => {
    await other.post('/api/login', { email: EMAIL, password: PASSWORD });
  });
  it('rifiuta il cambio con la password attuale sbagliata o troppo corta', async () => {
    expect((await me.put('/api/password', { current: 'sbagliata', next: NEW_PASSWORD })).status).toBe(400);
    expect((await me.put('/api/password', { current: PASSWORD, next: 'corta' })).status).toBe(400);
  });
  it('cambia la password e chiude le altre sessioni', async () => {
    expect((await other.get('/api/me')).status).toBe(200);
    expect((await me.put('/api/password', { current: PASSWORD, next: NEW_PASSWORD })).status).toBe(200);
    expect((await me.get('/api/me')).status).toBe(200);
    expect((await other.get('/api/me')).status).toBe(401);
    expect((await new Client('10.2.2.2').post('/api/login', { email: EMAIL, password: PASSWORD })).status).toBe(401);
    expect((await new Client('10.2.2.3').post('/api/login', { email: EMAIL, password: NEW_PASSWORD })).status).toBe(200);
  });
  it('senza codice di recupero il recupero non è possibile', async () => {
    expect((await new Client('10.5.5.1').post('/api/password/recover', { email: EMAIL, code: 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF', password: 'qualunque-cosa-1' })).status).toBe(401);
  });
  let code = '';
  it('crea il codice di recupero solo con la password giusta e lo mostra una volta', async () => {
    expect((await me.post('/api/recovery-code', { password: 'sbagliata' })).status).toBe(400);
    const r = await me.post('/api/recovery-code', { password: NEW_PASSWORD });
    expect(r.status).toBe(200);
    code = r.json.code;
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){5}$/);
    expect((await me.get('/api/bootstrap')).json.settings.recovery_created_at).toBeTruthy();
    expect(JSON.stringify((await me.get('/api/backup/export?table=settings')).json)).not.toContain('recovery');
  });
  it('un codice nuovo annulla il vecchio', async () => {
    const old = code;
    code = (await me.post('/api/recovery-code', { password: NEW_PASSWORD })).json.code;
    expect(code).not.toBe(old);
    expect((await new Client('10.5.5.2').post('/api/password/recover', { email: EMAIL, code: old, password: 'con-il-vecchio-codice-1' })).status).toBe(401);
  });
  it('recupera la password con il codice: entra subito e chiude le altre sessioni', async () => {
    const c = new Client('10.5.5.3');
    expect((await c.post('/api/password/recover', { email: EMAIL, code, password: 'corta' })).status).toBe(400);
    // Minuscole e spazi vanno bene: il codice si normalizza.
    const loose = code.toLowerCase().replace(/-/g, ' ');
    expect((await c.post('/api/password/recover', { email: EMAIL, code: loose, password: 'recuperata-con-il-codice-789' })).status).toBe(200);
    expect((await c.get('/api/me')).status).toBe(200);
    expect((await me.get('/api/me')).status).toBe(401);
    expect((await new Client('10.3.3.3').post('/api/login', { email: EMAIL, password: NEW_PASSWORD })).status).toBe(401);
    expect((await new Client('10.3.3.4').post('/api/login', { email: EMAIL, password: 'recuperata-con-il-codice-789' })).status).toBe(200);
    // Il codice resta valido per una prossima volta.
    expect((await new Client('10.5.5.4').post('/api/password/recover', { email: EMAIL, code, password: 'recuperata-con-il-codice-789' })).status).toBe(200);
  });
  it('blocca chi prova codici a raffica', async () => {
    const attacker = new Client('10.8.8.8');
    for (let i = 0; i < 10; i++) expect((await attacker.post('/api/password/recover', { email: `x${i}@example.com`, code: `ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZ${i}`, password: 'tentativo-lungo-1' })).status).toBe(401);
    expect((await attacker.post('/api/password/recover', { email: EMAIL, code, password: 'tentativo-lungo-1' })).status).toBe(429);
  });
  it('blocca chi sbaglia la password troppe volte', async () => {
    const attacker = new Client('10.9.9.9');
    for (let i = 0; i < 10; i++) expect((await attacker.post('/api/login', { email: `y${i}@example.com`, password: `tentativo-${i}` })).status).toBe(401);
    expect((await attacker.post('/api/login', { email: EMAIL, password: 'recuperata-con-il-codice-789' })).status).toBe(429);
    expect((await new Client('10.4.4.4').post('/api/login', { email: EMAIL, password: 'recuperata-con-il-codice-789' })).status).toBe(200);
  });
  it('blocca chi prova tante password sulla stessa email, anche da indirizzi diversi', async () => {
    const victim = 'carla@example.com';
    expect((await new Client('10.12.0.1').post('/api/register', { email: victim, password: 'password-di-carla-1' })).status).toBe(201);
    for (let i = 0; i < 10; i++) expect((await new Client(`10.12.1.${i}`).post('/api/login', { email: victim, password: `tentativo-${i}` })).status).toBe(401);
    expect((await new Client('10.12.2.1').post('/api/login', { email: victim, password: 'password-di-carla-1' })).status).toBe(429);
    // Le altre email non sono toccate.
    expect((await new Client('10.12.2.2').post('/api/login', { email: EMAIL, password: 'recuperata-con-il-codice-789' })).status).toBe(200);
  });
});

describe('account separati', () => {
  const anna = new Client('10.10.0.1');
  const bob = new Client('10.10.0.2');
  const bobOwn: Record<string, string> = {};
  let annaBackup: any;
  let annaCount = 0;
  beforeAll(async () => {
    await anna.post('/api/login', { email: EMAIL, password: 'recuperata-con-il-codice-789' });
    annaCount = (await anna.get('/api/transactions?limit=500')).json.items.length;
    annaBackup = await exportAll(anna);
  });
  it('un account nuovo parte vuoto, con categorie sue', async () => {
    expect((await bob.post('/api/register', { email: 'bob@example.com', password: 'password-di-bob-1' })).status).toBe(201);
    await loadOwn(bob, bobOwn);
    expect(bobOwn.cat_food_bar).toBeTruthy();
    expect(bobOwn.cat_food_bar).not.toBe(C('cat_food_bar'));
    expect((await bob.get('/api/transactions')).json.items).toEqual([]);
    expect((await bob.get('/api/capture/devices')).json.items).toEqual([]);
    expect((await bob.get('/api/stats?from=2026-11-01&to=2026-12-01')).json.spent).toBe(0);
    expect((await bob.get('/api/transactions/tx_ospite_vecchio')).status).toBe(404);
  });
  it('non può leggere, cambiare o cancellare i movimenti di un altro', async () => {
    const id = ids.grabAsk;
    expect((await bob.get(`/api/transactions/${id}`)).status).toBe(404);
    expect((await bob.put(`/api/transactions/${id}`, { amount: 1 })).status).toBe(404);
    expect((await bob.post(`/api/transactions/${id}/confirm`, { category_id: bobOwn.cat_food_bar })).status).toBe(404);
    await bob.del(`/api/transactions/${id}`);
    expect((await anna.get(`/api/transactions/${id}`)).json.merchant).toBe('Grab');
  });
  it('non può usare categorie e conti di un altro', async () => {
    expect((await bob.post('/api/transactions', { amount: 1, currency: 'EUR', category_id: C('cat_food_bar') })).status).toBe(400);
    expect((await bob.post('/api/transactions', { amount: 1, currency: 'EUR', account_id: C('acc_cash') })).status).toBe(400);
    const definition = { conditions: [{ field: 'merchant', op: 'contains', value: 'x' }], actions: { category_id: C('cat_food_bar') } };
    expect((await bob.post('/api/rules', { name: 'x', definition })).status).toBe(400);
    expect((await bob.put(`/api/categories/${C('cat_food_bar')}`, { name: 'Rubata' })).status).toBe(404);
  });
  it('i telefoni di ciascuno scrivono solo nel proprio account', async () => {
    const dev = (await bob.post('/api/capture/devices', { name: 'Telefono di Bob', platform: 'android', method: 'macrodroid' })).json.url.replace(BASE, '');
    const r = await bob.post(dev, { text: 'Hai pagato Rp40.000 a Warung di Bob', posted_at: '2026-11-15T12:00:00+08:00' });
    expect((await bob.get(`/api/transactions/${r.json.transaction_id}`)).json.merchant).toBe('Warung di Bob');
    expect((await anna.get(`/api/transactions/${r.json.transaction_id}`)).status).toBe(404);
    expect((await anna.get('/api/transactions?q=Bob')).json.items.length).toBe(0);
  });
  it('importare il backup di un altro non tocca i suoi dati', async () => {
    expect((await importAll(bob, annaBackup, 'merge')).status).toBe(200);
    expect((await importAll(bob, annaBackup, 'replace')).status).toBe(200);
    const bobTx = (await bob.get('/api/transactions?limit=500')).json.items;
    expect(bobTx.length).toBe(annaCount);
    expect(bobTx.every((t: any) => !t.category_id || t.category_id.endsWith(bobOwn.cat_food_bar.split('~')[1]))).toBe(true);
    // Anna ha ancora tutto, con le sue categorie.
    expect((await anna.get('/api/transactions?limit=500')).json.items.length).toBe(annaCount);
    expect((await anna.get(`/api/transactions/${ids.grabAsk}`)).json.category_id).toBe(C('cat_food_restaurant'));
    // I telefoni di Anna mandano ancora le spese ad Anna.
    const r = await anna.post(deviceUrl.replace(BASE, ''), { text: 'Hai pagato Rp21.000 a Dopo il backup di Bob', posted_at: '2026-11-15T13:00:00+08:00' });
    expect((await anna.get(`/api/transactions/${r.json.transaction_id}`)).status).toBe(200);
    expect((await bob.get(`/api/transactions/${r.json.transaction_id}`)).status).toBe(404);
  });
  it('elimina l’account con tutti i dati solo con la password giusta', async () => {
    expect((await bob.post('/api/account/delete', { password: 'sbagliata-123' })).status).toBe(400);
    expect((await bob.post('/api/account/delete', { password: 'password-di-bob-1' })).status).toBe(200);
    expect((await bob.get('/api/me')).status).toBe(401);
    expect((await new Client('10.10.0.3').post('/api/login', { email: 'bob@example.com', password: 'password-di-bob-1' })).status).toBe(401);
    expect((await anna.get('/api/transactions?limit=500')).json.items.length).toBe(annaCount + 1);
    // L'email torna libera.
    expect((await new Client('10.10.0.4').post('/api/register', { email: 'bob@example.com', password: 'password-di-bob-2' })).status).toBe(201);
  });
  it('limita gli account creati dalla stessa rete', async () => {
    const net = new Client('10.11.0.1');
    for (let i = 0; i < 5; i++) expect((await net.post('/api/register', { email: `utente${i}@example.com`, password: 'password-lunga-1' })).status).toBe(201);
    expect((await net.post('/api/register', { email: 'utente9@example.com', password: 'password-lunga-1' })).status).toBe(429);
  });
});

describe('categorie versione 2', () => {
  it('un account con le categorie vecchie si aggiorna da solo senza perdere nulla', async () => {
    const c = new Client('10.40.0.1');
    c.cookie = `ledgy_session=${OLD.v1Session}`;
    const b = (await c.get('/api/bootstrap')).json;
    const byId = new Map(b.categories.map((x: any) => [x.id, x]));
    expect(byId.has('cat_life~usr_v1')).toBe(false);
    expect(byId.has('cat_life_streaming~usr_v1')).toBe(false);
    expect((byId.get('cat_subs_streaming~usr_v1') as any).name).toBe('Streaming video e musica');
    expect((byId.get('cat_food_restaurant~usr_v1') as any).name).toBe('Ristoranti');
    expect((byId.get('cat_food_bar~usr_v1') as any).name).toBe('Bar e caffè'); // aggiornamento 1 → 2: i nomi predefiniti si sovrascrivono
    expect((byId.get('cat_mia_v1') as any).name).toBe('Concerti'); // quelle create dall'utente restano
    expect((byId.get('cat_mia_v1') as any).parent_id).toBe('cat_fun~usr_v1');
    expect(byId.has('cat_family~usr_v1')).toBe(false); // gruppo facoltativo: spento
    const t = (await c.get('/api/transactions/tx_v1')).json;
    expect(t.category_id).toBe('cat_subs_streaming~usr_v1');
    const rule = (await c.get('/api/rules')).json.items.find((r: any) => r.id === 'rule_v1');
    expect(rule.definition.actions.category_id).toBe('cat_subs_streaming~usr_v1');
    // Una seconda volta non cambia nulla.
    expect((await c.get('/api/bootstrap')).json.categories.length).toBe(b.categories.length);
  });
  it('un account con TUTTE le categorie vecchie diventa uguale a uno nuovo, senza perdere una spesa', async () => {
    const c = new Client('10.40.0.3');
    c.cookie = `ledgy_session=${OLD.v1FullSession}`;
    const fresh = new Client('10.40.0.4');
    await fresh.post('/api/guest');
    const base = (id: string) => id.split('~')[0];
    const shape = async (x: Client) => (await x.get('/api/categories')).json.items
      .map((k: any) => `${base(k.id)}|${k.parent_id ? base(k.parent_id) : ''}|${k.name}|${k.archived}`).sort();
    expect((await c.get('/api/bootstrap')).status).toBe(200);
    // Stesse categorie, stessi nomi e stessi gruppi spenti di un account appena creato.
    const [got, want] = [await shape(c), await shape(fresh)];
    expect(got).toEqual(want);
    // Le categorie tolte non ci sono più.
    const ids = new Set((await c.get('/api/categories')).json.items.map((k: any) => base(k.id)));
    for (const old of ['cat_life', 'cat_comm', 'cat_shop_online', 'cat_shop_pharmacy', 'cat_invest_savings']) expect(ids.has(old)).toBe(false);
    // Ogni spesa c'è ancora e punta a una categoria esistente e accesa.
    const items = (await c.get('/api/transactions?limit=500')).json.items;
    expect(items.length).toBe(V1_CATEGORIES.length);
    const on = new Set((await c.get('/api/bootstrap')).json.categories.map((k: any) => k.id));
    expect(items.filter((t: any) => !on.has(t.category_id))).toEqual([]);
    // Esempi di spostamento.
    const byMerchant = new Map(items.map((t: any) => [t.merchant, base(t.category_id)]));
    const at = (oldId: string) => byMerchant.get(`Spesa ${V1_CATEGORIES.findIndex((k) => k.id === oldId)}`);
    expect(at('cat_life_streaming')).toBe('cat_subs_streaming');
    expect(at('cat_comm_phone')).toBe('cat_subs_phone');
    expect(at('cat_shop_pharmacy')).toBe('cat_health_pharmacy');
    expect(at('cat_food_restaurant')).toBe('cat_food_restaurant');
    expect(at('cat_income_salary')).toBe('cat_income_salary');
    // La regola di allora punta alla categoria nuova, e le statistiche funzionano.
    const rule = (await c.get('/api/rules')).json.items.find((r: any) => r.name === 'Telefono');
    expect(base(rule.definition.actions.category_id)).toBe('cat_subs_phone');
    expect((await c.get('/api/stats?from=2026-11-01&to=2026-12-01')).json.count).toBe(V1_CATEGORIES.length);
    // La cattura usa le categorie nuove.
    const phone = await newDevice(c);
    const r = await c.post(phone, { text: 'Paid 15.99 USD to Netflix' });
    expect(base((await c.get(`/api/transactions/${r.json.transaction_id}`)).json.category_id)).toBe('cat_subs_streaming');
  });
  it('un account nuovo ha già le categorie nuove, con i gruppi facoltativi spenti', async () => {
    const own: Record<string, string> = {};
    const g = await newGuest('10.40.0.2');
    await loadOwn(g, own);
    expect(own.cat_subs_dating && own.cat_work_ai && own.cat_income_crypto && own.cat_health_surgery).toBeTruthy();
    expect(own.cat_family).toBeUndefined();
    expect(own.cat_life).toBeUndefined();
  });
});

describe('cattura che impara', () => {
  const c = new Client('10.41.0.1');
  const own: Record<string, string> = {};
  let phone = '';
  beforeAll(async () => {
    await c.post('/api/guest');
    await loadOwn(c, own);
    phone = await newDevice(c);
  });
  it('"50 AED restaurant" ha negozio e categoria, senza passare da "da rivedere"', async () => {
    const r = await c.post(phone, { title: 'ntfy.sh/23-usd-reload', text: 'ntfy.sh/23-usd-reload\n\n50 AED restaurant', amount: '50', currency: 'AED', merchant: '' });
    const t = (await c.get(`/api/transactions/${r.json.transaction_id}`)).json;
    expect(r.json.status).toBe('created');
    expect(t).toMatchObject({ merchant: 'restaurant', category_id: own.cat_food_restaurant, status: 'confirmed' });
  });
  it('le parole chiave funzionano in altre lingue e con le marche', async () => {
    for (const [text, cat] of [['Paid 15.99 USD to Netflix', 'cat_subs_streaming'], ['Pagaste 12 EUR en Restaurante Casa Pepe', 'cat_food_restaurant'], ['Payment 20 USD Claude.ai subscription', 'cat_work_ai']]) {
      const r = await c.post(phone, { text });
      expect((await c.get(`/api/transactions/${r.json.transaction_id}`)).json.category_id).toBe(own[cat]);
    }
  });
  it('dopo una correzione la spesa successiva dello stesso negozio va nella categoria corretta', async () => {
    const first = (await c.get('/api/transactions?merchant=restaurant')).json.items[0];
    const put = await c.put(`/api/transactions/${first.id}`, { category_id: own.cat_food_fastfood });
    expect(put.json).toMatchObject({ ok: true, others: 0, merchant: 'restaurant' });
    const r = await c.post(phone, { text: '30 AED restaurant' });
    expect((await c.get(`/api/transactions/${r.json.transaction_id}`)).json.category_id).toBe(own.cat_food_fastfood);
  });
  it('si può applicare la correzione a tutte le spese dello stesso negozio', async () => {
    const items = (await c.get('/api/transactions?merchant=restaurant')).json.items;
    const put = await c.put(`/api/transactions/${items[0].id}`, { category_id: own.cat_food_restaurant });
    expect(put.json.others).toBe(1);
    expect((await c.post('/api/transactions/recategorize', { merchant: 'Restaurant', category_id: own.cat_food_restaurant })).json.changed).toBe(1);
    const after = (await c.get('/api/transactions?merchant=restaurant')).json.items;
    expect(after.every((t: any) => t.category_id === own.cat_food_restaurant)).toBe(true);
  });
});

describe('gestione categorie, preferiti, impostazioni', () => {
  const c = new Client('10.42.0.1');
  const own: Record<string, string> = {};
  beforeAll(async () => {
    await c.post('/api/guest');
    await loadOwn(c, own);
  });
  it('elenca anche le categorie spente e si accende un gruppo con tutte le sottocategorie', async () => {
    const all = (await c.get('/api/categories')).json.items;
    const family = all.find((x: any) => x.id === `cat_family~${own.cat_food.split('~')[1]}`);
    expect(family.archived).toBe(1);
    expect((await c.post(`/api/categories/${family.id}/enabled`, { enabled: true })).status).toBe(200);
    const boot = (await c.get('/api/bootstrap')).json.categories;
    expect(boot.filter((x: any) => x.id === family.id || x.parent_id === family.id).length).toBe(4);
    await c.post(`/api/categories/${family.id}/enabled`, { enabled: false });
    expect((await c.get('/api/bootstrap')).json.categories.some((x: any) => x.parent_id === family.id)).toBe(false);
  });
  it('elimina un gruppo spostando movimenti e regole nella categoria scelta', async () => {
    const t = (await c.post('/api/transactions', { amount: 9, currency: 'EUR', merchant: 'Spotify', category_id: own.cat_subs_streaming })).json.id;
    const rule = (await c.post('/api/rules', { name: 'Musica', definition: { conditions: [{ field: 'merchant', op: 'contains', value: 'spotify' }], actions: { category_id: own.cat_subs_streaming }, bands: [{ min: 1, actions: { ask: [own.cat_subs_streaming, own.cat_subs_games, own.cat_fun_events] } }] } })).json.id;
    expect((await c.del(`/api/categories/${own.cat_subs}?into=${own.cat_subs_streaming}`)).status).toBe(400);
    expect((await c.del(`/api/categories/${own.cat_subs}?into=${own.cat_fun_events}`)).status).toBe(200);
    expect((await c.get(`/api/transactions/${t}`)).json.category_id).toBe(own.cat_fun_events);
    const def = (await c.get('/api/rules')).json.items.find((r: any) => r.id === rule).definition;
    expect(def.actions.category_id).toBe(own.cat_fun_events);
    expect(def.bands[0].actions.ask).toBeUndefined(); // restava una sola scelta: niente più "chiedimi"
    const boot = (await c.get('/api/bootstrap')).json.categories;
    expect(boot.some((x: any) => x.id === own.cat_subs || x.parent_id === own.cat_subs)).toBe(false);
  });
  it('elimina una sottocategoria lasciando i movimenti senza categoria se non se ne sceglie una', async () => {
    const t = (await c.post('/api/transactions', { amount: 3, currency: 'EUR', merchant: 'Edicola', category_id: own.cat_shop_hobby })).json.id;
    expect((await c.del(`/api/categories/${own.cat_shop_hobby}`)).status).toBe(200);
    expect((await c.get(`/api/transactions/${t}`)).json.category_id).toBeNull();
    expect((await c.del(`/api/categories/${own.cat_shop_hobby}`)).status).toBe(400);
  });
  it('salva, elenca e toglie i preferiti', async () => {
    expect((await c.post('/api/favorites', { type: 'income', amount: 0, currency: 'EUR' })).status).toBe(400);
    const id = (await c.post('/api/favorites', { name: 'Stipendio', type: 'income', amount: 2500, currency: 'EUR', category_id: own.cat_income_salary, note: 'mensile' })).json.id;
    await c.post('/api/favorites', { merchant: 'Caffè', amount: 35000, currency: 'IDR', category_id: own.cat_food_bar });
    const items = (await c.get('/api/favorites')).json.items;
    expect(items.map((f: any) => f.name)).toEqual(['Stipendio', 'Caffè']);
    expect(items[0]).toMatchObject({ type: 'income', amount: 2500, note: 'mensile' });
    await c.del(`/api/favorites/${id}`);
    expect((await c.get('/api/favorites')).json.items.length).toBe(1);
  });
  it('i preferiti di un account non si vedono da un altro', async () => {
    const other = new Client('10.42.0.3');
    await other.post('/api/guest');
    expect((await other.get('/api/favorites')).json.items).toEqual([]);
  });
  it('valuta di visualizzazione e tema si salvano e finiscono nel backup', async () => {
    expect((await c.put('/api/settings', { display_currency: 'XYZ' })).status).toBe(400);
    expect((await c.put('/api/settings', { theme: 'rosa' })).status).toBe(400);
    expect((await c.put('/api/settings', { display_currency: 'AED', theme: 'blue' })).status).toBe(200);
    expect((await c.get('/api/bootstrap')).json.settings).toMatchObject({ display_currency: 'AED', theme: 'blue' });
    const settings = (await c.get('/api/backup/export?table=settings')).json.rows;
    expect(settings).toEqual(expect.arrayContaining([{ key: 'display_currency', value: 'AED' }, { key: 'theme', value: 'blue' }]));
    expect((await c.get('/api/backup/export?table=favorites')).json.rows.length).toBe(1);
  });
  it('i nuovi temi sopravvivono al ripristino e non sostituiscono Acqua in Aggiungi', async () => {
    const from = new Client('10.42.0.5');
    const to = new Client('10.42.0.6');
    await from.post('/api/guest');
    await to.post('/api/guest');
    for (const theme of ['ossidiana', 'yuhi']) {
      expect((await from.put('/api/settings', { theme })).status).toBe(200);
      const rows = (await from.get('/api/backup/export?table=settings')).json.rows;
      expect(rows).toContainEqual({ key: 'theme', value: theme });
      await to.put('/api/settings', { theme: 'aqua1' });
      for (const mode of ['merge', 'restore']) {
        expect((await to.post('/api/backup/import/chunk', { mode, table: 'settings', rows, maps: {} })).status).toBe(200);
        expect((await to.get('/api/bootstrap')).json.settings.theme).toBe(mode === 'merge' ? 'aqua1' : theme);
      }
    }
  });
  it('il backup con i preferiti si reimporta in un altro account', async () => {
    const b = await exportAll(c);
    b.tables.favorites = (await c.get('/api/backup/export?table=favorites')).json.rows;
    const d = new Client('10.42.0.4');
    await d.post('/api/guest');
    expect((await importAll(d, b, 'replace')).status).toBe(200);
    const fav = (await d.get('/api/favorites')).json.items;
    expect(fav.map((f: any) => f.name)).toEqual(['Caffè']);
    const dOwn: Record<string, string> = {};
    await loadOwn(d, dOwn);
    expect((await d.get('/api/bootstrap')).json.settings.display_currency).toBe('AED');
    expect((await c.get('/api/favorites')).json.items.length).toBe(1); // l'originale resta dov'è
  });
});

describe('carta o banca e conti in altre valute', () => {
  const c = new Client('10.43.0.1');
  const own: Record<string, string> = {};
  let phone = '';
  let wise = '';
  beforeAll(async () => {
    await c.post('/api/guest');
    await loadOwn(c, own);
    phone = await newDevice(c);
    wise = (await c.post('/api/accounts', { name: 'Carta cripto', currency: 'USD' })).json.id;
  });
  it('"Card payment | Cashback" è una spesa, non un’entrata (notifica reale)', async () => {
    const r = await c.post(phone, { title: 'Card payment', text: '16,200.00 IDR | Grab* A-A3BLGUWWWGKVAV | Card payment | Cashback: +$0.04' });
    const t = (await c.get(`/api/transactions/${r.json.transaction_id}`)).json;
    expect(t).toMatchObject({ type: 'expense', amount: -16200000, currency: 'IDR', merchant: 'Grab', category_id: own.cat_transport_taxi });
  });
  it('scrivendo la carta una volta, Ledgy la ricorda per le notifiche con lo stesso titolo (e il conto)', async () => {
    const first = (await c.get('/api/transactions?merchant=Grab')).json.items[0];
    const put = await c.put(`/api/transactions/${first.id}`, { card: 'Carta cripto', account_id: wise });
    expect(put.json.source).toMatchObject({ card: 'Carta cripto', applied: 1 });
    const r = await c.post(phone, { title: 'Card payment', text: '45,000.00 IDR | KOPI KENANGAN | Card payment | Cashback: +$0.10' });
    const t = (await c.get(`/api/transactions/${r.json.transaction_id}`)).json;
    expect(t).toMatchObject({ card: 'Carta cripto', account_id: wise, type: 'expense' });
    // Un'altra fonte non prende la carta.
    const other = await c.post(phone, { title: 'Revolut', text: 'Hai pagato Rp20.000 a Warung' });
    expect((await c.get(`/api/transactions/${other.json.transaction_id}`)).json.card).toBe('Revolut');
  });
  it('il saldo di un conto in dollari conta anche le spese in rupie', async () => {
    const acc = (await c.get('/api/bootstrap')).json.accounts.find((a: any) => a.id === wise);
    // Grab 16.200 + Kopi 45.000 = 61.200 IDR = 3,06 € = 3,40 USD (tassi fissi dei test: IDR 0.00005, USD 0.9)
    expect(acc.balance).toBe(-3400);
  });
  it('cambia la valuta di un conto senza chiuderlo, convertendo il saldo iniziale', async () => {
    await c.put(`/api/accounts/${own.acc_cash}`, { initial_balance: 90 });
    const r = await c.put(`/api/accounts/${own.acc_cash}`, { currency: 'USD' });
    expect(r.json).toMatchObject({ currency: 'USD', initial_balance: 100000 });
    const acc = (await c.get('/api/bootstrap')).json.accounts.find((a: any) => a.id === own.acc_cash);
    expect(acc.currency).toBe('USD');
    expect((await c.put(`/api/accounts/${own.acc_cash}`, { currency: 'EURO' })).status).toBe(400);
    expect((await c.put(`/api/accounts/${own.acc_cash}`, { name: '  ' })).status).toBe(400);
  });
  it('un’entrata registrata per errore diventa una spesa, con il segno giusto e senza la categoria di entrata', async () => {
    const t = (await c.post('/api/transactions', { type: 'income', amount: 52900, currency: 'IDR', merchant: 'Grab', category_id: own.cat_income_refund })).json.id;
    expect((await c.put(`/api/transactions/${t}`, { type: 'expense', category_id: null })).status).toBe(200);
    const after = (await c.get(`/api/transactions/${t}`)).json;
    expect(after).toMatchObject({ type: 'expense', amount: -52900000, category_id: null });
    expect(after.amount_eur).toBeLessThan(0);
  });
  it('una notifica letta da un lettore per banca prende il nome del lettore come carta', async () => {
    const pattern = '(?<amount>[\\d.,]+) (?<currency>[A-Z]{3})\\W+(?<merchant>.+?)\\W+Card payment';
    expect((await c.post('/api/capture/parsers', { name: 'Xplace', app: 'Pagamento Xplace', pattern })).status).toBe(201);
    const r = await c.post(phone, { title: 'Pagamento Xplace', text: '52.50 EUR | GENKI* GT-652379 | Card payment | Cashback: +$2.35' });
    const t = (await c.get(`/api/transactions/${r.json.transaction_id}`)).json;
    expect(t).toMatchObject({ card: 'Xplace', type: 'expense', merchant: 'Genki', category_id: own.cat_health_insurance });
    expect(t.capture.detail).toContain('lettore: Xplace');
  });
  it('le carte riconosciute finiscono nel backup', async () => {
    const rows = (await c.get('/api/backup/export?table=capture_sources')).json.rows;
    // Dalla quarta verifica (caso 253) c'è anche il conto imparato per il telefono che ha mandato la notifica.
    expect(rows).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'card payment', card: 'Carta cripto', account_id: wise })]));
    expect(rows.filter((r: any) => r.key.startsWith('dev:'))).toEqual([expect.objectContaining({ key: expect.stringMatching(/\|card payment$/), card: null, account_id: wise })]);
  });
});

describe('lettore creato da una notifica arrivata', () => {
  const c = new Client('10.44.0.1');
  let phone = '';
  let txId = '';
  beforeAll(async () => {
    await c.post('/api/guest');
    phone = await newDevice(c);
  });
  it('dalla notifica arriva il modello proposto, il lettore dà la carta anche alle spese già arrivate', async () => {
    const text = '52,900.00 IDR | Grab* A-A3D4M24GXEQSAV | Card payment | Cashback: +$0.12';
    txId = (await c.post(phone, { title: '💳 Card payment', text })).json.transaction_id;
    expect((await c.get(`/api/transactions/${txId}`)).json.card).toBeNull();
    const pattern = suggestPattern(text)!;
    expect((await c.post('/api/capture/parsers/test', { pattern, text })).json.parsed).toMatchObject({ amount: 52900, currency: 'IDR', merchant: 'Grab* A-A3D4M24GXEQSAV' });
    const r = await c.post('/api/capture/parsers', { name: ' Xplace ', app: 'Card payment', pattern, sample: text });
    expect(r.json.applied).toBe(1);
    expect((await c.get(`/api/transactions/${txId}`)).json.card).toBe('Xplace');
    const next = await c.post(phone, { title: '💳 Card payment', text: '52.50 EUR | GENKI* GT-652379 | Card payment | Cashback: +$2.35' });
    expect((await c.get(`/api/transactions/${next.json.transaction_id}`)).json).toMatchObject({ card: 'Xplace', merchant: 'Genki', type: 'expense' });
  });
  it('rinominare il lettore rinomina la carta sulle spese', async () => {
    const id = (await c.get('/api/capture/parsers')).json.items[0].id;
    await c.put(`/api/capture/parsers/${id}`, { name: 'Xplace Visa' });
    expect((await c.get(`/api/transactions/${txId}`)).json.card).toBe('Xplace Visa');
  });
});

describe('carte e banche', () => {
  const c = new Client('10.45.0.1');
  let phone = '';
  let rev = '';
  beforeAll(async () => {
    await c.post('/api/guest');
    phone = await newDevice(c);
  });
  it('si sceglie la carta direttamente dalla notifica e vale per tutte quelle con lo stesso titolo', async () => {
    const first = await c.post(phone, { title: '💳 Card payment', text: '52,900.00 IDR | Grab* A-A3D4M24GXEQSAV | Card payment | Cashback: +$0.12' });
    await c.post(phone, { title: '💳 Card payment', text: '52.50 EUR | GENKI* GT-652379 | Card payment | Cashback: +$2.35' });
    rev = (await c.post(phone, { title: 'Revolut', text: 'Hai pagato 3,00 € a Caffè Bali' })).json.transaction_id;
    expect((await c.post(`/api/capture/captures/${first.json.capture_id}/card`, { card: 'Xplace' })).json).toMatchObject({ card: 'Xplace', applied: 2 });
    const list = (await c.get('/api/capture/captures')).json.items;
    expect(list.filter((x: any) => x.card === 'Xplace').length).toBe(2);
    const next = await c.post(phone, { title: '💳 Card payment', text: '16,200.00 IDR | Grab* A-B | Card payment | Cashback: +$0.04' });
    expect((await c.get(`/api/transactions/${next.json.transaction_id}`)).json.card).toBe('Xplace');
    expect((await c.get(`/api/transactions/${rev}`)).json.card).toBe('Revolut');
  });
  it('cambiare solo il conto di una spesa catturata non toglie la carta', async () => {
    const acc = (await c.post('/api/accounts', { name: 'Revolut EUR', currency: 'EUR' })).json.id;
    await c.put(`/api/transactions/${rev}`, { account_id: acc });
    expect((await c.get(`/api/transactions/${rev}`)).json).toMatchObject({ card: 'Revolut', account_id: acc });
  });
  it('la pagina Carte elenca le carte con le spese del mese e le fonti', async () => {
    const items = (await c.get('/api/cards')).json.items;
    const x = items.find((i: any) => i.name === 'Xplace');
    expect(x).toMatchObject({ count: 3 });
    expect(x.sources).toEqual(['💳 card payment']);
    expect(items.map((i: any) => i.name)).toContain('Revolut');
  });
  it('la spesa per carta divide lo stesso totale, non si somma', async () => {
    const when = (await c.get(`/api/transactions/${rev}`)).json.occurred_at as string;
    const from = `${when.slice(0, 7)}-01`;
    const [year, month] = from.split('-').map(Number);
    const to = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
    await c.post('/api/transactions', { amount: 4, currency: 'EUR', merchant: 'Mercato', occurred_at: when });
    const s = (await c.get(`/api/stats?from=${from}&to=${to}`)).json;
    const sum = s.by_card.reduce((a: number, x: any) => a + x.total, 0);
    expect(sum).toBe(s.spent);
    expect(s.by_card.find((x: any) => x.card === null).total).toBe(4000);
    expect(s.by_card.find((x: any) => x.card === 'Revolut').total).toBe(3000);
  });
  it('rinomina e toglie una carta ovunque', async () => {
    expect((await c.post('/api/cards/rename', { from: 'Xplace', to: 'Xplace Visa' })).json.changed).toBe(3);
    const r = await c.post(phone, { title: '💳 Card payment', text: '10,000.00 IDR | Warung | Card payment | Cashback: +$0.01' });
    expect((await c.get(`/api/transactions/${r.json.transaction_id}`)).json.card).toBe('Xplace Visa');
    expect((await c.post('/api/cards/rename', { from: 'Revolut', to: '' })).json.changed).toBe(1);
    expect((await c.get(`/api/transactions/${rev}`)).json.card).toBeNull();
  });
});

describe('intelligenza artificiale', () => {
  const c = new Client('10.46.0.1');
  const own: Record<string, string> = {};
  let phone = '';
  const aiStats = async () => (await fetch(`http://127.0.0.1:${AI_PORT}/stats`)).json() as Promise<{ gemini: number; nanogpt: number; geminiSearch: number; nanoOnline: number }>;
  const waitFor = async (fn: () => Promise<boolean>) => { for (let i = 0; i < 40; i++) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 150)); } return false; };
  beforeAll(async () => {
    await c.post('/api/guest');
    await loadOwn(c, own);
    phone = await newDevice(c);
  });
  it('senza chiavi non chiama nessuno e la spesa resta da rivedere', async () => {
    const before = await aiStats();
    const r = await c.post(phone, { title: '💳 Card payment', text: '137,709.00 IDR | Reload Sanctuary Canggu | Card payment | Cashback: +$0.30' });
    expect(r.json.status).toBe('review');
    await new Promise((x) => setTimeout(x, 500));
    expect((await c.get(`/api/transactions/${r.json.transaction_id}`)).json.category_id).toBeNull();
    expect((await aiStats()).gemini).toBe(before.gemini);
    expect((await c.post(`/api/transactions/${r.json.transaction_id}/ai`)).json.error).toContain('Manca una chiave');
  });
  it('le chiavi si salvano ma non tornano mai all’app', async () => {
    expect((await c.put('/api/ai', { gemini_key: 'gemini-ok', gemini_model: 'modello-inventato' })).status).toBe(400);
    expect((await c.put('/api/ai', { gemini_key: 'gemini-ok' })).status).toBe(200);
    const s = (await c.get('/api/ai')).json;
    expect(s).toMatchObject({ enabled: true, gemini: '…i-ok', nanogpt: null });
    expect(JSON.stringify(s)).not.toContain('gemini-ok');
    expect((await c.post('/api/ai/test')).json).toMatchObject({ ok: true, provider: 'gemini' });
    // Le chiavi sono nel backup (scelta del proprietario): passano a un'altra installazione o account.
    const rows = (await c.get('/api/backup/export?table=settings')).json.rows;
    expect(JSON.stringify(rows)).toContain('gemini-ok');
    const d = new Client('10.46.0.9');
    await d.post('/api/guest');
    await d.put('/api/ai', { nanogpt_key: 'nano-mia' });
    await d.post('/api/backup/import/chunk', { mode: 'merge', table: 'settings', rows, maps: {} });
    expect((await d.get('/api/ai')).json).toMatchObject({ gemini: '…i-ok', nanogpt: '…-mia' }); // "aggiungi": riempie solo ciò che manca
    await d.post('/api/backup/import/chunk', { mode: 'restore', table: 'settings', rows, maps: {} });
    expect((await d.get('/api/ai')).json).toMatchObject({ gemini: '…i-ok', nanogpt: '…-mia' });
  });
  it('una spesa senza categoria la riceve dall’AI in background, cercando il negozio sul web', async () => {
    const before = await aiStats();
    const r = await c.post(phone, { title: '💳 Card payment', text: '150,000.00 IDR | Reload Sanctuary Canggu | Card payment | Cashback: +$0.30' });
    expect(r.json.needs_ai).toBeUndefined();
    const ok = await waitFor(async () => (await c.get(`/api/transactions/${r.json.transaction_id}`)).json.category_id === own.cat_care_spa);
    expect(ok).toBe(true);
    const t = (await c.get(`/api/transactions/${r.json.transaction_id}`)).json;
    expect(t.status).toBe('confirmed');
    expect(t.capture.detail).toContain("categoria dall'AI (gemini)");
    const after = await aiStats();
    expect(after.geminiSearch).toBeGreaterThan(before.geminiSearch);
    // La volta dopo basta lo storico: niente AI.
    const again = await c.post(phone, { title: '💳 Card payment', text: '90,000.00 IDR | Reload Sanctuary Canggu | Card payment | Cashback: +$0.10' });
    expect((await c.get(`/api/transactions/${again.json.transaction_id}`)).json.category_id).toBe(own.cat_care_spa);
    expect((await aiStats()).gemini).toBe(after.gemini);
  });
  it('quando Gemini finisce le richieste gratuite passa a NanoGPT (con ricerca) e lo salta per un’ora', async () => {
    await c.put('/api/ai', { gemini_key: 'gemini-esaurita', nanogpt_key: 'nano-ok' });
    const first = (await c.get('/api/transactions?status=review')).json.items.find((x: any) => !x.category_id);
    const before = await aiStats();
    const r = await c.post(`/api/transactions/${first.id}/ai`);
    expect(r.json).toMatchObject({ category_id: own.cat_care_spa, provider: 'nanogpt' });
    const mid = await aiStats();
    expect(mid.gemini - before.gemini).toBe(2); // con la ricerca Google e poi senza
    expect(mid.nanoOnline - before.nanoOnline).toBe(1);
    expect((await c.get('/api/ai')).json.gemini_paused_until).toBeTruthy();
    await c.post(`/api/transactions/${first.id}/ai`);
    expect((await aiStats()).gemini).toBe(mid.gemini); // Gemini in pausa: non lo richiama
    // Una chiave Gemini nuova toglie la pausa.
    await c.put('/api/ai', { gemini_key: 'gemini-ok' });
    expect((await c.get('/api/ai')).json.gemini_paused_until).toBeNull();
  });
  it('si spegne e una chiave vuota si toglie; eliminando l’ospite spariscono le chiavi', async () => {
    await c.put('/api/ai', { enabled: false });
    expect((await c.post('/api/ai/test')).status).toBe(400);
    await c.put('/api/ai', { enabled: true, nanogpt_key: '' });
    expect((await c.get('/api/ai')).json.nanogpt).toBeNull();
  });
});

describe('regole predefinite per chi viaggia', () => {
  const c = new Client('10.47.0.1');
  const own: Record<string, string> = {};
  let phone = '';
  beforeAll(async () => {
    await c.post('/api/guest');
    await loadOwn(c, own);
    phone = await newDevice(c);
  });
  const cap = async (text: string) => (await c.get(`/api/transactions/${(await c.post(phone, { text })).json.transaction_id}`)).json;
  it('un account nuovo le ha, segnate come morbide', async () => {
    const rules = (await c.get('/api/rules')).json.items;
    const uber = rules.find((r: any) => r.name === 'Uber');
    expect(uber.definition.soft).toBe(true);
    expect(rules.filter((r: any) => r.definition.soft).length).toBeGreaterThan(25);
  });
  it('puliscono i nomi strani e danno la categoria', async () => {
    expect(await cap('You paid 12.50 USD to UBER *TRIP HELP.UBER.COM')).toMatchObject({ merchant: 'Uber', category_id: own.cat_transport_taxi });
    expect(await cap('You paid 8.00 USD to UBER *EATS PENDING')).toMatchObject({ merchant: 'Uber Eats', category_id: own.cat_food_delivery });
    expect(await cap('You paid 9.00 USD to Airalo eSIM')).toMatchObject({ category_id: own.cat_subs_phone });
    expect(await cap('You paid 45.00 USD to SafetyWing')).toMatchObject({ category_id: own.cat_health_insurance });
    // Riconosciuto come prelievo: diventa uno spostamento verso i Contanti IDR (funzione atm_transfer, accesa di base).
    expect(await cap('Cash withdrawal 1,000,000 IDR at ATM BCA')).toMatchObject({ type: 'transfer', amount: 1_000_000_000, category_id: null });
    expect(await cap('You paid 20.00 EUR to AMZN Mktp DE')).toMatchObject({ merchant: 'Amazon', category_id: own.cat_shop_other });
  });
  it('la tua correzione su un negozio vince sulla regola predefinita', async () => {
    const first = await cap('You paid 30.00 USD to UBER *TRIP');
    await c.put(`/api/transactions/${first.id}`, { category_id: own.cat_travel_activities });
    expect((await cap('You paid 25.00 USD to UBER *TRIP')).category_id).toBe(own.cat_travel_activities);
  });
  it('un account esistente riceve le regole nuove una volta sola', async () => {
    const v1 = new Client('10.47.0.2');
    v1.cookie = `ledgy_session=${OLD.v1FullSession}`;
    const names = (await v1.get('/api/rules')).json.items.map((r: any) => r.name);
    expect(names).toContain('Uber');
    expect(names).toContain('Telefono');
    expect(names.filter((n: string) => n === 'Uber').length).toBe(1);
    expect(names).toContain('Nome pulito: Starbucks'); // anche quelle della versione 4
  });
  it('dalla versione 3 alla 4 arrivano solo le regole nuove (quelle tolte non tornano)', async () => {
    const v3 = new Client('10.47.0.3');
    v3.cookie = `ledgy_session=${OLD.v3Session}`;
    await v3.get('/api/bootstrap');
    const names = (await v3.get('/api/rules')).json.items.map((r: any) => r.name);
    expect(names).toContain('Nome pulito: Starbucks');
    expect(names).toContain('Beach club di Bali');
    expect(names).not.toContain('Uber');
    await v3.get('/api/bootstrap');
    expect((await v3.get('/api/rules')).json.items.length).toBe(names.length);
  });
  it('versione 4: nomi puliti delle catene e categorie giuste per le spese tipiche', async () => {
    expect(await cap('You paid 85,000.00 IDR to STARBUCKS 1234 CANGGU')).toMatchObject({ merchant: 'Starbucks', category_id: own.cat_food_bar });
    expect(await cap('You paid 9.99 EUR to AMAZON PRIME*AB12CD')).toMatchObject({ merchant: 'Amazon Prime', category_id: own.cat_subs_shopping });
    expect(await cap('You paid 1,250,000.00 IDR to FINNS BEACH CLUB')).toMatchObject({ category_id: own.cat_fun_going_out });
    expect(await cap('You paid 48,000.00 IDR to MIE GACOAN DENPASAR')).toMatchObject({ merchant: 'Mie Gacoan', category_id: own.cat_food_fastfood });
    expect(await cap('You paid 150,000.00 IDR to SPBU PERTAMINA 54.801')).toMatchObject({ category_id: own.cat_vehicle_fuel });
    expect(await cap('You paid 230,000.00 IDR to Waterbom Bali')).toMatchObject({ category_id: own.cat_fun_activities });
    expect(await cap('You paid 6.50 EUR to Esselunga Milano')).toMatchObject({ merchant: 'Esselunga', category_id: own.cat_food_groceries });
  });
});

describe('Home personalizzabile', () => {
  const c = new Client('10.48.0.1');
  beforeAll(async () => { await c.post('/api/guest'); });
  it('parte con la disposizione predefinita, si cambia e finisce nel backup', async () => {
    expect((await c.get('/api/bootstrap')).json.settings.home_layout).toBeNull();
    expect((await c.put('/api/settings', { home_layout: ['hero', 3] })).status).toBe(400);
    // Schede che non esistono più (lo stato della cattura è passato in Altro) si scartano senza errore.
    expect((await c.put('/api/settings', { home_layout: ['hero', 'capture', 'widget-inventato'] })).status).toBe(200);
    expect((await c.get('/api/bootstrap')).json.settings.home_layout).toEqual(['hero']);
    expect((await c.put('/api/settings', { home_layout: ['hero', 'cashflow', 'recent', 'cashflow'] })).status).toBe(200);
    expect((await c.get('/api/bootstrap')).json.settings.home_layout).toEqual(['hero', 'cashflow', 'recent']);
    const rows = (await c.get('/api/backup/export?table=settings')).json.rows;
    expect(rows).toEqual(expect.arrayContaining([{ key: 'home_layout', value: '["hero","cashflow","recent"]' }]));
    const d = new Client('10.48.0.2');
    await d.post('/api/guest');
    await d.post('/api/backup/import/chunk', { mode: 'restore', table: 'settings', rows, maps: {} });
    expect((await d.get('/api/bootstrap')).json.settings.home_layout).toEqual(['hero', 'cashflow', 'recent']);
    await c.put('/api/settings', { home_layout: null });
    expect((await c.get('/api/bootstrap')).json.settings.home_layout).toBeNull();
  });
});

describe('svuota bilancio', () => {
  const c = new Client('10.49.0.1');
  const other = new Client('10.49.0.2');
  const own: Record<string, string> = {};
  let phone = '';
  beforeAll(async () => {
    await c.post('/api/guest');
    await other.post('/api/guest');
    await loadOwn(c, own);
    phone = await newDevice(c);
    // Un po' di tutto: movimenti, etichette, carta imparata, lettore, preferito, regola, categoria, conto, chiave AI, impostazioni.
    const cap = await c.post(phone, { title: '💳 Card payment', text: '52,900.00 IDR | Grab* A-1 | Card payment | Cashback: +$0.12' });
    await c.post(`/api/capture/captures/${cap.json.capture_id}/card`, { card: 'Xplace' });
    await c.post('/api/transactions', { amount: 5, currency: 'EUR', merchant: 'Caffè', labels: ['Viaggio'] });
    await c.post('/api/transactions', { type: 'income', amount: 900, currency: 'EUR', merchant: 'Stipendio' });
    await c.post('/api/capture/parsers', { name: 'Xplace', app: 'Card payment', pattern: '(?<amount>[\\d.,]+) (?<currency>[A-Z]{3})' });
    await c.post('/api/favorites', { name: 'Caffè', amount: 3, currency: 'EUR' });
    await c.post('/api/rules', { name: 'Mia', definition: { conditions: [{ field: 'merchant', op: 'contains', value: 'xyz' }], actions: { category_id: own.cat_food_bar } } });
    await c.post('/api/categories', { name: 'Mia categoria', kind: 'expense' });
    await c.post('/api/accounts', { name: 'Revolut', currency: 'EUR', initial_balance: 100 });
    await c.put('/api/ai', { gemini_key: 'gemini-ok' });
    await c.put('/api/settings', { display_currency: 'USD', home_layout: ['hero', 'cashflow'] });
    await other.post('/api/transactions', { amount: 7, currency: 'EUR', merchant: 'Di un altro' });
  });
  it('senza conferma non fa nulla', async () => {
    expect((await c.post('/api/account/wipe-transactions', {})).status).toBe(400);
    expect((await c.get('/api/transactions')).json.items.length).toBe(3);
  });
  it('cancella solo i movimenti e le notifiche, tiene tutte le impostazioni', async () => {
    const r = await c.post('/api/account/wipe-transactions', { confirm: 'SVUOTA' });
    expect(r.json).toMatchObject({ ok: true, deleted: 3 });
    expect((await c.get('/api/transactions')).json.items).toEqual([]);
    expect((await c.get('/api/capture/captures')).json.items).toEqual([]);
    const b = (await c.get('/api/bootstrap')).json;
    expect(b.review_count).toBe(0);
    expect(b.categories.some((x: any) => x.name === 'Mia categoria')).toBe(true);
    expect(b.accounts.map((a: any) => a.name).sort()).toEqual(['Contanti', 'Revolut']);
    expect(b.accounts.find((a: any) => a.name === 'Revolut').balance).toBe(100000);
    expect(b.labels.map((l: any) => l.name)).toContain('Viaggio');
    expect(b.settings).toMatchObject({ display_currency: 'USD', home_layout: ['hero', 'cashflow'] });
    expect((await c.get('/api/rules')).json.items.some((x: any) => x.name === 'Mia')).toBe(true);
    expect((await c.get('/api/capture/parsers')).json.items.length).toBe(1);
    expect((await c.get('/api/favorites')).json.items.length).toBe(1);
    expect((await c.get('/api/ai')).json.gemini).toBe('…i-ok');
    expect((await c.get('/api/capture/devices')).json.items.length).toBe(1);
    // Le spese di un altro account non si toccano.
    expect((await other.get('/api/transactions')).json.items.length).toBe(1);
  });
  it('dopo lo svuotamento il telefono e la carta imparata funzionano ancora', async () => {
    const r = await c.post(phone, { title: '💳 Card payment', text: '16,200.00 IDR | Grab* A-2 | Card payment | Cashback: +$0.04' });
    expect((await c.get(`/api/transactions/${r.json.transaction_id}`)).json).toMatchObject({ card: 'Xplace', type: 'expense' });
  });
});

describe('chiavi AI tra ospite e account', () => {
  it('entrando in un account senza chiavi, quelle messe da ospite passano all’account', async () => {
    const acc = new Client('10.50.0.1');
    await acc.post('/api/register', { email: 'ai@example.com', password: 'password-ai-123' });
    const g = new Client('10.50.0.2');
    await g.post('/api/guest');
    await g.put('/api/ai', { gemini_key: 'gemini-ok' });
    expect((await g.post('/api/login', { email: 'ai@example.com', password: 'password-ai-123' })).status).toBe(200);
    expect((await g.get('/api/ai')).json.gemini).toBe('…i-ok');
  });
});

describe('saldo di tutti i conti', () => {
  it('ogni conto ha il controvalore in euro al cambio di oggi, e la somma è il saldo della Home', async () => {
    const c = new Client('10.51.0.1');
    await c.post('/api/guest');
    const usd = (await c.post('/api/accounts', { name: 'Wise USD', currency: 'USD', initial_balance: 100 })).json.id;
    await c.post('/api/transactions', { amount: 30, currency: 'USD', merchant: 'Grab', account_id: usd });
    const accs = (await c.get('/api/bootstrap')).json.accounts as Array<{ id: string; balance: number; balance_eur: number | null; currency: string }>;
    const a = accs.find((x) => x.id === usd)!;
    expect(a.balance).toBe(70_000);
    expect(a.balance_eur).toBe(63_000); // 70 USD × 0,9
    for (const x of accs.filter((x) => x.currency === 'EUR')) expect(x.balance_eur).toBe(x.balance);
  });
});

describe('import da Wallet (API ufficiale)', () => {
  const c = new Client('10.52.0.1');
  const own: Record<string, string> = {};
  type Prep = { total: number; first: string; ledgy: { count: number }; accounts: any[]; categories: any[]; labels: string[] };
  let prep: Prep;
  const run = async (client: Client, token: string, accounts: Record<string, string>, categories: Record<string, string>, before?: string) => {
    const sum = { imported: 0, already: 0, skipped: 0, waits: 0 };
    let offset: number | null = 0;
    while (offset != null) {
      const r: any = (await client.post('/api/import/wallet/page', { token, offset, accounts, categories, before })).json;
      if (r.retry_after) { sum.waits++; await new Promise((ok) => setTimeout(ok, 50)); continue; }
      sum.imported += r.imported; sum.already += r.already; sum.skipped += r.skipped;
      offset = r.next;
    }
    return sum;
  };
  const catMap = (p: Prep) => Object.fromEntries(p.categories.map((x) => [x.id, x.suggest]));
  beforeAll(async () => {
    await c.post('/api/guest');
    await loadOwn(c, own);
  });
  it('controlla la chiave senza salvarla', async () => {
    expect((await c.post('/api/import/wallet/prepare', { token: 'sbagliata-123' })).json.error).toContain('non è valida');
    expect((await c.post('/api/import/wallet/prepare', { token: 'wallet-sync' })).status).toBe(424);
    expect((await c.post('/api/import/wallet/prepare', {})).status).toBe(400);
  });
  it('legge conti, categorie ed etichette e propone dove metterli', async () => {
    const raw = await c.post('/api/import/wallet/prepare', { token: 'wallet-ok' });
    if (raw.status !== 200) throw new Error(JSON.stringify(raw));
    prep = raw.json;
    expect(prep.total).toBe(252); // tutta la storia, non solo gli ultimi 3 mesi
    expect(prep.first).toBe('2024-01-01');
    expect(prep.accounts.map((a) => [a.name, a.currency, a.suggest])).toEqual([['Revolut EUR', 'EUR', 'new'], ['Contanti IDR', 'IDR', 'new']]);
    const s = catMap(prep);
    expect(s['wc-groc']).toBe(own.cat_food_groceries);
    expect(s['wc-rest']).toBe(own.cat_food_restaurant);
    expect(s['wc-gift']).toBe(own.cat_shop_other); // Regali è spento: si usa la scelta successiva
    expect(s['wc-wage']).toBe(own.cat_income_salary);
    expect(s['wc-warung']).toBe(own.cat_food_restaurant);
    expect(s['wc-strana']).toBe(own.cat_transport);
    expect(prep.labels).toEqual(['Viaggio Bangkok']);
  });
  it('importa tutto una volta sola, con cambi, trasferimenti, etichette e saldi come in Wallet', async () => {
    const start = (await c.post('/api/import/wallet/start', { accounts: prep.accounts.map((a) => ({ ...a, target: a.suggest })), labels: prep.labels })).json;
    if (!start.accounts) throw new Error('start ' + JSON.stringify(start));
    const first = await c.post('/api/import/wallet/page', { token: 'wallet-ok', offset: 0, accounts: start.accounts, categories: catMap(prep) });
    if (first.status !== 200) throw new Error('page ' + JSON.stringify(first));
    const sum = await run(c, 'wallet-ok', start.accounts, catMap(prep));
    sum.imported += first.json.imported; sum.already -= first.json.imported;
    expect(sum).toMatchObject({ imported: 249, already: 0, skipped: 3 }); // quello annullato non entra; quelli con la data illeggibile o impossibile (31 febbraio) si saltano senza fermare la pagina
    const items = (await c.get('/api/transactions?limit=500')).json.items as any[];
    const by = (m: string) => items.find((t) => t.merchant === m);
    expect(by('Warung Made')).toMatchObject({ amount: -150_000_000, currency: 'IDR', amount_eur: -8700, category_id: own.cat_food_restaurant,
      account_id: start.accounts['wa-cash'], note: 'pranzo', occurred_at: '2026-10-05T12:30:00+08:00', source: 'wallet', nature: 'want' });
    // La natura viene dalla categoria come negli altri percorsi: senza, gli anni importati finivano in «Natura non assegnata» (A7).
    expect(items.filter((t) => t.category_id && t.type === 'expense' && !t.nature)).toHaveLength(0);
    expect(by('Cliente SRL')).toMatchObject({ type: 'income', amount: 2_500_000, category_id: own.cat_income_salary });
    // Un rimborso che in Wallet stava nella categoria della spesa resta un'entrata senza categoria; il 31 febbraio non diventa il 3 marzo.
    expect(by('Rimborso ristorante')).toMatchObject({ type: 'income', amount: 7000, category_id: null });
    expect(by('Trentuno febbraio')).toBeUndefined();
    expect(by('Som Tam Nua')).toMatchObject({ labels: ['Viaggio Bangkok'], place: 'Siam Square' });
    const transfers = items.filter((t) => t.type === 'transfer');
    expect(transfers.map((t) => t.transfer_group)).toEqual(['wt-1', 'wt-1']);
    expect(items.some((t) => t.amount === -999_000)).toBe(false);
    // Di nuovo: niente doppioni.
    expect(await run(c, 'wallet-ok', start.accounts, catMap(prep))).toMatchObject({ imported: 0, already: 249 });
    expect((await c.post('/api/import/wallet/finish', { token: 'wallet-ok', align: start.accounts })).json.aligned).toBe(2);
    const accs = (await c.get('/api/bootstrap')).json.accounts as any[];
    expect(accs.find((a) => a.id === start.accounts['wa-revolut']).balance).toBe(1_234_500);
    expect(accs.find((a) => a.id === start.accounts['wa-cash']).balance).toBe(500_000_000);
    // I trasferimenti non sono spese.
    const st = (await c.get('/api/stats?from=2026-10-06&to=2026-10-07')).json;
    expect(st.spent).toBe(0);
    // Un secondo giro di "start" ritrova gli stessi conti invece di crearne di nuovi.
    const again = (await c.post('/api/import/wallet/start', { accounts: prep.accounts.map((a) => ({ ...a, target: 'new' })), labels: prep.labels })).json;
    expect(again.accounts).toEqual(start.accounts);
  });
  it('può fermarsi a una data (per non sovrapporsi a Ledgy) e aspetta se Wallet chiede una pausa', async () => {
    const d = new Client('10.52.0.2');
    await d.post('/api/guest');
    const p = (await d.post('/api/import/wallet/prepare', { token: 'wallet-lento' })).json;
    const start = (await d.post('/api/import/wallet/start', { accounts: p.accounts.map((a: any) => ({ ...a, target: a.suggest })), labels: [] })).json;
    const sum = await run(d, 'wallet-lento', start.accounts, catMap(p), '2025-01-01');
    expect(sum.imported).toBe(122);
    expect(sum.waits).toBe(1);
  });
});

describe('budget', () => {
  const c = new Client('10.53.0.1');
  const own: Record<string, string> = {};
  beforeAll(async () => { await c.post('/api/guest'); await loadOwn(c, own); });
  it('il totale è il tetto: lo sforamento di una categoria si toglie dal resto', async () => {
    expect((await c.get('/api/budgets?today=2026-11-17')).json).toMatchObject({ total: null, categories: [] });
    await c.put('/api/budgets', { category_id: '*', amount: 1_000_000 });
    await c.put('/api/budgets', { category_id: own.cat_food, amount: 300_000 });
    expect((await c.put('/api/budgets', { category_id: own.cat_income_salary, amount: 5 })).status).toBe(400);
    const add = (amount: number, category_id: string, when = '2026-11-10T12:00:00+08:00') => c.post('/api/transactions', { amount, currency: 'EUR', merchant: 'x', category_id, occurred_at: when });
    await add(200, own.cat_food_restaurant);
    await add(150, own.cat_food_groceries);
    await add(100, own.cat_transport_taxi);
    await add(999, own.cat_transport_taxi, '2026-10-10T12:00:00+08:00'); // mese prima: non conta
    const v = (await c.get('/api/budgets?month=2026-11&today=2026-11-17')).json;
    expect(v.total).toMatchObject({ amount: 1_000_000, spent: 450_000, left: 550_000, per_day: Math.floor(550_000 / 14 / 10) * 10 });
    expect(v.categories).toEqual([{ category_id: own.cat_food, amount: 300_000, spent: 350_000, left: -50_000, pct: 117 }]);
    // Resto: 700 di budget, 100 spesi fuori dal cibo, 50 di sforamento del cibo → 550.
    expect(v.rest).toEqual({ amount: 700_000, spent: 100_000, left: 550_000 });
    // Nel backup e tolto con importo vuoto.
    const rows = (await c.get('/api/backup/export?table=budgets')).json.rows;
    expect(rows.map((r: any) => [r.category_id, r.amount]).sort()).toEqual([['*', 1_000_000], [own.cat_food, 300_000]].sort());
    await c.put('/api/budgets', { category_id: own.cat_food, amount: null });
    expect((await c.get('/api/budgets?month=2026-11&today=2026-11-17')).json.categories).toEqual([]);
  });
});

describe('filtri dei movimenti e viaggi', () => {
  const c = new Client('10.54.0.1');
  const own: Record<string, string> = {};
  const add = (amount: number, merchant: string, when: string, extra: Record<string, unknown> = {}) =>
    c.post('/api/transactions', { amount, currency: 'EUR', merchant, occurred_at: `${when}T12:00:00+07:00`, ...extra }).then((r) => r.json.id as string);
  const ids: Record<string, string> = {};
  beforeAll(async () => {
    await c.post('/api/guest');
    await loadOwn(c, own);
    ids.volo = await add(320, 'AirAsia', '2026-11-20', { category_id: own.cat_transport_flights });
    ids.cena = await add(25, 'Som Tam Nua', '2026-12-04', { category_id: own.cat_food_restaurant, card: 'Revolut', labels: ['Thailandia'] });
    ids.hotel = await add(180, 'Lub d Siam', '2026-12-05', { category_id: own.cat_travel_hotel, card: 'Revolut' });
    ids.affitto = await add(600, 'Villa Canggu', '2026-12-06', { category_id: own.cat_home_rent });
    ids.thb = (await c.post('/api/transactions', { amount: 500, currency: 'IDR', merchant: 'Grab', occurred_at: '2026-12-07T12:00:00+07:00', category_id: own.cat_transport_taxi })).json.id;
    ids.dopo = await add(40, 'Pepito', '2026-12-20', { category_id: own.cat_food_groceries });
    await c.post('/api/transactions', { type: 'income', amount: 1000, currency: 'EUR', merchant: 'Cliente', occurred_at: '2026-12-01T12:00:00+07:00' });
    for (const id of [ids.cena, ids.hotel]) await c.put(`/api/transactions/${id}`, { card: 'Revolut' });
  });
  it('cerca e filtra, con i totali di tutto il filtro', async () => {
    const get = async (qs: string) => (await c.get(`/api/transactions?sum=1&${qs}`)).json;
    expect((await get('q=revolut')).items.map((t: any) => t.merchant).sort()).toEqual(['Lub d Siam', 'Som Tam Nua']);
    expect((await get('card=Revolut')).summary).toEqual({ count: 2, spent: 205_000, income: 0, missing_fx: 0 });
    expect((await get('type=income')).summary).toMatchObject({ count: 1, income: 1_000_000 });
    expect((await get('min=100000&max=400000')).items.map((t: any) => t.merchant).sort()).toEqual(['AirAsia', 'Lub d Siam']);
    const label = (await c.get('/api/bootstrap')).json.labels.find((l: any) => l.name === 'Thailandia').id;
    expect((await get(`label=${label}`)).items.map((t: any) => t.merchant)).toEqual(['Som Tam Nua']);
    expect((await get('from=2026-12-01&to=2026-12-06&type=expense')).summary.count).toBe(2);
  });
  it('cerca percentuali e trattini bassi letterali nei nomi di negozio', async () => {
    for (const merchant of ['Sconto 10%', 'Sconto 1000', 'Spesa_Roma', 'Spesa Roma']) await add(1, merchant, '2026-08-18');
    for (const q of ['sconto 10%', 'spesa_Roma']) {
      const rows = (await c.get(`/api/transactions?q=${encodeURIComponent(q)}`)).json.items;
      expect(rows.map((t: any) => t.merchant.toLowerCase())).toEqual([q.toLowerCase()]);
    }
  });
  it('restituisce il netto del giorno intero con pagine troncate e fusi alternati, entro i filtri', async () => {
    const merchant = 'Due giorni di viaggio';
    await add(3, merchant, '2026-08-02', { occurred_at: '2026-08-02T18:00:00+08:00' });
    await add(5, merchant, '2026-08-01', { occurred_at: '2026-08-01T21:00:00-10:00' });
    await add(8, merchant, '2026-08-02', { occurred_at: '2026-08-02T01:00:00+08:00', type: 'income' });
    await add(99, 'Fuori dal filtro', '2026-08-02');
    const path = `/api/transactions?day_net=1&sum=1&limit=1&merchant=${encodeURIComponent(merchant)}`;
    const first = (await c.get(path)).json;
    expect(first.items).toHaveLength(1);
    expect(first.summary).toEqual({ count: 3, spent: 8000, income: 8000, missing_fx: 0 });
    expect(first.day_net).toEqual({ '2026-08-02': 5000 });
    expect((await c.get(`${path}&offset=1`)).json.day_net).toEqual({ '2026-08-01': -5000 });
    expect((await c.get(`${path}&offset=2`)).json.day_net).toEqual(first.day_net);
    expect((await c.get(`${path}&offset=3`)).json.day_net).toEqual({});
    expect((await c.get(`${path}&type=expense`)).json.day_net).toEqual({ '2026-08-02': -3000 });
  });
  it('un viaggio raccoglie le spese delle sue date, più e meno quelle scelte a mano', async () => {
    expect((await c.post('/api/trips', { name: 'Bangkok', start_date: '2026-12-10', end_date: '2026-12-01' })).status).toBe(400);
    const trip = (await c.post('/api/trips', { name: 'Bangkok', place: 'Thailandia', start_date: '2026-12-03', end_date: '2026-12-08' })).json.id;
    expect((await c.get(`/api/trips/of/${ids.cena}`)).json.trip).toMatchObject({ id: trip, name: 'Bangkok' });
    await c.put(`/api/trips/of/${ids.volo}`, { trip_id: trip }); // il volo comprato prima
    await c.put(`/api/trips/of/${ids.affitto}`, { trip_id: null }); // l'affitto di casa non c'entra
    expect((await c.get(`/api/trips/of/${ids.affitto}`)).json.trip).toBeNull();
    const v = (await c.get(`/api/trips/${trip}`)).json;
    expect(v).toMatchObject({ days: 6, count: 4, spent: 320_000 + 25_000 + 180_000 + 30 }); // 500 IDR = 0,025 € → 0,03 € (arrotondamento simmetrico, caso 13)
    expect(v.by_category[0]).toMatchObject({ category_id: own.cat_transport_flights, total: 320_000 });
    expect(v.by_currency.map((x: any) => x.currency)).toEqual(['EUR', 'IDR']);
    // Le spese restano nelle loro categorie.
    expect((await c.get(`/api/transactions/${ids.cena}`)).json.category_id).toBe(own.cat_food_restaurant);
    // Filtro dei movimenti per viaggio e lista con il totale.
    expect((await c.get(`/api/transactions?trip=${trip}`)).json.items.map((t: any) => t.merchant).sort()).toEqual(['AirAsia', 'Grab', 'Lub d Siam', 'Som Tam Nua']);
    expect((await c.get('/api/trips')).json.items[0]).toMatchObject({ name: 'Bangkok', spent: v.spent });
    // Nel backup; cancellando il viaggio spariscono anche le scelte a mano.
    expect((await c.get('/api/backup/export?table=trip_items')).json.rows).toHaveLength(2);
    await c.del(`/api/trips/${trip}`);
    expect((await c.get('/api/backup/export?table=trip_items')).json.rows).toHaveLength(0);
  });
});

describe('spese ricorrenti', () => {
  const c = new Client('10.55.0.1');
  beforeAll(async () => {
    await c.post('/api/guest');
    for (const d of ['2026-08-03', '2026-09-03', '2026-10-03', '2026-11-03']) await c.post('/api/transactions', { amount: 9.99, currency: 'EUR', merchant: 'Netflix', occurred_at: `${d}T10:00:00+08:00` });
    for (const [d, a] of [['2026-09-05', 30], ['2026-10-05', 30], ['2026-11-05', 36]] as const) await c.post('/api/transactions', { amount: a, currency: 'EUR', merchant: 'Spotify Famiglia', occurred_at: `${d}T10:00:00+08:00` });
    for (const [d, a] of [['2026-09-01', 12], ['2026-09-20', 80], ['2026-10-02', 35]] as const) await c.post('/api/transactions', { amount: a, currency: 'EUR', merchant: 'Pepito', occurred_at: `${d}T10:00:00+08:00` });
  });
  it('propone, si conferma o si scarta, segnala prezzo cambiato e ritardo', async () => {
    let r = (await c.get('/api/recurring?today=2026-11-17')).json;
    expect(r.suggestions.map((s: any) => [s.merchant, s.period, s.amount_eur])).toEqual([['Netflix', 'month', -9990]]); // Spotify no: l'ultimo addebito è il 20% in più (oltre il 15%)
    const s = r.suggestions[0];
    await c.post('/api/recurring', { ...s, status: 'confirmed' });
    await c.post('/api/recurring', { merchant: 'Spotify Famiglia', period: 'month', amount_eur: -30_000, status: 'confirmed' }); // segnata a mano
    r = (await c.get('/api/recurring?today=2026-11-17')).json;
    expect(r.suggestions).toEqual([]);
    expect(r.confirmed.map((x: any) => [x.merchant, x.next_date, x.late, x.new_amount])).toEqual([['Netflix', '2026-12-03', false, null], ['Spotify Famiglia', '2026-12-05', false, -36_000]]);
    expect(r.per_month).toBe(-39_990);
    // A gennaio Netflix non è più arrivata: in ritardo.
    expect((await c.get('/api/recurring?today=2027-01-20')).json.confirmed.find((x: any) => x.merchant === 'Netflix').late).toBe(true);
    // Scartata non torna; nel backup. Un contratto confermato si chiude con DELETE («Non è più ricorrente»): il «No» di
    // una proposta rimasta aperta altrove non lo spegne più (audit del 19 dic 2026, R8).
    const id = r.confirmed.find((x: any) => x.merchant === 'Netflix').id;
    expect((await c.post('/api/recurring', { merchant: 'Netflix', period: 'month', amount_eur: -9990, status: 'dismissed' })).status).toBe(409);
    await c.del(`/api/recurring/${id}`);
    r = (await c.get('/api/recurring?today=2026-11-17')).json;
    expect(r.suggestions).toEqual([]);
    expect(r.dismissed).toBe(1);
    expect((await c.get('/api/backup/export?table=recurring')).json.rows).toHaveLength(2);
    // "Non è più ricorrente" la lascia scartata (caso 82 dell'audit): non si ripropone sulle stesse date.
    expect((await c.get('/api/recurring/of/netflix')).json.item.status).toBe('dismissed');
  });
});

describe('avvisi, previsione e riepilogo settimanale', () => {
  const c = new Client('10.56.0.1');
  const own: Record<string, string> = {};
  const add = (amount: number, merchant: string, day: string, extra: Record<string, unknown> = {}) =>
    c.post('/api/transactions', { amount, currency: 'EUR', merchant, occurred_at: `${day}T10:00:00+08:00`, ...extra }).then((r) => r.json.id as string);
  beforeAll(async () => {
    await c.post('/api/guest');
    await loadOwn(c, own);
    // Storico di 3 mesi: 300 € al mese di cibo, stipendio 2000.
    for (const m of ['08', '09', '10']) {
      await add(300, 'Pepito', `2026-${m}-10`, { category_id: own.cat_food_groceries });
      await add(2000, 'Cliente', `2026-${m}-01`, { type: 'income' });
    }
    for (const d of ['2026-10-20', '2026-10-25', '2026-11-01']) await add(5, 'Kopi Kenangan', d, { category_id: own.cat_food_bar });
  });
  it('avvisa di spese insolite, doppioni, commissioni e budget quasi finito', async () => {
    const odd = await add(60, 'Kopi Kenangan', '2026-11-15', { category_id: own.cat_food_bar });
    await add(12, 'Grab', '2026-11-16', { occurred_at: '2026-11-16T10:00:00+08:00', category_id: own.cat_transport_taxi });
    const dup = await add(12, 'Grab', '2026-11-16', { occurred_at: '2026-11-16T10:20:00+08:00', category_id: own.cat_transport_taxi });
    await add(3, 'Commissione', '2026-11-05', { category_id: own.cat_fin_fees });
    await c.put('/api/budgets', { category_id: own.cat_food, amount: 70_000 });
    const r = (await c.get('/api/insights?today=2026-11-17')).json;
    const kinds = r.alerts.map((a: any) => a.kind).sort();
    expect(kinds).toEqual(['budget', 'duplicate', 'fees', 'unusual']);
    expect(r.alerts.find((a: any) => a.kind === 'unusual')).toMatchObject({ tx: odd, amount: 60_000, avg: 5000, merchant: 'Kopi Kenangan' });
    expect(r.alerts.find((a: any) => a.kind === 'duplicate')).toMatchObject({ tx: dup, merchant: 'Grab' });
    expect(r.alerts.find((a: any) => a.kind === 'budget')).toMatchObject({ category_id: own.cat_food, pct: 93 }); // 65 € di 70
  });
  it('previsione solo con almeno 2 mesi di storico; riepilogo settimanale solo se acceso', async () => {
    const r = (await c.get('/api/insights?today=2026-11-17')).json;
    // Cibo: media 300 + bar 5 (ottobre: 10/3) → atteso almeno quanto già speso; entrate attese 2000.
    expect(r.forecast).toMatchObject({ months: 3, expected_income: 2_000_000, income: 0 });
    expect(r.forecast.expected_spend).toBeGreaterThanOrEqual(r.forecast.spent);
    expect(r.week).toBeNull();
    await c.put('/api/settings', { features: { weekly_summary: true, inventata: true } });
    expect((await c.get('/api/bootstrap')).json.settings.features).toEqual({ alerts: true, forecast: true, weekly_summary: true, atm_transfer: true, push_budget: true, push_capture: true, push_review: true, sub_reminders: false, trip_home: true });
    const w = (await c.get('/api/insights?today=2026-11-17')).json.week;
    expect(w).toMatchObject({ from: '2026-11-11', to: '2026-11-17', spent: 84_000, count: 3 });
    const fresh = new Client('10.56.0.2');
    await fresh.post('/api/guest');
    expect((await fresh.get('/api/insights?today=2026-11-17')).json.forecast).toEqual({ months: 0, spent: null, after_today: 0 });
    // Le funzioni sono nel backup.
    expect(JSON.stringify((await c.get('/api/backup/export?table=settings')).json.rows)).toContain('weekly_summary');
  });
});

describe('assistente AI', () => {
  const c = new Client('10.57.0.1');
  const own: Record<string, string> = {};
  beforeAll(async () => {
    await c.post('/api/guest');
    await loadOwn(c, own);
    await c.post('/api/transactions', { amount: 40, currency: 'EUR', merchant: 'Locavore', occurred_at: '2026-11-10T20:00:00+08:00', category_id: own.cat_food_restaurant });
  });
  it('senza chiavi lo dice, con le chiavi risponde usando i dati veri', async () => {
    expect((await c.post('/api/assistant', { mode: 'ask', text: 'quanto ho speso?', today: '2026-11-17' })).json.error).toBeTruthy();
    await c.put('/api/ai', { gemini_key: 'gemini-ok' });
    const r = (await c.post('/api/assistant', { mode: 'ask', text: 'Quanto ho speso questo mese?', today: '2026-11-17' })).json;
    expect(r.answer).toContain('Questo mese hai speso 40 EUR');
    expect(r.answer).toContain('Quanto ho speso questo mese?');
  });
  it('una spesa dettata diventa un movimento da confermare', async () => {
    await c.post('/api/transactions', { amount: 20000, currency: 'IDR', merchant: 'Warung', occurred_at: '2026-11-15T12:00:00+08:00' });
    await c.post('/api/transactions', { amount: 30000, currency: 'IDR', merchant: 'Warung', occurred_at: '2026-11-16T12:00:00+08:00' });
    const r = (await c.post('/api/assistant', { mode: 'parse', text: 'taxi 50k ieri', today: '2026-11-17' })).json;
    expect(r.drafts).toEqual([{ type: 'expense', amount: 50000, currency: 'IDR', merchant: 'Taxi', date: '2026-11-16', time: null, note: null, category_id: own.cat_transport_taxi }]);
  });
  it.each(['day', 'receipt'])('anteprima %s senza scritture, anche con dati da completare', async (mode) => {
    await c.put('/api/ai', { gemini_key: 'gemini-ok' });
    const req = mode === 'day' ? { text: 'Taxi 18 e aggiungi 6 per acqua' } : { image: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' };
    const count = async () => (await c.get('/api/transactions?limit=50')).json.items.length;
    const before = await count();
    const r = await c.post('/api/assistant', { mode, currency: 'CNY', ...req });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject(mode === 'day' ? {
      lines: [{ amount: 18, add: false, currency: 'CNY' }, { amount: 6, add: true, time: null, category_id: null }],
    } : {
      lines: [{ amount: 98, eligible: true }, { amount: null, merchant: 'Shampoo', eligible: false }], discount: 25,
    });
    expect(await count()).toBe(before);
  });
  it('uno scontrino o uno screenshot: righe pulite, date nel futuro e categorie inventate scartate', async () => {
    expect((await c.post('/api/assistant', { mode: 'image', image: 'data:text/plain;base64,AAAA', today: '2026-11-17' })).status).toBe(400);
    const r = (await c.post('/api/assistant', { mode: 'image', image: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==', today: '2026-11-17' })).json;
    expect(r.drafts).toEqual([
      { type: 'expense', amount: 185000, currency: 'IDR', merchant: 'Pepito Canggu', date: '2026-11-16', time: '18:42', note: null, category_id: own.cat_food_groceries },
      { type: 'income', amount: 20, currency: 'EUR', merchant: 'Rimborso', date: '2026-11-17', time: null, note: null, category_id: null },
    ]);
  });
});

describe('AI: il caso della spesa CK Bedugul (17 novembre)', () => {
  const NOTIFICA = { title: '💳 Card payment', text: '💳 Card payment\n\n208,500.00 IDR | CK BEDUGUL CANGGU | Card payment | Cashback: +$0.46' };
  const make = async (ip: string) => {
    const c = new Client(ip);
    await c.post('/api/guest');
    const own: Record<string, string> = {};
    await loadOwn(c, own);
    return { c, own, phone: await newDevice(c) };
  };
  const tx = async (c: Client, phone: string, n: { title: string; text: string }) => (await c.get(`/api/transactions/${(await c.post(phone, n)).json.transaction_id}`)).json;
  // Il tempo di finire il lavoro in background (waitUntil) dopo la risposta.
  const settle = () => new Promise((ok) => setTimeout(ok, 400));
  it('"CK …" è Circle K: spesa e supermercato anche senza AI', async () => {
    const { c, own, phone } = await make('10.59.0.1');
    expect(await tx(c, phone, NOTIFICA)).toMatchObject({ merchant: 'Circle K', category_id: own.cat_food_groceries });
  });
  it('Gemini senza ricerca Google disponibile risponde lo stesso, senza mettersi in pausa', async () => {
    const { c, own, phone } = await make('10.59.0.2');
    await c.put('/api/ai', { gemini_key: 'gemini-senzaricerca' });
    const t = await tx(c, phone, { title: '💳 Card payment', text: '💳 Card payment\n\n450,000.00 IDR | RELOAD SANCTUARY CANGGU | Card payment' });
    await settle();
    expect((await c.get(`/api/transactions/${t.id}`)).json.category_id).toBe(own.cat_care_spa);
    const ai = (await c.get('/api/ai')).json;
    expect(ai.last_error).toBeNull();
    expect(ai.gemini_paused_until ?? null).toBeNull();
  });
  it('NanoGPT senza ricerca sul web riprova senza; gli errori dicono il codice', async () => {
    const { c, own, phone } = await make('10.59.0.3');
    await c.put('/api/ai', { nanogpt_key: 'nano-offline' });
    const t = await tx(c, phone, { title: '💳 Card payment', text: '💳 Card payment\n\n300,000.00 IDR | PT SINAR ABADI JAYA | Card payment' });
    await settle();
    expect((await c.get(`/api/transactions/${t.id}`)).json.category_id).toBe(own.cat_care_spa);
    await c.put('/api/ai', { nanogpt_key: 'nano-sbagliata' });
    expect((await c.post('/api/ai/test')).status).toBe(400);
    expect((await c.get('/api/ai')).json.last_error).toBe('nanogpt invalid_key (HTTP 401)');
  });
  it('l’AI prova una volta sola: se non riesce la spesa resta da rivedere e il cron non la richiama', async () => {
    const { c, phone } = await make('10.59.0.4');
    await c.put('/api/ai', { gemini_key: 'gemini-esaurita' });
    const t = await tx(c, phone, { title: '💳 Card payment', text: '💳 Card payment\n\n120,000.00 IDR | PT KARYA MULIA ABADI | Card payment' });
    await settle();
    expect((await c.get(`/api/transactions/${t.id}`)).json.category_id).toBeNull();
    // Non c'è più nessun controllo orario: anche con una chiave che funziona, nessuno la richiede all'AI.
    await c.put('/api/ai', { gemini_key: 'gemini-ok' });
    await settle();
    expect((await c.get(`/api/transactions/${t.id}`)).json.category_id).toBeNull();
    expect((await c.get(`/api/transactions/${t.id}`)).json.status).toBe('review');
  });
});

describe('casi segnalati il 17 novembre', () => {
  it('correggere il saldo non è una spesa: statistiche, budget e avvisi non cambiano', async () => {
    const c = new Client('10.60.0.1');
    await c.post('/api/guest');
    const usd = (await c.post('/api/accounts', { name: 'Contanti', currency: 'USD', initial_balance: 693_454 })).json.id;
    await c.post('/api/transactions', { amount: 20, currency: 'USD', merchant: 'Pepito', account_id: usd });
    await c.put('/api/budgets', { category_id: '*', amount: 4_500_000 });
    const before = (await c.get('/api/stats?from=2026-01-01&to=2030-01-01')).json.spent;
    const r = (await c.post(`/api/accounts/${usd}/adjust`, { balance: 9000 })).json;
    expect(r.diff).toBe(9_000_000 - 693_434_000);
    const acc = (await c.get('/api/bootstrap')).json.accounts.find((a: any) => a.id === usd);
    expect(acc.balance).toBe(9_000_000);
    expect((await c.get('/api/stats?from=2026-01-01&to=2030-01-01')).json.spent).toBe(before);
    expect((await c.get('/api/budgets')).json.total.spent).toBe(before);
    const adj = (await c.get('/api/transactions?q=Correzione')).json.items[0];
    expect(adj).toMatchObject({ type: 'transfer', source: 'adjustment', category_id: null, amount: 9_000_000 - 693_434_000, currency: 'USD' });
    expect((await c.get('/api/insights')).json.alerts.filter((a: any) => a.kind === 'budget')).toEqual([]);
  });
  it('import da Wallet: un conto in rupie dentro un conto in dollari converte il saldo; due conti nello stesso si sommano', async () => {
    const c = new Client('10.60.0.2');
    await c.post('/api/guest');
    const usd = (await c.post('/api/accounts', { name: 'Contanti IDR', currency: 'USD', initial_balance: 0 })).json.id;
    const p = (await c.post('/api/import/wallet/prepare', { token: 'wallet-ok' })).json;
    // Stesso nome ma valuta diversa: non lo propone.
    expect(p.accounts.find((a: any) => a.id === 'wa-cash').suggest).toBe('new');
    const start = (await c.post('/api/import/wallet/start', { accounts: p.accounts.map((a: any) => ({ ...a, target: usd })), labels: [] })).json;
    let offset: number | null = 0;
    while (offset != null) offset = (await c.post('/api/import/wallet/page', { token: 'wallet-ok', offset, accounts: start.accounts, categories: {} })).json.next;
    await c.post('/api/import/wallet/finish', { token: 'wallet-ok', align: start.accounts });
    const acc = (await c.get('/api/bootstrap')).json.accounts.find((a: any) => a.id === usd);
    // 1234,50 € + 500.000 Rp (= 25 €) = 1259,50 € = 1399,44 $ (tassi dei test: USD 0,9 €, IDR 0,00005 €)
    expect(Math.abs(acc.balance - Math.round((1_234_500 + 25_000) / 0.9))).toBeLessThanOrEqual(10); // arrotondamento per conto, al centesimo (caso 60)
  });
  it('spese ricorrenti ogni 3 mesi riconosciute; aggiunte a mano con la prossima data; frequenza modificabile', async () => {
    const c = new Client('10.60.0.3');
    await c.post('/api/guest');
    for (const d of ['2026-02-10', '2026-05-10', '2026-08-11', '2026-11-10']) await c.post('/api/transactions', { amount: 45, currency: 'EUR', merchant: 'Assicurazione moto', occurred_at: `${d}T10:00:00+08:00` });
    let r = (await c.get('/api/recurring?today=2026-11-17')).json;
    expect(r.suggestions.map((s: any) => [s.merchant, s.period, s.every, s.next_date])).toEqual([['Assicurazione moto', 'month', 3, '2027-02-10']]);
    await c.post('/api/recurring', { ...r.suggestions[0], status: 'confirmed' });
    await c.post('/api/recurring', { merchant: 'Dominio ledgy', period: 'year', every: 1, amount_eur: -15_000, next_date: '2027-03-01', status: 'confirmed' });
    await c.post('/api/recurring', { merchant: 'Palestra', period: 'month', every: 2, amount_eur: -60_000, next_date: '2026-10-05', status: 'confirmed' });
    r = (await c.get('/api/recurring?today=2026-11-17')).json;
    const by = (m: string) => r.confirmed.find((x: any) => x.merchant === m);
    expect(by('Assicurazione moto')).toMatchObject({ every: 3, next_date: '2027-02-10', late: false, per_month: -15_000 });
    expect(by('Dominio ledgy')).toMatchObject({ next_date: '2027-03-01', per_month: -1250 });
    expect(by('Palestra')).toMatchObject({ next_date: '2026-12-05', per_month: -30_000 }); // dal 5 ottobre ogni 2 mesi
    await c.put(`/api/recurring/${by('Palestra').id}`, { every: 1 });
    expect((await c.get('/api/recurring?today=2026-11-17')).json.confirmed.find((x: any) => x.merchant === 'Palestra')).toMatchObject({ every: 1, next_date: '2026-12-05' }); // la prossima da oggi in poi
    expect((await c.put(`/api/recurring/${by('Palestra').id}`, { every: 99 })).status).toBe(400);
  });
});

describe('pulizia notturna', () => {
  const withSession = (token: string) => { const c = new Client('10.30.0.1'); c.cookie = `ledgy_session=${token}`; return c; };
  const ping = (token: string) => new Client('10.30.0.2').post(`/api/in/${token}/ping`, {});
  it('toglie gli ospiti vuoti da una settimana e quelli che nessuno può più aprire, non gli altri', async () => {
    const empty = withSession(OLD.emptyGuestSession);
    const full = withSession(OLD.fullGuestSession);
    expect((await empty.get('/api/me')).status).toBe(200);
    expect((await full.get('/api/me')).status).toBe(200);
    expect((await ping(OLD.abandonedGuestPhone)).status).toBe(200);
    expect((await ping(OLD.registeredPhone)).status).toBe(200);
    const fresh = await newGuest('10.30.0.3');
    expect((await fetch(`${BASE}/__scheduled?cron=0+1+*+*+*`)).status).toBe(200);
    expect((await empty.get('/api/me')).status).toBe(401);
    expect((await full.get('/api/me')).status).toBe(200);
    expect(await count(full)).toBe(1);
    expect((await ping(OLD.abandonedGuestPhone)).status).toBe(401);
    expect((await ping(OLD.registeredPhone)).status).toBe(200);
    expect((await fresh.get('/api/me')).status).toBe(200);
    expect((await new Client('10.30.0.4').post('/api/login', { email: EMAIL, password: 'recuperata-con-il-codice-789' })).status).toBe(200);
  });
});

describe('righe lette dal database (limite gratuito: 5 milioni al giorno per tutto l\'account Cloudflare)', () => {
  // Archivio da 5.000 movimenti in 7 anni (tests/integration/server.ts). Se una modifica fa leggere molto di più,
  // la pubblicazione si ferma qui: il 17 novembre una Home leggeva centinaia di migliaia di righe e il limite è saltato.
  const c = new Client('10.70.0.1');
  c.cookie = `ledgy_session=${OLD.perfSession}`;
  const today = new Date().toISOString().slice(0, 10);
  const month = today.slice(0, 7);
  const rows = async (path: string) => {
    const r = await c.get(path);
    expect(r.status, path).toBe(200);
    return r.rows;
  };
  beforeAll(async () => { await rows('/api/bootstrap'); }); // primo avvio: crea le categorie dell'account

  it('aprire la Home legge poche migliaia di righe', async () => {
    const paths = [
      '/api/bootstrap', `/api/stats?from=${month}-01&to=${today}`, `/api/budgets?today=${today}`, `/api/insights?today=${today}`,
      '/api/stats/balance?days=30', '/api/transactions?limit=5', '/api/transactions?status=review&limit=1', `/api/recurring?today=${today}`,
    ];
    const each: Record<string, number> = {};
    for (const p of paths) each[p] = await rows(p);
    const total = Object.values(each).reduce((a, b) => a + b, 0);
    expect(total, JSON.stringify(each)).toBeLessThan(8000);
    expect(each['/api/bootstrap']).toBeLessThan(1000);
  });
  it('statistiche: un mese, un anno e tutto lo storico restano sotto soglia', async () => {
    const y = Number(today.slice(0, 4));
    expect(await rows(`/api/stats?from=${month}-01&to=${today}`)).toBeLessThan(2000);
    expect(await rows(`/api/stats?from=${y}-01-01&to=${y + 1}-01-01`)).toBeLessThan(10_000);
    expect(await rows(`/api/stats?from=${y - 8}-01-01&to=${y + 1}-01-01`)).toBeLessThan(45_000);
    expect(await rows(`/api/stats/balance?from=${y}-01-01&to=${y + 1}-01-01`)).toBeLessThan(5000);
  });
  it('liste di movimenti: prima pagina, un mese vecchio e quelli da rivedere', async () => {
    expect(await rows('/api/transactions?limit=100')).toBeLessThan(1000);
    expect(await rows('/api/transactions?day_net=1&limit=61')).toBeLessThan(1000);
    expect(await rows(`/api/transactions?from=${Number(today.slice(0, 4)) - 3}-10-01&to=${Number(today.slice(0, 4)) - 3}-11-01&sum=1&limit=100`)).toBeLessThan(1000);
    expect(await rows('/api/transactions?status=review&limit=100')).toBeLessThan(200);
  });
  it('l\'elenco dei viaggi legge i giorni dei viaggi, non tutto lo storico per ogni viaggio (audit del 10 dic, P05)', async () => {
    // Prima due sottoquery per viaggio scorrevano tutti i movimenti: con 10 viaggi oltre 100.000 righe.
    const y = Number(today.slice(0, 4));
    const ids: string[] = [];
    for (let i = 0; i < 10; i++) {
      const day = new Date(Date.UTC(y - 1, 0, 1 + 7 * i)).toISOString().slice(0, 10);
      ids.push((await c.post('/api/trips', { name: `Viaggio P05 ${i}`, start_date: day, end_date: day })).json.id);
    }
    try {
      expect(await rows('/api/trips')).toBeLessThan(3000);
      // Il viaggio aperto e l'elenco dei suoi movimenti: prima scorrevano tutto lo storico (22 dic 2026, quarto giro).
      expect(await rows(`/api/trips/${ids[0]}`)).toBeLessThan(1000);
      expect(await rows(`/api/transactions?trip=${ids[0]}&sum=1&limit=50`)).toBeLessThan(1000);
      // Un abbonamento con un pagamento diviso: le altre quote si cercano per gruppo, non nello storico (22 dic 2026).
      const paid = (await c.post('/api/transactions', { amount: 12, currency: 'EUR', merchant: 'Palestra P05', occurred_at: `${today}T08:00:00+08:00` })).json.id;
      await c.post('/api/recurring', { merchant: 'Palestra P05', amount_eur: 12000, period: 'month', every: 1, status: 'confirmed', last_date: today });
      const whole = await rows('/api/trips');
      const [a, b] = (await c.get('/api/bootstrap')).json.categories.filter((x: any) => x.kind === 'expense').map((x: any) => x.id);
      expect((await c.post(`/api/transactions/${paid}/split`, { parts: [{ amount: 7, category_id: a }, { amount: 5, category_id: b }] })).status).toBe(200);
      expect(await rows('/api/trips') - whole).toBeLessThan(50); // prima tutti i movimenti dell'account
      const parts = (await c.get('/api/transactions?q=Palestra%20P05')).json.items;
      expect(parts.length).toBe(2);
      for (const p of parts) await c.del(`/api/transactions/${p.id}`);
      const sub = (await c.get(`/api/recurring?today=${today}`)).json.confirmed.find((x: any) => x.merchant === 'Palestra P05');
      expect((await c.del(`/api/recurring/${sub.id}`)).status).toBe(200);
    } finally {
      for (const id of ids) await c.del(`/api/trips/${id}`);
    }
  });
  it('rimettere poche righe di un backup le cerca per codice, senza scorrere lo storico (22 dic 2026)', async () => {
    const page = (await c.get('/api/backup/export?table=transactions&after=0&limit=50')).json.rows;
    const r = await c.post('/api/backup/import/chunk', { table: 'transactions', rows: page, mode: 'merge', maps: {} });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.rows).toBeLessThan(1000);
  });
  it('l\'esportazione del backup legge una pagina alla volta, non tutto l\'archivio a ogni pagina (ottimizzazione 1 del 13 dic)', async () => {
    // Prima `WHERE user_id = ? AND rowid > ? ORDER BY rowid` rileggeva e riordinava tutti i movimenti dell'account a
    // ogni pagina: cinque pagine da 1.000 su 5.000 movimenti erano circa 25.000 righe lette (oltre un milione con 32.000).
    let after: string | number = 0, letto = 0, righe = 0;
    for (;;) {
      const r = await c.get(`/api/backup/export?table=transactions&after=${after}&limit=1000`);
      expect(r.status).toBe(200);
      righe += r.rows;
      letto += r.json.rows.length;
      if (r.json.next == null) break;
      after = r.json.next;
    }
    expect(letto).toBeGreaterThan(4000);
    expect(righe, `righe lette per ${letto} movimenti`).toBeLessThan(letto * 1.5);
  });

  it('la pagina Categorie conta i movimenti di ogni categoria senza scorrere tutto il database', async () => {
    // Prima ogni categoria scorreva tutti i movimenti (di tutti gli account): 541.000 righe a ogni apertura.
    expect(await rows('/api/categories')).toBeLessThan(12_000);
  });
  it('prima copia di un profilo nuovo: si leggono solo le righe dell’account (audit del 10 dic: P01)', async () => {
    // Con l'archivio da 5.000 movimenti di un altro profilo nel database, un ospite appena creato leggeva tutti i
    // movimenti e tutte le categorie degli altri per scoprire di non averne.
    const g = await newGuest('10.70.0.9');
    await g.get('/api/sync?since=0');
    const empty = await g.get('/api/sync/full?table=transactions&after=0&limit=1000');
    expect(empty.json).toEqual({ rows: [], next: null });
    expect(empty.rows).toBeLessThan(20);
    const cats = await g.get('/api/sync/full?table=categories&after=0&limit=1000');
    expect(cats.json.rows.length).toBeGreaterThan(50);
    expect(cats.rows).toBeLessThan(cats.json.rows.length + 20);
    expect((await g.get('/api/sync/full?table=accounts&after=0&limit=1000')).rows).toBeLessThan(20);
    // I movimenti si scorrono per data: a pagine piccole, con molte date uguali e una spesa arretrata, arrivano tutti
    // una volta sola e la copia li tiene nell'ordine di inserimento, come prima.
    const made: string[] = [];
    const days = ['2026-03-05', '2026-03-05', '2026-03-05', '2026-03-05', '2026-03-05', '2026-01-02', '2026-03-05', '2026-03-05', '2026-02-10', '2026-03-05'];
    for (const [i, day] of days.entries()) made.push((await g.post('/api/transactions', { amount: 1 + i, currency: 'EUR', merchant: `Negozio ${i}`, occurred_at: `${day}T10:00:00+08:00` })).json.id);
    const got: any[] = [];
    let read = 0;
    for (let after: number | string = 0; ;) {
      const p = await g.get(`/api/sync/full?table=transactions&after=${after}&limit=3`);
      expect(p.status).toBe(200);
      got.push(...p.json.rows);
      read += p.rows;
      if (p.json.next == null) break;
      after = p.json.next;
    }
    expect(got.map((r) => r.id).sort()).toEqual([...made].sort());
    expect(read).toBeLessThan(60);
    // Una riga arrivata dopo con /sync (senza numero di riga) resta in fondo, dovunque sia nell'elenco.
    const db = new LocalDb({ cursor: 1, extras: { user_id: 'x' } as any, tables: { transactions: [{ id: 'arrivata-dopo' }, ...got] } });
    expect([...db.tables.transactions.keys()]).toEqual([...made, 'arrivata-dopo']);
    expect([...db.tables.transactions.values()].every((r) => !('_r' in r))).toBe(true);
    // Un numero semplice (app a metà scaricamento durante un aggiornamento) riparte da capo; altro è 400.
    expect((await g.get('/api/sync/full?table=transactions&after=7&limit=3')).json.rows.map((r: any) => r.id)).toEqual(got.slice(0, 3).map((r) => r.id));
    expect((await g.get('/api/sync/full?table=transactions&after=x.y&limit=3')).status).toBe(400);
  });
  it('correggere il saldo di un conto con una sola valuta non scorre tutti i suoi movimenti', async () => {
    const account = (await c.get('/api/bootstrap')).json.accounts[0];
    // Stesso saldo di adesso: niente da scrivere, si misura solo la lettura (prima 10.000 righe).
    const r = await c.post(`/api/accounts/${account.id}/adjust`, { balance: account.balance / 1000, currency: account.currency });
    expect(r.json).toEqual({ diff: 0 });
    expect(r.rows).toBeLessThan(500);
  });
  it('eliminare un movimento cerca i suoi doppioni con l’indice, senza scorrere i movimenti dell’account', async () => {
    const g = await newGuest('10.70.0.2');
    const made: string[] = [];
    for (let i = 0; i < 40; i++) made.push((await g.post('/api/transactions', { amount: 1 + i, currency: 'EUR', merchant: `Negozio ${i}` })).json.id);
    const r = await g.del(`/api/transactions/${made[20]}`);
    expect(r.status).toBe(200);
    expect(r.rows).toBeLessThan(20); // prima una riga per ogni movimento dell'account, a ogni eliminazione
    expect(await count(g)).toBe(39);
    // Lo stesso per i due lati di un prelievo: l'altro lato si trova con l'indice (prima più scorrimenti dell'account).
    const atm = await g.post(await newDevice(g), { text: 'Cash withdrawal 1,000,000 IDR at ATM BCA' });
    expect(await count(g)).toBe(41);
    const gone = await g.del(`/api/transactions/${atm.json.transaction_id}`);
    expect(gone.status).toBe(200);
    expect(gone.rows).toBeLessThan(30);
    expect(await count(g)).toBe(39);
  });
  it('una notifica nuova cerca la sua ricevuta con l’impronta, senza scorrere le notifiche già salvate (audit del 10 dic, secondo giro)', async () => {
    const g = await newGuest('10.70.0.3');
    const url = await newDevice(g);
    const send = (i: number) => g.post(url, { title: 'Banca', text: `Pagati ${i + 3},00 EUR a Negozio Fila ${i}`, posted_at: `${today}T${String(1 + Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15).padStart(2, '0')}:00+08:00`, v: '7' });
    const first = await send(0);
    for (let i = 1; i < 40; i++) expect((await send(i)).json.status).not.toBe('duplicate');
    const last = await send(40);
    expect([first.status, last.status]).toEqual([200, 200]);
    expect(last.rows - first.rows).toBeLessThan(15); // prima una riga in più per ogni notifica già salvata
  });
  it('paesi: per sapere dove eri si leggono solo i giorni che servono (6 mesi prima e 2 settimane dopo)', async () => {
    const y = Number(today.slice(0, 4));
    const each: Record<string, number> = {};
    for (const p of [`/api/stats/countries?from=${month}-01&to=${today}`, `/api/stats/countries?from=${y}-01-01&to=${y + 1}-01-01`, `/api/stats/place?day=${today}`,
      `/api/transactions?country=EU&from=${month}-01&to=${today}&sum=1&limit=100`, `/api/stats?from=${month}-01&to=${today}&country=EU`]) each[p] = await rows(p);
    const [month1, year1, place, list, stats] = Object.values(each);
    expect(month1, JSON.stringify(each)).toBeLessThan(1000);
    expect(year1, JSON.stringify(each)).toBeLessThan(2500);
    expect(place, JSON.stringify(each)).toBeLessThan(800);
    expect(list, JSON.stringify(each)).toBeLessThan(1500);
    expect(stats, JSON.stringify(each)).toBeLessThan(3000);
  });
  it('il saldo del conto non somma tutto lo storico a ogni apertura', async () => {
    const b = (await c.get('/api/bootstrap')).json;
    // 5.000 movimenti: 125 entrate da 2.000 € e 4.875 spese; il saldo viene dalla tabella dei totali.
    expect(b.accounts[0].balance).toBe((await c.get('/api/stats?from=2000-01-01&to=2100-01-01')).json.income - (await c.get('/api/stats?from=2000-01-01&to=2100-01-01')).json.spent);
  });
});

describe('se il server non risponde, le spese non si perdono', () => {
  it('una notifica arrivata col database giù resta in coda e si registra appena torna, con la sua ora', async () => {
    const c = new Client('10.71.0.1');
    await c.post('/api/guest');
    const phone = await newDevice(c);
    const r = await c.post(phone, { title: 'Jago', text: `Pembayaran Rp 85.000 di WARUNG MAKAN ${TEST_DB_DOWN}`, posted_at: '2026-11-17T12:30:00+08:00' });
    expect(r.status).toBe(202);
    expect(r.json.status).toBe('queued');
    expect(await count(c)).toBe(0);
    await c.get('/api/bootstrap'); // all'apertura dell'app la coda si svuota
    await new Promise((ok) => setTimeout(ok, 500));
    const items = (await c.get('/api/transactions?limit=10')).json.items;
    expect(items).toHaveLength(1);
    expect(items[0].occurred_at.slice(0, 16)).toBe('2026-11-17T12:30');
    await c.get('/api/bootstrap');
    await new Promise((ok) => setTimeout(ok, 300));
    expect(await count(c)).toBe(1); // non si registra due volte
  });
  it('una spesa rimandata dall\'app con lo stesso client_id crea un solo movimento', async () => {
    const c = new Client('10.71.0.2');
    await c.post('/api/guest');
    const body = { amount: 12.5, currency: 'EUR', merchant: 'Pepito', client_id: 'a1b2c3d4-coda-0001' };
    const first = await c.post('/api/transactions', body);
    const again = await c.post('/api/transactions', body);
    expect(first.status).toBe(201);
    expect(again.json.id).toBe(first.json.id);
    expect(await count(c)).toBe(1);
  });
});

describe('prelievi al bancomat', () => {
  it('un prelievo sposta i soldi nei Contanti della sua valuta e non conta come spesa', async () => {
    const c = new Client('10.72.0.1');
    await c.post('/api/guest');
    const phone = await newDevice(c);
    const before = (await c.get('/api/bootstrap')).json.accounts;
    const r = await c.post(phone, { title: '💳 Cash withdrawal', text: '💳 Cash withdrawal\n\n1,000,000.00 IDR | ATM BCA CANGGU | Cash withdrawal' });
    expect(r.json.status).toBe('created');
    const items = (await c.get('/api/transactions?limit=10')).json.items;
    expect(items).toHaveLength(2);
    expect(items.every((t: { type: string }) => t.type === 'transfer')).toBe(true);
    const after = (await c.get('/api/bootstrap')).json.accounts;
    const cash = after.find((a: { name: string }) => a.name === 'Contanti IDR');
    expect(cash.balance).toBe(1_000_000_000);
    expect(after.length).toBe(before.length + 1);
    expect((await c.get('/api/stats?from=2000-01-01&to=2100-01-01')).json.spent).toBe(0);
  });
  it('con la funzione spenta il prelievo resta una spesa', async () => {
    const c = new Client('10.72.0.2');
    await c.post('/api/guest');
    await c.put('/api/settings', { features: { atm_transfer: false } });
    const phone = await newDevice(c);
    await c.post(phone, { title: '💳 Cash withdrawal', text: '💳 Cash withdrawal\n\n1,000,000.00 IDR | ATM BCA CANGGU | Cash withdrawal' });
    const items = (await c.get('/api/transactions?limit=10')).json.items;
    expect(items).toHaveLength(1);
    expect(items[0].type).toBe('expense');
  });
});

describe('costi bancari, mese per mese, cattura ferma', () => {
  it('costi bancari per carta e confronto mese per mese', async () => {
    const c = new Client('10.73.0.1');
    await c.post('/api/guest');
    const own: Record<string, string> = {};
    await loadOwn(c, own);
    const today = new Date().toISOString().slice(0, 10);
    await c.post('/api/transactions', { amount: 2.5, currency: 'EUR', merchant: 'Biaya admin', category_id: own.cat_fin_fees, occurred_at: `${today}T10:00:00+08:00` });
    await c.post('/api/transactions', { amount: 30, currency: 'EUR', merchant: 'Pepito', category_id: own.cat_food_groceries, occurred_at: `${today}T11:00:00+08:00` });
    const fees = (await c.get(`/api/stats/fees?from=2000-01-01&to=2100-01-01`)).json;
    expect(fees.fees).toBe(2500);
    const months = (await c.get(`/api/stats/months?months=3&today=${today}`)).json;
    expect(months.months).toHaveLength(3);
    expect(months.months.at(-1)).toBe(today.slice(0, 7));
    expect(months.totals.at(-1)).toBe(32_500);
    expect(months.categories[0].category_id).toBe(own.cat_food);
  });
});

describe('comando iPhone v3: Apple Intelligence solo quando serve', () => {
  const ai = async () => (await fetch(`http://127.0.0.1:${AI_PORT}/stats`)).json() as Promise<{ gemini: number; nanogpt: number }>;
  it('negozio sconosciuto: il server chiede la categoria al telefono invece di usare Gemini, e la mette quando arriva', async () => {
    const c = new Client('10.74.0.1');
    await c.post('/api/guest');
    const own: Record<string, string> = {};
    await loadOwn(c, own);
    await c.put('/api/ai', { gemini_key: 'gemini-ok' });
    const phone = await newDevice(c);
    const before = await ai();
    const r = await c.post(phone, { title: '💳 Card payment', text: '💳 Card payment\n\n150,000.00 IDR | PT SINAR MAKMUR XYZ | Card payment', can_hint: '1' });
    expect(r.json.hint).toContain('Palestra');
    expect(r.json.capture_id).toBeTruthy();
    await new Promise((ok) => setTimeout(ok, 400));
    expect((await ai()).gemini).toBe(before.gemini); // niente chiamate a Gemini: aspetta il telefono
    const h = await c.post(`${phone}/hint`, { capture_id: r.json.capture_id, merchant: 'Sinar Makmur Gym', category: 'Palestra' });
    expect(h.json.status).toBe('ok');
    const t = (await c.get(`/api/transactions/${r.json.transaction_id}`)).json;
    expect(t.category_id).toBe(own.cat_care_fitness);
    expect(t.capture.detail).toContain('Apple Intelligence');
    expect(t.capture.detail).not.toContain('aspetta');
  });
  it('categoria già trovata dal server: nessuna domanda al telefono', async () => {
    const c = new Client('10.74.0.2');
    await c.post('/api/guest');
    const phone = await newDevice(c);
    const r = await c.post(phone, { title: '💳 Card payment', text: '💳 Card payment\n\n45,000.00 IDR | CK BEDUGUL CANGGU | Card payment', can_hint: '1' });
    expect(r.json.hint).toBeUndefined();
  });
  it('il telefono ricorda la versione del comando e si può dargli un nuovo indirizzo', async () => {
    const c = new Client('10.74.0.4');
    await c.post('/api/guest');
    const phone = await newDevice(c);
    await c.post(phone, { source: 'ios-shortcut', text: 'Paid 10,000.00 IDR to Circle K', amount: '10,000.00' });
    expect((await c.get('/api/capture/devices')).json.items[0].client_version).toBe('1');
    await c.post(phone, { source: 'ios-shortcut', text: 'Paid 12,000.00 IDR to Circle K', can_hint: '1', v: '3' });
    const dev = (await c.get('/api/capture/devices')).json.items[0];
    expect(dev.client_version).toBe('3');
    // Un file della coda con 8 spese: il server ne registra una subito e mette le altre nella sua coda.
    const rec = (i: number) => `=====LEDGY=====\nledgy-q1\nD02-${i}\n2026-12-0${1 + (i % 8)}T10:00:00+08:00\nBanca\nPaid ${i}.00 EUR at Negozio D02 ${i}\n`;
    const batch = (await c.req('POST', `${phone}/batch?v=7`, [1, 2, 3, 4, 5, 6, 7, 8].map(rec).join(''), { 'content-type': 'text/plain' })).json;
    expect(batch).toMatchObject({ count: 8, queued: 7 });
    const fresh = (await c.post(`/api/capture/devices/${dev.id}/token`)).json.url.replace(BASE, '');
    expect((await c.post(phone, { text: 'Paid 13,000.00 IDR to Circle K' })).status).toBe(401);
    expect((await c.post(fresh, { text: 'Paid 13,000.00 IDR to Circle K' })).status).toBe(200);
    expect((await c.get('/api/capture/devices')).json.items).toHaveLength(1);
    // Le spese già accettate col vecchio indirizzo arrivano tutte (audit del 10 dic, D02: con «Nuovo indirizzo» se ne perdevano).
    for (let i = 0; i < 9; i++) { await c.get('/api/bootstrap'); await new Promise((ok) => setTimeout(ok, 300)); }
    const d02 = (await c.get('/api/transactions?q=Negozio%20D02&limit=50')).json.items as Array<{ amount: number }>;
    expect(d02.map((t) => t.amount).sort((a, b) => a - b)).toEqual([-8000, -7000, -6000, -5000, -4000, -3000, -2000, -1000]);
  });
  it('se Apple Intelligence dà un nome che non c\'è, ci pensa l\'AI del server', async () => {
    const c = new Client('10.74.0.3');
    await c.post('/api/guest');
    await c.put('/api/ai', { gemini_key: 'gemini-ok' });
    const phone = await newDevice(c);
    const r = await c.post(phone, { title: '💳 Card payment', text: '💳 Card payment\n\n90,000.00 IDR | PT ZQX ABADI | Card payment', can_hint: '1' });
    const h = await c.post(`${phone}/hint`, { capture_id: r.json.capture_id, merchant: '', category: 'Qualcosa di inventato' });
    expect(h.json.status).toBe('ai');
    await new Promise((ok) => setTimeout(ok, 500));
    expect((await c.get(`/api/transactions/${r.json.transaction_id}`)).json.category_id).toBeTruthy();
  });
});

describe('costo del cambio per carta', () => {
  it('da una spesa con l\'addebito vero calcola il ricarico e lo stima sulle successive', async () => {
    const c = new Client('10.80.0.1');
    await c.post('/api/guest');
    const today = new Date().toISOString().slice(0, 10);
    const a = (await c.post('/api/transactions', { amount: 100_000, currency: 'IDR', merchant: 'Pepito', occurred_at: `${today}T10:00:00+08:00` })).json.id;
    expect((await c.post('/api/cards/calibrate', { tx_id: a, charged: 5.6, currency: 'USD' })).status).toBe(400); // senza carta
    await c.put(`/api/transactions/${a}`, { card: 'Revolut' });
    expect((await c.post('/api/cards/calibrate', { tx_id: a, charged: 5.6, currency: 'IDR' })).status).toBe(400);
    expect((await c.post('/api/cards/calibrate', { tx_id: a, charged: 50, currency: 'USD' })).status).toBe(400); // ricarico assurdo
    // 100.000 IDR = 5 € = 5,5556 $ al cambio ufficiale; la carta ha addebitato 5,60 $: ricarico 0,8%.
    const cal = (await c.post('/api/cards/calibrate', { tx_id: a, charged: 5.6, currency: 'USD' })).json;
    expect(cal.markup_bp).toBe(80);
    const b = (await c.post('/api/transactions', { amount: 200_000, currency: 'IDR', merchant: 'Bintang', occurred_at: `${today}T11:00:00+08:00` })).json.id;
    await c.put(`/api/transactions/${b}`, { card: 'Revolut' });
    const d = (await c.get(`/api/transactions/${b}`)).json;
    expect(d.card_fx).toMatchObject({ card: 'Revolut', currency: 'USD', markup_bp: 80, sample_tx_id: a });
    expect(d.fx_fee).toBe(80); // 0,8% di 10 €
    const fees = (await c.get('/api/stats/fees?from=2000-01-01&to=2100-01-01')).json;
    expect(fees.fx).toBe(120);
    expect(fees.cards.find((x: any) => x.card === 'Revolut').fx_pct).toBe(0.8);
    expect((await c.get('/api/cards')).json.items.find((x: any) => x.name === 'Revolut').fx.markup_bp).toBe(80);
    // Nel backup, con la spesa d'esempio.
    expect((await c.get('/api/backup/export?table=card_settings')).json.rows[0]).toMatchObject({ card: 'Revolut', markup_bp: 80, sample_tx_id: a });
  });
});

describe('negozi con nomi diversi', () => {
  it('propone, unisce lo storico e dà il nome scelto (e la categoria) alle spese nuove', async () => {
    const c = new Client('10.80.0.2');
    await c.post('/api/guest');
    const o: Record<string, string> = {};
    await loadOwn(c, o);
    const day = (d: number) => `2026-10-${String(d).padStart(2, '0')}T09:00:00+08:00`;
    await c.post('/api/transactions', { amount: 5, currency: 'EUR', merchant: 'Starbucks', category_id: o.cat_food_cafe ?? o.cat_food, occurred_at: day(1) });
    await c.post('/api/transactions', { amount: 6, currency: 'EUR', merchant: 'Starbucks', category_id: o.cat_food_cafe ?? o.cat_food, occurred_at: day(2) });
    await c.post('/api/transactions', { amount: 7, currency: 'EUR', merchant: 'STARBUCKS SEMINYAK', occurred_at: day(3) });
    const list = (await c.get('/api/merchants')).json;
    const sug = list.suggestions.find((s: any) => s.into === 'Starbucks');
    expect(sug.names).toHaveLength(2);
    const other = sug.names.find((n: string) => n !== 'Starbucks');
    expect((await c.post('/api/merchants/merge', { into: 'Starbucks', names: ['Starbucks'] })).status).toBe(400);
    expect((await c.post('/api/merchants/merge', { into: 'Starbucks', names: sug.names })).json.changed).toBe(1);
    const items = (await c.get('/api/transactions?limit=10')).json.items;
    expect(items.every((t: any) => t.merchant === 'Starbucks')).toBe(true);
    expect((await c.get('/api/merchants')).json.aliases).toEqual([expect.objectContaining({ alias: other.toLowerCase(), merchant: 'Starbucks' })]);
    // Spesa nuova col nome vecchio: prende il nome scelto e la categoria del negozio.
    const id = (await c.post('/api/transactions', { amount: 8, currency: 'EUR', merchant: other, occurred_at: day(4) })).json.id;
    const t = (await c.get(`/api/transactions/${id}`)).json;
    expect(t.merchant).toBe('Starbucks');
    expect(t.category_id).toBe(o.cat_food_cafe ?? o.cat_food);
    // Separare: le spese nuove tengono il proprio nome.
    await c.del(`/api/merchants/alias/${encodeURIComponent(other.toLowerCase())}`);
    expect((await c.get('/api/merchants')).json.aliases).toEqual([]);
    expect((await c.get('/api/backup/export?table=merchant_aliases')).json.rows).toEqual([]);
  });
});

describe('spesa divisa in più categorie', () => {
  it('divide, tiene saldi e totali, e si riunisce', async () => {
    const c = new Client('10.80.0.3');
    await c.post('/api/guest');
    const o: Record<string, string> = {};
    await loadOwn(c, o);
    const id = (await c.post('/api/transactions', { amount: 300_000, currency: 'IDR', merchant: 'Pepito', category_id: o.cat_food_groceries, occurred_at: '2026-10-05T10:00:00+08:00' })).json.id;
    const balance = async () => (await c.get('/api/bootstrap')).json.accounts.reduce((s: number, a: any) => s + a.balance_eur, 0);
    const before = await balance();
    expect((await c.post(`/api/transactions/${id}/split`, { parts: [{ amount: 100_000, category_id: o.cat_food_groceries }, { amount: 100_000, category_id: o.cat_home }] })).status).toBe(400);
    const r = (await c.post(`/api/transactions/${id}/split`, { parts: [{ amount: '200000', category_id: o.cat_food_groceries }, { amount: 100_000, category_id: o.cat_home }] })).json;
    expect(r.ids).toHaveLength(2);
    const d = (await c.get(`/api/transactions/${id}`)).json;
    expect(d.split.map((p: any) => [p.amount, p.category_id])).toEqual([[-200_000_000, o.cat_food_groceries], [-100_000_000, o.cat_home]]);
    expect(d.split.reduce((s: number, p: any) => s + p.amount_eur, 0)).toBe(-15_000);
    const st = (await c.get('/api/stats?from=2026-10-01&to=2026-11-01')).json;
    expect(st.spent).toBe(15_000);
    expect(st.by_category.length).toBe(2);
    expect(await balance()).toBe(before);
    // La parte nuova non insegna la categoria del negozio (lo storico ignora le spese divise).
    const again = (await c.post('/api/transactions', { amount: 50_000, currency: 'IDR', merchant: 'Pepito', occurred_at: '2026-10-06T10:00:00+08:00' })).json.id;
    expect((await c.get(`/api/transactions/${again}`)).json.category_id).not.toBe(o.cat_home);
    const back = (await c.post(`/api/transactions/${r.ids[1]}/unsplit`)).json;
    expect(back.id).toBe(id);
    const one = (await c.get(`/api/transactions/${id}`)).json;
    expect(one).toMatchObject({ amount: -300_000_000, amount_eur: -15_000, split_group: null });
    expect((await c.get('/api/stats?from=2026-10-01&to=2026-10-06')).json.spent).toBe(15_000);
    expect(await balance()).toBe(before - 2_500); // meno la spesa da 50.000 IDR aggiunta sopra
  });
});

describe('spese per paese', () => {
  it('casa = paese con più giorni di spesa, soggiorni all\'estero trovati da soli, filtri per valuta', async () => {
    const c = new Client('10.80.0.4');
    await c.post('/api/guest');
    for (let d = 1; d <= 6; d++) await c.post('/api/transactions', { amount: 100_000, currency: 'IDR', merchant: `Warung ${d}`, occurred_at: `2026-10-0${d}T10:00:00+08:00` });
    for (const d of ['2026-10-10', '2026-10-11', '2026-10-12']) await c.post('/api/transactions', { amount: 300, currency: 'THB', merchant: 'Pad thai', occurred_at: `${d}T12:00:00+07:00` });
    await c.post('/api/transactions', { amount: 10, currency: 'USD', merchant: 'Netflix', occurred_at: '2026-10-20T10:00:00+08:00' });
    const r = (await c.get('/api/stats/countries?from=2026-10-01&to=2026-11-01')).json;
    expect(r.home).toBe('ID');
    const idr = r.countries.find((x: any) => x.currency === 'IDR');
    expect(idr).toMatchObject({ country: 'ID', name: 'Indonesia', home: true, days: 6, spent: 30_000, stays: [] });
    expect(r.countries.find((x: any) => x.currency === 'THB').stays).toEqual([{ from: '2026-10-10', to: '2026-10-12', days: 3, spent: 0, count: 3 }]
      .map((s) => ({ ...s, spent: expect.any(Number) })));
    expect(r.countries.find((x: any) => x.currency === 'USD').stays).toEqual([]);
    expect((await c.get('/api/stats?from=2026-10-01&to=2026-11-01&currency=IDR')).json.spent).toBe(30_000);
    expect((await c.get('/api/transactions?currency=THB')).json.items).toHaveLength(3);
  });
});

describe('notifiche dell\'app installata', () => {
  const pushLog = async () => (await (await fetch(`http://127.0.0.1:${AI_PORT}/push-log`)).json()) as Array<{ path: string; auth: string; ttl: string }>;
  const pending = async (endpoint: string) => (await (await fetch(`${BASE}/api/push-public/pending`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint }) })).json()).items as any[];
  const waitFor = async <T>(fn: () => Promise<T>, ok: (v: T) => boolean): Promise<T> => {
    let v = await fn();
    for (let i = 0; i < 40 && !ok(v); i++) { await new Promise((r) => setTimeout(r, 100)); v = await fn(); }
    return v;
  };

  it('spinta firmata VAPID senza contenuto, avvisi letti dal telefono una volta sola, iscrizioni scadute tolte', async () => {
    const c = new Client('10.80.0.5');
    await c.post('/api/guest');
    const { key } = (await c.get('/api/push/key')).json;
    expect(key).toMatch(/^[A-Za-z0-9_-]{87}$/);
    expect((await c.get('/api/push/key')).json.key).toBe(key); // chiavi del server stabili
    expect((await c.post('/api/push/subscribe', { endpoint: 'ftp://x' })).status).toBe(400);
    // Solo i servizi di notifica veri: il server non manda richieste a indirizzi qualsiasi.
    expect((await c.post('/api/push/subscribe', { endpoint: 'https://example.com/raccogli' })).status).toBe(400);
    const ep = `http://127.0.0.1:${AI_PORT}/push/telefono-1`;
    await c.post('/api/push/subscribe', { endpoint: ep });
    await c.post('/api/push/subscribe', { endpoint: `http://127.0.0.1:${AI_PORT}/push/scaduta` });
    expect((await c.get('/api/push/status')).json.devices).toBe(2);
    expect((await c.post('/api/push/test')).json.ok).toBe(true);
    const log = (await pushLog()).filter((p) => p.path === '/push/telefono-1');
    expect(log.length).toBeGreaterThan(0);
    const auth = log.at(-1)!.auth;
    expect(auth).toContain(`k=${key}`);
    // La firma ES256 del JWT si verifica con la chiave pubblica.
    const jwt = auth.match(/t=([^,]+)/)![1];
    const [h, p, s] = jwt.split('.');
    const bytes = (b: string) => Buffer.from(b.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    const pub = await crypto.subtle.importKey('raw', bytes(key), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    expect(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, bytes(s), new TextEncoder().encode(`${h}.${p}`))).toBe(true);
    expect(JSON.parse(bytes(p).toString())).toMatchObject({ aud: `http://127.0.0.1:${AI_PORT}` });
    expect((await c.get('/api/push/status')).json.devices).toBe(1); // la scaduta (410) è stata tolta
    expect((await pending(ep)).map((n) => n.title)).toEqual(['Notifiche attive']);
    expect(await pending(ep)).toEqual([]);
    expect(await pending('https://sconosciuto.example/x')).toEqual([]);

    // Budget: all'80% e superato, una volta sola ciascuno.
    // Giorno nel fuso del bilancio (+8): dopo le 16 UTC è già il giorno dopo.
    const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Makassar' }).format(new Date());
    await c.put('/api/budgets', { category_id: '*', amount: 10_000 });
    await c.post('/api/transactions', { amount: 8.5, currency: 'EUR', merchant: 'Pepito', occurred_at: `${month}T10:00:00+08:00` });
    let got = await waitFor(() => pending(ep), (v) => v.length > 0);
    expect(got.map((n) => n.title)).toEqual(["Budget del mese all'80%"]);
    await c.post('/api/transactions', { amount: 0.5, currency: 'EUR', merchant: 'Pepito', occurred_at: `${month}T10:05:00+08:00` });
    await new Promise((r) => setTimeout(r, 400));
    expect(await pending(ep)).toEqual([]);
    await c.post('/api/transactions', { amount: 2, currency: 'EUR', merchant: 'Pepito', occurred_at: `${month}T10:10:00+08:00` });
    got = await waitFor(() => pending(ep), (v) => v.length > 0);
    expect(got[0]).toMatchObject({ title: 'Budget del mese superato', url: '/#/budget' });
    expect(got[0].body).toContain('11,00\u00a0€');
  });

  it('al mattino: abbonamento di domani (se acceso) e movimenti da rivedere', async () => {
    const c = new Client('10.80.0.6');
    await c.post('/api/guest');
    const ep = `http://127.0.0.1:${AI_PORT}/push/telefono-2`;
    await c.post('/api/push/subscribe', { endpoint: ep });
    const tz = 'Asia/Makassar';
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
    const tomorrow = new Date(Date.parse(`${today}T12:00:00Z`) + 86400_000).toISOString().slice(0, 10);
    await c.post('/api/recurring', { merchant: 'Netflix', period: 'month', amount_eur: -12_990, status: 'confirmed', next_date: tomorrow });
    expect((await c.get(`/api/recurring?today=${today}`)).json.confirmed[0].next_date).toBe(tomorrow);
    expect((await fetch(`${BASE}/__scheduled?cron=0+1+*+*+*`)).status).toBe(200);
    let got = await waitFor(() => pending(ep), (v) => v.length > 0);
    expect(got.map((n) => n.title)).not.toContain('Domani: Netflix'); // promemoria spento di base
    await c.put('/api/settings', { features: { sub_reminders: true } });
    expect((await fetch(`${BASE}/__scheduled?cron=0+1+*+*+*`)).status).toBe(200);
    got = await waitFor(() => pending(ep), (v) => v.length > 0);
    expect(got[0]).toMatchObject({ title: 'Domani: Netflix', url: '/#/ricorrenti' });
    expect(got[0].body).toContain('12,99\u00a0€');
    // Una volta sola.
    expect((await fetch(`${BASE}/__scheduled?cron=0+1+*+*+*`)).status).toBe(200);
    expect(await pending(ep)).toEqual([]);
  });
});

describe('MacroDroid', () => {
  it('il corpo a righe della macro registra la spesa con app, titolo e ora; il reinvio è un doppione', async () => {
    const c = new Client('10.80.0.7');
    await c.post('/api/guest');
    const phone = (await c.post('/api/capture/devices', { name: 'Galaxy', platform: 'android', method: 'macrodroid' })).json.url.replace(BASE, '');
    const body = 'ledgy-md2\ncom.revolut.revolut\nRevolut\n3d98b246-fd58-456e-8141-1c5b4a025f8a\n2026-12-03T17:51:31.856+08:00\nPaid 55,600 IDR at Pepito "Canggu" & co';
    const r = await c.req('POST', phone, body, { 'content-type': 'text/plain; charset=utf-8' });
    expect(r.json).toMatchObject({ status: 'created', capture_id: expect.stringMatching(/^cap_/) });
    const t = (await c.get('/api/transactions?limit=1')).json.items[0];
    expect(t).toMatchObject({ amount: -55_600_000, currency: 'IDR', card: 'Revolut', occurred_at: '2026-12-03T17:51:31+08:00' });
    // La macro di invio cancella il file solo con questa risposta: stesso movimento, niente consegna in corso.
    const again = await c.req('POST', phone, body, { 'content-type': 'text/plain; charset=utf-8' });
    expect(again.json).toMatchObject({ status: 'duplicate', capture_id: r.json.capture_id, transaction_id: t.id });
    expect(again.json.in_flight).toBeUndefined();
  });
});

describe('spese ricorrenti senza doppioni', () => {
  const tz = 'Asia/Makassar';
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
  const shift = (n: number) => new Date(Date.parse(`${today}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
  const cron = async () => expect((await fetch(`${BASE}/__scheduled?cron=0+1+*+*+*`)).status).toBe(200);
  const byMerchant = async (c: Client, q: string) => (await c.get(`/api/transactions?limit=50&q=${encodeURIComponent(q)}`)).json.items as any[];

  it('pagata con PayPal: la registra Ledgy alla data, una volta sola; se arriva anche la notifica tiene quella vera', async () => {
    const c = new Client('10.81.0.1');
    await c.post('/api/guest');
    const o: Record<string, string> = {};
    await loadOwn(c, o);
    const acc = (await c.get('/api/bootstrap')).json.accounts[0].id;
    await c.post('/api/recurring', { merchant: 'Netflix', period: 'month', every: 1, amount_eur: -9_990, amount: -10_990, currency: 'USD', category_id: o.cat_bills ?? null,
      status: 'confirmed', next_date: today, auto_add: true, account_id: acc });
    const rec = (await c.get(`/api/recurring/of/Netflix?today=${today}`)).json.item;
    expect(rec).toMatchObject({ auto_add: true, account_id: acc, next_date: today });
    await cron();
    let items = await byMerchant(c, 'Netflix');
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ source: 'recurring', amount: -10_990, currency: 'USD', account_id: acc, status: 'confirmed' });
    expect(items[0].occurred_at.slice(0, 10)).toBe(today);
    await cron(); // il giorno dopo il cron non la ripete
    expect(await byMerchant(c, 'Netflix')).toHaveLength(1);
    // La prossima è fra un mese.
    expect((await c.get(`/api/recurring/of/Netflix?today=${today}`)).json.item.next_date > shift(25)).toBe(true);
    // Arriva comunque la notifica, 2 giorni dopo e con un nome diverso: vale quella vera, senza categoria prende la sua.
    const real = (await c.post('/api/transactions', { amount: 11.2, currency: 'USD', merchant: 'NETFLIX.COM', occurred_at: `${shift(2)}T10:00:00+08:00` })).json.id;
    items = await byMerchant(c, 'Netflix');
    expect(items.map((t: any) => t.id)).toEqual([real]);
    if (o.cat_bills) expect(items[0].category_id).toBe(o.cat_bills);
  });

  it('addebito vero arrivato 2 giorni prima con un altro nome: Ledgy non la registra di nuovo', async () => {
    const c = new Client('10.81.0.2');
    await c.post('/api/guest');
    await c.post('/api/transactions', { amount: 350_000, currency: 'IDR', merchant: 'BIZNET HOME 0021', occurred_at: `${shift(-2)}T08:00:00+08:00` });
    await c.post('/api/recurring', { merchant: 'Biznet', period: 'month', every: 1, amount_eur: -17_500, status: 'confirmed', next_date: today, auto_add: true });
    await cron();
    expect(await byMerchant(c, 'Biznet')).toHaveLength(1);
    const next = (await c.get(`/api/recurring/of/Biznet?today=${today}`)).json.item.next_date;
    expect(next > shift(25)).toBe(true);
  });

  it('pagata con una carta letta da Ledgy: niente registrazioni automatiche, la data segue l\'addebito vero', async () => {
    const c = new Client('10.81.0.3');
    await c.post('/api/guest');
    const id = (await c.post('/api/transactions', { amount: 400_000, currency: 'IDR', merchant: 'Indihome', occurred_at: `${shift(-31)}T08:00:00+08:00` })).json.id;
    await c.put(`/api/transactions/${id}`, { card: 'BCA' });
    await c.post('/api/recurring', { merchant: 'Indihome', period: 'month', every: 1, amount_eur: -20_000, status: 'confirmed', next_date: shift(-1), auto_add: false });
    await cron();
    expect(await byMerchant(c, 'Indihome')).toHaveLength(1);
    // L'addebito arriva 3 giorni dopo la data scelta: è quella spesa, la prossima si conta da lì.
    await c.post('/api/transactions', { amount: 400_000, currency: 'IDR', merchant: 'Indihome', occurred_at: `${shift(2)}T08:00:00+08:00` });
    expect(await byMerchant(c, 'Indihome')).toHaveLength(2);
    const r = (await c.get(`/api/recurring?today=${shift(2)}`)).json.confirmed.find((x: any) => x.merchant === 'Indihome');
    expect(r.late).toBe(false);
    expect(r.next_date > shift(28)).toBe(true);
    // Nel backup con il modo di pagamento.
    const rows = (await c.get('/api/backup/export?table=recurring')).json.rows;
    expect(rows[0]).toMatchObject({ merchant: 'Indihome', auto_add: 0 });
  });
});

/** Un account con un po' di tutto: conti in valute diverse, etichette, carte, divise, viaggi, ricorrenti, budget, doppioni. */
async function richAccount(): Promise<Client> {
  const c = new Client('10.90.0.2');
  await c.post('/api/guest');
  const o: Record<string, string> = {};
  await loadOwn(c, o);
  const today = new Date().toISOString().slice(0, 10);
  const d = (n: number) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10);
  const usd = (await c.post('/api/accounts', { name: 'Wise USD', currency: 'USD', initial_balance: 500 })).json.id;
  const ids: string[] = [];
  const add = async (b: any) => { const id = (await c.post('/api/transactions', b)).json.id; ids.push(id); return id; };
  for (let i = 0; i < 40; i++) {
    await add({ amount: 50_000 + i * 1000, currency: 'IDR', merchant: ['Pepito', 'Starbucks', 'Grab', 'STARBUCKS SEMINYAK'][i % 4], occurred_at: `${d(i * 3)}T1${i % 10}:00:00+08:00`, labels: i % 5 ? [] : ['casa', 'bali'] });
  }
  await add({ amount: 12, currency: 'USD', merchant: 'Netflix', account_id: usd, category_id: o.cat_bills ?? null, occurred_at: `${d(2)}T08:00:00+08:00` });
  await add({ amount: 300, currency: 'THB', merchant: 'Pad thai', occurred_at: `${d(10)}T12:00:00+07:00` });
  await add({ amount: 300, currency: 'THB', merchant: 'Pad thai', occurred_at: `${d(11)}T12:00:00+07:00` });
  await add({ amount: 2500, currency: 'EUR', merchant: 'Stipendio', type: 'income', occurred_at: `${d(5)}T08:00:00+08:00` });
  await add({ amount: 2.5, currency: 'EUR', merchant: 'Biaya admin', category_id: o.cat_fin_fees, occurred_at: `${today}T07:00:00+08:00` });
  await c.put(`/api/transactions/${ids[1]}`, { card: 'Revolut' });
  await c.put(`/api/transactions/${ids[5]}`, { card: 'Revolut' });
  await c.post('/api/cards/calibrate', { tx_id: ids[1], charged: 3.0, currency: 'USD' });
  await c.post(`/api/transactions/${ids[2]}/split`, { parts: [{ amount: 30_000, category_id: o.cat_food }, { amount: 22_000, category_id: o.cat_home }] });
  const trip = (await c.post('/api/trips', { name: 'Bangkok', start_date: d(12), end_date: d(9), country: 'TH' })).json.id;
  await c.put(`/api/trips/of/${ids[0]}`, { trip_id: trip });
  await c.put(`/api/transactions/${ids[4]}`, { country: 'SG' }); // paese scelto a mano
  await c.put('/api/budgets', { category_id: '*', amount: 400_000 });
  await c.put('/api/budgets', { category_id: o.cat_food, amount: 50_000 });
  await c.post('/api/recurring', { merchant: 'Netflix', period: 'month', every: 1, amount_eur: -10_800, status: 'confirmed', next_date: d(-20), auto_add: true });
  await c.post('/api/merchants/merge', { into: 'Starbucks', names: ['Starbucks', 'STARBUCKS SEMINYAK'] });
  await c.post(`/api/accounts/${usd}/adjust`, { balance: 480 });
  await c.del(`/api/transactions/${ids[3]}`);
  // Notifiche: una da rivedere e un doppione da un secondo telefono.
  const phone = await newDevice(c);
  await c.post(phone, { title: 'Jago', text: `Pembayaran Rp 88.000 ke TOKO SCONOSCIUTO XYZ berhasil` });
  await c.post(phone, { title: 'Jago', text: `Pembayaran Rp 88.000 ke TOKO SCONOSCIUTO XYZ berhasil` });
  await c.put('/api/settings', { features: { weekly_summary: true } });
  return c;
}

describe('copia completa sul telefono', () => {
  /** Scarica tutto come farà l'app: /sync dice "da capo", poi ogni tabella a pagine. */
  async function download(c: Client): Promise<LocalDb> {
    const first = (await c.get('/api/sync?since=0')).json;
    expect(first.reset).toBe(true);
    const tables: Record<string, any[]> = {};
    for (const t of LOCAL_TABLES) {
      tables[t] = [];
      let after = 0;
      for (;;) {
        const r = (await c.get(`/api/sync/full?table=${t}&after=${after}&limit=700`)).json;
        tables[t].push(...r.rows);
        if (r.next == null) break;
        after = r.next;
      }
    }
    const { cursor, reset, ...extras } = first;
    void reset;
    return new LocalDb({ cursor, extras, tables });
  }

  /** Toglie quello che il server mette in più (user_id) e mette in ordine fisso le parti senza un ordine deciso. */
  function norm(path: string, v: any): any {
    const strip = (x: any): any => (Array.isArray(x) ? x.map(strip) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).filter(([k]) => k !== 'user_id').map(([k, y]) => [k, strip(y)])) : x);
    const o = strip(v);
    const txOrder = (a: any, b: any) => (b.occurred_utc > a.occurred_utc ? 1 : b.occurred_utc < a.occurred_utc ? -1 : b.created_at > a.created_at ? 1 : b.created_at < a.created_at ? -1 : b.id > a.id ? 1 : -1);
    if (o?.items && path.startsWith('/transactions')) o.items = o.items.map((t: any) => ({ ...t, labels: [...t.labels].sort() })).sort(txOrder);
    if (o?.by_nature) o.by_nature.sort((a: any, b: any) => String(a.nature).localeCompare(String(b.nature)));
    if (o?.by_merchant) o.by_merchant.sort((a: any, b: any) => b.total - a.total || (a.merchant < b.merchant ? -1 : 1));
    if (o?.week?.top) o.week.top.sort((a: any, b: any) => b.total - a.total || String(a.category_id).localeCompare(String(b.category_id)));
    return o;
  }

  async function same(c: Client, db: LocalDb, paths: string[]) {
    for (const p of paths) {
      const server = (await c.get(`/api${p}`)).json;
      const local = db.get(p);
      expect(local, `percorso non servito in locale: ${p}`).not.toBeUndefined();
      expect(norm(p, local), p).toEqual(norm(p, server));
    }
  }

  function pathsFor(db: LocalDb, today: string): string[] {
    const y = Number(today.slice(0, 4));
    const month = today.slice(0, 7);
    const b = db.bootstrap();
    const cat = b.categories.find((x: any) => x.parent_id == null && x.kind === 'expense')?.id;
    const label = b.labels[0]?.id;
    const trip = db.trips().items[0]?.id;
    // Paese con più spese nei due anni: filtri «paese» di movimenti e statistiche (dove eri ogni giorno).
    const cc = (db.get(`/stats/countries?from=${y - 1}-01-01&to=${y + 1}-01-01`) as any)?.countries?.[0]?.country as string | undefined;
    return [
      '/bootstrap', '/categories', '/cards', '/trips',
      '/transactions?day_net=1&sum=1&limit=60', '/transactions?day_net=1&limit=10&offset=10&type=expense',
      '/transactions?limit=500', '/transactions?status=review&limit=200', '/transactions?limit=50&offset=50', '/transactions?q=pe&sum=1&limit=500',
      '/transactions?type=expense&sum=1&limit=500', `/transactions?from=${y - 1}-01-01&to=${y}-07-01&sum=1&limit=500`, '/transactions?card=-&limit=500',
      '/transactions?q=%25&sum=1', '/transactions?q=_&sum=1', '/transactions?min=20000&max=500000&limit=500', '/transactions?currency=IDR&sum=1&limit=500',
      ...(cat ? [`/transactions?category=${cat}&sum=1&limit=500`] : []), ...(label ? [`/transactions?label=${label}&limit=500`] : []), ...(trip ? [`/transactions?trip=${trip}&sum=1&limit=500`] : []),
      `/stats?from=${month}-01&to=${today}`, `/stats?from=${y}-01-01&to=${y + 1}-01-01`, '/stats?from=2000-01-01&to=2100-01-01', `/stats?from=${y - 2}-01-01&to=${y + 1}-01-01&currency=IDR`,
      '/stats/balance?days=30', '/stats/balance?days=10&today=2028-02-29', '/stats/balance?from=2028-03-01&to=2028-03-10&today=2028-02-29', '/stats?from=2028-02-01&to=2028-03-01&today=2028-02-28', `/stats/balance?from=${y}-01-01&to=${y + 1}-01-01`,
      '/stats/fees?from=2000-01-01&to=2100-01-01', `/stats/countries?from=${y - 1}-01-01&to=${y + 1}-01-01`, `/stats/months?months=12&today=${today}`,
      `/stats/countries?from=${month}-01&to=${today}`, `/stats/place?day=${today}`, `/stats/place?day=${y}-01-15`,
      ...(cc ? [`/transactions?country=${cc}&from=${y - 1}-01-01&to=${y + 1}-01-01&sum=1&limit=500`, `/transactions?country=${cc}&limit=500`,
        `/stats?from=${y}-01-01&to=${y + 1}-01-01&country=${cc}`, `/stats?from=${month}-01&to=${today}&country=${cc}`] : []),
      `/budgets?today=${today}`, `/budgets?today=${today}&month=${month}`, `/insights?today=${today}`, `/recurring?today=${today}`,
    ];
  }

  it('archiviare un conto toglie il suo saldo dalla Home e conserva tutto lo storico anche sul telefono', async () => {
    const c = new Client('10.51.0.2');
    await c.post('/api/guest');
    const account = (await c.post('/api/accounts', { name: 'Conto chiuso', currency: 'USD', initial_balance: 100 })).json.id;
    await c.post('/api/transactions', { account_id: account, currency: 'USD', amount: 20, occurred_at: '2026-01-16T10:00:00+08:00' });
    const path = '/stats/balance?from=2010-01-01&to=2027-01-01&today=2026-11-30';
    const active = (await c.get(`/api${path}`)).json;
    expect(active.series.at(-1).balance).toBe(72_000); // 80 USD × 0,9
    const local = await download(c);
    expect(local.get(path)).toEqual(active);
    await c.put(`/api/accounts/${account}`, { archived: true });
    expect((await c.get('/api/bootstrap')).json.accounts.some((a: any) => a.id === account)).toBe(false);
    expect((await c.get(`/api${path}`)).json).toEqual(active);
    local.apply((await c.get(`/api/sync?since=${local.cursor}`)).json);
    expect(local.bootstrap().accounts.some((a: any) => a.id === account)).toBe(false);
    expect(local.get(path)).toEqual(active);
  });

  it('riporto nell’anno e budget annuale: server e copia uguali, salvati nel backup, spenti da un importo semplice', async () => {
    const g = new Client('10.53.0.9');
    await g.post('/api/guest');
    const ids: Record<string, string> = {};
    await loadOwn(g, ids);
    const same = async (c2: Client, p: string) => { const server = (await c2.get(`/api${p}`)).json; expect((await download(c2)).get(p)).toEqual(server); return server; };
    const add = (amount: number, category_id: string, when: string) => g.post('/api/transactions', { amount, currency: 'EUR', merchant: 'x', category_id, occurred_at: when });
    await add(900, ids.cat_food_groceries, '2026-05-20T12:00:00+08:00'); // prima dell'inizio: non entra nel riporto
    await add(1500, ids.cat_food_groceries, '2026-06-10T12:00:00+08:00');
    await add(5000, ids.cat_transport_taxi, '2026-07-10T12:00:00+08:00');
    await add(700, ids.cat_food_restaurant, '2026-08-10T12:00:00+08:00');
    for (const bad of [{ rollover_from: '2026-13' }, { rollover_from: 'giugno' }, { rollover_carry: 5 }, { period: 'year' }, { rollover_from: '2026-06', rollover_carry: 'x' }]) {
      expect((await g.put('/api/budgets', { category_id: '*', amount: 4_000_000, ...bad })).status).toBe(400);
    }
    expect((await g.put('/api/budgets', { category_id: ids.cat_food, amount: 1, rollover_from: '2026-06' })).status).toBe(400);
    expect((await g.put('/api/budgets', { category_id: ids.cat_food, amount: 1, period: 'week' })).status).toBe(400);
    await g.put('/api/budgets', { category_id: '*', amount: 4_000_000, rollover_from: '2026-06' });
    await g.put('/api/budgets', { category_id: ids.cat_food, amount: 3_000_000, period: 'year' });
    const path = '/budgets?month=2026-08&today=2026-08-17';
    const v = await same(g, path);
    // Giugno avanza 2.500, luglio sfora di 1.000: ad agosto 4.000 + 1.500.
    expect(v.total).toMatchObject({ amount: 5_500_000, spent: 700_000, left: 4_800_000 });
    expect(v.total.rollover).toMatchObject({ from: '2026-06', start: '2026-06', base: 4_000_000, carried: 1_500_000, spent_before: 6_500_000,
      year: { budget: 28_000_000, spent: 7_200_000, left: 20_800_000, months_left: 4 } });
    // L'annuale del cibo conta da gennaio (anche maggio) e non è un ritaglio del mese.
    expect(v.yearly).toEqual([{ category_id: ids.cat_food, amount: 3_000_000, spent: 3_100_000, left: -100_000, pct: 103 }]);
    expect(v.categories).toEqual([]);
    expect(v.rest).toEqual({ amount: 5_500_000, spent: 700_000, left: 4_800_000 });
    expect((await same(g, '/budgets?month=2027-01&today=2027-01-05')).total).toMatchObject({ amount: 4_000_000, rollover: { carried: 0, start: '2027-01' } });
    expect((await same(g, '/budgets?month=2026-05&today=2026-08-17')).total).toMatchObject({ amount: 4_000_000, rollover: null });
    expect((await same(g, '/insights?today=2026-08-17')).alerts).toEqual(expect.arrayContaining([expect.objectContaining({ id: `budget:${ids.cat_food}:2026:100`, yearly: true })]));
    // «Da questo mese»: il riporto di oggi diventa quello iniziale e l'importo nuovo vale da agosto.
    await g.put('/api/budgets', { category_id: '*', amount: 3_000_000, rollover_from: '2026-08', rollover_carry: 1_500_000 });
    expect((await same(g, path)).total).toMatchObject({ amount: 4_500_000, rollover: { carried: 1_500_000, carry_base: 1_500_000, spent_before: 0 } });
    const rows = (await g.get('/api/backup/export?table=budgets')).json.rows;
    expect(rows.map((r: any) => [r.category_id, r.amount, r.rollover_from, r.rollover_carry, r.period]).sort()).toEqual(
      [['*', 3_000_000, '2026-08', 1_500_000, null], [ids.cat_food, 3_000_000, null, null, 'year']].sort());
    // Un importo semplice (anche da un'app non aggiornata) spegne riporto e periodo annuale.
    await g.put('/api/budgets', { category_id: '*', amount: 3_000_000 });
    await g.put('/api/budgets', { category_id: ids.cat_food, amount: 3_000_000 });
    const plain = await same(g, path);
    expect(plain.total).toMatchObject({ amount: 3_000_000, rollover: null });
    expect(plain.yearly).toEqual([]);
    expect(plain.categories).toEqual([{ category_id: ids.cat_food, amount: 3_000_000, spent: 700_000, left: 2_300_000, pct: 23 }]);
  });
  it('Worker e copia assegnano le spese al solo ritaglio più specifico finanziato', async () => {
    const c = new Client('10.53.0.2');
    await c.post('/api/guest');
    const ids: Record<string, string> = {};
    await loadOwn(c, ids);
    for (const [category_id, amount] of [['*', 1_000_000], [ids.cat_food, 300_000], [ids.cat_food_groceries, 100_000]]) {
      await c.put('/api/budgets', { category_id, amount });
    }
    for (const [category_id, amount] of [[ids.cat_food_restaurant, 200], [ids.cat_food_groceries, 150], [ids.cat_transport_taxi, 100]]) {
      await c.post('/api/transactions', { category_id, amount, currency: 'EUR', occurred_at: '2026-11-10T12:00:00+08:00' });
    }
    const path = '/budgets?month=2026-11&today=2026-11-17';
    const v = (await c.get(`/api${path}`)).json;
    const local = await download(c);
    expect(local.get(path)).toEqual(v);
    expect(v.categories).toEqual(expect.arrayContaining([
      expect.objectContaining({ category_id: ids.cat_food, spent: 200_000 }),
      expect.objectContaining({ category_id: ids.cat_food_groceries, spent: 150_000, left: -50_000 }),
    ]));
    expect(v.rest).toEqual({ amount: 600_000, spent: 100_000, left: 450_000 });
    expect(v.total.spent).toBe(450_000);
    await c.put('/api/budgets', { category_id: ids.cat_food_groceries, amount: null });
    const withParentOnly = (await c.get(`/api${path}`)).json;
    local.apply((await c.get(`/api/sync?since=${local.cursor}`)).json);
    expect(local.get(path)).toEqual(withParentOnly);
    expect(withParentOnly.categories[0]).toMatchObject({ category_id: ids.cat_food, spent: 350_000 });
  });

  it('archivio da 5.000 movimenti: ogni risposta locale è uguale a quella del server', async () => {
    const c = new Client('10.90.0.1');
    c.cookie = `ledgy_session=${OLD.perfSession}`;
    await c.get('/api/sync?since=0'); // primo avvio dell'account: crea le categorie
    const r0 = await c.get('/api/sync?since=0');
    expect(r0.rows).toBeLessThan(200); // chiedere "da capo" non legge l'archivio
    let fullRows = 0;
    for (let after = 0; ;) {
      const p = await c.get(`/api/sync/full?table=transactions&after=${after}&limit=1000`);
      fullRows += p.rows;
      if (p.json.next == null) break;
      after = p.json.next;
    }
    // Primo scaricamento della copia sul telefono: circa una riga letta per movimento (prima 45.000 per 5.000).
    expect(fullRows).toBeLessThan(8000);
    const db = await download(c);
    expect([...db.tables.transactions.values()].filter((t: any) => !t.deleted_at).length).toBe(5000);
    const today = new Date().toISOString().slice(0, 10);
    await same(c, db, pathsFor(db, today));
    // Nessuna modifica: la sincronizzazione legge pochissimo.
    const again = await c.get(`/api/sync?since=${db.cursor}`);
    expect(again.json.reset).toBeUndefined();
    expect(Object.keys(again.json.changes)).toEqual([]);
    expect(again.rows).toBeLessThan(60);
    // Qualche modifica: si leggono quelle righe, non lo storico (19 dic 2026: da tre id in su il pianificatore partiva
    // dall'indice per utente e la sincronizzazione rileggeva tutti i 5.000 movimenti).
    const tre = [...db.tables.transactions.keys()].slice(0, 3);
    for (const id of tre) expect((await c.put(`/api/transactions/${id}`, { place: 'Canggu' })).status).toBe(200);
    const pochi = await c.get(`/api/sync?since=${db.cursor}`);
    expect([pochi.json.changes.transactions.length, pochi.rows < 150]).toEqual([3, true]);
    for (const id of tre) await c.put(`/api/transactions/${id}`, { place: null });
    // Eliminare una categoria legge le sue spese, non i movimenti di tutti: il controllo delle chiavi esterne non aveva
    // un indice e rileggeva l'archivio per ogni categoria tolta (24 dic 2026: 11.000 righe qui, 440.000 per un ospite).
    const nuova = (await c.post('/api/categories', { name: 'Da togliere', kind: 'expense' })).json.id;
    expect((await c.del(`/api/categories/${nuova}`)).rows).toBeLessThan(1000);
  });

  it('account con tutto (viaggi, etichette, divise, ricorrenti, carte, budget): uguale anche dopo le modifiche, scaricando solo i cambi', async () => {
    const me = await richAccount();
    const db = await download(me);
    const today = new Date().toISOString().slice(0, 10);
    await same(me, db, pathsFor(db, today));
    // Modifiche di ogni tipo, poi solo i cambi.
    const b = db.bootstrap();
    const cat = b.categories.find((x: any) => x.parent_id != null && x.kind === 'expense')!.id;
    const id = (await me.post('/api/transactions', { amount: 77, currency: 'EUR', merchant: 'Copia locale', category_id: cat, labels: ['copia'], occurred_at: `${today}T09:00:00+08:00` })).json.id;
    const other = db.transactions({ limit: '3' }).items.find((t: any) => t.id !== id && t.type === 'expense');
    await me.put(`/api/transactions/${other.id}`, { note: 'cambiata', card: 'Carta copia' });
    const gone = db.transactions({ limit: '5', offset: '3' }).items[0];
    await me.del(`/api/transactions/${gone.id}`);
    await me.put('/api/budgets', { category_id: cat, amount: 12_345 });
    const newCat = (await me.post('/api/categories', { name: 'Categoria copia', kind: 'expense' })).json.id;
    await me.put('/api/settings', { theme: 'sakura' });
    const r = await me.get(`/api/sync?since=${db.cursor}`);
    expect(r.json.reset).toBeUndefined();
    expect(db.apply(r.json)).toBe(true);
    expect(db.tables.transactions.get(id)).toBeTruthy();
    expect(db.tables.categories.get(newCat)).toBeTruthy();
    expect(db.extras.settings.theme).toBe('sakura');
    expect(r.rows).toBeLessThan(200);
    await same(me, db, pathsFor(db, today));
    // Cancellazione vera (categoria tolta): sparisce anche dalla copia.
    await me.del(`/api/categories/${newCat}`);
    db.apply((await me.get(`/api/sync?since=${db.cursor}`)).json);
    expect(db.tables.categories.get(newCat)).toBeUndefined();
    await me.put('/api/settings', { theme: 'light' });
  });

  it('un altro account non vede i cambi di questo, e un cursore troppo vecchio fa riscaricare tutto', async () => {
    const c = new Client('10.90.0.3');
    await c.post('/api/guest');
    const db = await download(c);
    await me.post('/api/transactions', { amount: 5, currency: 'EUR', merchant: 'Non tuo' });
    const r = (await c.get(`/api/sync?since=${db.cursor}`)).json;
    expect(r.changes).toEqual({});
    expect((await c.get('/api/sync?since=999999999')).json.reset).toBe(true);
  });
});

describe('comando iPhone v4: spese salvate sul telefono senza rete', () => {
  const rec = (ref: string, at: string, title: string, body: string) => `=====LEDGY=====\nledgy-q1\n${ref}\n${at}\n${title}\n${title}\n\n${body}\n`;
  it('la coda arriva tutta insieme, ogni spesa con la sua ora, e rimandarla non crea doppioni', async () => {
    const c = new Client('10.91.0.1');
    await c.post('/api/guest');
    const phone = await newDevice(c);
    const file = rec('2026-11-28T02:11:00+08:00-111', '2026-11-28T02:11:00+08:00', 'Revolut', 'Paid 120,000 IDR at Pepito Canggu')
      + rec('2026-11-28T04:05:00+08:00-222', '2026-11-28T04:05:00+08:00', 'Revolut', 'Paid 45,000 IDR at Starbucks Seminyak');
    const r = await c.req('POST', `${phone}/batch?v=4`, file, { 'content-type': 'text/plain' });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ count: 2, queued: 0 });
    let items = (await c.get('/api/transactions?limit=10')).json.items;
    expect(items.map((t: any) => [t.amount, t.occurred_at])).toEqual([
      [-45_000_000, '2026-11-28T04:05:00+08:00'],
      [-120_000_000, '2026-11-28T02:11:00+08:00'],
    ]);
    // La risposta si era persa: il telefono rimanda lo stesso file più una spesa nuova.
    const again = await c.req('POST', `${phone}/batch?v=4`, file + rec('2026-11-28T09:30:00+08:00-333', '2026-11-28T09:30:00+08:00', 'Revolut', 'Paid 45,000 IDR at Starbucks Seminyak'), { 'content-type': 'text/plain' });
    expect(again.json.count).toBe(3);
    items = (await c.get('/api/transactions?limit=10')).json.items;
    expect(items).toHaveLength(3); // la terza è un caffè uguale ma vero (altro codice), non un doppione
    expect((await c.get('/api/capture/devices')).json.items[0].client_version).toBe('4');
  });
  it('col database giù la coda resta sul server e si registra dopo, con l\'ora vera', async () => {
    const c = new Client('10.91.0.2');
    await c.post('/api/guest');
    const phone = await newDevice(c);
    const r = await c.req('POST', `${phone}/batch?v=4`, rec('2026-11-27T21:00:00+08:00-444', '2026-11-27T21:00:00+08:00', 'Revolut', `Paid 30,000 IDR at Bintang ${TEST_DB_DOWN}`), { 'content-type': 'text/plain' });
    expect(r.status).toBe(200); // il telefono svuota il file: la spesa è al sicuro nella coda del server
    expect(r.json.queued).toBe(1);
    await c.get('/api/bootstrap'); // all'apertura dell'app le notifiche in coda si registrano
    await new Promise((res) => setTimeout(res, 300));
    const items = (await c.get('/api/transactions?limit=10')).json.items;
    expect(items.map((t: any) => t.occurred_at)).toEqual(['2026-11-27T21:00:00+08:00']);
  });
  it('un file vuoto o un indirizzo sbagliato non fanno danni', async () => {
    const c = new Client('10.91.0.3');
    await c.post('/api/guest');
    const phone = await newDevice(c);
    expect((await c.req('POST', `${phone}/batch`, '', { 'content-type': 'text/plain' })).json.count).toBe(0);
    expect((await c.req('POST', '/api/in/indirizzo-sbagliato/batch', rec('x', '2026-11-28T09:30:00+08:00', 'Revolut', 'Paid 1,000 IDR at X'), { 'content-type': 'text/plain' })).status).toBe(401);
  });
});

describe('pagamenti WeChat e Alipay', () => {
  const note = (amount: string, shop: string) => ({ source: 'ios-shortcut', title: '💳 Card payment', text: `💳 Card payment\n\n${amount} USD | ${shop} | Card payment | Cashback: +$0.86`, can_hint: '1', v: '4' });
  it('il negozio dopo l\'asterisco, la categoria dal negozio; i QR personali si imparano per codice', async () => {
    const c = new Client('10.92.0.1');
    await c.post('/api/guest');
    const o: Record<string, string> = {};
    await loadOwn(c, o);
    const phone = await newDevice(c);
    const uniqlo = (await c.post(phone, note('42.00', 'Alipay*UNIQLO'))).json;
    const metro = (await c.post(phone, note('0.70', 'WEIXIN*Yangcheng Tong'))).json;
    const tx = async (id: string) => (await c.get(`/api/transactions/${id}`)).json;
    expect(await tx(uniqlo.transaction_id)).toMatchObject({ merchant: 'Uniqlo', category_id: o.cat_shop_clothes });
    expect(await tx(metro.transaction_id)).toMatchObject({ merchant: 'Yangcheng Tong', category_id: o.cat_transport_public });
    // Negozio sconosciuto con un nome: si può chiedere ad Apple Intelligence.
    const cafe = (await c.post(phone, note('7.50', 'WEIXIN*COFFEEAROUND (H'))).json;
    expect(cafe.hint).toBeTruthy();
    expect((await tx(cafe.transaction_id)).merchant).toBe('Coffeearound');
    // QR personale: niente da chiedere, da rivedere col suo codice.
    const qr = (await c.post(phone, note('12.00', 'WEIXIN*QR Code-DAo3x3'))).json;
    expect(qr.hint).toBeUndefined();
    const q1 = await tx(qr.transaction_id);
    expect(q1).toMatchObject({ merchant: 'WeChat QR DAo3x3', category_id: null, status: 'review' });
    await c.post(`/api/transactions/${qr.transaction_id}/confirm`, { category_id: o.cat_food_restaurant });
    // Stesso QR il giorno dopo: stessa categoria da sola. Un altro QR: di nuovo da rivedere (non "tutto WeChat").
    const again = (await c.post(phone, note('15.00', 'WEIXIN*QR Code-DAo3x3'))).json;
    expect(await tx(again.transaction_id)).toMatchObject({ category_id: o.cat_food_restaurant, status: 'confirmed' });
    const other = (await c.post(phone, note('9.00', 'Alipay*QRCode3262'))).json;
    expect(await tx(other.transaction_id)).toMatchObject({ merchant: 'Alipay QR 3262', category_id: null });
  });
});

describe('revisione del 28 novembre: la cattura non si blocca mai', () => {
  const rec = (ref: string, at: string, body: string) => `=====LEDGY=====\nledgy-q1\n${ref}\n${at}\nRevolut\nRevolut\n\n${body}\n`;
  const openApp = async (c: Client, times: number) => {
    for (let i = 0; i < times; i++) { await c.get('/api/sync?since=0'); await new Promise((r) => setTimeout(r, 150)); }
  };

  it('una notifica che fa sempre fallire il server non blocca la coda: le altre si registrano, lei finisce tra le non registrate', async () => {
    const c = new Client('10.93.0.1');
    await c.post('/api/guest');
    const phone = await newDevice(c);
    const bad = await c.post(phone, { title: 'Revolut', text: `Paid 10.00 USD at Veleno ${TEST_DB_DOWN}-SEMPRE` });
    expect(bad.status).toBe(202);
    const ok = await c.post(phone, { title: 'Revolut', text: `Paid 20.00 USD at Pepito ${TEST_DB_DOWN}` });
    expect(ok.status).toBe(202);
    await openApp(c, 7);
    const items = (await c.get('/api/transactions?limit=10')).json.items;
    expect(items.map((t: any) => t.amount)).toEqual([-20_000]);
    const caps = (await c.get('/api/capture/captures?limit=30')).json.items;
    const lost = caps.find((x: any) => String(x.text).includes('Veleno'));
    expect(lost).toMatchObject({ status: 'unrecognized' });
    expect(lost.detail).toContain('Non registrata dopo 5 tentativi');
  });

  it('un\'ora mandata come numero da un\'automazione non fa più fallire la notifica', async () => {
    const c = new Client('10.93.0.2');
    await c.post('/api/guest');
    const phone = await newDevice(c);
    const r = await c.post(phone, { title: 'Revolut', text: 'Paid 7.00 USD at Pepito', posted_at: 1764291600 });
    expect(r.status).toBe(200);
    expect(r.json.status).toBe('created');
  });

  it('un file del comando iPhone con tante spese accumulate si svuota subito e le spese arrivano tutte, con la loro ora', async () => {
    const c = new Client('10.93.0.3');
    await c.post('/api/guest');
    const phone = await newDevice(c);
    const file = Array.from({ length: 12 }, (_, i) => rec(`2026-11-2${i % 9}T1${i % 10}:00:00+08:00-${i}`, `2026-11-20T${String(10 + i).padStart(2, '0')}:00:00+08:00`, `Paid ${i + 1}.00 USD at Negozio ${i}`)).join('');
    const r = await c.req('POST', `${phone}/batch?v=4`, file, { 'content-type': 'text/plain' });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ count: 12, queued: 11 });
    await openApp(c, 13);
    const items = (await c.get('/api/transactions?limit=50')).json.items;
    expect(items).toHaveLength(12);
    expect(items.at(-1).occurred_at).toBe('2026-11-20T10:00:00+08:00');
    // Rimandare lo stesso file (risposta persa) non crea doppioni.
    await c.req('POST', `${phone}/batch?v=4`, file, { 'content-type': 'text/plain' });
    await openApp(c, 13);
    expect((await c.get('/api/transactions?limit=50')).json.items).toHaveLength(12);
  });
});

describe('revisione del 28 novembre: limite di scritture del piano gratuito', () => {
  it('"svuota il bilancio" toglie davvero i movimenti (anche quelli già cancellati): niente resta a pesare sulle letture', async () => {
    const c = new Client('10.94.0.2');
    await c.post('/api/guest');
    await c.post('/api/transactions', { amount: 5, currency: 'EUR', merchant: 'Caffè' });
    const r = await c.post('/api/account/wipe-transactions', { confirm: 'SVUOTA' });
    expect(r.json).toMatchObject({ ok: true, deleted: 1 });
    expect((await c.get('/api/stats?from=2000-01-01&to=2100-01-01')).json.count).toBe(0);
    expect((await c.get('/api/bootstrap')).json.accounts[0].balance).toBe(0);
    // Svuotare di nuovo non conta quelli già tolti.
    expect((await c.post('/api/account/wipe-transactions', { confirm: 'SVUOTA' })).json.deleted).toBe(0);
  });
});

describe('ripristino del backup a differenze ("sostituisci")', () => {
  // Come fa l'app: prima esporta i dati attuali (copia di sicurezza), poi confronta e manda solo le differenze.
  const restore = async (c: Client, b: any, post: Post = poster(c)) => runRestore(b, await exportFile(c), post);
  /** Le tabelle come insiemi di righe (l'ordine non conta). */
  const rowsOf = (b: any) => Object.fromEntries(RESTORE_ORDER.filter((t) => t !== 'settings')
    .map((t) => [t, b.tables[t].map((r: any) => JSON.stringify(Object.entries(r).sort(([x], [y]) => x.localeCompare(y)))).sort()]));
  const balances = async (c: Client) => (await c.get('/api/bootstrap')).json.accounts.map((a: any) => [a.id, a.balance]).sort();

  let c: Client;
  let backup: any;
  let money: unknown;
  beforeAll(async () => {
    c = await richAccount();
    backup = await exportFile(c);
    money = await balances(c);
  });

  it('lo stesso backup rimesso subito non scrive niente', async () => {
    const r = await restore(c, backup);
    expect(r).toMatchObject({ inserted: 0, updated: 0, removed: 0, parts: false });
    expect(r.unchanged).toBeGreaterThan(200);
    expect(rowsOf(await exportFile(c))).toEqual(rowsOf(backup));
  });

  it('dopo modifiche di ogni tipo torna esattamente il backup, riscrivendo solo le differenze', async () => {
    const live = backup.tables.transactions.filter((t: any) => !t.deleted_at && t.type === 'expense' && !t.split_group && t.source === 'manual');
    const added = (await c.post('/api/transactions', { amount: 9, currency: 'EUR', merchant: 'Dopo il backup', labels: ['nuova etichetta'] })).json.id;
    await c.put(`/api/transactions/${live[0].id}`, { amount: 99, currency: 'EUR', note: 'cambiata dopo il backup' });
    await c.del(`/api/transactions/${live[1].id}`);
    // Una categoria nuova, usata da un movimento che nel backup aveva un'altra categoria: si toglie solo alla fine.
    const cat = (await c.post('/api/categories', { name: 'Categoria dopo il backup', kind: 'expense' })).json.id;
    await c.put(`/api/transactions/${live[2].id}`, { category_id: cat });
    await c.put('/api/budgets', { category_id: '*', amount: 999_000 });
    await c.post('/api/accounts', { name: 'Conto dopo il backup', currency: 'EUR', initial_balance: 5 });
    await c.put('/api/settings', { theme: 'navy' });
    expect(rowsOf(await exportFile(c))).not.toEqual(rowsOf(backup));

    const r = await restore(c, backup);
    expect(rowsOf(await exportFile(c))).toEqual(rowsOf(backup));
    expect((await c.get(`/api/transactions/${added}`)).status).toBe(404);
    expect((await c.get('/api/bootstrap')).json.categories.some((x: any) => x.id === cat)).toBe(false);
    expect((await c.get('/api/bootstrap')).json.settings.theme).not.toBe('navy');
    expect(await balances(c)).toEqual(money);
    // Tolti: movimento, etichetta e loro collegamento, categoria e conto nuovi. Riscritti: i 3 movimenti, il budget.
    expect(r.removed).toBe(5);
    expect(r.inserted + r.updated).toBeLessThanOrEqual(5);
    expect(r.unchanged).toBeGreaterThan(200);
  });

  it("un account svuotato torna com'era, con saldi e totali giusti", async () => {
    expect((await c.post('/api/account/wipe-transactions', { confirm: 'SVUOTA' })).json.ok).toBe(true);
    expect((await c.get('/api/transactions')).json.items).toEqual([]);
    const r = await restore(c, backup);
    expect(r.inserted).toBe(backup.tables.transactions.length + backup.tables.transaction_labels.length + backup.tables.captures.length + backup.tables.trip_items.length);
    expect(rowsOf(await exportFile(c))).toEqual(rowsOf(backup));
    expect(await balances(c)).toEqual(money);
  });

  it('fermato a metà (es. limite di oggi finito) riparte da dove era arrivato, senza doppioni', async () => {
    await c.post('/api/account/wipe-transactions', { confirm: 'SVUOTA' });
    const stop: Post = (async (path: string, json: any) => {
      if (path === '/backup/import/chunk' && json.table === 'transaction_labels') throw Object.assign(new Error('limite di oggi finito'), { status: 429 });
      return poster(c)(path, json);
    }) as Post;
    await expect(restore(c, backup, stop)).rejects.toThrow('limite di oggi finito');
    const half = await exportFile(c);
    expect(half.tables.transactions.length).toBe(backup.tables.transactions.length);
    expect(half.tables.transaction_labels.length).toBe(0);
    // Il giorno dopo: stesso file. I movimenti già rimessi sono uguali e non si riscrivono.
    const r = await restore(c, backup);
    expect(r.unchanged).toBeGreaterThanOrEqual(backup.tables.transactions.length);
    expect(r.inserted).toBe(backup.tables.transaction_labels.length + backup.tables.captures.length + backup.tables.trip_items.length);
    expect(rowsOf(await exportFile(c))).toEqual(rowsOf(backup));
    expect(await balances(c)).toEqual(money);
  });

  it("prima di toccare qualcosa controlla il limite: oggi no se ci sta domani, a più giorni se è più grande di un giorno", async () => {
    const begin = (plan: unknown) => c.post('/api/backup/import/begin', { mode: 'restore', format: 'ledgy-backup', version: 1, plan });
    const r0 = await begin({ writes: {}, deletes: {} });
    expect(r0.json).toMatchObject({ ok: true, parts: false });
    const { used, budget } = r0.json;
    expect(used).toBeGreaterThan(0); // gli svuotamenti e i ripristini qui sopra
    const r1 = await begin({ writes: {}, deletes: { transactions: Math.ceil((budget - used + 1) / 4) } });
    expect(r1.status).toBe(429);
    expect(r1.json.quota).toBe(true);
    const r2 = await begin({ writes: { transactions: Math.ceil((budget + 1) / 12) }, deletes: {} });
    expect(r2.json).toMatchObject({ ok: true, parts: true });
    // L'inizio non tocca niente.
    expect(rowsOf(await exportFile(c))).toEqual(rowsOf(backup));
  });

  it("il backup di un altro account si rimette con id propri, anche due volte, senza toccare l'altro", async () => {
    const d = new Client('10.95.0.9');
    await d.post('/api/guest');
    const mine = (await d.get('/api/bootstrap')).json.categories.length;
    expect(mine).toBeGreaterThan(50);
    for (let i = 0; i < 2; i++) {
      await restore(d, backup);
      const got = await exportFile(d);
      // I telefoni entrano, ma con un indirizzo nuovo: quello del backup resta dell'altro account (le notifiche
      // continuano ad andare a lui) e qui si rifà con «Nuovo indirizzo» (audit del 12 dic 2026, terzo giro).
      for (const t of RESTORE_ORDER.filter((x) => x !== 'settings')) expect([t, got.tables[t].length]).toEqual([t, backup.tables[t].length]);
      for (const dev of got.tables.devices) expect(backup.tables.devices.some((x: any) => x.token_hash === dev.token_hash)).toBe(false);
      // Le categorie di partenza dell'ospite non ci sono più: l'account è uguale al backup.
      expect((await d.get('/api/bootstrap')).json.categories.length).toBe(backup.tables.categories.filter((x: any) => !x.archived).length);
    }
    expect(rowsOf(await exportFile(c))).toEqual(rowsOf(backup));
  });
});
