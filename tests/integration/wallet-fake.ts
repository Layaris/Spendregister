// Wallet by BudgetBakers finto, con la forma dell'API ufficiale (rest.budgetbakers.com/wallet, OpenAPI v2).
// Chiavi: "wallet-ok"; "wallet-sync" (prima sincronizzazione: 409); "wallet-lento" (la prima pagina risponde 429); altre: 401.
import type { IncomingMessage, ServerResponse } from 'node:http';

export const WALLET = {
  accounts: [
    { id: 'wa-revolut', name: 'Revolut EUR', accountType: 'CurrentAccount', currencyCode: 'EUR', archived: false, balance: { currentBalance: 1234.5, currencyCode: 'EUR' } },
    { id: 'wa-cash', name: 'Contanti IDR', accountType: 'Cash', currencyCode: 'IDR', archived: false, balance: { currentBalance: 500000, currencyCode: 'IDR' } },
  ],
  categories: [
    { id: 'wc-groc', name: 'Groceries', group: { id: 'food_and_drinks', name: 'Food & Drinks' } },
    { id: 'wc-rest', name: 'Restaurant, fast-food', group: { id: 'food_and_drinks', name: 'Food & Drinks' } },
    { id: 'wc-gift', name: 'Gifts, joy', group: { id: 'shopping', name: 'Shopping' } },
    { id: 'wc-wage', name: 'Wage, invoices', group: { id: 'income', name: 'Income' } },
    { id: 'wc-warung', name: 'Warung', parentName: 'Restaurant, fast-food', customCategory: true, group: { id: 'food_and_drinks', name: 'Food & Drinks' } },
    { id: 'wc-strana', name: 'Zzz senza nome', customCategory: true, group: { id: 'transportation', name: 'Transportation' } },
  ],
  labels: [{ id: 'wl-bkk', name: 'Viaggio Bangkok' }, { id: 'wl-old', name: 'Vecchia', archived: true }],
  records: [] as Array<Record<string, unknown>>,
};

