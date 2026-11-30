// Regressioni della terza verifica del 30 nov / 1 dic 2026 (casi 196-232, docs/verifica-196-232.md).
// Dati sintetici su Worker e D1 locali, cambi fissi (IDR 0,00005, SGD 0,7, USD 0,9, AED 0,25; CHF, VND e CNY senza cambio).
import { describe, expect, it } from 'vitest';
import { BASE, balances, Client, guest, items, phone } from './helpers';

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

// Backup come lo fa l'app: tutte le tabelle a pagine; «Aggiungi» manda le righe a blocchi con le mappe degli id.
const exportFile = async (c: Client) => {
  const { RESTORE_ORDER } = await import('../../shared/restore');
  const tables: Record<string, any[]> = {};
  for (const t of RESTORE_ORDER) {
    tables[t] = [];
    for (let after = 0; ;) {
      const r = (await c.get(`/api/backup/export?table=${t}&after=${after}&limit=1000`)).json;
      tables[t].push(...r.rows);
      if (r.next == null) break;
      after = r.next;
    }
  }
  return { format: 'ledgy-backup', version: 1, exported_at: new Date().toISOString(), tables };
};
const addFile = async (c: Client, b: { tables: Record<string, any[]> }) => {
  const { RESTORE_ORDER } = await import('../../shared/restore');
  expect((await c.post('/api/backup/import/begin', { mode: 'merge', format: 'ledgy-backup', version: 1 })).status).toBe(200);
  const maps: Record<string, Record<string, string>> = {};
  for (const table of RESTORE_ORDER) {
    const rows = b.tables[table] ?? [];
    for (let i = 0; i < rows.length; i += 200) {
      const r = await c.post('/api/backup/import/chunk', { mode: 'merge', table, rows: rows.slice(i, i + 200), maps });
      expect(r.status).toBe(200);
      if (r.json.map) maps[table] = { ...(maps[table] ?? {}), ...r.json.map };
    }
  }
};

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
