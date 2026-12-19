// Regressioni della terza verifica del 30 nov / 1 dic 2026 (casi 196-232, docs/verifica-196-232.md).
// Dati sintetici su Worker e D1 locali, cambi fissi (IDR 0,00005, SGD 0,7, USD 0,9, AED 0,25; CHF, VND e CNY senza cambio).
import { describe, expect, it } from 'vitest';
import { BASE, balances, Client, guest, items, phone, same } from './helpers';
import { addFile, exportFile } from './helpers';
import { walletResume } from '../../shared/wallet';

const acc = async (c: Client, name: string, currency: string, initial: number) => (await c.post('/api/accounts', { name, currency, initial_balance: initial })).json.id as string;
let sessions = 0;
/** Due telefoni con due sessioni indipendenti sullo stesso account. */
const twoSessions = async (): Promise<[Client, Client]> => {
  const a = await guest();
  const email = `v3-${Date.now()}-${sessions++}@example.com`;
  expect((await a.post('/api/register', { email, password: 'password-verifica-3', choice: 'keep' })).status).toBe(201);
  const b = new Client(`10.233.${sessions}.9`);
  expect((await b.post('/api/login', { email, password: 'password-verifica-3' })).status).toBe(200);
  return [a, b];
};
const day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
void BASE; void phone;

describe('verifica 1 dic · correzioni del saldo', () => {
  it('225 · la correzione scritta in EUR è rifiutata se un altro dispositivo ha cambiato il conto in IDR', async () => {
    const a = await guest();
    const id = await acc(a, 'Conto 225', 'EUR', 100);
    expect((await a.put(`/api/accounts/${id}`, { currency: 'IDR' })).status).toBe(200); // «il telefono B»
    const before = (await balances(a))['Conto 225'];
    const r = await a.post(`/api/accounts/${id}/adjust`, { balance: 90, currency: 'EUR' });
    expect(r.status).toBe(409);
    expect((await balances(a))['Conto 225']).toBe(before);
    expect((await items(a)).filter((t) => t.source === 'adjustment')).toHaveLength(0);
    // Con la valuta giusta si corregge.
    expect((await a.post(`/api/accounts/${id}/adjust`, { balance: 2_000_000, currency: 'IDR' })).status).toBe(200);
    expect((await balances(a))['Conto 225']).toBe(2_000_000_000);
  });
  it('209 · una spesa futura senza cambio non blocca la correzione di oggi', async () => {
    const c = await guest();
    const id = await acc(c, 'Conto 209', 'EUR', 100);
    await c.post('/api/transactions', { amount: 500_000, currency: 'VND', merchant: 'Pho futuro', account_id: id, occurred_at: `${day(7)} 10:00:00` });
    const r = await c.post(`/api/accounts/${id}/adjust`, { balance: 90, currency: 'EUR' });
    expect(r.status).toBe(200);
    expect(r.json.diff).toBe(-10_000);
  });
  it('224 · conto in CHF senza cambio con una spesa in euro: la correzione si rifiuta', async () => {
    const c = await guest();
    const id = await acc(c, 'Conto 224', 'CHF', 500);
    await c.post('/api/transactions', { amount: 100, currency: 'EUR', merchant: 'Spesa in euro', account_id: id });
    expect((await c.post(`/api/accounts/${id}/adjust`, { balance: 400, currency: 'CHF' })).status).toBe(400);
    expect((await items(c)).filter((t) => t.source === 'adjustment')).toHaveLength(0);
    // Senza movimenti in altre valute il conto in CHF si corregge.
    const d = await acc(c, 'Solo franchi', 'CHF', 500);
    expect((await c.post(`/api/accounts/${d}/adjust`, { balance: 450, currency: 'CHF' })).status).toBe(200);
  });
});

describe('verifica 1 dic · backup', () => {
  it('202 · due conti diversi con lo stesso nome nel file restano due conti (90 € e 180 €)', async () => {
    const src = await guest();
    const a1 = await acc(src, 'Banca', 'EUR', 100);
    const a2 = await acc(src, 'Banca', 'EUR', 200);
    await src.post('/api/transactions', { amount: 10, currency: 'EUR', merchant: 'Uno', account_id: a1 });
    await src.post('/api/transactions', { amount: 20, currency: 'EUR', merchant: 'Due', account_id: a2 });
    const file = await exportFile(src);
    const dst = await guest();
    await addFile(dst, file);
    const banks = (await dst.get('/api/bootstrap')).json.accounts.filter((a: any) => a.name === 'Banca').map((a: any) => a.balance).sort();
    expect(banks).toEqual([180_000, 90_000].sort());
  });
  it('199 · riaggiungere lo stesso file dopo che l’origine ha svuotato i movimenti non duplica la rettifica', async () => {
    const src = await guest();
    const id = await acc(src, 'Apertura', 'EUR', 50);
    await src.post(`/api/accounts/${id}/adjust`, { balance: 80, currency: 'EUR' });
    const file = await exportFile(src);
    const dst = await guest();
    await addFile(dst, file);
    expect((await balances(dst)).Apertura).toBe(80_000);
    expect((await src.post('/api/account/wipe-transactions', { confirm: 'SVUOTA' })).status).toBe(200);
    await addFile(dst, file);
    expect((await items(dst)).filter((t) => t.source === 'adjustment')).toHaveLength(1);
    expect((await balances(dst)).Apertura).toBe(80_000);
  });
});

describe('verifica 1 dic · ripristino interrotto', () => {
  it('197 · annullando un ripristino fallito resta la modifica (o l’eliminazione) fatta da un altro telefono', async () => {
    const { rollbackTarget, runRestore } = await import('../../shared/restore');
    for (const what of ['modifica', 'elimina']) {
      const [a, b] = await twoSessions();
      const id = await acc(a, 'Conto 197', 'EUR', 100);
      const x = (await a.post('/api/transactions', { amount: 7, currency: 'EUR', merchant: 'Altra spesa', account_id: id, occurred_at: '2026-11-20 10:00:00' })).json.id;
      const y = (await a.post('/api/transactions', { amount: 12, currency: 'EUR', merchant: 'Ripristinata', account_id: id, occurred_at: '2026-11-21 10:00:00' })).json.id;
      const file = await exportFile(a);
      await a.put(`/api/transactions/${y}`, { amount: 24 });
      const before = await exportFile(a);
      let fired = false;
      const post = (async (path: string, json: any) => {
        if (path === '/backup/import/chunk' && json.table === 'transactions' && !fired) {
          fired = true;
          if (what === 'modifica') await b.put(`/api/transactions/${x}`, { amount: 19 }); else await b.del(`/api/transactions/${x}`);
          throw new Error('HTTP 503');
        }
        const r = await a.post(`/api${path}`, json);
        if (r.status !== 200) throw new Error(r.json?.error ?? `HTTP ${r.status}`);
        return r.json;
      }) as any;
      await expect(runRestore(file as any, before as any, post, () => {}, () => exportFile(a) as any)).rejects.toThrow();
      const now = await exportFile(a);
      const plain = (async (path: string, json: any) => { const r = await a.post(`/api${path}`, json); if (r.status !== 200) throw new Error(`HTTP ${r.status}`); return r.json; }) as any;
      await runRestore(rollbackTarget(before as any, file as any, now as any), now as any, plain);
      const live = await items(a);
      if (what === 'modifica') {
        expect(live.find((t) => t.id === x)?.amount).toBe(-19_000);
        expect((await balances(a))['Conto 197']).toBe(100_000 - 19_000 - 24_000);
      } else {
        expect(live.find((t) => t.id === x)).toBeUndefined();
        expect((await balances(a))['Conto 197']).toBe(100_000 - 24_000);
      }
    }
  });
});

