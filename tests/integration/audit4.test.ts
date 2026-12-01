// Regressioni della quarta verifica (1 dic 2026, casi 233-286, docs/verifica-233-286.md). Un test per causa; le varianti
// con la stessa causa stanno nello stesso test o in una tabella (it.each). Worker e D1 locali, cambi fissi dei test.
import { describe, expect, it } from 'vitest';
import { BASE, balances, Client, guest, items, phone } from './helpers';

const acc = async (c: Client, name: string, currency: string, initial: number) => (await c.post('/api/accounts', { name, currency, initial_balance: initial })).json.id as string;
const total = async (c: Client) => (await c.get('/api/bootstrap')).json.accounts.reduce((s: number, a: any) => s + (a.balance_eur ?? 0), 0);
const cats = async (c: Client, kind = 'expense') => (await c.get('/api/bootstrap')).json.categories.filter((x: any) => x.kind === kind && x.parent_id);
let sessions = 0;
const twoSessions = async (): Promise<[Client, Client]> => {
  const a = await guest();
  const email = `v4-${Date.now()}-${sessions++}@example.com`;
  expect((await a.post('/api/register', { email, password: 'password-verifica-4', choice: 'keep' })).status).toBe(201);
  const b = new Client(`10.234.${sessions}.9`);
  expect((await b.post('/api/login', { email, password: 'password-verifica-4' })).status).toBe(200);
  return [a, b];
};
void BASE; void phone;
// Ripetizioni delle prove di concorrenza (le corse dipendono dalla pianificazione delle richieste locali).
const TRIES = Number(process.env.TRIES ?? 8);

describe('verifica 1 dic (4) · stessa creazione ripetuta', () => {
  // 233 conto, 278 regola, 265 viaggio: doppio tocco in sequenza e due richieste in parallelo danno un elemento solo.
  const forms: Array<[string, string, (k: number) => unknown, string]> = [
    ['233 conto', '/api/accounts', () => ({ name: 'Risparmi', currency: 'EUR', initial_balance: 1000 }), 'accounts'],
    ['278 regola', '/api/rules', () => ({ name: 'Bar Sole', definition: { conditions: [{ field: 'merchant', op: 'contains', value: 'Bar Sole' }], actions: { note: 'x' } } }), 'rules'],
    ['265 viaggio', '/api/trips', () => ({ name: 'Sopralluogo', place: 'Roma', start_date: '2026-12-10', end_date: '2026-12-12' }), 'trips'],
  ];
  it.each(forms)('%s · doppio invio e invii paralleli: uno solo', async (_n, path, make, kind) => {
    const c = await guest();
    const count = async () => kind === 'accounts' ? (await c.get('/api/bootstrap')).json.accounts.filter((a: any) => a.name === 'Risparmi').length
      : kind === 'rules' ? (await c.get('/api/rules')).json.items.filter((r: any) => r.name === 'Bar Sole').length
        : (await c.get('/api/trips')).json.items.filter((t: any) => t.name === 'Sopralluogo').length;
    const a = await c.post(path, make(0));
    const b = await c.post(path, make(1));
    expect(b.json.id).toBe(a.json.id);
    await Promise.all([c.post(path, make(2)), c.post(path, make(3))]);
    expect(await count()).toBe(1);
  });
  it('233 · il patrimonio resta €1.000 dopo il reinvio', async () => {
    const c = await guest();
    const before = await total(c);
    await Promise.all([acc(c, 'Conto 233', 'EUR', 1000), acc(c, 'Conto 233', 'EUR', 1000)]);
    expect(await total(c)).toBe(before + 1_000_000);
  });
  it('262 · due viaggi omonimi in luoghi diversi restano due', async () => {
    const c = await guest();
    const roma = (await c.post('/api/trips', { name: 'Sopralluogo', place: 'Roma', start_date: '2026-12-10', end_date: '2026-12-12' })).json.id;
    const napoli = (await c.post('/api/trips', { name: 'Sopralluogo', place: 'Napoli', start_date: '2026-12-10', end_date: '2026-12-12' })).json.id;
    expect(napoli).not.toBe(roma);
    expect((await c.get('/api/trips')).json.items.filter((t: any) => t.name === 'Sopralluogo')).toHaveLength(2);
  });
});

