// Coda offline, copia provvisoria e backup nel browser (casi 01-11 dell'audit del 30 nov 2026).
// Niente browser vero: localStorage, fetch e finestra sono finti, il codice è quello dell'app.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class Mem {
  data = new Map<string, string>();
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { this.data.set(k, String(v)); }
  removeItem(k: string) { this.data.delete(k); }
  clear() { this.data.clear(); }
}
const storage = () => {
  const m = new Mem();
  return new Proxy(m, {
    ownKeys: (t) => [...t.data.keys()],
    getOwnPropertyDescriptor: (t, k) => (t.data.has(String(k)) ? { enumerable: true, configurable: true, value: t.data.get(String(k)) } : undefined),
  });
};

type Handler = (path: string, init: RequestInit) => { status: number; body: unknown };
let handler: Handler = () => ({ status: 599, body: {} });
const calls: Array<{ path: string; body: any }> = [];

beforeEach(() => {
  vi.resetModules();
  calls.length = 0;
  vi.stubGlobal('localStorage', storage());
  vi.stubGlobal('sessionStorage', storage());
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal('navigator', {});
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const path = String(url).replace(/^\/api/, '');
    if (path.startsWith('/sync')) return new Response('{}', { status: 503, headers: { 'content-type': 'application/json' } });
    calls.push({ path, body: init.body ? JSON.parse(String(init.body)) : null });
    const r = handler(path, init);
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
  });
});
afterEach(() => vi.unstubAllGlobals());

const item = (id: string, json: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ client_id: id, json, at: '2026-11-30T10:00:00Z', ...extra });

describe('coda delle spese in attesa', () => {
  it('01 · un 401 durante il reinvio non toglie la spesa; parte una volta sola rientrando nello stesso account', async () => {
    const ob = await import('../../src/outbox');
    ob.setOutboxOwner('usr_a');
    await ob.enqueue(item('c12', { type: 'expense', amount: 12, currency: 'EUR' }));
    await ob.enqueue(item('c7', { type: 'expense', amount: 7, currency: 'EUR' }));
    handler = () => ({ status: 401, body: { error: 'Sessione scaduta' } });
    expect(await ob.flushOutbox()).toBe(0);
    expect(ob.pending().map((p) => p.client_id)).toEqual(['c12', 'c7']);
    // Rientrato come un altro account (es. un ospite nuovo): le spese non partono lì.
    ob.setOutboxOwner('usr_ospite');
    handler = () => ({ status: 201, body: { id: 'tx' } });
    const before = calls.length;
    expect(await ob.flushOutbox()).toBe(0);
    expect(calls.length).toBe(before);
    expect(ob.outboxState().others).toHaveLength(2);
    // Di nuovo nel proprio account: partono, con il loro client_id.
    ob.setOutboxOwner('usr_a');
    expect(await ob.flushOutbox()).toBe(2);
    expect(calls.filter((c) => c.path === '/transactions').slice(-2).map((c) => c.body.client_id)).toEqual(['c12', 'c7']);
    expect(ob.pending()).toEqual([]);
  });
  it('01 · le voci delle versioni precedenti (senza proprietario) restano dell’account attivo', async () => {
    localStorage.setItem('ledgy-outbox', JSON.stringify([item('vecchia', { type: 'expense', amount: 5, currency: 'EUR' })]));
    const ob = await import('../../src/outbox');
    expect(await ob.flushOutbox()).toBe(0); // nessun account attivo: non parte
    expect(ob.pending()).toHaveLength(1);
    ob.setOutboxOwner('usr_a');
    handler = () => ({ status: 201, body: { id: 'tx' } });
    expect(await ob.flushOutbox()).toBe(1);
  });
  it('02 · una spesa rifiutata resta da correggere e il successo di un’altra non la copre', async () => {
    const ob = await import('../../src/outbox');
    ob.setOutboxOwner('usr_a');
    await ob.enqueue(item('rifiutata', { type: 'expense', amount: 9, currency: 'EUR', category_id: 'cat_tolta' }));
    await ob.enqueue(item('buona', { type: 'expense', amount: 4, currency: 'EUR' }));
    handler = (_p, init) => (JSON.parse(String(init.body)).client_id === 'rifiutata' ? { status: 400, body: { error: 'Categoria non valida' } } : { status: 201, body: { id: 'tx' } });
    const msgs: string[] = [];
    expect(await ob.flushOutbox((m) => msgs.push(m))).toBe(1);
    const s = ob.outboxState();
    expect(s.rejected.map((p) => [p.client_id, p.rejected])).toEqual([['rifiutata', 'Categoria non valida']]);
    expect(s.waiting).toEqual([]);
    expect(msgs[0]).toContain('ancora sul telefono');
    // Non riparte da sola; corretta (stesso codice) torna in coda e parte.
    expect(await ob.flushOutbox()).toBe(0);
    await ob.enqueue({ ...s.rejected[0], json: { ...s.rejected[0].json, category_id: 'cat_buona' } });
    handler = () => ({ status: 201, body: { id: 'tx' } });
    expect(await ob.flushOutbox()).toBe(1);
    expect(calls.at(-1)!.body).toMatchObject({ client_id: 'rifiutata', category_id: 'cat_buona' });
  });
  it('P06 · lo svuotamento toglie 500 spese in coda con una sola scrittura', async () => {
    const ob = await import('../../src/outbox');
    ob.setOutboxOwner('usr_a');
    const ids = Array.from({ length: 500 }, (_, i) => `c${i}`);
    localStorage.setItem('ledgy-outbox', JSON.stringify(ids.map((id) => item(id, { type: 'expense', amount: 1, currency: 'EUR' }, { owner: 'usr_a' }))));
    const writes = vi.spyOn(localStorage, 'setItem');
    const removes = vi.spyOn(localStorage, 'removeItem');
    expect(await ob.dropMany(ids.slice(0, 499))).toBe(true);
    expect(ob.pending().map((p) => p.client_id)).toEqual(['c499']);
    expect(writes.mock.calls.length + removes.mock.calls.length).toBe(1);
  });
  it('memoria piena: «Elimina» non può segnare la voce (si allungherebbe), allora la toglie e la spesa non riparte (audit del 10 dic, secondo giro)', async () => {
    const ob = await import('../../src/outbox');
    ob.setOutboxOwner('usr_a');
    await ob.enqueue(item('piena', { type: 'expense', amount: 6, currency: 'EUR' }));
    // Il telefono non accetta più niente di più lungo di quello che c'è già.
    const write = localStorage.setItem.bind(localStorage);
    vi.spyOn(localStorage, 'setItem').mockImplementation((k: string, v: string) => {
      if (v.length > (localStorage.getItem(k) ?? '').length) throw new Error('QuotaExceededError');
      write(k, v);
    });
    expect(await ob.markDropped('piena')).toBe(true);
    expect(ob.pending()).toEqual([]);
    handler = () => ({ status: 201, body: { id: 'tx' } });
    expect(await ob.flushOutbox()).toBe(0);
    expect(calls).toEqual([]);
  });
  it('10 · l’avviso chiama le entrate «entrate» e un insieme misto «movimenti»', async () => {
    const { waitingLabel } = await import('../../src/outbox');
    const inc = item('e', { type: 'income', amount: 1 });
    const exp = item('s', { type: 'expense', amount: 1 });
    expect(waitingLabel([inc])).toBe('1 entrata in attesa');
    expect(waitingLabel([exp, exp])).toBe('2 spese in attesa');
    expect(waitingLabel([inc, exp])).toBe('2 movimenti in attesa');
  });
});