describe('verifica 1 dic · rate automatiche e spese vere', () => {
  // Il cron usa la data del fuso del bilancio (Asia/Makassar, +8).
  const local = (n = 0) => new Date(Date.now() + 8 * 3600_000 + n * 86400_000).toISOString().slice(0, 10);
  const cron = async () => expect((await fetch(`${BASE}/__scheduled?cron=0+1+*+*+*`)).status).toBe(200);
  const rata = (c: Client, merchant: string, eur: number, extra: Record<string, unknown> = {}) =>
    c.post('/api/recurring', { merchant, period: 'month', every: 1, amount_eur: -eur * 1000, status: 'confirmed', next_date: local(), auto_add: true, ...extra });
  const live = async (c: Client) => (await items(c)).filter((t) => !t.duplicate_of);
  const total = async (c: Client) => (await live(c)).reduce((s, t) => s + t.amount, 0);
  const drain = async (c: Client) => { for (let i = 0; i < 4; i++) { await c.get('/api/bootstrap'); await new Promise((r) => setTimeout(r, 150)); } };
  const cats = async (c: Client) => (await c.get('/api/bootstrap')).json.categories.filter((x: any) => x.kind === 'expense' && x.parent_id);

  it('210 · «Centro Ottico Bologna» non sostituisce la rata di «Centro Tennis Bologna»', async () => {
    const c = await guest();
    const url = await phone(c);
    await rata(c, 'Centro Tennis Bologna', 25);
    await cron();
    await c.post(url, { title: 'Revolut', text: 'Hai pagato 25,00 EUR a Centro Ottico Bologna', ref: 'r210' });
    expect(await total(c)).toBe(-50_000);
    const { sameMerchant } = await import('../../shared/merchants');
    expect(sameMerchant('Centro Ottico Parma', 'Centro Tennis Bologna')).toBe(false);
    expect(sameMerchant('Starbucks Seminyak', 'STARBUCKS COFFEE SEMINYAK')).toBe(true);
  });
  it('211 · la copia di una ricevuta arrivata dopo mezzanotte non cancella la rata', async () => {
    const c = await guest();
    const a = await phone(c);
    const b = await phone(c);
    await c.post(a, { title: 'Revolut', text: 'Hai pagato 25,00 EUR a Palestra Mezzanotte', posted_at: `${local(-6)}T23:59:00+08:00` });
    await rata(c, 'Palestra Mezzanotte', 25);
    await cron();
    await c.post(b, { title: 'Jago', text: 'Hai pagato 25,00 EUR a Palestra Mezzanotte', posted_at: `${local(-5)}T00:01:00+08:00` });
    expect(await total(c)).toBe(-50_000);
    expect((await items(c)).filter((t) => t.source === 'recurring')).toHaveLength(1);
  });
  it('213 · cattura: se la sostituzione della rata fallisce, al reinvio resta un solo addebito da 25 €', async () => {
    const c = await guest();
    const url = await phone(c);
    await rata(c, 'Palestra 213', 25);
    await cron();
    const r = await c.post(url, { title: 'Revolut', text: 'Hai pagato 25,00 EUR a Palestra 213 SIMULA-DATABASE-RICONCILIA', ref: 'r213' });
    expect(r.status).toBe(202);
    await drain(c);
    await c.post(url, { title: 'Revolut', text: 'Hai pagato 25,00 EUR a Palestra 213 SIMULA-DATABASE-RICONCILIA', ref: 'r213' });
    expect(await total(c)).toBe(-25_000);
    expect((await live(c)).map((t) => t.source)).toEqual(['capture']);
  });
  it('213 · app: la spesa in coda rimandata dopo l’errore sostituisce la rata, un solo addebito', async () => {
    const c = await guest();
    await rata(c, 'Palestra W', 25);
    await cron();
    const body = { amount: 25, currency: 'EUR', merchant: 'Palestra W SIMULA-DATABASE-RICONCILIA', client_id: `cid-213-${Date.now()}` };
    expect((await c.post('/api/transactions', body)).status).toBe(500);
    expect(await total(c)).toBe(-25_000); // la rata, niente spesa a metà
    expect((await c.post('/api/transactions', body)).status).toBe(201);
    expect(await total(c)).toBe(-25_000);
    expect((await live(c)).map((t) => t.source)).toEqual(['manual']);
  });
  it('214 · la rata divisa 60/40 passa la divisione anche se la cattura dà una categoria automatica', async () => {
    const c = await guest();
    const url = await phone(c);
    const [k1, k2] = await cats(c);
    await rata(c, 'Netflix', 100);
    await cron();
    const r0 = (await items(c))[0];
    await c.post(`/api/transactions/${r0.id}/split`, { parts: [{ amount: 60, category_id: k1.id }, { amount: 40, category_id: k2.id }] });
    await c.post(url, { title: 'Revolut', text: 'Hai pagato 100,00 EUR a Netflix', ref: 'r214' });
    const now = await live(c);
    expect(now.every((t) => t.source === 'capture')).toBe(true);
    expect(now.map((t) => [t.amount, t.category_id]).sort()).toEqual([[-60_000, k1.id], [-40_000, k2.id]].sort());
  });
  it('215 · la spesa vera senza cambio che sostituisce la rata resta da rivedere', async () => {
    const c = await guest();
    const url = await phone(c);
    const [k1] = await cats(c);
    await rata(c, 'Abbonamento ZRX', 100, { amount: -100_000, currency: 'CHF', category_id: k1.id });
    await cron();
    await c.post(url, { title: 'Revolut', text: 'Hai pagato 100,00 CHF a Abbonamento ZRX', ref: 'r215' });
    const now = await live(c);
    expect(now).toHaveLength(1);
    expect(now[0]).toMatchObject({ source: 'capture', status: 'review', category_id: k1.id });
    expect((await c.get('/api/transactions?status=review&limit=10')).json.items).toHaveLength(1);
  });
  it('219 · un acquisto personale dello stesso operatore su un altro conto non cancella il canone', async () => {
    const c = await guest();
    const utenze = await acc(c, 'Utenze', 'EUR', 100);
    const mio = await acc(c, 'Personale', 'EUR', 100);
    const [k1, k2] = await cats(c);
    await rata(c, 'Biznet', 20, { account_id: utenze, category_id: k1.id });
    await cron();
    await c.post('/api/transactions', { amount: 22, currency: 'EUR', merchant: 'Biznet', account_id: mio, category_id: k2.id, note: 'Cavo' });
    expect(await total(c)).toBe(-42_000);
    expect((await balances(c)).Utenze).toBe(80_000);
  });
});