const cat = (id: string) => {
  const c = WALLET.categories.find((x) => x.id === id)!;
  return { id: c.id, name: c.name, group: c.group };
};
// 240 spese nel supermercato dal 2024 a oggi, più casi particolari: 254 movimenti, 251 da importare.
for (let i = 0; i < 240; i++) {
  const d = new Date(Date.UTC(2024, 0, 1) + i * 3 * 86400_000);
  WALLET.records.push({ id: `wr-${i}`, accountId: 'wa-revolut', amount: { value: -(10 + (i % 7)), currencyCode: 'EUR' }, recordDate: d.toISOString(),
    recordType: 'expense', recordState: 'cleared', category: cat('wc-groc'), counterParty: i % 2 ? 'Pepito Canggu' : 'Carrefour', note: null, labels: [] });
}
WALLET.records.push(
  { id: 'wr-idr', accountId: 'wa-cash', amount: { value: -150000, currencyCode: 'IDR' }, convertedAmount: { value: -8.7, currencyCode: 'EUR', ratio: 0.000058 },
    recordDate: '2026-10-05T04:30:00Z', recordType: 'expense', category: cat('wc-warung'), counterParty: 'Warung Made', note: 'pranzo', labels: [] },
  { id: 'wr-wage', accountId: 'wa-revolut', amount: { value: 2500, currencyCode: 'EUR' }, recordDate: '2026-10-01T09:00:00Z', recordType: 'income', category: cat('wc-wage'), counterParty: 'Cliente SRL', labels: [] },
  { id: 'wr-gift', accountId: 'wa-revolut', amount: { value: -40, currencyCode: 'EUR' }, recordDate: '2026-10-02T09:00:00Z', recordType: 'expense', category: cat('wc-gift'), counterParty: 'Fiorista', labels: [] },
  { id: 'wr-bkk', accountId: 'wa-revolut', amount: { value: -25, currencyCode: 'EUR' }, recordDate: '2026-10-03T12:00:00Z', recordType: 'expense', category: cat('wc-rest'),
    counterParty: 'Som Tam Nua', labels: [{ id: 'wl-bkk', name: 'Viaggio Bangkok' }], place: { name: 'Siam Square', latitude: 13.74, longitude: 100.53 } },
  { id: 'wr-strana', accountId: 'wa-revolut', amount: { value: -3, currencyCode: 'EUR' }, recordDate: '2026-10-04T12:00:00Z', recordType: 'expense', category: cat('wc-strana'), counterParty: 'Boh' },
  { id: 'wr-tr-out', accountId: 'wa-revolut', amount: { value: -100, currencyCode: 'EUR' }, recordDate: '2026-10-06T08:00:00Z', recordType: 'expense',
    transfer: { transferId: 'wt-1', type: 'paired' }, counterParty: null },
  { id: 'wr-tr-in', accountId: 'wa-cash', amount: { value: 1720000, currencyCode: 'IDR' }, convertedAmount: { value: 100, currencyCode: 'EUR' }, recordDate: '2026-10-06T08:00:00Z',
    recordType: 'income', transfer: { transferId: 'wt-1', type: 'paired' }, counterParty: null },
  // Data illeggibile: si salta questa riga, la pagina va avanti.
  { id: 'wr-nodate', accountId: 'wa-revolut', amount: { value: -1, currencyCode: 'EUR' }, recordDate: '2026-10-07T99:00:00Z', recordType: 'expense', category: cat('wc-rest'), counterParty: 'Senza data' },
  // Giorno che non esiste: `Date.parse` lo accetta e lo sposta al 3 marzo; si salta come le date illeggibili.
  { id: 'wr-feb31', accountId: 'wa-revolut', amount: { value: -2, currencyCode: 'EUR' }, recordDate: '2026-02-31T10:00:00Z', recordType: 'expense', category: cat('wc-rest'), counterParty: 'Trentuno febbraio' },
  // Rimborso tenuto in Wallet nella categoria della spesa: qui è un'entrata, e una categoria di spesa non la prende.
  { id: 'wr-refund', accountId: 'wa-revolut', amount: { value: 7, currencyCode: 'EUR' }, recordDate: '2025-06-15T09:00:00Z', recordType: 'income', category: cat('wc-rest'), counterParty: 'Rimborso ristorante' },
  { id: 'wr-void', accountId: 'wa-revolut', amount: { value: -999, currencyCode: 'EUR' }, recordDate: '2026-10-07T08:00:00Z', recordType: 'expense', recordState: 'void', category: cat('wc-rest') },
  { id: 'wr-recent', accountId: 'wa-revolut', amount: { value: -12, currencyCode: 'EUR' }, recordDate: new Date(Date.now() - 2 * 86400_000).toISOString(), recordType: 'expense',
    category: cat('wc-rest'), counterParty: 'Recente' },
);
WALLET.records.sort((a, b) => String(a.recordDate).localeCompare(String(b.recordDate)));