describe('righe provvisorie della copia', () => {
  it('04 · se il movimento confermato è già nella copia, la spesa in coda non si conta due volte', async () => {
    const { provisionalRows } = await import('../../src/pendingRows');
    const p = item('c20', { type: 'expense', amount: 20, currency: 'EUR' });
    expect(provisionalRows([p], {}, [])).toHaveLength(1);
    expect(provisionalRows([p], {}, [{ id: 'tx_1', external_id: 'app:c20', deleted_at: null }])).toEqual([]);
  });
  // Audit del 12 dic 2026: eliminando il movimento vero (risposta del POST persa, voce ancora in coda) la riga
  // provvisoria tornava a vivere e continuava a pesare su saldo, statistiche e budget.
  it('un movimento eliminato conta comunque come arrivato al server: la riga provvisoria non torna', async () => {
    const { provisionalRows } = await import('../../src/pendingRows');
    const p = item('c21', { type: 'expense', amount: 17, currency: 'EUR' });
    expect(provisionalRows([p], {}, [{ id: 'tx_1', external_id: 'app:c21', deleted_at: '2026-12-12T08:00:00Z' }])).toEqual([]);
  });
  it('09 · la spesa in coda tiene il cambio visto al salvataggio, come il server', async () => {
    const { provisionalRows } = await import('../../src/pendingRows');
    const [r] = provisionalRows([item('s', { type: 'expense', amount: 10, currency: 'SGD' }, { rate: 0.65 })], {}, []);
    expect(r.amount_eur).toBe(-6500);
    expect(r.fx_rate).toBe(0.65);
  });
});