describe('verifica 1 dic · ricevute, copie e riferimenti della banca', () => {
  const pay = (c: Client, url: string, merchant: string, eur: number, at: string, detail = '', title = 'Revolut') =>
    c.post(url, { source: 'ios-shortcut', v: '6', can_hint: '1', title, text: `${title}\n\nHai pagato ${eur.toFixed(2).replace('.', ',')} EUR a ${merchant}${detail}`, posted_at: at });
  const spent = async (c: Client) => (await c.get('/api/stats?from=2000-01-01&to=2100-01-01')).json.spent as number;

  it('212 · la stessa ricevuta con lo stesso RRN reinviata dopo 12 minuti conta una volta', async () => {
    const c = await guest();
    const a = await phone(c);
    const b = await phone(c);
    const rrn = '\nRiferimento univoco esercente RRN 993471028542';
    await pay(c, a, 'Libreria Calendula', 42, '2026-11-29T14:00:00+08:00', rrn);
    expect((await pay(c, b, 'Libreria Calendula', 42, '2026-11-29T14:12:00+08:00', rrn)).json.status).toBe('duplicate');
    expect(await spent(c)).toBe(42_000);
  });
  it('223 · due telefoni in parallelo con lo stesso RRN a un secondo: un solo addebito in ogni coppia', async () => {
    const c = await guest();
    const a = await phone(c);
    const b = await phone(c);
    for (let i = 0; i < 16; i++) {
      const rrn = `\nRRN bancario 1223000${String(i).padStart(5, '0')}`;
      await Promise.all([pay(c, a, 'Stazione Valsesia', 20 + i, `2026-11-29T15:${String(i).padStart(2, '0')}:00+08:00`, rrn),
        pay(c, b, 'Stazione Valsesia', 20 + i, `2026-11-29T15:${String(i).padStart(2, '0')}:01+08:00`, rrn)]);
    }
    expect(await spent(c)).toBe(Array.from({ length: 16 }, (_, i) => (20 + i) * 1000).reduce((x, y) => x + y, 0));
  });
  it('232 · due biglietti a un minuto con carte e RRN diversi contano entrambi', async () => {
    const c = await guest();
    const a = await phone(c);
    const b = await phone(c);
    await pay(c, a, 'Metro Torino', 2.5, '2026-11-29T08:00:00+08:00', '\nRiferimento operazione RRN 550364190900', 'Visa 1111');
    await pay(c, b, 'Metro Torino', 2.5, '2026-11-29T08:01:00+08:00', '\nRiferimento operazione RRN 550364190901', 'Mastercard 2222');
    expect(await spent(c)).toBe(5_000);
    expect((await items(c)).filter((t) => t.duplicate_of)).toHaveLength(0);
    // Stessa ricevuta senza riferimento da un altro telefono: resta un possibile doppione (caso 51).
    await pay(c, a, 'Bar Sestante', 3, '2026-11-29T09:00:00+08:00');
    await pay(c, b, 'Bar Sestante', 3, '2026-11-29T09:01:00+08:00');
    expect(await spent(c)).toBe(8_000);
  });
  it('206 · eliminare una quota non riattiva la copia esclusa dello scontrino', async () => {
    const c = await guest();
    const a = await phone(c);
    const b = await phone(c);
    const id = await acc(c, 'Conto 206', 'EUR', 500);
    await c.put(`/api/accounts/${id}`, { name: 'Conto 206' });
    const first = (await pay(c, a, 'Mercato Coperto', 100, '2026-11-29T10:00:00+08:00')).json.transaction_id;
    await c.put(`/api/transactions/${first}`, { account_id: id });
    const parts = (await c.post(`/api/transactions/${first}/split`, { parts: [{ amount: 60 }, { amount: 40 }] })).json.ids;
    const copy = (await pay(c, b, 'Mercato Coperto', 100, '2026-11-29T10:01:00+08:00')).json.transaction_id;
    await c.put(`/api/transactions/${copy}`, { account_id: id });
    expect(await spent(c)).toBe(100_000);
    await c.del(`/api/transactions/${parts[0]}`);
    expect(await spent(c)).toBe(40_000);
    expect((await balances(c))['Conto 206']).toBe(460_000);
  });
  it('207 · con una quota spostata di 10 minuti lo scontrino resta riconosciuto e un acquisto vero da 70 € conta', async () => {
    const c = await guest();
    const a = await phone(c);
    const b = await phone(c);
    const first = (await pay(c, a, 'Mercato Nord', 100, '2026-11-29T10:00:00+08:00')).json.transaction_id;
    const ids = (await c.post(`/api/transactions/${first}/split`, { parts: [{ amount: 70 }, { amount: 30 }] })).json.ids;
    await c.put(`/api/transactions/${ids[1]}`, { occurred_at: '2026-11-29T10:10:00+08:00' });
    await pay(c, b, 'Mercato Nord', 100, '2026-11-29T10:01:00+08:00');
    expect(await spent(c)).toBe(100_000);
    await pay(c, b, 'Mercato Nord', 70, '2026-11-29T10:02:00+08:00');
    expect(await spent(c)).toBe(170_000);
  });
  it('208 · tre copie: unire la seconda e poi la terza lascia una sola spesa da 80 €', async () => {
    const c = await guest();
    const urls = [await phone(c), await phone(c), await phone(c)];
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push((await pay(c, urls[i], 'Enoteca Tre', 80, `2026-11-29T18:0${i * 2}:00+08:00`)).json.transaction_id);
    expect((await c.post(`/api/transactions/${ids[1]}/merge`)).status).toBe(200);
    expect((await c.post(`/api/transactions/${ids[2]}/merge`)).status).toBe(200);
    expect(await spent(c)).toBe(80_000);
    expect(await items(c)).toHaveLength(1);
  });
});

