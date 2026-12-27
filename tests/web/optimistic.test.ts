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
/** La sincronizzazione non arriva al server (rete caduta dopo una risposta). */
let syncDown: boolean;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const tick = () => new Promise((ok) => setTimeout(ok, 0));

beforeEach(() => {
  vi.resetModules();
  rows = [tx('tx_a', -10_000), tx('tx_b', -25_000, { merchant: 'Cena' }), tx('tx_idr', -200_000_000, { currency: 'IDR', amount_eur: -10_000, fx_rate: 0.00005, merchant: 'Warung' })];
  changed = [];
  cursor = 5;
  paths = [];
  hold = null;
  syncDown = false;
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
      if (syncDown) return json(503, { error: 'giù' });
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

describe('spesa nuova da Aggiungi, mostrata subito (saveNow)', () => {
  const spesa = (id: string) => ({ client_id: id, at: '2026-12-08T02:00:00Z', json: { type: 'expense', amount: 7, currency: 'EUR', merchant: 'Gelato', category_id: 'cat_food', account_id: 'acc_1', note: null, occurred_at: '2026-12-08T10:00:00+08:00' } });
  async function begin() {
    const s = await start();
    const ob = await import('../../src/outbox');
    ob.setOutboxOwner('usr_a');
    hold = { release() {} };
    const seen: string[] = [];
    const hooks = { saved: (r: any) => seen.push(`saved:${JSON.stringify(r)}`), rejected: (m: string) => seen.push(`rejected:${m}`), waiting: (e: boolean) => seen.push(`waiting:${e}`) };
    return { s, ob, seen, hooks };
  }

  it('la riga provvisoria è nella copia prima della risposta; poi quella del server la sostituisce, contata una volta', async () => {
    const { s, ob, seen, hooks } = await begin();
    answer = (path, method, body) => {
      const real = tx('tx_new', -7_000, { merchant: 'Gelato', external_id: `app:${body.client_id}`, occurred_at: body.occurred_at });
      rows.push(real);
      changed.push(real);
      return { status: 201, body: { id: 'tx_new' } };
    };
    expect(await ob.saveNow(spesa('c1'), hooks)).toBe(true);
    // Il server non ha ancora risposto: la spesa è già nell'elenco, nel saldo e nel dettaglio, e non è «in attesa».
    expect(s.row('attesa-c1')).toMatchObject({ amount: -7_000, merchant: 'Gelato' });
    expect(s.balance()).toBe(1_000_000 - 45_000 - 7_000);
    expect(await s.api<any>('/transactions/attesa-c1')).toMatchObject({ id: 'attesa-c1', amount: -7_000 });
    expect(ob.outboxState().waiting).toEqual([]);
    expect(ob.isSending('c1')).toBe(true);
    await tick();
    hold!.release();
    expect(await ob.whenSent('c1')).toBe('tx_new');
    expect(seen).toEqual(['saved:{"id":"tx_new"}']);
    expect(s.list().map((t) => t.id).filter((id) => id === 'tx_new' || id === 'attesa-c1')).toEqual(['tx_new']);
    expect(s.balance()).toBe(1_000_000 - 45_000 - 7_000);
    expect(ob.pending()).toEqual([]);
    // Il dettaglio aperto sulla riga provvisoria passa al movimento vero, dalla copia, senza chiedere al server.
    paths.length = 0;
    expect(await s.api<any>('/transactions/attesa-c1')).toMatchObject({ id: 'tx_new' });
    expect(paths).toEqual([]);
  });

  it.each([
    ['rifiutata (400): resta sul telefono da correggere', 400, { error: 'Categoria non valida' }, 'rejected:Categoria non valida', true],
    ['server giù (503): resta in coda e riparte da sola', 503, { error: 'Server non raggiungibile' }, 'waiting:false', true],
    ['sessione scaduta (401): resta in coda', 401, { error: 'Sessione scaduta' }, 'waiting:true', true],
    ['scartata dallo svuotamento: sparisce', 200, { discarded: true }, 'saved:{"discarded":true}', false],
  ])('%s', async (_name, status, body, said, stays) => {
    const { s, ob, seen, hooks } = await begin();
    answer = () => ({ status, body });
    expect(await ob.saveNow(spesa('c2'), hooks)).toBe(true);
    expect(s.row('attesa-c2')).toBeTruthy();
    await tick();
    hold!.release();
    expect(await ob.whenSent('c2')).toBeNull();
    expect(seen).toEqual([said]);
    expect(ob.pending().map((p) => p.client_id)).toEqual(stays ? ['c2'] : []);
    // Con 401 la copia del telefono si cancella (si rientra nell'account): la spesa resta solo nella coda.
    if (status !== 401) expect(!!s.row('attesa-c2')).toBe(stays);
    if (status === 400) expect(ob.outboxState().rejected.map((p) => p.rejected)).toEqual(['Categoria non valida']);
    if (status === 503) expect(ob.outboxState().waiting.map((p) => p.client_id)).toEqual(['c2']);
  });
});

describe('la coda e ciò che si vede (audit del 20 dic 2026)', () => {
  const spesa = (id: string) => ({ client_id: id, at: '2026-12-08T02:00:00Z', json: { type: 'expense', amount: 7, currency: 'EUR', merchant: 'Gelato', category_id: 'cat_food', account_id: 'acc_1', note: null, occurred_at: '2026-12-08T10:00:00+08:00' } });
  const saldo = 1_000_000 - 45_000;

  // B1: il server ha registrato la spesa ma la rete cade prima della sincronizzazione. La voce usciva dalla coda e la riga
  // provvisoria con lei: saldo ed elenco tornavano a prima della spesa finché la rete non tornava.
  it('registrata dal server ma non ancora nella copia: resta nel saldo, fuori dalla coda, e poi si conta una volta', async () => {
    const s = await start();
    const ob = await import('../../src/outbox');
    ob.setOutboxOwner('usr_a');
    answer = (_p, _m, body) => {
      const real = tx('tx_new', -7_000, { merchant: 'Gelato', external_id: `app:${body.client_id}` });
      rows.push(real); changed.push(real); syncDown = true;
      return { status: 201, body: { id: 'tx_new' } };
    };
    await ob.saveNow(spesa('c1'));
    expect(await ob.whenSent('c1')).toBe('tx_new');
    expect([ob.pending().length, s.balance(), !!s.row('attesa-c1')]).toEqual([0, saldo - 7_000, true]);
    syncDown = false;
    await s.lc.sync();
    expect([ob.sentHere().length, s.balance(), !!s.row('attesa-c1'), !!s.row('tx_new')]).toEqual([0, saldo - 7_000, false, true]);
  });

  // B3: un 200 col corpo tagliato non è né un salvataggio né uno scarto; la voce usciva dalla coda con «bilancio svuotato».
  it('risposta 200 senza id né scarto: la spesa resta in coda e riparte con lo stesso codice', async () => {
    const s = await start();
    const ob = await import('../../src/outbox');
    ob.setOutboxOwner('usr_a');
    const seen: string[] = [];
    answer = () => ({ status: 200, body: {} });
    await ob.saveNow(spesa('c3'), { saved: () => seen.push('saved'), waiting: () => seen.push('waiting') });
    expect(await ob.whenSent('c3')).toBeNull();
    expect([seen, ob.outboxState().waiting.map((p) => p.client_id), !!s.row('attesa-c3')]).toEqual([['waiting'], ['c3'], true]);
  });

  // B2: «Scarta» toglieva la voce e avvisava solo la barra in alto; la Home restava col saldo di prima fino alla ricarica.
  it('una voce tolta dalla coda fa ridisegnare le schermate', async () => {
    const s = await start();
    const ob = await import('../../src/outbox');
    ob.setOutboxOwner('usr_a');
    await ob.enqueue(spesa('c4'));
    let drawn = 0;
    const off = s.lc.onLocalChange(() => { drawn++; });
    await ob.dropPending('c4');
    off();
    expect([drawn > 0, s.balance()]).toEqual([true, saldo]);
  });
});

describe('spesa in attesa che parte dalla coda (audit dell’8 dic sera, A11)', () => {
  // Registrata: `whenSent` dà il movimento, così «Elimina» toglie quello e non solo la voce (A11). In ogni caso, quando chi
  // aspettava la risposta riparte (`settleSending`: la correzione del saldo) la coda dice già com'è andata. Prima no: col
  // blocco fra schede la coda si riscrive un giro dopo, e la spesa registrata risultava ancora sul telefono (audit del
  // 10 dic, secondo giro).
  it.each([
    ['registrata: «Elimina» toglie il movimento registrato, non solo la voce', 201, 'tx_q', []],
    ['rifiutata: è già da correggere, non più in viaggio', 400, null, [['c9', 'Categoria non valida']]],
  ])('mentre flushOutbox la manda, chi aspetta la risposta trova poi la coda a posto · %s', async (_name, status, id, left) => {
    const s = await start();
    void s;
    // Come nel browser: il blocco fra schede arriva un giro dopo la richiesta, mai nello stesso istante.
    let tail: Promise<unknown> = Promise.resolve();
    vi.stubGlobal('navigator', { locks: { request: (_n: string, fn: () => unknown) => { const run = tail.then(tick).then(fn); tail = run.catch(() => {}); return run; } } });
    const ob = await import('../../src/outbox');
    ob.setOutboxOwner('usr_a');
    await ob.enqueue({ client_id: 'c9', at: '2026-12-08T02:00:00Z', owner: 'usr_a', json: { type: 'expense', amount: 7, currency: 'EUR', merchant: 'Gelato', occurred_at: '2026-12-08T10:00:00+08:00' } });
    answer = (_p, _m, body) => {
      if (!id) return { status, body: { error: 'Categoria non valida' } };
      const real = tx(id, -7_000, { merchant: 'Gelato', external_id: `app:${body.client_id}` });
      rows.push(real);
      changed.push(real);
      return { status, body: { id } };
    };
    const still = () => {};
    hold = { release: still };
    const flushing = ob.flushOutbox();
    while (!ob.isSending('c9') || hold.release === still) await tick(); // la richiesta è davvero partita
    // In viaggio non è «in attesa», ma è ancora sul telefono: correzione del saldo e svuotamento la contano
    // e la correzione aspetta la risposta (audit del 10 dic, D24 e D26).
    expect(ob.outboxState().waiting).toEqual([]);
    expect(ob.heldHere().map((p) => p.client_id)).toEqual(['c9']);
    const sent = ob.whenSent('c9');
    const settled = ob.settleSending();
    hold.release();
    await settled;
    expect(ob.isSending('c9')).toBe(false);
    expect(ob.heldHere().map((p) => [p.client_id, p.rejected])).toEqual(left);
    expect(await sent).toBe(id);
    expect(await flushing).toBe(id ? 1 : 0);
  });
});

describe('«Elimina» su una spesa la cui risposta si è persa (audit del 10 dic, D03)', () => {
  it('resta un’eliminazione in sospeso: la riga sparisce subito e al ritorno del server parte una DELETE, non il POST', async () => {
    const s = await start();
    const ob = await import('../../src/outbox');
    ob.setOutboxOwner('usr_a');
    // Il server scrive la spesa ma la risposta non arriva (per il telefono è come un server giù).
    answer = (_p, method, body) => {
      if (method === 'POST') { const real = tx('tx_persa', -17_000, { external_id: `app:${body.client_id}` }); rows.push(real); changed.push(real); }
      return { status: 503, body: { error: 'Server non raggiungibile' } };
    };
    expect(await ob.saveNow({ client_id: 'c-persa', at: '2026-12-08T02:00:00Z', json: { type: 'expense', amount: 17, currency: 'EUR', merchant: 'Bar', occurred_at: '2026-12-08T10:00:00+08:00' } })).toBe(true);
    expect(await ob.whenSent('c-persa')).toBeNull();
    expect(await ob.markDropped('c-persa')).toBe(true);
    expect(ob.outboxState()).toMatchObject({ waiting: [], dropping: [expect.objectContaining({ client_id: 'c-persa' })] });
    expect(s.row('attesa-c-persa')).toBeUndefined();
    answer = () => ({ status: 200, body: { ok: true } });
    paths.length = 0;
    await ob.flushOutbox();
    expect(paths.filter((p) => !p.includes('/sync'))).toEqual(['DELETE /transactions/attesa-c-persa']);
    expect(ob.pending()).toEqual([]);
  });
  it('una spesa rifiutata dal server non è sul server: «Elimina» la toglie e basta', async () => {
    await start();
    const ob = await import('../../src/outbox');
    ob.setOutboxOwner('usr_a');
    await ob.enqueue({ client_id: 'c-rif', at: '2026-12-08T02:00:00Z', json: { type: 'expense', amount: 5, currency: 'EUR' } });
    answer = () => ({ status: 400, body: { error: 'Categoria non valida' } });
    await ob.flushOutbox();
    expect(await ob.markDropped('c-rif')).toBe(true);
    expect(ob.pending()).toEqual([]);
  });
});

describe('eliminare l’originale di un possibile doppione (audit dell’8 dic sera, A10)', () => {
  it('la copia perde solo «Possibile doppione»: gli altri motivi restano, come sul server', async () => {
    const { deleteTx } = await import('../../src/optimistic');
    const txs = new Map<string, any>([['tx_a', tx('tx_a', -15_000)],
      ['tx_b', tx('tx_b', -1_500_000, { duplicate_of: 'tx_a', status: 'review', review_reason: 'Possibile doppione · Separatore ambiguo' })]]);
    deleteTx('tx_a').apply(txs as never, new Map() as never);
    expect(txs.get('tx_b')).toMatchObject({ duplicate_of: null, review_reason: 'Separatore ambiguo · Il movimento di cui sembrava un doppione è stato eliminato' });
  });
});

describe('coda delle spese e notifiche: audit Fable medio del 9 dic', () => {
  it('una spesa in attesa eliminata mentre partono le altre non parte più', async () => {
    await start();
    const ob = await import('../../src/outbox');
    ob.setOutboxOwner('usr_a');
    for (const id of ['c1', 'c2']) {
      await ob.enqueue({ client_id: id, at: '2026-12-09T02:00:00Z', owner: 'usr_a', json: { type: 'expense', amount: 7, currency: 'EUR', merchant: id, occurred_at: '2026-12-09T10:00:00+08:00' } });
    }
    const posted: string[] = [];
    answer = (p, m, body) => { if (m === 'POST' && p === '/transactions') posted.push(body.client_id); return { status: 201, body: { id: `tx_${body.client_id}` } }; };
    hold = { release() {} };
    const flushing = ob.flushOutbox();
    await tick();
    expect(ob.isSending('c1')).toBe(true);
    ob.dropPending('c2'); // «Elimina» nel dettaglio provvisorio di c2, ancora solo sul telefono
    const h = hold;
    hold = null;
    h.release();
    await flushing;
    expect(posted).toEqual(['c1']);
  });
  it('dopo un accesso l’iscrizione alle notifiche del browser passa all’account nuovo', async () => {
    vi.stubGlobal('navigator', { serviceWorker: { getRegistration: async () => ({ pushManager: { getSubscription: async () => ({ endpoint: 'https://web.push.apple.com/abc' }) } }) } });
    const { api } = await import('../../src/api');
    answer = () => ({ status: 200, body: { ok: true } });
    await api('/login', { method: 'POST', json: { email: 'a@b.c', password: 'x' } });
    await tick();
    await tick();
    expect(paths).toContain('POST /push/subscribe');
  });
});