describe('backup e ripristino', () => {
  it('A4 riesamina il backup se arriva una modifica dopo il confronto', async () => {
    const { exportBackup, previewRestore, PreviewChanged, importBackup } = await import('../../src/backup');
    const rows = [{ id: 'tx_1', note: 'A' }, { id: 'tx_2' }, { id: 'tx_3' }];
    handler = path => ({ status: 200, body: { rows: path.includes('table=transactions') ? rows : [], next: null } });
    const current = await exportBackup();
    const file = { ...current, tables: { ...current.tables, transactions: [{ id: 'tx_1', note: 'B' }, { id: 'tx_2' }, { id: 'tx_4' }] } };
    expect(previewRestore(file, current)).toMatchObject({ added: 1, unchanged: 1, modified: 1, removed: [{ id: 'tx_3' }] });
    const hidden = { ...file, tables: { ...file.tables, transactions: [{ id: 'tx_1', duplicate_of: 'tx_2' }, { id: 'tx_2' }] } };
    expect(previewRestore(hidden, current)).toMatchObject({ modified: 1, hidden: [{ id: 'tx_1', note: 'A' }] });
    rows.push({ id: 'tx_5' });
    await expect(importBackup(file, 'replace', undefined, current)).rejects.toBeInstanceOf(PreviewChanged);
    expect(calls.some(c => c.path.includes('/backup/import'))).toBe(false);
  });
  it('06 · l’esportazione non usa risposte vecchie: con una pagina in errore si ferma', async () => {
    const { exportBackup } = await import('../../src/backup');
    const page = (rows: unknown[]) => ({ status: 200, body: { rows, next: null } });
    handler = (p) => page(p.includes('table=transactions') ? [{ id: 'tx_1' }] : []);
    expect((await exportBackup()).tables.transactions).toEqual([{ id: 'tx_1' }]);
    // La seconda volta la pagina dei movimenti risponde 503: niente file con la copia di prima.
    handler = (p) => (p.includes('table=transactions') ? { status: 503, body: { error: 'Database occupato' } } : page([]));
    await expect(exportBackup()).rejects.toThrow('Database occupato');
  });
  it('07 · il ripristino si ferma se i dati attuali sono incompleti e controlla gli id alla fine', async () => {
    const { runRestore, restoreGaps, RestoreNotStarted } = await import('../../shared/restore');
    const b = { format: 'ledgy-backup', version: 1, tables: { accounts: [], categories: [], transactions: [{ id: 'tx_a' }] } };
    const post = vi.fn(async () => ({ removed: 0, inserted: 0 })) as any;
    await expect(runRestore(b, { format: 'ledgy-backup', version: 1, tables: { accounts: [], categories: [] } }, post)).rejects.toBeInstanceOf(RestoreNotStarted);
    expect(post).not.toHaveBeenCalled();
    expect(restoreGaps(b, { ...b, tables: { ...b.tables, transactions: [{ id: 'tx_a' }, { id: 'tx_b' }] } })).toEqual({ missing: [], extra: ['tx_b'], concurrent: [] });
    const reread = async () => ({ ...b, tables: { ...b.tables, transactions: [{ id: 'tx_a' }, { id: 'tx_b' }] } });
    const now = { ...b, tables: { ...b.tables, transactions: [{ id: 'tx_a' }, { id: 'tx_b' }] } };
    await expect(runRestore(b, now, post, () => {}, reread)).rejects.toThrow('Ripristino incompleto');
  });
  it('08 · un file senza la tabella dei movimenti non si usa; le tabelle nuove mancanti valgono vuote', async () => {
    const { parseBackup } = await import('../../src/backup');
    const base = { format: 'ledgy-backup', version: 1, exported_at: 'x' };
    expect(() => parseBackup(JSON.stringify({ ...base, tables: { accounts: [], categories: [] } }))).toThrow('manca movimenti');
    const ok = parseBackup(JSON.stringify({ ...base, tables: { accounts: [], categories: [], transactions: [] } }));
    expect(ok.tables.transactions).toEqual([]);
    expect(ok.tables.merchant_aliases).toEqual([]);
  });
  it('163 · un vecchio backup con una spesa il cui conto non è nel file si rifiuta prima di scrivere', async () => {
    const { parseBackup } = await import('../../src/backup');
    const base = { format: 'ledgy-backup', version: 1, exported_at: 'x' };
    const tables = { accounts: [{ id: 'acc_a', name: 'Banca' }], categories: [], transactions: [{ id: 'tx_1', amount: -75_000, account_id: 'acc_nuovo' }] };
    expect(() => parseBackup(JSON.stringify({ ...base, tables }))).toThrow('Backup incompleto');
    // Una spesa già eliminata che punta a un conto tolto non blocca il file.
    const ok = parseBackup(JSON.stringify({ ...base, tables: { ...tables, transactions: [{ id: 'tx_1', amount: -75_000, account_id: 'acc_nuovo', deleted_at: 'x' }] } }));
    expect(ok.tables.transactions).toHaveLength(1);
  });
  it('196 · l’etichetta di una spesa eliminata non fa rifiutare il backup', async () => {
    const { parseBackup } = await import('../../src/backup');
    const base = { format: 'ledgy-backup', version: 1, exported_at: 'x' };
    const tables = {
      accounts: [{ id: 'acc_a', name: 'Banca', initial_balance: 100_000 }], categories: [], labels: [{ id: 'lab_1', name: 'Bar' }],
      transactions: [{ id: 'tx_12', amount: -12_000, account_id: 'acc_a' }, { id: 'tx_8', amount: -8_000, account_id: 'acc_a', deleted_at: 'x' }],
      transaction_labels: [{ transaction_id: 'tx_8', label_id: 'lab_1' }],
    };
    expect(parseBackup(JSON.stringify({ ...base, tables })).tables.transactions).toHaveLength(2);
    // Un'etichetta che manca davvero per una spesa viva resta un errore.
    expect(() => parseBackup(JSON.stringify({ ...base, tables: { ...tables, labels: [], transaction_labels: [{ transaction_id: 'tx_12', label_id: 'lab_x' }] } }))).toThrow('Backup incompleto');
  });
});