describe('verifica 1 dic · Wallet', () => {
  const T = 'wallet-v3';
  const prep = async (c: Client) => (await c.post('/api/import/wallet/prepare', { token: T })).json;
  const run = async (c: Client, targets: Record<string, string>) => {
    const p = await prep(c);
    const accounts = p.accounts.map((a: any) => ({ id: a.id, name: a.name, currency: a.currency, type: a.type, target: targets[a.id] ?? 'skip' }));
    const map = (await c.post('/api/import/wallet/start', { accounts, labels: [] })).json.accounts as Record<string, string>;
    for (let offset: number | null = 0; offset != null;) offset = (await c.post('/api/import/wallet/page', { token: T, offset, accounts: map, categories: {}, before: null })).json.next;
    return map;
  };
  const chfAccounts = async (c: Client) => (await c.get('/api/bootstrap')).json.accounts.filter((a: any) => a.currency === 'CHF');

  it('200 · la seconda importazione ripropone il conto abbinato la prima volta e non ne crea un altro', async () => {
    const c = await guest();
    const mine = await acc(c, 'Risparmi svizzeri', 'CHF', 0);
    await run(c, { 'v3-chf': mine });
    const again = (await prep(c)).accounts.find((a: any) => a.id === 'v3-chf');
    expect(again.suggest).toBe(mine);
    await run(c, { 'v3-chf': again.suggest });
    expect((await chfAccounts(c)).map((a: any) => a.id)).toEqual([mine]);
    expect((await items(c)).filter((t) => t.currency === 'CHF')).toHaveLength(1);
  });
  it('D01 · due importazioni insieme: la pulizia di una tocca solo ciò che ha scritto lei (audit del 10 dic)', async () => {
    const c = await guest();
    const p = await prep(c);
    const accounts = p.accounts.map((a: any) => ({ id: a.id, name: a.name, currency: a.currency, type: a.type, target: a.id === 'v3-usd' ? 'new' : 'skip' }));
    const map = (await c.post('/api/import/wallet/start', { accounts, labels: [] })).json.accounts as Record<string, string>;
    // Incasso e saldo sono a 24 ore esatte: nel fuso del bilancio il saldo cade il giorno dopo l'incasso.
    const before = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Makassar' }).format(new Date(Date.now() - 7 * 86400_000));
    const page = async (b: string | null) => (await c.post('/api/import/wallet/page', { token: T, offset: 0, accounts: map, categories: {}, before: b, since: new Date().toISOString() })).json;
    // Prima scheda: «fino al giorno» del saldo, prende solo l'incasso; la sua pulizia arriva dopo.
    const first = await page(before);
    expect(first.created).toEqual(['v3-incasso']);
    // Seconda scheda: «Tutti», prende il saldo.
    expect((await page(null)).created).toEqual(['v3-saldo']);
    const usd = async () => (await items(c)).filter((t) => t.currency === 'USD').map((t) => t.amount).sort((a, b) => a - b);
    expect((await c.post('/api/import/wallet/prune', { keep: first.ids, created: first.created })).json.removed).toBe(0);
    expect(await usd()).toEqual([-100_000, 100_000]);
    // Caso 313 resta: ciò che questa importazione ha scritto e Wallet non ha più si toglie, e se Wallet lo rimette torna.
    expect((await c.post('/api/import/wallet/prune', { keep: [], created: first.created })).json.removed).toBe(1);
    expect(await usd()).toEqual([-100_000]);
    expect((await page(null)).created).toEqual(['v3-incasso']);
    expect(await usd()).toEqual([-100_000, 100_000]);
  });
  it('13 dic/2 · ripresa di un\'importazione interrotta: il confine è la spesa scritta a mano, non le righe già importate', async () => {
    const c = await guest();
    const K = 'wallet-ripresa';
    // In Ledgy una spesa scritta a mano, più recente di tutto quello che arriva da Wallet.
    expect((await c.post('/api/transactions', { amount: 15, currency: 'EUR', merchant: 'Mercato', occurred_at: '2026-12-12T10:00:00+08:00' })).status).toBe(201);
    const p0 = (await c.post('/api/import/wallet/prepare', { token: K })).json;
    const accounts = p0.accounts.map((a: any) => ({ id: a.id, name: a.name, currency: a.currency, type: a.type, target: 'new' }));
    const map = (await c.post('/api/import/wallet/start', { accounts, labels: [] })).json.accounts as Record<string, string>;
    const page = (offset: number, before: string | null) => c.post('/api/import/wallet/page', { token: K, offset, accounts: map, categories: {}, before });
    // Prima importazione interrotta dopo la prima pagina: 100 movimenti su 120.
    const first = (await page(0, null)).json;
    expect(first.imported).toBe(100);
    expect(first.next).not.toBeNull();
    // Ripresa: il filtro proposto parte dalla spesa scritta a mano, non dalla prima riga arrivata da Wallet.
    const p = (await c.post('/api/import/wallet/prepare', { token: K })).json;
    expect(p.ledgy.first).toBe('2026-01-05');
    expect(walletResume(p.ledgy)).toEqual({ filter: true, day: '2026-12-12' });
    for (let offset: number | null = first.next; offset != null;) offset = (await page(offset, walletResume(p.ledgy).day)).json.next;
    expect((await items(c, '&q=Spesa ripresa'))).toHaveLength(120);
    // Con 20 righe mancanti l'allineamento dei saldi scriveva un'apertura di 980 € invece di 1.000.
    expect((await c.post('/api/import/wallet/finish', { token: K, align: map })).status).toBe(200);
    const conto = (await c.get('/api/bootstrap')).json.accounts.find((a: any) => a.name === 'Conto ripresa');
    expect(conto.initial_balance).toBe(1_000_000);
  });
  it('13 dic/2 · una riga che cambia data durante la rilettura non si cancella come sparita', async () => {
    const c = await guest();
    const K = 'wallet-mosso';
    const p = (await c.post('/api/import/wallet/prepare', { token: K })).json;
    const accounts = p.accounts.map((a: any) => ({ id: a.id, name: a.name, currency: a.currency, type: a.type, target: 'new' }));
    const map = (await c.post('/api/import/wallet/start', { accounts, labels: [] })).json.accounts as Record<string, string>;
    const since = new Date().toISOString();
    const created: string[] = [];
    let expected: number | null = null;
    let pruned: any = null;
    // Le due passate dell'app: la seconda rilegge Wallet e la pulizia toglie ciò che non c'è più.
    for (let pass = 0; pass < 2; pass++) {
      const keep: string[] = [];
      const voided: string[] = [];
      for (let offset: number | null = 0; offset != null;) {
        const r: any = (await c.post('/api/import/wallet/page', { token: K, offset, accounts: map, categories: {}, before: null, since })).json;
        if (r.total != null) expected = r.total;
        keep.push(...(r.ids ?? []));
        voided.push(...(r.voided ?? []));
        created.push(...(r.created ?? []));
        offset = r.next;
      }
      if (pass === 1) pruned = (await c.post('/api/import/wallet/prune', { keep, voided, created, total: expected })).json;
    }
    // La spesa da 80 € esiste ancora in Wallet: si è solo spostata, e le pagine per posizione l'hanno saltata.
    expect(pruned).toEqual({ removed: 0, unstable: true });
    expect(await items(c, '&q=Spesa grande')).toHaveLength(1);
    expect(await items(c)).toHaveLength(120);
  });
  it('13 dic/2 · in Wallet cambia solo il controvalore in euro: la riga si aggiorna', async () => {
    const c = await guest();
    const p = (await c.post('/api/import/wallet/prepare', { token: T })).json;
    const accounts = p.accounts.map((a: any) => ({ id: a.id, name: a.name, currency: a.currency, type: a.type, target: a.id === 'v3-usd' ? 'new' : 'skip' }));
    const map = (await c.post('/api/import/wallet/start', { accounts, labels: [] })).json.accounts as Record<string, string>;
    const since = new Date().toISOString();
    const page = (token: string) => c.post('/api/import/wallet/page', { token, offset: 0, accounts: map, categories: {}, before: null, since });
    await page(T);
    expect((await items(c, '&q=Cliente A'))[0].amount_eur).toBe(70_000);
    // In Wallet il cambio dell'incasso è stato corretto a mano: stessi 100 $, 90 € invece di 70.
    await page('wallet-v3-cambio');
    expect((await items(c, '&q=Cliente A'))[0].amount_eur).toBe(90_000);
  });
  it.each([['sul conto nuovo', 'new'], ['tolta se il conto non si importa', 'skip']])('13 dic/2 · una riga spostata di conto in Wallet: %s', async (_t, sgd) => {
    const c = await guest();
    const p = (await c.post('/api/import/wallet/prepare', { token: T })).json;
    const accounts = p.accounts.map((a: any) => ({ id: a.id, name: a.name, currency: a.currency, type: a.type, target: a.id === 'v3-usd' ? 'new' : a.id === 'v3-sgd' ? sgd : 'skip' }));
    const map = (await c.post('/api/import/wallet/start', { accounts, labels: [] })).json.accounts as Record<string, string>;
    const since = new Date().toISOString();
    // Come fa la pagina: i conti esclusi si mandano con «skip», gli altri col conto di Ledgy.
    const sent = sgd === 'skip' ? { ...map, 'v3-sgd': 'skip' } : map;
    const page = (token: string) => c.post('/api/import/wallet/page', { token, offset: 0, accounts: sent, categories: {}, before: null, since });
    const first = (await page(T)).json;
    const usd = (await items(c, '&q=Cliente A'))[0];
    expect(usd.account_id).toBe(map['v3-usd']);
    // In Wallet l'incasso è stato spostato sul conto in dollari di Singapore.
    const again = (await page('wallet-v3-conto')).json;
    const after = await items(c, '&q=Cliente A');
    if (sgd === 'new') {
      expect(after[0].account_id).toBe(map['v3-sgd']);
    } else {
      // Conto che l'utente non importa: la riga scritta da questa importazione si toglie con la pulizia.
      expect(after[0].account_id).toBe(map['v3-usd']);
      expect((await c.post('/api/import/wallet/prune', { keep: again.ids, voided: again.voided, created: [...first.created, ...again.created], total: again.total })).json).toEqual({ removed: 1 });
      expect(await items(c, '&q=Cliente A')).toHaveLength(0);
    }
  });
  it('13 dic/2 · in Wallet cambia solo il codice del giroconto: l\'altro lato segue', async () => {
    const c = await guest();
    const p = (await c.post('/api/import/wallet/prepare', { token: 'wallet-giri' })).json;
    const accounts = p.accounts.map((a: any) => ({ id: a.id, name: a.name, currency: a.currency, type: a.type, target: 'new' }));
    const map = (await c.post('/api/import/wallet/start', { accounts, labels: [] })).json.accounts as Record<string, string>;
    const since = new Date().toISOString();
    const page = (token: string) => c.post('/api/import/wallet/page', { token, offset: 0, accounts: map, categories: {}, before: null, since });
    await page('wallet-giri');
    // In Wallet i due accrediti si scambiano il giroconto: Alfa ora è legata a Delta, Gamma a Beta.
    await page('wallet-giri2');
    const all = await items(c);
    const of = (name: string) => all.find((t: any) => t.merchant === name);
    expect(of('Alfa').transfer_group).toBe(of('Delta').transfer_group);
    expect(of('Gamma').transfer_group).toBe(of('Beta').transfer_group);
    // Eliminando Alfa sparisce il suo accredito vero (Delta) e Beta resta.
    expect((await c.del(`/api/transactions/${of('Alfa').id}`)).status).toBe(200);
    const left = (await items(c)).map((t: any) => t.merchant).sort();
    expect(left).toEqual(['Beta', 'Gamma']);
  });
  it('13 dic/2 · dividere e riunire una spesa col controvalore a millesimi non cambia il totale', async () => {
    const c = await guest();
    const p = (await c.post('/api/import/wallet/prepare', { token: 'wallet-milli' })).json;
    const accounts = p.accounts.map((a: any) => ({ id: a.id, name: a.name, currency: a.currency, type: a.type, target: 'new' }));
    const map = (await c.post('/api/import/wallet/start', { accounts, labels: [] })).json.accounts as Record<string, string>;
    await c.post('/api/import/wallet/page', { token: 'wallet-milli', offset: 0, accounts: map, categories: {}, before: null, since: new Date().toISOString() });
    const tx = (await items(c, '&q=Spesa millesimi'))[0];
    expect(tx.amount_eur).toBe(-6515);
    expect((await c.post(`/api/transactions/${tx.id}/split`, { parts: [{ amount: 6 }, { amount: 4 }] })).status).toBe(200);
    const parts = await items(c, '&q=Spesa millesimi');
    expect(parts.reduce((a: number, t: any) => a + t.amount_eur, 0)).toBe(-6515);
    expect((await c.post(`/api/transactions/${tx.id}/unsplit`)).status).toBe(200);
    expect((await items(c, '&q=Spesa millesimi'))[0].amount_eur).toBe(-6515);
  });
  it('13 dic · una riga che in Wallet cambia verso si aggiorna tutta: tipo, categoria e stato', async () => {
    const c = await guest();
    const p = (await c.post('/api/import/wallet/prepare', { token: 'wallet-v3-verso' })).json;
    const accounts = p.accounts.map((a: any) => ({ id: a.id, name: a.name, currency: a.currency, type: a.type, target: a.id === 'v3-usd' ? 'new' : 'skip' }));
    const map = (await c.post('/api/import/wallet/start', { accounts, labels: [] })).json.accounts as Record<string, string>;
    const cats = (await c.get('/api/bootstrap')).json.categories;
    const cat = cats.find((x: any) => x.kind === 'expense' && x.parent_id).id as string;
    const inCat = cats.find((x: any) => x.kind === 'income' && x.parent_id).id as string;
    const since = new Date().toISOString();
    const page = async (token: string) => (await c.post('/api/import/wallet/page',
      { token, offset: 0, accounts: map, categories: { 'wc-rest': cat, 'wc-rimborsi': inCat }, before: null, since })).json;
    await page('wallet-v3-verso');
    const first = (await items(c)).find((t) => t.merchant === 'Fornitore B')!;
    expect([first.type, first.amount, first.category_id]).toEqual(['expense', -100_000, cat]);
    // Alla lettura dopo, in Wallet la spesa è diventata un'entrata (un rimborso corretto a mano) e l'incasso è stato
    // legato a un giroconto: le righe non possono restare col tipo di prima, con la categoria dell'altro verso o con un
    // `transfer_group` che non ha più un altro lato. L'importo da solo non basta a far partire l'aggiornamento.
    await page('wallet-v3-verso2');
    const after = await items(c);
    const now = after.find((t) => t.merchant === 'Fornitore B')!;
    expect([now.type, now.amount, now.category_id]).toEqual(['income', 100_000, inCat]);
    const tr = after.find((t) => t.merchant === 'Cliente A')!;
    expect([tr.type, tr.transfer_group]).toEqual(['transfer', 'v3-tr']);
  });
  // Una riga importata da Wallet e poi divisa a mano. Le parti sono lavoro dell'utente e non si riscrivono, ma un
  // cambiamento in Wallet non può nemmeno sparire in silenzio e finire nell'apertura del conto (audit del 18 dic 2026).
  // Audit del 19 dic 2026: il confronto guardava la sola prima quota invece del totale delle quote. Divisa 50+50 e
  // corretta in Wallet a 50, la prima quota era uguale al nuovo importo: nessun conflitto, e la differenza finiva
  // nell'apertura. Divisa 60+40 con Wallet invariato, la prima quota (60) non era i 100 di Wallet: conflitto falso, e
  // il conto restava fuori dall'allineamento. Lo spostamento verso un conto che non si importa non si vedeva affatto.
  const divisa = async (merchant: string, parts: number[]) => {
    const c = await guest();
    const p = (await c.post('/api/import/wallet/prepare', { token: 'wallet-v3-verso' })).json;
    const accounts = p.accounts.map((a: any) => ({ id: a.id, name: a.name, currency: a.currency, type: a.type, target: a.id === 'v3-usd' ? 'new' : 'skip' }));
    const map = (await c.post('/api/import/wallet/start', { accounts, labels: [] })).json.accounts as Record<string, string>;
    const cats = (await c.get('/api/bootstrap')).json.categories;
    const cat = cats.find((x: any) => x.kind === 'expense' && x.parent_id).id as string;
    const inCat = cats.find((x: any) => x.kind === 'income' && x.parent_id).id as string;
    const since = new Date().toISOString();
    const page = async (token: string) => (await c.post('/api/import/wallet/page',
      { token, offset: 0, accounts: { ...map, 'v3-chf': 'skip', 'v3-sgd': 'skip' }, categories: { 'wc-rest': cat, 'wc-rimborsi': inCat }, before: null, since })).json;
    await page('wallet-v3-verso');
    const first = (await items(c)).find((t) => t.merchant === merchant)!;
    const saldo = async () => (await c.get('/api/bootstrap')).json.accounts.find((a: any) => a.id === map['v3-usd']).balance as number;
    const opening = await saldo();
    expect((await c.post(`/api/transactions/${first.id}/split`, { parts: parts.map((amount) => ({ amount, category_id: first.type === 'income' ? inCat : cat })) })).status).toBe(200);
    const finish = async (token: string) => (await c.post('/api/import/wallet/finish', { token, align: map })).json;
    return { c, map, page, first, saldo, opening, finish };
  };
  it.each([
    ['18 dic · diventa un’entrata', 'Fornitore B', [60, 40], 'wallet-v3-verso2', 1],
    ['19 dic · corretta a 50 $, con la prima quota già da 50 $', 'Fornitore B', [50, 50], 'wallet-v3-meta', 1],
    ['19 dic · spostata su un conto che non si importa', 'Cliente A', [60, 40], 'wallet-v3-conto', 1],
    ['19 dic · controllo: Wallet invariato, nessun conflitto', 'Fornitore B', [60, 40], 'wallet-v3-verso', 0],
  ])('una riga divisa a mano e Wallet (%s)', async (_n, merchant, parts, token, conflitti) => {
    const { c, map, page, first, saldo, opening, finish } = await divisa(merchant, parts);
    expect((await page(token)).conflicts).toBe(conflitti);
    // Le parti restano com'erano in ogni caso.
    expect((await items(c)).filter((t) => t.merchant === merchant).map((t) => Math.abs(t.amount)).sort((a, b) => b - a)).toEqual(parts.map((x) => x * 1000));
    const head = (await c.get(`/api/transactions/${first.id}`)).json;
    const f = await finish(token);
    if (conflitti) {
      expect([head.status, head.review_reason]).toEqual(['review', expect.stringContaining('cambiata in Wallet')]);
      // La differenza resta in vista, non diventa un saldo iniziale inventato.
      expect([f.aligned, f.pending.find((x: any) => x.account_id === map['v3-usd'])?.conflicts]).toEqual([0, 1]);
      expect(await saldo()).toBe(opening);
    } else {
      expect([head.status, head.review_reason]).toEqual(['confirmed', null]);
      expect([f.aligned, f.pending]).toEqual([1, []]);
      expect(await saldo()).toBe(0);
    }
  });
  // «Conferma i pronti» non chiude un conflitto con Wallet, nemmeno indicando l'id (l'elenco lo esclude già, il server
  // no); la conferma del singolo movimento, dopo aver sistemato le quote, sì: prima rispondeva 200 e il conflitto
  // restava per sempre, con il conto fuori dall'allineamento (audit del 19 dic 2026).
  it('19 dic · il conflitto con Wallet si chiude solo confermando quel movimento', async () => {
    const { c, map, page, first, saldo, finish } = await divisa('Fornitore B', [60, 40]);
    expect((await page('wallet-v3-meta')).conflicts).toBe(1);
    expect((await c.post('/api/transactions/confirm-ready', { ids: [first.id] })).json.confirmed).toBe(0);
    expect((await c.post('/api/transactions/confirm-ready', {})).json.confirmed).toBe(0);
    expect((await c.get(`/api/transactions/${first.id}`)).json.status).toBe('review');
    // Confermato senza sistemare le quote, alla rilettura il conflitto torna: il totale non è quello di Wallet.
    expect((await c.post(`/api/transactions/${first.id}/confirm`, {})).json).toMatchObject({ status: 'confirmed', review_reason: null });
    expect((await page('wallet-v3-meta')).conflicts).toBe(1);
    // Wallet dice 50 $: la prima quota passa da 60 a 10 (10 + 40). La rilettura trova il totale giusto e lo chiude da sé.
    expect((await c.put(`/api/transactions/${first.id}`, { amount: 10 })).status).toBe(200);
    expect((await page('wallet-v3-meta')).conflicts).toBe(0);
    expect((await c.get(`/api/transactions/${first.id}`)).json).toMatchObject({ status: 'confirmed', review_reason: null });
    expect((await finish('wallet-v3-meta')).aligned).toBe(1);
    expect(await saldo()).toBe(50_000);
  });
  it('228 · «Conto nuovo» con il conto di prima archiviato crea un conto attivo con la spesa', async () => {
    const c = await guest();
    const map = await run(c, { 'v3-chf': 'new' });
    await c.put(`/api/accounts/${map['v3-chf']}`, { archived: true });
    await c.post('/api/account/wipe-transactions', { confirm: 'SVUOTA' });
    const map2 = await run(c, { 'v3-chf': 'new' });
    expect(map2['v3-chf']).not.toBe(map['v3-chf']);
    const active = await chfAccounts(c);
    expect(active.map((a: any) => a.id)).toEqual([map2['v3-chf']]);
    expect((await items(c)).find((t) => t.currency === 'CHF')?.account_id).toBe(map2['v3-chf']);
  });
  it('221 · Statistiche finisce a zero per un conto USD vuoto con entrata e uscita valutate a cambi diversi', async () => {
    const c = await guest();
    const map = await run(c, { 'v3-usd': 'new' });
    const home = (await c.get('/api/bootstrap')).json.accounts.find((a: any) => a.id === map['v3-usd']);
    expect(home.balance).toBe(0);
    const s = await same(c, '/stats/balance?days=30');
    expect(s.series.at(-1).value ?? s.series.at(-1).balance ?? s.series.at(-1)[1]).toBe((await c.get('/api/bootstrap')).json.accounts.reduce((x: number, a: any) => x + (a.balance_eur ?? 0), 0));
  });
  it('231 · il cambio dato da Wallet vale anche per importi arrotondati: 100 SGD a 0,65 sono 65 €', async () => {
    const c = await guest();
    await run(c, { 'v3-sgd': 'new' });
    const t = (await items(c)).find((x) => x.merchant === 'Spiccioli');
    expect(t.fx_rate).toBeCloseTo(0.65, 6);
    await c.put(`/api/transactions/${t.id}`, { amount: 100 });
    expect((await c.get(`/api/transactions/${t.id}`)).json.amount_eur).toBe(-65_000);
  });
});