/** Casi dell'audit del 30 novembre (chiavi "wallet-audit" e "wallet-pausa"): franchi senza cambio, 202 conti, etichetta accentata, confine di data. */
export const AUDIT = {
  accounts: [
    { id: 'aa-eur', name: 'Audit EUR', accountType: 'CurrentAccount', currencyCode: 'EUR', archived: false, balance: { currentBalance: 80, currencyCode: 'EUR' } },
    { id: 'aa-chf', name: 'Audit CHF', accountType: 'CurrentAccount', currencyCode: 'CHF', archived: false, balance: { currentBalance: 100, currencyCode: 'CHF' } },
    ...Array.from({ length: 200 }, (_, i) => ({ id: `aa-${i}`, name: `Conto ${i}`, accountType: 'Cash', currencyCode: 'EUR', archived: false, balance: { currentBalance: 0, currencyCode: 'EUR' } })),
    // Caso 165: Wallet non dà il saldo di questo conto.
    { id: 'aa-nobal', name: 'Senza saldo', accountType: 'CurrentAccount', currencyCode: 'EUR', archived: false, balance: null },
  ],
  records: [
    { id: 'ar-caffe', accountId: 'aa-eur', amount: { value: -10, currencyCode: 'EUR' }, recordDate: '2026-11-02T02:00:00Z', recordType: 'expense', counterParty: 'Bar', labels: [{ id: 'al-c', name: 'CAFFÈ' }] },
    { id: 'ar-201', accountId: 'aa-199', amount: { value: -5, currencyCode: 'EUR' }, recordDate: '2026-11-02T03:00:00Z', recordType: 'expense', counterParty: 'Conto lontano', labels: [] },
    { id: 'ar-sera', accountId: 'aa-eur', amount: { value: -7, currencyCode: 'EUR' }, recordDate: '2026-11-03T20:00:00Z', recordType: 'expense', counterParty: 'Sera UTC', labels: [] },
    { id: 'ar-matt', accountId: 'aa-eur', amount: { value: -9, currencyCode: 'EUR' }, recordDate: '2026-11-04T01:00:00Z', recordType: 'expense', counterParty: 'Mattina', labels: [] },
  ],
};
/** Terza verifica (chiave "wallet-v3"): conto in franchi da riabbinare, cambi arrotondati, entrata e uscita in USD a cambi diversi. */
const recent = (days: number) => new Date(Date.now() - days * 86400_000).toISOString();
export const V3 = {
  accounts: [
    { id: 'v3-chf', name: 'Carta estera', accountType: 'CreditCard', currencyCode: 'CHF', archived: false, balance: { currentBalance: 100, currencyCode: 'CHF' } },
    { id: 'v3-sgd', name: 'Spiccioli SGD', accountType: 'Cash', currencyCode: 'SGD', archived: false, balance: { currentBalance: 0, currencyCode: 'SGD' } },
    { id: 'v3-usd', name: 'Conto USD', accountType: 'CurrentAccount', currencyCode: 'USD', archived: false, balance: { currentBalance: 0, currencyCode: 'USD' } },
  ],
  records: [
    { id: 'v3-treno', accountId: 'v3-chf', amount: { value: -100, currencyCode: 'CHF' }, convertedAmount: { value: -70, currencyCode: 'EUR', ratio: 0.7 }, recordDate: recent(10), recordType: 'expense', counterParty: 'Viaggio in treno' },
    { id: 'v3-spiccioli', accountId: 'v3-sgd', amount: { value: -0.01, currencyCode: 'SGD' }, convertedAmount: { value: -0.01, currencyCode: 'EUR', ratio: 0.65 }, recordDate: recent(9), recordType: 'expense', counterParty: 'Spiccioli' },
    { id: 'v3-incasso', accountId: 'v3-usd', amount: { value: 100, currencyCode: 'USD' }, convertedAmount: { value: 70, currencyCode: 'EUR' }, recordDate: recent(8), recordType: 'income', counterParty: 'Cliente A' },
    { id: 'v3-saldo', accountId: 'v3-usd', amount: { value: -100, currencyCode: 'USD' }, convertedAmount: { value: -90, currencyCode: 'EUR' }, recordDate: recent(7), recordType: 'expense', counterParty: 'Fornitore B' },
  ] as Array<Record<string, unknown>>,
};
/** «wallet-v3-pagine»: 102 spese; dopo la prima pagina Wallet annulla un vecchio pagamento da €10 già letto (caso 252). */
export const V3_PAGES = Array.from({ length: 102 }, (_, i) => ({
  id: `p-${String(i).padStart(3, '0')}`, accountId: 'v3-chf', amount: { value: i === 50 ? -10 : i === 100 ? -80 : -1, currencyCode: 'EUR' },
  recordDate: new Date(Date.now() - (60 - i * 0.5) * 86400_000).toISOString(), recordType: 'expense', counterParty: i === 100 ? 'Sanitaria' : `Spesa ${i}`,
})) as Array<Record<string, unknown>>;
/** «wallet-ripresa»: un conto separato con 120 spese da 1 € fra gennaio e aprile 2026, apertura 1.000 € (audit del 13 dic 2026,
 *  blocco 11: ripresa di un'importazione interrotta con in Ledgy anche una spesa scritta a mano, più recente). */