describe('CSV dei movimenti', () => {
  it('18 · senza cambio la colonna importo_eur è vuota; uno zero arrotondato resta 0.00', async () => {
    const { backupToCsv } = await import('../../src/backup');
    const tx = (id: string, amount: number, currency: string, amount_eur: number, fx_rate: number | null) => ({ id, occurred_at: `2026-11-2${id}`, occurred_utc: `2026-11-2${id}`, type: 'expense', amount, currency, amount_eur, fx_rate });
    const csv = backupToCsv({ format: 'ledgy-backup', version: 1, exported_at: 'x', tables: { categories: [], accounts: [], labels: [], transaction_labels: [], transactions: [tx('1', -500_000_000, 'VND', 0, null), tx('2', -10_000, 'IDR', 0, 0.00005)] } } as any);
    const rows = csv.split('\n').slice(1).map((l) => l.split(';'));
    expect(rows[0][5]).toBe('');
    expect(rows[1][5]).toBe('0.00');
  });
});

describe('CSV e doppioni', () => {
  it('109 · dal CSV si ricostruiscono dettaglio e totale contato: il possibile doppione è indicato', async () => {
    const { backupToCsv } = await import('../../src/backup');
    const tx = (id: string, dup: string | null) => ({ id, occurred_at: '2026-11-20', occurred_utc: `2026-11-20T0${id}`, type: 'expense', amount: -1250, currency: 'EUR', amount_eur: -1250, fx_rate: 1, status: dup ? 'review' : 'confirmed', duplicate_of: dup });
    const csv = backupToCsv({ format: 'ledgy-backup', version: 1, exported_at: 'x', tables: { categories: [], accounts: [], labels: [], transaction_labels: [], transactions: [tx('1', null), tx('2', null), tx('3', '1')] } } as any);
    const [head, ...lines] = csv.split('\n').map((l) => l.split(';'));
    const col = (n: string) => head.indexOf(n);
    const counted = lines.filter((r) => r[col('nei_totali')] === 'sì').reduce((a, r) => a + Number(r[col('importo_eur')]), 0);
    expect(counted).toBeCloseTo(-2.5);
    expect(lines.find((r) => r[col('id')] === '3')![col('doppione_di')]).toBe('1');
  });
});

describe('backup letto mentre un altro telefono scrive', () => {
  it('88 · la spesa senza il suo conto fa rileggere; se resta incoerente il backup si ferma', async () => {
    const { exportBackup } = await import('../../src/backup');
    let round = 0;
    const page = (rows: unknown[]) => ({ status: 200, body: { rows, next: null } });
    // Primo giro: i conti si leggono prima che l'altro telefono crei «Altro dispositivo», i movimenti dopo. Si contano le
    // letture dei conti: le impostazioni si rileggono anche a fine giro (tabelle fuori dal registro, D06).
    handler = (p) => {
      if (p.includes('table=accounts')) round++;
      if (p.includes('table=accounts')) return page(round === 1 ? [{ id: 'acc_1' }] : [{ id: 'acc_1' }, { id: 'acc_altro' }]);
      if (p.includes('table=transactions')) return page([{ id: 'tx_8', account_id: 'acc_altro' }]);
      return page([]);
    };
    const b = await exportBackup();
    expect(round).toBe(2);
    expect(b.tables.accounts.map((a) => a.id)).toContain('acc_altro');
    handler = (p) => (p.includes('table=transactions') ? page([{ id: 'tx_8', account_id: 'acc_sparito' }]) : page([]));
    await expect(exportBackup()).rejects.toThrow('i dati sono cambiati durante la copia');
  });
});