describe('verifica 1 dic · giroconti e modifiche', () => {
  const importRows = async (c: Client, rows: any[]) => {
    expect((await c.post('/api/backup/import/begin', { mode: 'merge', format: 'ledgy-backup', version: 1 })).status).toBe(200);
    expect((await c.post('/api/backup/import/chunk', { mode: 'merge', table: 'transactions', rows, maps: {} })).status).toBe(200);
  };
  const leg = (id: string, account: string, amount: number, at: string, group: string) => ({
    id, type: 'transfer', account_id: account, amount, currency: 'EUR', amount_eur: amount, fx_rate: 1, occurred_at: at, merchant: 'Giroconto', source: 'wallet', status: 'confirmed', transfer_group: group,
  });
  const atm = async (c: Client) => {
    const url = await phone(c);
    const banca = await acc(c, 'Banca', 'EUR', 500);
    await c.post(url, { title: 'Nuova banca', text: 'Cash withdrawal 40.00 EUR ATM CENTRO', ref: `atm-${Math.random()}` });
    const legs = (await items(c)).filter((t) => t.type === 'transfer');
    const out = legs.find((t) => t.amount < 0);
    const inn = legs.find((t) => t.amount > 0);
    await c.put(`/api/transactions/${out.id}`, { account_id: banca });
    return { out: out.id as string, inn: inn.id as string, banca, cash: inn.account_id as string };
  };
  const total = async (c: Client) => (await c.get('/api/bootstrap')).json.accounts.reduce((s: number, a: any) => s + a.balance, 0);

  it('203 · il lato che entra non può restare senza conto', async () => {
    const c = await guest();
    const { inn } = await atm(c);
    const before = await total(c);
    expect((await c.put(`/api/transactions/${inn}`, { account_id: null })).status).toBe(400);
    expect(await total(c)).toBe(before);
  });
  it('204 · due telefoni che spostano insieme i due lati sullo stesso conto: uno è rifiutato', async () => {
    const [a, b] = await twoSessions();
    for (let i = 0; i < Number(process.env.TRIES_204 ?? 40); i++) {
      const { out, inn } = await atm(a);
      const third = await acc(a, `Terzo ${i}`, 'EUR', 0);
      await Promise.all([a.put(`/api/transactions/${out}`, { account_id: third }), b.put(`/api/transactions/${inn}`, { account_id: third })]);
      const legs = (await items(a)).filter((t) => t.id === out || t.id === inn);
      expect(legs[0].account_id).not.toBe(legs[1].account_id);
    }
  });
  it('205 · cambiare l’ora dell’uscita di un giroconto con commissione (−105/+100) tiene l’accredito di 100 €', async () => {
    const c = await guest();
    const a = await acc(c, 'Origine', 'EUR', 500);
    const b = await acc(c, 'Arrivo', 'EUR', 0);
    await importRows(c, [leg('tx_205o', a, -105_000, '2026-11-20T10:00:00+08:00', 'trf_205'), leg('tx_205i', b, 100_000, '2026-11-20T10:00:00+08:00', 'trf_205')]);
    const out = (await items(c)).find((t) => t.amount === -105_000);
    expect(await total(c)).toBe(495_000);
    await c.put(`/api/transactions/${out.id}`, { occurred_at: '2026-11-20T11:30:00+08:00' });
    expect(await total(c)).toBe(495_000);
    expect((await items(c)).find((t) => t.amount > 0).amount).toBe(100_000);
  });
  it('227 · cambiare l’ora dell’uscita non sposta l’accredito regolato in un altro giorno', async () => {
    const c = await guest();
    const a = await acc(c, 'Origine', 'EUR', 500);
    const b = await acc(c, 'Arrivo', 'EUR', 0);
    await importRows(c, [leg('tx_227o', a, -100_000, '2026-11-27T10:00:00+08:00', 'trf_227'), leg('tx_227i', b, 100_000, '2026-12-02T10:00:00+08:00', 'trf_227')]);
    const out = (await items(c)).find((t) => t.amount < 0);
    await c.put(`/api/transactions/${out.id}`, { occurred_at: '2026-11-27T11:00:00+08:00' });
    expect((await items(c)).find((t) => t.amount > 0).occurred_at.slice(0, 10)).toBe('2026-12-02');
    // Con le date uguali (prelievo) l'ora passa a entrambi, come prima.
    const d = await guest();
    const { out: o2, inn: i2 } = await atm(d);
    await d.put(`/api/transactions/${o2}`, { occurred_at: '2026-11-25T08:00:00+08:00' });
    expect((await d.get(`/api/transactions/${i2}`)).json.occurred_at).toBe('2026-11-25T08:00:00+08:00');
  });
  it('226 · cambiare l’ora della quota da 0 € non aggiunge un centesimo', async () => {
    const c = await guest();
    const id = (await c.post('/api/transactions', { amount: 0.02, currency: 'SGD', merchant: 'Caramelle', occurred_at: '2026-11-20 10:00:00' })).json.id;
    const ids = (await c.post(`/api/transactions/${id}/split`, { parts: [{ amount: 0.01 }, { amount: 0.01 }] })).json.ids;
    const parts = await items(c);
    const sum = () => items(c).then((l) => l.reduce((s, t) => s + t.amount_eur, 0));
    const before = await sum();
    const zero = parts.find((t) => t.amount_eur === 0) ?? parts.find((t) => t.id === ids[1]);
    await c.put(`/api/transactions/${zero.id}`, { occurred_at: '2026-11-20 10:30:00' });
    expect(await sum()).toBe(before);
  });
});