describe('verifica 1 dic (4) · unione dell’ospite', () => {
  it('244 · conti iniziali rinominati diversamente restano due: €300 e €480', async () => {
    const owner = await guest();
    const email = `v4-244-${Date.now()}@example.com`;
    expect((await owner.post('/api/register', { email, password: 'password-244-ok', choice: 'keep' })).status).toBe(201);
    const first = (c: Client) => c.get('/api/bootstrap').then((r) => r.json.accounts[0]);
    const oa = await first(owner);
    await owner.put(`/api/accounts/${oa.id}`, { name: 'Cassa famiglia', initial_balance: 300 });
    const g = await guest();
    const ga = await first(g);
    await g.put(`/api/accounts/${ga.id}`, { name: 'Cassa personale', initial_balance: 500 });
    await g.post('/api/transactions', { amount: 20, currency: 'EUR', merchant: 'Edicola', account_id: ga.id });
    expect((await g.post('/api/login', { email, password: 'password-244-ok', choice: 'merge' })).status).toBe(200);
    const b = await balances(g);
    expect([b['Cassa famiglia'], b['Cassa personale']]).toEqual([300_000, 480_000]);
  });
});

describe('verifica 1 dic (4) · Wallet', () => {
  const T = 'wallet-v3';
  const run = async (c: Client, token: string, targets: Record<string, string>) => {
    const p = (await c.post('/api/import/wallet/prepare', { token })).json;
    const accounts = p.accounts.map((a: any) => ({ id: a.id, name: a.name, currency: a.currency, type: a.type, target: targets[a.id] ?? 'skip' }));
    const map = (await c.post('/api/import/wallet/start', { accounts, labels: [] })).json.accounts as Record<string, string>;
    for (let offset: number | null = 0; offset != null;) offset = (await c.post('/api/import/wallet/page', { token, offset, accounts: map, categories: {}, before: null })).json.next;
    return map;
  };
  it('246 · due schede che importano lo stesso conto Wallet creano un conto solo', async () => {
    for (let i = 0; i < TRIES; i++) {
      const c = await guest();
      await Promise.all([run(c, T, { 'v3-chf': 'new' }), run(c, T, { 'v3-chf': 'new' })]);
      expect((await c.get('/api/bootstrap')).json.accounts.filter((a: any) => a.currency === 'CHF')).toHaveLength(1);
      expect((await items(c)).filter((t) => t.currency === 'CHF')).toHaveLength(1);
    }
  });
  it('252 · un pagamento annullato in Wallet fra due pagine non fa saltare la spesa successiva', async () => {
    const c = await guest();
    await run(c, 'wallet-v3-pagine', { 'v3-chf': 'new' });
    const list = await items(c);
    expect(list.some((t) => t.merchant === 'Sanitaria')).toBe(true);
  });
});

describe('verifica 1 dic (4) · regole', () => {
  it('267 · una regola senza condizioni si rifiuta e lo storico resta com’è', async () => {
    const c = await guest();
    const [k] = await cats(c);
    const r = await c.post('/api/rules', { name: 'Colazione', definition: { conditions: [], actions: { category_id: k.id } } });
    expect(r.status).toBe(400);
    expect((await c.get('/api/rules')).json.items.filter((x: any) => x.name === 'Colazione')).toHaveLength(0);
  });
});

describe('verifica 1 dic (4) · modifiche contemporanee', () => {
  it('269 · conferma del cambio e correzione a 200 CHF insieme: mai −200 CHF valutati −€100', async () => {
    const [a, b] = await twoSessions();
    for (let i = 0; i < TRIES; i++) {
      // Spesa in IDR (cambio presente) messa da rivedere come se il cambio mancasse: amount_eur 0 e tasso vuoto.
      const id = (await a.post('/api/transactions', { amount: 100_000, currency: 'IDR', merchant: `Toko ${i}` })).json.id;
      await Promise.all([a.post(`/api/transactions/${id}/confirm`, {}), b.put(`/api/transactions/${id}`, { amount: 200_000 })]);
      const t = (await a.get(`/api/transactions/${id}`)).json;
      expect(Math.round(t.amount * (t.fx_rate ?? 0))).toBe(t.amount_eur);
    }
  });
  it('280 · due spese con la stessa etichetta nuova salvate insieme: un’etichetta, entrambe etichettate', async () => {
    const [a, b] = await twoSessions();
    for (let i = 0; i < TRIES; i++) {
      const label = `Fatture ${i}`;
      await Promise.all([
        a.post('/api/transactions', { amount: 45, currency: 'EUR', merchant: `Copisteria ${i}`, labels: [label], client_id: `c280a-${i}-${Date.now()}` }),
        b.post('/api/transactions', { amount: 80, currency: 'EUR', merchant: `Ferramenta ${i}`, labels: [label], client_id: `c280b-${i}-${Date.now()}` }),
      ]);
      const tagged = (await items(a)).filter((t) => t.labels.includes(label));
      expect(tagged.map((t: any) => t.amount).sort((x: number, y: number) => x - y)).toEqual([-80_000, -45_000]);
      expect((await a.get('/api/bootstrap')).json.labels.filter((l: any) => l.name === label)).toHaveLength(1);
    }
  });
});
