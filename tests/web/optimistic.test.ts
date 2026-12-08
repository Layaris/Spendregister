// Modifiche mostrate subito (src/optimistic.ts, 8 dic 2026): la copia sul telefono cambia al tocco, non dopo la risposta
// del server e la sincronizzazione; se il server rifiuta torna com'era. Server finto, codice dell'app vero.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const tx = (id: string, amount: number, extra: Record<string, unknown> = {}) => ({
  id, user_id: 'usr_a', type: amount > 0 ? 'income' : 'expense', account_id: 'acc_1', amount, currency: 'EUR', amount_eur: amount, fx_rate: 1,
  occurred_at: '2026-12-01T10:00:00+08:00', occurred_utc: '2026-12-01T02:00:00.000Z', created_at: '2026-12-01T02:00:00Z', status: 'confirmed', category_id: 'cat_food',
  nature: 'need', merchant: 'Bar', note: null, card: null, split_group: null, transfer_group: null, deleted_at: null, duplicate_of: null, review_reason: null, review_choices: null, ...extra,
});
const base = { user_id: 'usr_a', settings: {}, rates: { IDR: 0.00005 }, account: { email: null }, devices: [], today: '2026-12-08' };

/** Stato del server finto: le righe cambiate si consegnano alla prossima sincronizzazione. */
let rows: Array<Record<string, any>>;
let changed: Array<Record<string, any>>;
let cursor: number;
let paths: string[];
/** La risposta alla prossima scrittura resta ferma finché la prova non la lascia andare. */
let hold: { release: () => void } | null;
let answer: (path: string, method: string, body: any) => { status: number; body: unknown };

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const tick = () => new Promise((ok) => setTimeout(ok, 0));

beforeEach(() => {
  vi.resetModules();
  rows = [tx('tx_a', -10_000), tx('tx_b', -25_000, { merchant: 'Cena' }), tx('tx_idr', -200_000_000, { currency: 'IDR', amount_eur: -10_000, fx_rate: 0.00005, merchant: 'Warung' })];
  changed = [];
  cursor = 5;
  paths = [];
  hold = null;
  answer = () => ({ status: 200, body: { ok: true } });
  const mem = new Map<string, string>();
  const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } };
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', storage);
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal('navigator', {});
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const path = String(url).replace(/^\/api/, '');
    const method = init.method ?? 'GET';
    paths.push(`${method} ${path}`);
    if (path.startsWith('/sync/full')) {
      const table = new URL(`http://x${path}`).searchParams.get('table');
      const all: Record<string, unknown[]> = {
        transactions: rows,
        accounts: [{ id: 'acc_1', user_id: 'usr_a', name: 'Banca', currency: 'EUR', initial_balance: 1_000_000, archived: 0, position: 0 }],
        categories: [{ id: 'cat_food', name: 'Cibo', kind: 'expense', nature: 'need', parent_id: null, archived: 0, position: 0 }, { id: 'cat_fun', name: 'Svago', kind: 'expense', nature: 'want', parent_id: null, archived: 0, position: 1 }],
      };
      return json(200, { rows: all[table ?? ''] ?? [], next: null });
    }
    if (path.startsWith('/sync?since=0')) return json(200, { ...base, cursor, reset: true, changes: {}, removed: {} });
    if (path.startsWith('/sync')) {
      const out = changed;
      changed = [];
      if (out.length) cursor++;
      return json(200, { ...base, cursor, changes: out.length ? { transactions: out } : {}, removed: {} });
    }
    if (method !== 'GET' && hold) await new Promise<void>((ok) => { hold!.release = ok; });
    const r = answer(path, method, init.body ? JSON.parse(String(init.body)) : null);
    return json(r.status, r.body);
  });
});
afterEach(() => vi.unstubAllGlobals());

async function start() {
  const { api } = await import('../../src/api');
  const lc = await import('../../src/localcopy');
  const op = await import('../../src/optimistic');
  await lc.sync();
  const list = () => (lc.localGet('/transactions?limit=50') as any).items as Array<Record<string, any>>;
  const balance = () => (lc.localGet('/bootstrap') as any).accounts[0].balance as number;
  const row = (id: string) => list().find((t) => t.id === id);
  /** Il server salva la riga e la consegnerà alla prossima sincronizzazione. */
  const serverSet = (id: string, patch: Record<string, unknown>) => { const r = { ...rows.find((t) => t.id === id)!, ...patch }; rows = rows.map((t) => (t.id === id ? r : t)); changed.push(r); };
  return { api, lc, op, list, balance, row, serverSet };
}