describe('verifica 1 dic · viaggi', () => {
  it('220 · riunire due quote con viaggi diversi si rifiuta e il viaggio tiene i suoi 40 €', async () => {
    const c = await guest();
    const trip = (await c.post('/api/trips', { name: 'Lisbona', place: 'Portogallo', start_date: '2026-10-01', end_date: '2026-10-05' })).json.id;
    const id = (await c.post('/api/transactions', { amount: 100, currency: 'EUR', merchant: 'Libreria', occurred_at: '2026-11-20 10:00:00' })).json.id;
    const ids = (await c.post(`/api/transactions/${id}/split`, { parts: [{ amount: 60 }, { amount: 40 }] })).json.ids;
    await c.put(`/api/trips/of/${ids[1]}`, { trip_id: trip });
    const spentOf = async () => (await c.get('/api/trips')).json.items.find((x: any) => x.id === trip).spent;
    expect(await spentOf()).toBe(40_000);
    expect((await c.post(`/api/transactions/${id}/unsplit`)).status).toBe(400);
    expect(await spentOf()).toBe(40_000);
    // Tutte e due nel viaggio: si riuniscono e il viaggio conta 100 €.
    await c.put(`/api/trips/of/${ids[0]}`, { trip_id: trip });
    expect((await c.post(`/api/transactions/${id}/unsplit`)).status).toBe(200);
    expect(await spentOf()).toBe(100_000);
  });
});