describe('modifiche fatte senza rete', () => {
  it.each([true, false])('A2 il conflitto si ferma, scelgo il testo del telefono = %s', async local => {
    const ob = await import('../../src/outbox');
    ob.setOutboxOwner('usr_a');
    await ob.queueEdit('tx_x', { note: 'Viaggio', merchant: 'Bar' }, { note: 'A', merchant: null });
    handler = () => ({ status: 200, body: { conflicts: { note: 'Vacanza' } } });
    expect(await ob.flushEdits()).toBe(0);
    expect(ob.editsHere()[0].patch).toEqual({ note: 'Viaggio' });
    expect(await ob.flushEdits()).toBe(0);
    expect(calls.filter(c => c.path === '/transactions/tx_x')).toHaveLength(1);
    const pending = ob.editsHere()[0];
    ob.setOutboxOwner('usr_b');
    expect(ob.editsHere()).toHaveLength(0);
    await ob.resolveField(pending, 'note', true);
    ob.setOutboxOwner('usr_a');
    expect(ob.editsHere()[0].conflicts).toEqual({ note: 'Vacanza' });
    await ob.resolveField(ob.editsHere()[0], 'note', local);
    handler = () => ({ status: 200, body: { ok: true } });
    expect(await ob.flushEdits()).toBe(local ? 1 : 0);
    if (local) expect(calls.at(-1)?.body).toEqual({ note: 'Viaggio', if_unchanged: { note: 'Vacanza' } });
    expect(ob.editsHere()).toHaveLength(0);
    expect(ob.recentReceipts()).toHaveLength(local ? 1 : 0);
    ob.setOutboxOwner('usr_b');
    expect(ob.recentReceipts()).toHaveLength(0);
  });
  it('96 · la nota scritta offline resta sul telefono, si rilegge e parte una volta sola', async () => {
    const ob = await import('../../src/outbox');
    ob.setOutboxOwner('usr_a');
    expect(await ob.queueEdit('tx_1', { note: 'Nota scritta in viaggio' })).toBe(true);
    expect(ob.editFor('tx_1')).toEqual({ note: 'Nota scritta in viaggio' });
    handler = () => ({ status: 599, body: { error: 'Server non raggiungibile' } });
    expect(await ob.flushEdits()).toBe(0);
    expect(ob.pendingEdits()).toHaveLength(1);
    handler = () => ({ status: 200, body: { ok: true } });
    expect(await ob.flushEdits()).toBe(1);
    expect(calls.filter((c) => c.path === '/transactions/tx_1').map((c) => c.body)).toEqual([{ note: 'Nota scritta in viaggio' }, { note: 'Nota scritta in viaggio' }]);
    expect(ob.pendingEdits()).toEqual([]);
    expect(await ob.flushEdits()).toBe(0);
  });
  // Audit del 12 dic 2026: la spesa segnata come eliminata resta in coda per mandare la DELETE, ma la sua modifica
  // non serve più: restava in attesa per sempre e poi faceva partire un PUT rifiutato, con un avviso inutile.
  it('la modifica di una spesa poi eliminata si scarta invece di restare in coda', async () => {
    const ob = await import('../../src/outbox');
    ob.setOutboxOwner('usr_a');
    ob.enqueue(item('c-del', { type: 'expense', amount: 5, currency: 'EUR' }));
    expect(await ob.queueEdit('attesa-c-del', { note: 'Scritta senza rete' })).toBe(true);
    await ob.markDropped('c-del');
    expect(await ob.flushEdits()).toBe(0);
    expect(ob.pendingEdits()).toEqual([]);
    expect(calls.filter((c) => c.path.includes('c-del'))).toEqual([]);
  });
  it('un salvataggio riuscito supera la modifica più vecchia rimasta in coda, che non riparte dopo (audit del 10 dic, secondo giro)', async () => {
    const ob = await import('../../src/outbox');
    const { api } = await import('../../src/api');
    ob.setOutboxOwner('usr_a');
    // Rete instabile: nota «A» e negozio scritti senza rete restano in coda.
    await ob.queueEdit('tx_1', { note: 'A', merchant: 'Bar Roma' });
    handler = () => ({ status: 200, body: { ok: true } });
    // La nota corretta in «AB» arriva al server: «A» non deve più partire, il negozio sì.
    await api('/transactions/tx_1', { method: 'PUT', json: { note: 'AB' } });
    expect(ob.editFor('tx_1')).toEqual({ merchant: 'Bar Roma' });
    // Mentre un salvataggio del negozio è in viaggio, uno più nuovo fallisce e va in coda: quello resta e parte dopo.
    const slow = api('/transactions/tx_1', { method: 'PUT', json: { merchant: 'Bar Roma Centro' } });
    await ob.queueEdit('tx_1', { merchant: 'Bar Roma Centro Storico' });
    await slow;
    expect(ob.editFor('tx_1')).toEqual({ merchant: 'Bar Roma Centro Storico' });
    expect(await ob.flushEdits()).toBe(1);
    expect(calls.filter((c) => c.path === '/transactions/tx_1').map((c) => c.body)).toEqual([{ note: 'AB' }, { merchant: 'Bar Roma Centro' }, { merchant: 'Bar Roma Centro Storico' }]);
    expect(ob.pendingEdits()).toEqual([]);
  });
  // Audit del 13 dic 2026: il PUT di una modifica scritta senza rete può arrivare al server dopo una modifica più
  // recente fatta online, e la riscriveva. Ora porta con sé il valore che il telefono aveva sotto gli occhi.
  it('la modifica scritta senza rete dice al server da quale valore partiva', async () => {
    const ob = await import('../../src/outbox');
    ob.setOutboxOwner('usr_a');
    await ob.queueEdit('tx_1', { merchant: 'Seconda in attesa' }, { merchant: 'Palestra' });
    await ob.queueEdit('tx_1', { merchant: 'Seconda in attesa 2' }, { merchant: 'Seconda in attesa' });
    handler = () => ({ status: 200, body: { ok: true } });
    expect(await ob.flushEdits()).toBe(1);
    // Il valore di partenza resta quello della prima modifica, non quello intermedio scritto sul telefono.
    expect(calls.filter((c) => c.path === '/transactions/tx_1').map((c) => c.body))
      .toEqual([{ merchant: 'Seconda in attesa 2', if_unchanged: { merchant: 'Palestra' } }]);
  });
  it('D25 · due schede che salvano insieme senza rete tengono tutte e due le modifiche (audit del 10 dic)', async () => {
    const ob = await import('../../src/outbox');
    ob.setOutboxOwner('usr_a');
    // Blocco fra schede finto, come navigator.locks: una richiesta parte quando la precedente è finita.
    let tail: Promise<unknown> = Promise.resolve();
    const locks = { request: (_name: string, fn: () => unknown) => { const run = tail.then(fn); tail = run.catch(() => {}); return run; } };
    vi.stubGlobal('navigator', { locks });
    // L'altra scheda ha letto la lista e scrive la sua nota mentre tiene il blocco.
    let release = () => {};
    const other = locks.request('ledgy-edits', async () => {
      const list = ob.pendingEdits();
      await new Promise<void>((r) => { release = r; });
      localStorage.setItem('ledgy-edits', JSON.stringify([...list, { id: 'tx_b', patch: { note: 'B' }, owner: 'usr_a', at: 'x' }]));
    });
    await new Promise((r) => setTimeout(r, 0));
    const mine = ob.queueEdit('tx_a', { note: 'A' });
    release();
    await Promise.all([other, mine]);
    expect(ob.pendingEdits().map((e) => e.id).sort()).toEqual(['tx_a', 'tx_b']);
  });
});