export const RESUME = {
  accounts: [{ id: 'rp-conto', name: 'Conto ripresa', accountType: 'CurrentAccount', currencyCode: 'EUR', archived: false, balance: { currentBalance: 880, currencyCode: 'EUR' } }],
  records: Array.from({ length: 120 }, (_, i) => ({
    id: `rp-${String(i).padStart(3, '0')}`, accountId: 'rp-conto', amount: { value: -1, currencyCode: 'EUR' },
    recordDate: new Date(Date.UTC(2026, 0, 5) + i * 86400_000).toISOString(), recordType: 'expense', counterParty: `Spesa ripresa ${i}`,
  })) as Array<Record<string, unknown>>,
};
/** «wallet-mosso»: 119 spese da 1 € e una da 80 €, apertura 1.000 €. Dalla quarta pagina letta (cioè in mezzo alla
 *  rilettura di controllo) la spesa da 80 € cambia data e diventa la seconda della lista: le pagine per posizione la
 *  saltano pur esistendo ancora (audit del 13 dic 2026, blocco 12). */
export const MOVED = {
  accounts: [{ id: 'mv-conto', name: 'Conto mosso', accountType: 'CurrentAccount', currencyCode: 'EUR', archived: false, balance: { currentBalance: 801, currencyCode: 'EUR' } }],
  records: Array.from({ length: 120 }, (_, i) => ({
    id: `mv-${String(i).padStart(3, '0')}`, accountId: 'mv-conto', amount: { value: i === 119 ? -80 : -1, currencyCode: 'EUR' },
    recordDate: new Date(Date.UTC(2026, 0, 5) + i * 86400_000).toISOString(), recordType: 'expense', counterParty: i === 119 ? 'Spesa grande' : `Spesa mossa ${i}`,
  })) as Array<Record<string, unknown>>,
};
/** «wallet-giri» e «wallet-giri2»: due giroconti da 80 €; nella seconda lettura è scambiato solo il codice del giroconto
 *  dei due accrediti, tipo, importo, valuta e data restano identici (audit del 13 dic 2026, blocco 13). */
export const PAIRS = {
  accounts: [
    { id: 'gp-out', name: 'Conto uscite', accountType: 'CurrentAccount', currencyCode: 'EUR', archived: false, balance: { currentBalance: 0, currencyCode: 'EUR' } },
    { id: 'gp-in', name: 'Conto entrate', accountType: 'CurrentAccount', currencyCode: 'EUR', archived: false, balance: { currentBalance: 160, currencyCode: 'EUR' } },
  ],
  records: (swap: boolean) => [
    { id: 'gp-alfa', accountId: 'gp-out', amount: { value: -80, currencyCode: 'EUR' }, recordDate: '2026-11-02T10:00:00Z', recordType: 'expense', counterParty: 'Alfa', transfer: { transferId: 'tg1', type: 'paired' } },
    { id: 'gp-beta', accountId: 'gp-in', amount: { value: 80, currencyCode: 'EUR' }, recordDate: '2026-11-02T10:00:00Z', recordType: 'income', counterParty: 'Beta', transfer: { transferId: swap ? 'tg2' : 'tg1', type: 'paired' } },
    { id: 'gp-gamma', accountId: 'gp-out', amount: { value: -80, currencyCode: 'EUR' }, recordDate: '2026-11-03T10:00:00Z', recordType: 'expense', counterParty: 'Gamma', transfer: { transferId: 'tg2', type: 'paired' } },
    { id: 'gp-delta', accountId: 'gp-in', amount: { value: 80, currencyCode: 'EUR' }, recordDate: '2026-11-03T10:00:00Z', recordType: 'income', counterParty: 'Delta', transfer: { transferId: swap ? 'tg1' : 'tg2', type: 'paired' } },
  ] as Array<Record<string, unknown>>,
};
/** «wallet-milli»: una spesa da 10 $ con controvalore 6,515 € (tre decimali, come li dà Wallet col suo rapporto). */
export const MILLI = {
  accounts: [{ id: 'ml-usd', name: 'Conto millesimi', accountType: 'CurrentAccount', currencyCode: 'USD', archived: false, balance: { currentBalance: 0, currencyCode: 'USD' } }],
  records: [{ id: 'ml-1', accountId: 'ml-usd', amount: { value: -10, currencyCode: 'USD' }, convertedAmount: { value: -6.515, currencyCode: 'EUR', ratio: 0.6515 },
    recordDate: '2026-11-10T10:00:00Z', recordType: 'expense', counterParty: 'Spesa millesimi' }] as Array<Record<string, unknown>>,
};
let movedPages = 0;
let pagesServed = 0;
// I pagamenti tolti da Wallet restano tolti anche se si rilegge dall'inizio.
const removedFor = new Set<string>();
let pauseHits = 0;