describe('verifica 1 dic · unione dell’ospite', () => {
  it('201 · lo stesso pagamento Wallet nei due profili: dopo «Unisci» restano l’etichetta e i 70 € del viaggio', async () => {
    const row = { id: 'tx_w201', type: 'expense', account_id: null, amount: -100_000, currency: 'CHF', amount_eur: -70_000, fx_rate: 0.7, occurred_at: '2026-11-10T10:00:00+08:00', merchant: 'Treno', source: 'wallet', status: 'confirmed', external_id: 'wallet:201' };
    const put = async (c: Client) => {
      await c.post('/api/backup/import/begin', { mode: 'merge', format: 'ledgy-backup', version: 1 });
      await c.post('/api/backup/import/chunk', { mode: 'merge', table: 'transactions', rows: [row], maps: {} });
    };
    const owner = await guest();
    const email = `v3-201-${Date.now()}@example.com`;
    expect((await owner.post('/api/register', { email, password: 'password-201-ok', choice: 'fresh' })).status).toBe(201);
    await put(owner);
    const g = await guest();
    await put(g);
    const tx = (await items(g))[0];
    await g.put(`/api/transactions/${tx.id}`, { labels: ['Rimborso'] });
    const trip = (await g.post('/api/trips', { name: 'Zurigo', place: 'Svizzera', start_date: '2026-01-01', end_date: '2026-01-02' })).json.id;
    await g.put(`/api/trips/of/${tx.id}`, { trip_id: trip });
    expect((await g.post('/api/login', { email, password: 'password-201-ok', choice: 'merge' })).status).toBe(200);
    const list = await items(g);
    expect(list).toHaveLength(1);
    expect(list[0].labels).toEqual(['Rimborso']);
    expect((await g.get('/api/trips')).json.items.find((x: any) => x.name === 'Zurigo').spent).toBe(70_000);
  });
});