describe('audit del 12 dic di Codex', () => {
  // S8: «Elimina» toccato mentre la spesa è ancora in viaggio. Arrivata la risposta, la voce usciva dalla coda con il
  // suo segno «da eliminare» e la DELETE non partiva più: la spesa restava sul server.
  it('S8 la spesa segnata come eliminata mentre è in viaggio resta in coda per la DELETE', async () => {
    const ob = await import('../../src/outbox');
    ob.setOutboxOwner('usr_a');
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      const path = String(url).replace(/^\/api/, '');
      if (path.startsWith('/sync')) return new Response('{}', { status: 503, headers: { 'content-type': 'application/json' } });
      calls.push({ path, body: init.body ? JSON.parse(String(init.body)) : null });
      if (path === '/transactions' && init.method === 'POST') await gate;
      return new Response(JSON.stringify({ id: 'tx9' }), { status: 201, headers: { 'content-type': 'application/json' } });
    });
    expect(await ob.saveNow(item('c9', { type: 'expense', amount: 9, currency: 'EUR' }))).toBe(true);
    expect(await ob.markDropped('c9')).toBe(true);
    open();
    await ob.whenSent('c9');
    expect(ob.pending().map((p) => [p.client_id, p.drop])).toEqual([['c9', true]]);
  });

  // S9: l'elenco delle modifiche si leggeva una volta sola. Mentre la prima era in viaggio, il salvataggio online del
  // valore giusto toglieva la sua dalla coda, ma quella già letta partiva lo stesso e riscriveva il valore vecchio.
  it('S9 una modifica superata mentre la coda parte non riscrive il valore vecchio', async () => {
    const ob = await import('../../src/outbox');
    const { api } = await import('../../src/api');
    ob.setOutboxOwner('usr_a');
    await ob.queueEdit('tx_1', { note: 'A' });
    await ob.queueEdit('tx_2', { merchant: 'Bar Vecchio' });
    let once = true;
    handler = () => ({ status: 200, body: { ok: true } });
    const base = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      const path = String(url).replace(/^\/api/, '');
      if (path === '/transactions/tx_1' && once) {
        once = false;
        await api('/transactions/tx_2', { method: 'PUT', json: { merchant: 'Bar Nuovo' } });
      }
      return base(url, init);
    });
    expect(await ob.flushEdits()).toBe(1);
    expect(calls.filter((c) => c.path === '/transactions/tx_2').map((c) => c.body)).toEqual([{ merchant: 'Bar Nuovo' }]);
    expect(ob.pendingEdits()).toEqual([]);
  });
});