let slowHits = 0;
export const walletCalls = { records: 0, total: 0 };

export function walletFake(req: IncomingMessage, res: ServerResponse) {
  const send = (status: number, obj: unknown, headers: Record<string, string> = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(obj)); };
  walletCalls.total++;
  const auth = String(req.headers.authorization ?? '');
  if (auth === 'Bearer wallet-sync') return send(409, { error: 'initial sync in progress' });
  const audit = auth === 'Bearer wallet-audit' || auth === 'Bearer wallet-pausa';
  const v3pages = auth === 'Bearer wallet-v3-pagine' || auth === 'Bearer wallet-v3-pagine11';
  // «…pagine11»: fra le due pagine Wallet toglie 11 vecchi pagamenti già letti, più della sovrapposizione (caso 293).
  const gone = (id: unknown) => auth === 'Bearer wallet-v3-pagine11' ? Number(String(id).slice(2)) >= 40 && Number(String(id).slice(2)) <= 50 : id === 'p-050';
  // «wallet-v3-verso» e «wallet-v3-verso2»: gli stessi dati di «wallet-v3», ma nel secondo la spesa «Fornitore B» è
  // diventata un'entrata in Wallet (un rimborso corretto a mano). Due chiavi invece di un contatore di letture, perché
  // anche «Prepara» legge i movimenti (13 dic 2026).
  // «wallet-v3-cambio»: gli stessi dati di «wallet-v3», ma l'incasso in dollari ha un controvalore corretto a mano in
  // Wallet (70 € → 90 €): stesso importo in valuta, solo il cambio diverso (audit del 13 dic 2026, blocco 12).
  const fxed = auth === 'Bearer wallet-v3-cambio';
  // «wallet-v3-conto»: l'incasso in dollari è stato spostato in Wallet sul conto in dollari di Singapore.
  const moveAcc = auth === 'Bearer wallet-v3-conto';
  // «wallet-v3-meta»: la spesa «Fornitore B» in Wallet e' stata corretta da 100 a 50 $ (audit del 19 dic 2026).
  const halved = auth === 'Bearer wallet-v3-meta';
  const flip = auth === 'Bearer wallet-v3-verso' || auth === 'Bearer wallet-v3-verso2' || fxed || moveAcc || halved;
  const flipped = auth === 'Bearer wallet-v3-verso2';
  const resume = auth === 'Bearer wallet-ripresa';
  const moved = auth === 'Bearer wallet-mosso';
  const pairs = auth === 'Bearer wallet-giri' || auth === 'Bearer wallet-giri2';
  const milli = auth === 'Bearer wallet-milli';
  const v3 = auth === 'Bearer wallet-v3' || v3pages || flip;
  if (auth !== 'Bearer wallet-ok' && auth !== 'Bearer wallet-lento' && !audit && !v3 && !resume && !moved && !pairs && !milli) return send(401, { error: 'unauthorized' });
  const url = new URL(req.url ?? '/', 'http://x');
  const path = url.pathname.replace(/^\/wallet\/v1\/api/, '');
  const limit = Math.min(Number(url.searchParams.get('limit') ?? 30), 200);
  const offset = Number(url.searchParams.get('offset') ?? 0);
  const pageOf = <T>(items: T[], key: string) => {
    const slice = items.slice(offset, offset + limit);
    return send(200, { [key]: slice, limit, offset, ...(offset + limit < items.length ? { nextOffset: offset + limit } : {}),
      ...(url.searchParams.get('withTotal') === 'true' ? { total: items.length } : {}) });
  };
  // "wallet-pausa": alla seconda lettura dei conti (i saldi finali) Wallet chiede una pausa, poi risponde.
  if (path === '/accounts' && auth === 'Bearer wallet-pausa' && pauseHits++ === 1) return send(429, { error: 'rate limit' }, { 'Retry-After': '1' });
  // Con «…verso2» la spesa da 100 $ e' diventata un'entrata, quindi il conto in Wallet vale 200 $: senza, il saldo
  // dichiarato non mostrerebbe la differenza che l'allineamento nasconderebbe nell'apertura (audit del 18 dic 2026).
  // Con «…meta» la spesa vale 50 $ e il conto 50 $; con «…conto» l'incasso e' su un altro conto e questo vale −100 $.
  const usd = flipped ? 200 : halved ? 50 : moveAcc ? -100 : 0;
  const v3accounts = usd ? V3.accounts.map((a) => (a.id === 'v3-usd' ? { ...a, balance: { currentBalance: usd, currencyCode: 'USD' } } : a)) : V3.accounts;
  if (path === '/accounts') return pageOf(milli ? MILLI.accounts : pairs ? PAIRS.accounts : moved ? MOVED.accounts : resume ? RESUME.accounts : v3 ? v3accounts : auth === 'Bearer wallet-pausa' ? AUDIT.accounts.slice(0, 2) : audit ? AUDIT.accounts : WALLET.accounts, 'accounts');
  if (path === '/categories') return pageOf(WALLET.categories, 'categories');
  if (path === '/labels') return pageOf(WALLET.labels, 'labels');
  if (path === '/records') {
    walletCalls.records++;
    if (auth === 'Bearer wallet-lento' && offset > 0 && slowHits++ === 0) return send(429, { error: 'rate limit' }, { 'Retry-After': '1' });
    const filters = url.searchParams.getAll('recordDate');
    // Come l'API vera: senza filtro sulla data solo gli ultimi 3 mesi.
    const conds = filters.length ? filters : [`gte.${new Date(Date.now() - 92 * 86400_000).toISOString()}`];
    if (v3pages && offset > 0) { pagesServed++; removedFor.add(auth); }
    // La lista si muove durante la rilettura: dalla quarta pagina intera la spesa da 80 € ha una data nuova.
    const movedNow = moved && limit > 1 && movedPages++ >= 3;
    let items = (milli ? MILLI.records : pairs ? PAIRS.records(auth === 'Bearer wallet-giri2') : moveAcc ? V3.records.map((r) => (r.id === 'v3-incasso' ? { ...r, accountId: 'v3-sgd' } : r))
      : fxed ? V3.records.map((r) => (r.id === 'v3-incasso' ? { ...r, convertedAmount: { value: 90, currencyCode: 'EUR' } } : r))
      : moved ? MOVED.records.map((r) => (r.id === 'mv-119' && movedNow ? { ...r, recordDate: new Date(Date.UTC(2026, 0, 6, 12)).toISOString() } : r))
      .sort((a, b) => String(a.recordDate).localeCompare(String(b.recordDate))) : resume ? RESUME.records : flip ? V3.records.map((r) => (r.id === 'v3-saldo'
      ? { ...r, recordType: flipped ? 'income' : 'expense', amount: { value: flipped ? 100 : halved ? -50 : -100, currencyCode: 'USD' },
        convertedAmount: { value: flipped ? 90 : halved ? -45 : -90, currencyCode: 'EUR' },
        category: { id: flipped ? 'wc-rimborsi' : 'wc-rest', name: flipped ? 'Rimborsi' : 'Ristoranti' } }
      // L'incasso, nella seconda chiave, in Wallet è stato legato a un giroconto: stesso importo, tipo diverso.
      : r.id === 'v3-incasso' && flipped ? { ...r, transfer: { transferId: 'v3-tr', type: 'paired' } }
      : r)) : v3pages ? V3_PAGES.filter((r) => !(gone(r.id) && (offset > 0 || removedFor.has(auth)))) : v3 ? V3.records : audit ? AUDIT.records as Array<Record<string, unknown>> : WALLET.records).filter((r) => conds.every((f) => {
      const [op, v] = [f.slice(0, f.indexOf('.')), f.slice(f.indexOf('.') + 1)];
      const d = String(r.recordDate);
      return op === 'gte' ? d >= v : op === 'lt' ? d < v : op === 'lte' ? d <= v : op === 'gt' ? d > v : true;
    }));
    if ((url.searchParams.get('sortBy') ?? '-recordDate') === '-recordDate') items = [...items].reverse();
    return pageOf(items, 'records');
  }
  return send(404, { error: 'not found' });
}
