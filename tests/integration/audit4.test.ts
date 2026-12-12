// Regressioni della quarta verifica (1 dic 2026, casi 233-286, docs/verifica-233-286.md). Un test per causa; le varianti
// con la stessa causa stanno nello stesso test o in una tabella (it.each). Worker e D1 locali, cambi fissi dei test.
import { describe, expect, it } from 'vitest';
import { BASE, balances, Client, guest, items, phone, same } from './helpers';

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
  // 293: undici pagamenti tolti fra le due pagine, più della sovrapposizione.
  it.each([['252 · un pagamento', 'wallet-v3-pagine'], ['293 · undici pagamenti', 'wallet-v3-pagine11']])('%s annullati in Wallet fra due pagine non fanno saltare la spesa successiva', async (_n, token) => {
    const c = await guest();
    await run(c, token, { 'v3-chf': 'new' });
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

describe('verifica 1 dic (4) · regole applicate allo storico', () => {
  const rule = (c: Client, name: string, merchant: string, actions: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    c.post('/api/rules', { name, definition: { conditions: [{ field: 'merchant', op: 'equals', value: merchant }], actions, ...extra } });
  const apply = async (c: Client, id: string, version?: string) => {
    let changed = 0;
    for (let after: number | null = 0; after != null;) { const r: any = (await c.post(`/api/rules/${id}/apply`, { after, version })).json; changed += r.changed ?? 0; after = r.next; }
    return changed;
  };
  it('270 · «CAFFÈ LARGO»: la regola su «caffè largo» vale anche sullo storico', async () => {
    const c = await guest();
    const [k] = await cats(c);
    const old = (await c.post('/api/transactions', { amount: 8, currency: 'EUR', merchant: 'CAFFÈ LARGO', occurred_at: '2026-11-10 08:00:00' })).json.id;
    const r = (await rule(c, 'Caffè', 'caffè largo', { category_id: k.id })).json;
    await apply(c, r.id);
    expect((await c.get(`/api/transactions/${old}`)).json.category_id).toBe(k.id);
  });
  it('276 e 277 · una regola non mette un accredito in una categoria di spesa né movimenti in una categoria spenta', async () => {
    const c = await guest();
    const [k] = await cats(c);
    const inc = (await c.post('/api/transactions', { amount: 90, currency: 'EUR', type: 'income', merchant: 'Ambra Studio', occurred_at: '2026-11-10 08:00:00' })).json.id;
    const before = (await c.get(`/api/transactions/${inc}`)).json.category_id;
    const r = (await rule(c, 'Ambra', 'Ambra Studio', { category_id: k.id })).json;
    await apply(c, r.id);
    expect((await c.get(`/api/transactions/${inc}`)).json.category_id).toBe(before);
    const inc2 = (await c.post('/api/transactions', { amount: 120, currency: 'EUR', type: 'income', merchant: 'Ambra Studio' })).json.id;
    expect((await c.get(`/api/transactions/${inc2}`)).json.category_id).not.toBe(k.id);
    // Gruppo spento: la spesa nuova non finisce nella categoria spenta.
    await c.post(`/api/categories/${k.parent_id}/enabled`, { enabled: false });
    const exp = (await c.post('/api/transactions', { amount: 30, currency: 'EUR', merchant: 'Ambra Studio' })).json.id;
    expect((await c.get(`/api/transactions/${exp}`)).json.category_id).not.toBe(k.id);
  });
  it('282 · applicata allo storico la regola cambia la natura anche dove la categoria è già quella', async () => {
    const c = await guest();
    const [k, k2] = await cats(c);
    const a = (await c.post('/api/transactions', { amount: 40, currency: 'EUR', merchant: 'Spaccio Amaranto', category_id: k.id, nature: 'need', occurred_at: '2026-11-10 08:00:00' })).json.id;
    const b = (await c.post('/api/transactions', { amount: 60, currency: 'EUR', merchant: 'Spaccio Amaranto', category_id: k2.id, nature: 'need', occurred_at: '2026-11-11 08:00:00' })).json.id;
    const r = (await rule(c, 'Spaccio', 'Spaccio Amaranto', { category_id: k.id, nature: 'want' })).json;
    await apply(c, r.id);
    for (const id of [a, b]) expect((await c.get(`/api/transactions/${id}`)).json).toMatchObject({ category_id: k.id, nature: 'want' });
  });
  it('274 e 275 · inserimento a mano: la natura della regola resta con la categoria scelta; la fascia «Chiedimi» chiede', async () => {
    const c = await guest();
    const [k, k2] = await cats(c);
    await rule(c, 'Natura', 'Spaccio Rosa', { category_id: k.id, nature: 'want', labels: ['Casa'] });
    const t = (await c.post('/api/transactions', { amount: 60, currency: 'EUR', merchant: 'Spaccio Rosa', category_id: k.id })).json.id;
    expect((await c.get(`/api/transactions/${t}`)).json).toMatchObject({ category_id: k.id, nature: 'want' });
    await rule(c, 'Chiedimi', 'Bottega Blu', {}, { bands: [{ min: 0, max: 200, actions: { ask: [k.id, k2.id] } }] });
    const q = (await c.post('/api/transactions', { amount: 60, currency: 'EUR', merchant: 'Bottega Blu' })).json.id;
    expect((await c.get(`/api/transactions/${q}`)).json).toMatchObject({ status: 'review', category_id: null, review_choices: [k.id, k2.id] });
  });
  it('272 · «Applica al passato» si ferma se un’altra scheda cambia la regola dopo il salvataggio', async () => {
    const [a, b] = await twoSessions();
    const [k] = await cats(a);
    const beta = (await a.post('/api/transactions', { amount: 900, currency: 'EUR', merchant: 'Officina Beta', occurred_at: '2026-11-10 08:00:00' })).json.id;
    const before = (await a.get(`/api/transactions/${beta}`)).json.category_id;
    const r = (await rule(a, 'Alfa', 'Rilegatoria Alfa', { category_id: k.id })).json;
    await b.put(`/api/rules/${r.id}`, { definition: { conditions: [{ field: 'merchant', op: 'equals', value: 'Officina Beta' }], actions: { category_id: k.id } } });
    expect((await a.post(`/api/rules/${r.id}/apply`, { after: 0, version: r.updated_at })).status).toBe(409);
    expect((await a.get(`/api/transactions/${beta}`)).json.category_id).toBe(before);
  });
  it('285 · rinominare in una scheda non riaccende la regola spenta nell’altra', async () => {
    const [a, b] = await twoSessions();
    const r = (await rule(a, 'Studio', 'Studio Verde', { note: 'x' })).json;
    await a.put(`/api/rules/${r.id}`, { enabled: false });
    await b.put(`/api/rules/${r.id}`, { name: 'Studio Verde srl', priority: 100, definition: { conditions: [{ field: 'merchant', op: 'equals', value: 'Studio Verde' }], actions: { note: 'x' } } });
    expect((await a.get('/api/rules')).json.items.find((x: any) => x.id === r.id)).toMatchObject({ name: 'Studio Verde srl', enabled: false });
  });
});

describe('verifica 1 dic (4) · scritture contemporanee e stato', () => {
  it('266 · rinominare e spostare la stessa categoria da due finestre tiene entrambe le scelte', async () => {
    const [a, b] = await twoSessions();
    const all = (await a.get('/api/bootstrap')).json.categories.filter((x: any) => x.kind === 'expense');
    const child = all.find((x: any) => x.parent_id);
    const other = all.find((x: any) => !x.parent_id && x.id !== child.parent_id);
    await Promise.all([a.put(`/api/categories/${child.id}`, { name: 'Nome nuovo' }), b.put(`/api/categories/${child.id}`, { parent_id: other.id })]);
    expect((await a.get('/api/categories')).json.items.find((x: any) => x.id === child.id)).toMatchObject({ name: 'Nome nuovo', parent_id: other.id });
  });
  it('281 · due sostituzioni delle etichette insieme: resta una delle due scelte, mai l’unione', async () => {
    const [a, b] = await twoSessions();
    for (let i = 0; i < TRIES; i++) {
      const id = (await a.post('/api/transactions', { amount: 120, currency: 'EUR', merchant: `Cena ${i}`, labels: ['Da verificare'] })).json.id;
      await Promise.all([a.put(`/api/transactions/${id}`, { labels: ['Rimborsabile'] }), b.put(`/api/transactions/${id}`, { labels: ['Personale'] })]);
      const l = (await a.get(`/api/transactions/${id}`)).json.labels;
      expect(l.length).toBe(1);
    }
  });
  it('284 · «Sono due» e «Unisci» sulla stessa coppia: una sola decisione riesce', async () => {
    const [a, b] = await twoSessions();
    const p1 = await phone(a);
    const p2 = await phone(a);
    for (let i = 0; i < TRIES; i++) {
      await a.post(p1, { title: 'Revolut', text: `Hai pagato 40,00 EUR a Cartoleria ${i}`, posted_at: `2026-11-2${i % 9}T10:00:00+08:00` });
      const copy = (await a.post(p2, { title: 'Jago', text: `Hai pagato 40,00 EUR a Cartoleria ${i}`, posted_at: `2026-11-2${i % 9}T10:01:00+08:00` })).json.transaction_id;
      const [keep, merge] = await Promise.all([a.post(`/api/transactions/${copy}/not-duplicate`), b.post(`/api/transactions/${copy}/merge`)]);
      expect([keep.status, merge.status].filter((s) => s === 200)).toHaveLength(1);
    }
  });
  it('273 · cambiare la categoria a tutte le spese del negozio non toglie il dubbio sull’importo', async () => {
    const c = await guest();
    const url = await phone(c);
    const [k] = await cats(c);
    const amb = (await c.post(url, { title: 'Revolut', text: 'Hai pagato 1.234 EUR a Libreria Dubbia', ref: 'r273' })).json.transaction_id;
    expect((await c.get(`/api/transactions/${amb}`)).json.review_reason).toContain('Separatore ambiguo');
    await c.post('/api/transactions/recategorize', { merchant: 'Libreria Dubbia', category_id: k.id });
    await c.post('/api/transactions/confirm-ready', {});
    await c.post(`/api/transactions/${amb}/confirm`, { category_id: k.id });
    expect((await c.get(`/api/transactions/${amb}`)).json).toMatchObject({ status: 'review', review_reason: expect.stringContaining('Separatore ambiguo') });
  });
  it('236 · conto archiviato: notifica e rata vanno sul conto principale da rivedere; il dettaglio non ci sposta spese', async () => {
    const c = await guest();
    const url = await phone(c);
    const old = await acc(c, 'Conto chiuso', 'EUR', 500);
    const first = (await c.post(url, { title: 'Banca Chiusa', text: 'Hai pagato 10,00 EUR a Primo', ref: 'r236a' })).json.transaction_id;
    await c.put(`/api/transactions/${first}`, { account_id: old }); // la fonte impara il conto
    await c.put(`/api/accounts/${old}`, { archived: true });
    const t = (await c.post(url, { title: 'Banca Chiusa', text: 'Hai pagato 40,00 EUR a Secondo', ref: 'r236b' })).json.transaction_id;
    expect((await c.get(`/api/transactions/${t}`)).json).toMatchObject({ status: 'review' });
    expect((await c.get(`/api/transactions/${t}`)).json.account_id).not.toBe(old);
    const m = (await c.post('/api/transactions', { amount: 5, currency: 'EUR', merchant: 'Edicola' })).json.id;
    expect((await c.put(`/api/transactions/${m}`, { account_id: old })).status).toBe(400);
  });
  it('237 · due primi prelievi in dollari in parallelo: un solo portafoglio contanti USD', async () => {
    for (let i = 0; i < TRIES; i++) {
      const c = await guest();
      const [p1, p2] = [await phone(c), await phone(c)];
      await Promise.all([c.post(p1, { title: 'Banca', text: 'Cash withdrawal 40.00 USD ATM NORD', ref: `u1-${i}` }), c.post(p2, { title: 'Banca', text: 'Cash withdrawal 60.00 USD ATM SUD', ref: `u2-${i}` })]);
      const usd = (await c.get('/api/bootstrap')).json.accounts.filter((a: any) => a.type === 'cash' && a.currency === 'USD');
      expect(usd.map((a: any) => a.balance)).toEqual([100_000]);
    }
  });
  it('253 · due iPhone con la stessa banca: ognuno sul conto imparato per lui', async () => {
    const c = await guest();
    const pers = await acc(c, 'Personale', 'EUR', 500);
    const lav = await acc(c, 'Lavoro', 'EUR', 500);
    const [p1, p2] = [await phone(c), await phone(c)];
    const a = (await c.post(p1, { title: 'Banco Aurora', text: 'Hai pagato 5,00 EUR a Bar con carta ****1111', ref: 'b1' })).json.transaction_id;
    const b = (await c.post(p2, { title: 'Banco Aurora', text: 'Hai pagato 6,00 EUR a Bar con carta ****2222', ref: 'b2' })).json.transaction_id;
    await c.put(`/api/transactions/${a}`, { account_id: pers });
    await c.put(`/api/transactions/${b}`, { account_id: lav });
    await c.post(p1, { title: 'Banco Aurora', text: 'Hai pagato 40,00 EUR a Libreria con carta ****1111', ref: 'b3' });
    await c.post(p2, { title: 'Banco Aurora', text: 'Hai pagato 60,00 EUR a Ferramenta con carta ****2222', ref: 'b4' });
    const bal = await balances(c);
    expect([bal.Personale, bal.Lavoro]).toEqual([455_000, 434_000]);
  });
});

describe('verifica 1 dic (4) · spese divise, ricorrenti e categorie', () => {
  it.each([
    ['249 · note diverse: la nota «Rimborsabile» non si perde', 'note', 'Rimborsabile'],
    ['D12 · carte diverse: la carta B non sparisce da Carte (audit del 10 dic)', 'card', 'Carta B'],
  ])('riunire le parti si rifiuta, %s', async (_n, field, value) => {
    const c = await guest();
    const id = (await c.post('/api/transactions', { amount: 100, currency: 'EUR', merchant: 'Cena 249', occurred_at: '2026-11-10 20:00:00' })).json.id;
    const ids = (await c.post(`/api/transactions/${id}/split`, { parts: [{ amount: 60 }, { amount: 40 }] })).json.ids;
    if (field === 'card') await c.put(`/api/transactions/${ids[0]}`, { card: 'Carta A' });
    await c.put(`/api/transactions/${ids[1]}`, { [field]: value });
    expect((await c.post(`/api/transactions/${id}/unsplit`)).status).toBe(400);
    expect((await c.get(`/api/transactions/${ids[1]}`)).json[field]).toBe(value);
  });
  it('251 · «Aggiungi» con il nome di una ricorrente confermata non sovrascrive la prima', async () => {
    const c = await guest();
    expect((await c.post('/api/recurring', { new: true, merchant: 'Enel', period: 'month', amount_eur: -40_000, status: 'confirmed' })).status).toBe(200);
    expect((await c.post('/api/recurring', { new: true, merchant: 'Enel', period: 'month', amount_eur: -90_000, status: 'confirmed' })).status).toBe(409);
    const all = (await c.get('/api/recurring')).json.confirmed.filter((r: any) => r.merchant === 'Enel');
    expect(all.map((r: any) => r.amount_eur)).toEqual([-40_000]);
  });
  it('254 · eliminando un gruppo con figlia gli stanziamenti si sommano nella destinazione: €150 + €250 + €100 = €500', async () => {
    const c = await guest();
    const group = (await c.post('/api/categories', { name: 'Club 254', kind: 'expense' })).json.id;
    const child = (await c.post('/api/categories', { name: 'Quote 254', kind: 'expense', parent_id: group })).json.id;
    const dest = (await c.post('/api/categories', { name: 'Svago 254', kind: 'expense' })).json.id;
    for (const [id, amount] of [[group, 150_000], [child, 250_000], [dest, 100_000]] as const) await c.put('/api/budgets', { category_id: id, amount });
    expect((await c.del(`/api/categories/${group}?into=${dest}`)).status).toBe(200);
    const b = (await c.get('/api/budgets')).json.categories.find((x: any) => x.category_id === dest);
    expect(b.amount).toBe(500_000);
  });
});

describe('verifica 1 dic (4) · statistiche e viaggi', () => {
  const importRows = async (c: Client, rows: any[]) => {
    expect((await c.post('/api/backup/import/begin', { mode: 'merge', format: 'ledgy-backup', version: 1 })).status).toBe(200);
    expect((await c.post('/api/backup/import/chunk', { mode: 'merge', table: 'transactions', rows, maps: {} })).status).toBe(200);
  };
  const row = (id: string, account: string, amount: number, currency: string, eur: number, at: string, type = 'expense') => ({
    id, type, account_id: account, amount, currency, amount_eur: eur, fx_rate: null, occurred_at: at, merchant: `M ${id}`, source: 'wallet', status: 'confirmed',
  });
  it('255 · viaggio con 100 CHF già in euro (€105) e 10 CHF senza cambio: in attesa solo 10 CHF', async () => {
    const c = await guest();
    const account = (await c.get('/api/bootstrap')).json.accounts[0].id;
    const trip = (await c.post('/api/trips', { name: 'Zurigo 255', start_date: '2026-09-01', end_date: '2026-09-05' })).json.id;
    await importRows(c, [row('t255a', account, -100_000, 'CHF', -105_000, '2026-09-02 10:00:00'), row('t255b', account, -10_000, 'CHF', 0, '2026-09-03 10:00:00')]);
    const t = await same(c, `/trips/${trip}`);
    expect(t.spent).toBe(105_000);
    expect(t.by_currency).toEqual([expect.objectContaining({ currency: 'CHF', amount: 110_000, missing: 1, pending: 10_000 })]);
  });
  it('256 e 257 · categoria esatta e tipo: «senza sottocategoria» €80 e «senza categoria» per tipo', async () => {
    const c = await guest();
    const group = (await c.post('/api/categories', { name: 'Club 256', kind: 'expense' })).json.id;
    const child = (await c.post('/api/categories', { name: 'Gare 256', kind: 'expense', parent_id: group })).json.id;
    await c.post('/api/transactions', { amount: 80, currency: 'EUR', merchant: 'Quota club', category_id: group, occurred_at: '2026-08-10 10:00:00' });
    await c.post('/api/transactions', { amount: 20, currency: 'EUR', merchant: 'Gara', category_id: child, occurred_at: '2026-08-11 10:00:00' });
    const exact = await same(c, `/transactions?category=${group}&exact=1&from=2026-08-01&to=2026-09-01`);
    expect(exact.items.map((t: any) => t.amount)).toEqual([-80_000]);
    expect((await same(c, `/transactions?category=${group}&from=2026-08-01&to=2026-09-01`)).items).toHaveLength(2);
    const d = await guest();
    const account = (await d.get('/api/bootstrap')).json.accounts[0].id;
    await importRows(d, [{ ...row('t257a', account, 60_000, 'EUR', 60_000, '2026-08-10 10:00:00', 'income'), category_id: null }, { ...row('t257b', account, -40_000, 'EUR', -40_000, '2026-08-11 10:00:00'), category_id: null }]);
    expect((await same(d, '/transactions?category=-&type=income&from=2026-08-01&to=2026-09-01')).items.map((t: any) => t.amount)).toEqual([60_000]);
    expect((await same(d, '/transactions?category=-&type=expense&from=2026-08-01&to=2026-09-01')).items.map((t: any) => t.amount)).toEqual([-40_000]);
  });
  it('258 · un’entrata senza cambio si conta fra le entrate, non fra le spese', async () => {
    const c = await guest();
    const account = (await c.get('/api/bootstrap')).json.accounts[0].id;
    await importRows(c, [row('t258', account, 300_000, 'VND', 0, '2026-07-10 10:00:00', 'income')]);
    const s = await same(c, '/stats?from=2026-07-01&to=2026-08-01');
    expect(s.missing_fx_by_type).toEqual({ expense: 0, income: 1 });
  });
  it('283 · 50 spese da 60 IDR (0 € l’una arrotondate) restano nelle statistiche', async () => {
    const c = await guest();
    const account = (await c.get('/api/bootstrap')).json.accounts[0].id;
    await importRows(c, Array.from({ length: 50 }, (_, i) => ({ ...row(`t283-${i}`, account, -60_000, 'IDR', 0, `2026-06-${String(1 + (i % 28)).padStart(2, '0')} 08:00:00`), fx_rate: 0.000055 })));
    const s = await same(c, '/stats?from=2026-06-01&to=2026-07-01');
    expect(s.count).toBe(50);
    expect(s.by_category.reduce((n: number, x: any) => n + x.count, 0)).toBe(50);
    expect(s.missing_fx).toBe(0);
  });
  it('263 e 264 · viaggio scelto fra due sovrapposti: resta scelto anche anticipando la data', async () => {
    const c = await guest();
    const a = (await c.post('/api/trips', { name: 'Primo 264', start_date: '2026-05-01', end_date: '2026-05-10' })).json.id;
    const b = (await c.post('/api/trips', { name: 'Secondo 264', start_date: '2026-05-05', end_date: '2026-05-15' })).json.id;
    const id = (await c.post('/api/transactions', { amount: 90, currency: 'EUR', merchant: 'Hotel', occurred_at: '2026-05-06 10:00:00' })).json.id;
    // 263: anche il primo si può scegliere da solo.
    await c.put(`/api/trips/of/${id}`, { trip_id: a });
    expect([(await c.get(`/api/trips/${a}`)).json.spent, (await c.get(`/api/trips/${b}`)).json.spent]).toEqual([90_000, 0]);
    await c.put(`/api/trips/of/${id}`, { trip_id: b });
    await c.put(`/api/transactions/${id}`, { occurred_at: '2026-05-02 10:00:00' });
    expect([(await same(c, `/trips/${a}`)).spent, (await same(c, `/trips/${b}`)).spent]).toEqual([0, 90_000]);
    expect((await c.get(`/api/trips/of/${id}`)).json.trips.map((t: any) => t.id)).toEqual([b]);
  });
});

describe('verifica 1 dic (4) · modifiche fatte senza rete', () => {
  it('235 · la nota scritta su «attesa-<codice>» arriva alla spesa con quel codice', async () => {
    const c = await guest();
    await c.post('/api/transactions', { amount: 12, currency: 'EUR', merchant: 'Bar 235', client_id: 'c235-colazione' });
    expect((await c.put('/api/transactions/attesa-c235-colazione', { note: 'Colazione con Marco' })).status).toBe(200);
    expect((await items(c)).find((t) => t.merchant === 'Bar 235').note).toBe('Colazione con Marco');
  });
});

describe('verifica 1 dic (4) · assistente', () => {
  it('239 · le spese pianificate nel futuro non decidono la valuta di «taxi 50k»', async () => {
    const c = await guest();
    await c.put('/api/ai', { gemini_key: 'gemini-ok' });
    await c.post('/api/transactions', { amount: 20, currency: 'EUR', merchant: 'Bar', occurred_at: '2026-11-15 10:00:00' });
    for (const d of ['2026-11-20', '2026-11-21', '2026-11-22']) await c.post('/api/transactions', { amount: 20, currency: 'IDR', merchant: 'Pianificata', occurred_at: `${d} 10:00:00` });
    const r = (await c.post('/api/assistant', { mode: 'parse', text: 'taxi 50k ieri', today: '2026-11-17' })).json;
    expect(r.drafts[0].currency).toBe('EUR');
  });
  it('247 · budget con una spesa senza cambio: al modello arriva che speso e residuo sono parziali', async () => {
    const c = await guest();
    await c.put('/api/ai', { gemini_key: 'gemini-ok' });
    await c.put('/api/budgets', { category_id: '*', amount: 100_000 });
    await c.post('/api/transactions', { amount: 10, currency: 'EUR', merchant: 'Bar', occurred_at: '2026-11-10 10:00:00' });
    await c.post('/api/transactions', { amount: 80, currency: 'CHF', merchant: 'Zurigo', occurred_at: '2026-11-11 10:00:00' });
    const d = JSON.parse((await c.post('/api/assistant', { mode: 'ask', text: 'ECO_DATI', today: '2026-11-30' })).json.answer);
    expect(d.budget.attenzione).toContain('1 spesa senza cambio');
  });
});