describe('backup a pagine con modifiche in corso', () => {
  // Il server dice se l'account ha scritto qualcosa dopo il segno (`moved`); le tabelle fuori dal registro si rileggono.
  it.each([
    ['162 · quote riunite fra due pagine dei movimenti', 'transactions'],
    ['D06 · regola rinominata e preferito aggiunto, che il registro non segue (audit del 10 dic)', 'rules'],
  ])('%s: il backup rilegge e tiene lo stato di dopo', async (_name, table) => {
    const { exportBackup } = await import('../../src/backup');
    let changedAt = 0;
    let reads = 0;
    const page = (rows: unknown[], next: number | null = null) => ({ status: 200, body: { rows, next } });
    handler = (p) => {
      if (p === '/backup/stamp') return { status: 200, body: { stamp: 7 } };
      if (p.startsWith('/backup/stamp?since=')) return { status: 200, body: { stamp: 9, moved: table === 'transactions' && changedAt === reads } };
      if (p.includes('table=settings')) reads++;
      if (table === 'transactions' && p.includes('table=transactions')) {
        // Primo giro: pagina 1 con la quota da 60; prima della pagina 2 l'altro telefono riunisce (la quota da 40 sparisce).
        if (reads === 1 && p.includes('after=0')) { changedAt = 1; return page([{ id: 'q1', amount_eur: -60_000 }], 1); }
        if (reads === 1) return page([]);
        return page([{ id: 'q1', amount_eur: -100_000 }]);
      }
      if (table === 'rules' && p.includes('table=rules')) return page([{ id: 'r1', name: reads === 1 ? 'Grab' : 'Grab Bike' }]);
      // La regola è stata letta col nome vecchio; il preferito arriva dopo il cambio.
      if (table === 'rules' && p.includes('table=favorites')) return page([{ id: 'f1' }]);
      return page([]);
    };
    const b = await exportBackup();
    if (table === 'transactions') {
      // Primo giro, secondo giro e rilettura delle tabelle fuori registro.
      expect(reads).toBe(3);
      expect(b.tables.transactions.reduce((a, t) => a + Number(t.amount_eur), 0)).toBe(-100_000);
    } else {
      // Primo giro, rilettura delle tabelle fuori registro (nome diverso), secondo giro, rilettura uguale.
      expect(reads).toBe(4);
      expect(b.tables.rules).toEqual([{ id: 'r1', name: 'Grab Bike' }]);
    }
  });
});

describe('prima copia sul telefono', () => {
  it('234 · spesa riunita da un altro telefono fra due pagine: la copia ha €100, non la quota da €60', async () => {
    await import('../../src/api'); // ordine di caricamento dell'app (api → localcopy)
    const lc = await import('../../src/localcopy');
    const tx = (id: string, amount: number, group: string | null) => ({ id, user_id: 'usr_a', type: 'expense', account_id: 'acc_1', amount, currency: 'EUR', amount_eur: amount,
      occurred_at: '2026-11-20 10:00:00', occurred_utc: '2026-11-20T02:00:00Z', status: 'confirmed', split_group: group, deleted_at: null, duplicate_of: null, merchant: 'Cena' });
    handler = (p) => {
      if (p.startsWith('/sync?since=0')) return { status: 200, body: { cursor: 5, reset: true, changes: {}, removed: {}, user_id: 'usr_a', settings: {}, rates: {} } };
      // La pagina dei movimenti è letta dopo la riunione: la quota da €40 non c'è più, quella da €60 è ancora vecchia
      // perché la sua pagina era stata letta prima.
      if (p.includes('/sync/full') && p.includes('table=transactions')) return { status: 200, body: { rows: [tx('tx_60', -60_000, 'g1')], next: null } };
      // Righe valide: il conto c'è, nessun riferimento mancante.
      if (p.includes('/sync/full') && p.includes('table=accounts')) return { status: 200, body: { rows: [{ id: 'acc_1', user_id: 'usr_a', name: 'Banca', currency: 'EUR', initial_balance: 1_000_000, archived: 0 }], next: null } };
      if (p.includes('/sync/full')) return { status: 200, body: { rows: [], next: null } };
      if (p.startsWith('/sync?since=5')) return { status: 200, body: { cursor: 9, changes: { transactions: [tx('tx_60', -100_000, null)] }, removed: { transactions: ['tx_40'] }, user_id: 'usr_a', settings: {}, rates: {} } };
      return { status: 200, body: { cursor: 9, changes: {}, removed: {}, user_id: 'usr_a', settings: {}, rates: {} } };
    };
    // Qui la sincronizzazione risponde (le altre prove la tengono spenta).
    vi.stubGlobal('fetch', async (url: string) => {
      const r = handler(String(url).replace(/^\/api/, ''), {});
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
    });
    await lc.sync();
    const rows = (lc.localGet('/transactions?limit=50') as any).items;
    expect(rows.map((t: any) => t.amount)).toEqual([-100_000]);
  });
});

describe('nota scritta senza rete su una spesa in attesa', () => {
  it('235 · la modifica aspetta la spesa e poi parte per il suo codice', async () => {
    const ob = await import('../../src/outbox');
    ob.setOutboxOwner('usr_a');
    localStorage.setItem('ledgy-outbox', JSON.stringify([item('c235', { amount: 12, currency: 'EUR', merchant: 'Bar' }, { owner: 'usr_a' })]));
    expect(await ob.queueEdit('attesa-c235', { note: 'Colazione con Marco' })).toBe(true);
    handler = () => ({ status: 200, body: { ok: true } });
    expect(await ob.flushEdits()).toBe(0); // la spesa è ancora sul telefono: la nota non parte prima di lei
    expect(ob.pendingEdits()).toHaveLength(1);
    localStorage.removeItem('ledgy-outbox'); // spesa arrivata
    expect(await ob.flushEdits()).toBe(1);
    expect(calls.map((c) => c.path)).toEqual(['/transactions/attesa-c235']);
  });
});