describe('modifiche mostrate subito', () => {
  it('eliminare: elenco e saldo cambiano prima della risposta del server; poi vale la riga del server', async () => {
    const s = await start();
    expect(s.balance()).toBe(1_000_000 - 45_000);
    hold = { release() {} };
    answer = () => { s.serverSet('tx_a', { deleted_at: '2026-12-08T10:00:00Z' }); return { status: 200, body: { ok: true } }; };
    let emitted = 0;
    s.lc.onLocalChange(() => emitted++);
    const done = s.api('/transactions/tx_a', { method: 'DELETE', optimistic: s.op.deleteTx('tx_a') });
    // Il server non ha ancora risposto: la schermata è già stata avvisata e non mostra più il movimento.
    expect(emitted).toBe(1);
    expect(s.list().map((t) => t.id)).not.toContain('tx_a');
    expect(s.balance()).toBe(1_000_000 - 35_000);
    await tick();
    hold.release();
    await done;
    expect(s.list().map((t) => t.id)).not.toContain('tx_a');
    expect(s.lc.touched('tx_a')).toBe(false); // la copia ha la riga del server: il ritocco non serve più
  });

  it.each([
    ['eliminazione', (s: any) => s.api('/transactions/tx_a', { method: 'DELETE', optimistic: s.op.deleteTx('tx_a') })],
    ['modifica', (s: any) => s.api('/transactions/tx_a', { method: 'PUT', json: { amount: 99 }, optimistic: s.op.editTx('tx_a', { amount: 99 }) })],
  ])('%s rifiutata dal server: la copia torna com’era e l’errore arriva a chi ha chiesto', async (_name, send) => {
    const s = await start();
    hold = { release() {} };
    answer = () => ({ status: 409, body: { error: 'Il movimento è cambiato nel frattempo: riaprilo e riprova' } });
    const done = send(s);
    expect(s.balance()).not.toBe(1_000_000 - 45_000);
    await tick();
    hold.release();
    await expect(done).rejects.toMatchObject({ status: 409, write: true });
    expect(s.row('tx_a')).toMatchObject({ amount: -10_000, deleted_at: null });
    expect(s.balance()).toBe(1_000_000 - 45_000);
    expect(s.lc.touched('tx_a')).toBe(false);
  });

  it('modificare: valori come li calcolerà il server (segno, controvalore col cambio del movimento, natura della categoria)', async () => {
    const s = await start();
    hold = { release() {} };
    void s.api('/transactions/tx_idr', { method: 'PUT', json: { amount: 300000, category_id: 'cat_fun', note: 'Con Marco' }, optimistic: s.op.editTx('tx_idr', { amount: 300000, category_id: 'cat_fun', note: 'Con Marco' }) });
    expect(s.row('tx_idr')).toMatchObject({ amount: -300_000_000, amount_eur: -15_000, category_id: 'cat_fun', nature: 'want', note: 'Con Marco' });
    void s.api('/transactions/tx_b', { method: 'PUT', json: { type: 'income' }, optimistic: s.op.editTx('tx_b', { type: 'income' }) });
    expect(s.row('tx_b')).toMatchObject({ type: 'income', amount: 25_000, amount_eur: 25_000 });
    expect(s.balance()).toBe(1_000_000 - 10_000 + 25_000 - 15_000);
    // Niente che il telefono sappia anticipare (etichette nuove): nessun ritocco.
    expect(s.op.editTx('tx_a', { labels: ['Viaggio'] })).toBeNull();
  });

  it('una sincronizzazione partita prima della risposta non riporta il valore vecchio; il dettaglio si legge dalla copia', async () => {
    const s = await start();
    hold = { release() {} };
    answer = () => { s.serverSet('tx_a', { category_id: 'cat_fun', nature: 'want', updated_at: 'dopo' }); return { status: 200, body: { ok: true } }; };
    const done = s.api('/transactions/tx_a', { method: 'PUT', json: { category_id: 'cat_fun' }, optimistic: s.op.editTx('tx_a', { category_id: 'cat_fun' }) });
    // Giro di sincronizzazione in mezzo (es. il minuto che scade): il server non ha ancora la modifica.
    await s.lc.sync();
    expect(s.row('tx_a')!.category_id).toBe('cat_fun');
    // Il dettaglio non va al server, che risponderebbe ancora con la categoria di prima.
    paths.length = 0;
    expect(await s.api<any>('/transactions/tx_a')).toMatchObject({ id: 'tx_a', category_id: 'cat_fun' });
    expect(paths).toEqual([]);
    hold.release();
    await done;
    expect(s.lc.touched('tx_a')).toBe(false);
    expect(s.row('tx_a')).toMatchObject({ category_id: 'cat_fun', updated_at: 'dopo' });
  });

  it('da rivedere: conferma, doppione unito o tenuto spariscono subito dall’elenco', async () => {
    rows.push(tx('tx_r', -7_000, { status: 'review', category_id: null, nature: null, review_reason: 'Categoria da scegliere' }), tx('tx_d', -25_000, { status: 'review', duplicate_of: 'tx_b', review_reason: 'Possibile doppione' }),
      tx('tx_d2', -10_000, { status: 'review', duplicate_of: 'tx_a', review_reason: 'Possibile doppione' }));
    const s = await start();
    const review = () => (s.lc.localGet('/transactions?status=review&limit=200') as any).items.map((t: any) => t.id).sort();
    expect(review()).toEqual(['tx_d', 'tx_d2', 'tx_r']);
    hold = { release() {} };
    void s.api('/transactions/tx_r/confirm', { method: 'POST', json: { category_id: 'cat_fun' }, optimistic: s.op.confirmTx('tx_r', 'cat_fun') });
    expect(s.row('tx_r')).toMatchObject({ status: 'confirmed', category_id: 'cat_fun', nature: 'want', review_reason: null });
    void s.api('/transactions/tx_d/merge', { method: 'POST', optimistic: s.op.mergeTx('tx_d') });
    void s.api('/transactions/tx_d2/not-duplicate', { method: 'POST', optimistic: s.op.keepTx('tx_d2') });
    expect(review()).toEqual([]);
    expect(s.row('tx_d2')).toMatchObject({ status: 'confirmed', duplicate_of: null });
    // Il doppione tenuto ora conta nel saldo, quello unito no.
    expect(s.balance()).toBe(1_000_000 - 45_000 - 7_000 - 10_000);
  });
});