describe('verifica 1 dic · comando iPhone', () => {
  it('229 · dopo il passaggio alla v6 le spese rimaste nel file v5 si recuperano caricando il file, una volta sola', async () => {
    const c = await guest();
    const url = await phone(c);
    const dev = (await c.get('/api/capture/devices')).json.items[0].id;
    const file = `=====LEDGY=====\nledgy-q1\nq229-1\n2026-11-28T09:00:00+08:00\nRevolut\nHai pagato 31,00 EUR a Libreria Offline\n`;
    await c.post(url, { source: 'ios-shortcut', v: '6', can_hint: '1', title: 'Revolut', text: 'Hai pagato 11,00 EUR a Bar Nuovo', posted_at: '2026-11-29T09:00:00+08:00' });
    const spent = async () => (await c.get('/api/stats?from=2000-01-01&to=2100-01-01')).json.spent;
    expect(await spent()).toBe(11_000);
    const up = await c.req('POST', `/api/capture/devices/${dev}/queue-file`, file, { 'content-type': 'text/plain' });
    expect(up.status).toBe(200);
    expect(up.json.count).toBe(1);
    expect(await spent()).toBe(42_000);
    await c.req('POST', `/api/capture/devices/${dev}/queue-file`, file, { 'content-type': 'text/plain' });
    expect(await spent()).toBe(42_000);
    // Un telefono di un altro account non si usa.
    const other = await guest();
    expect((await other.req('POST', `/api/capture/devices/${dev}/queue-file`, file, { 'content-type': 'text/plain' })).status).toBe(404);
  });
});