describe('ripristino con modifiche in attesa', () => {
  it('245 · «Sostituisci» non parte finché una nota scritta senza rete è sul telefono', async () => {
    const ob = await import('../../src/outbox');
    const { importBackup } = await import('../../src/backup');
    ob.setOutboxOwner('usr_a');
    await ob.queueEdit('tx_1', { note: 'B' });
    handler = () => ({ status: 200, body: { rows: [], next: null } });
    await expect(importBackup({ format: 'ledgy-backup', version: 1, exported_at: 'x', tables: {} } as any, 'replace')).rejects.toThrow('fatte senza rete ancora da inviare');
    expect(calls.filter((c) => c.path.startsWith('/backup/import'))).toEqual([]);
  });
  it('303 · la modifica in coda di un altro profilo non ferma il ripristino di questo', async () => {
    const ob = await import('../../src/outbox');
    const { importBackup } = await import('../../src/backup');
    ob.setOutboxOwner('usr_a');
    await ob.queueEdit('tx_a', { note: 'di A' });
    ob.setOutboxOwner('usr_b');
    handler = () => ({ status: 200, body: { rows: [], next: null } });
    const err = await importBackup({ format: 'ledgy-backup', version: 1, exported_at: 'x', tables: {} } as any, 'replace').catch((e: Error) => e);
    expect(String((err as Error | undefined)?.message ?? '')).not.toContain('fatte senza rete');
    expect(ob.pendingEdits()).toHaveLength(1); // resta per A
  });
});

describe('modifica fallita che nessuna schermata gestisce', () => {
  // Interruttori, «Elimina», «Rinomina»: la richiesta rifiutata restava una promessa senza gestore e il tocco non diceva niente.
  it.each([
    ['una modifica rifiutata si dice', 'PUT', 400, 'Non riuscito: Fuso non valido'],
    ['una lettura fallita ha già il suo avviso', 'GET', 400, null],
    ['con la sessione scaduta l’app porta all’accesso', 'PUT', 401, null],
  ])('%s', async (_name, method, status, shown) => {
    const { api, unhandledMessage } = await import('../../src/api');
    handler = () => ({ status, body: { error: 'Fuso non valido' } });
    const failure = await api('/settings', method === 'GET' ? { fresh: true } : { method, json: { timezone: 'x' } }).catch((e) => e);
    expect(unhandledMessage(failure)).toBe(shown);
  });
});

describe('pagina aperta senza rete (audit del 13 dic 2026, blocco 15)', () => {
  it('la lettura fallita si rifà da sola quando il server torna, una volta sola', async () => {
    const { api, retryWhenOnline } = await import('../../src/api');
    let broken = true;
    let again = 0;
    retryWhenOnline(() => broken, () => { again++; });
    // Schermata mai aperta prima: niente copia da mostrare, la lettura fallisce.
    handler = () => ({ status: 503, body: {} });
    await expect(api('/merchants')).rejects.toThrow();
    expect(again).toBe(0);
    // Torna la rete: una richiesta riuscita riporta il server «raggiungibile» e la schermata rilegge.
    handler = () => ({ status: 200, body: { ok: true } });
    await api('/bootstrap');
    expect(again).toBe(1);
    // Niente cicli: altre letture riuscite non fanno ripartire nulla.
    broken = false;
    await api('/bootstrap');
    expect(again).toBe(1);
  });
});

describe('risposta interrotta a metà (22 dic 2026)', () => {
  it('una lettura con il corpo tagliato vale «server non raggiungibile» e tiene la copia di prima', async () => {
    const { api } = await import('../../src/api');
    handler = () => ({ status: 200, body: { items: [{ id: 'r1' }] } });
    expect(await api('/rules')).toEqual({ items: [{ id: 'r1' }] });
    vi.stubGlobal('fetch', async () => new Response('{"items": [{"id"', { status: 200, headers: { 'content-type': 'application/json' } }));
    expect(await api('/rules')).toEqual({ items: [{ id: 'r1' }] });
    await expect(api('/mai-vista')).rejects.toMatchObject({ status: 599 });
  });
});

describe('elenchi che sa solo il server (23 dic 2026)', () => {
  it('si aprono con l’ultima risposta vista, mai con quella di prima di una modifica', async () => {
    const { api, lastSeen } = await import('../../src/api');
    handler = () => ({ status: 200, body: { items: [{ id: 'r1', name: 'Prima' }] } });
    expect(lastSeen('/rules')).toBeUndefined();
    await api('/rules');
    expect(lastSeen('/rules')).toEqual({ items: [{ id: 'r1', name: 'Prima' }] });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 1000 });
    await api('/rules/r1', { method: 'PUT', json: { name: 'Dopo' }, background: true });
    expect(lastSeen('/rules')).toBeUndefined();
    vi.setSystemTime(Date.now() + 1000);
    handler = () => ({ status: 200, body: { items: [{ id: 'r1', name: 'Dopo' }] } });
    await api('/rules');
    expect(lastSeen('/rules')).toEqual({ items: [{ id: 'r1', name: 'Dopo' }] });
    vi.useRealTimers();
  });
});
