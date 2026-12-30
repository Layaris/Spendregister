// Regressioni della seconda verifica del 30 novembre 2026 (casi 161-195, rapporto «verifica dopo le 160 correzioni»).
// Dati sintetici su Worker e D1 locali, cambi fissi (IDR 0,00005, SGD 0,7, USD 0,9, AED 0,25; CHF e VND senza cambio).
import { describe, expect, it } from 'vitest';
import { RESTORE_ORDER, rollbackTarget, runRestore } from '../../shared/restore';
import { BASE, balances, Client, guest, items, own, phone } from './helpers';

export const exportAll = async (c: Client) => {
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
const poster = (c: Client, onChunk?: (table: string) => Promise<void>) => (async (path: string, json: any) => {
  if (onChunk && path === '/backup/import/chunk') await onChunk(json.table);
  const r = await c.post(`/api${path}`, json);
  if (r.status !== 200) throw new Error(r.json?.error ?? `HTTP ${r.status}`);
  return r.json;
}) as any;
const balanceOf = async (c: Client, id: string) => (await c.get('/api/bootstrap')).json.accounts.find((a: any) => a.id === id)?.balance;
void BASE; void own; void phone;

describe('verifica 30 nov · backup e ripristino', () => {
  it('161 · un acquisto confermato da un altro telefono durante «Sostituisci» resta, e anche l’annullamento lo conserva', async () => {
    const c = await guest();
    const acc = (await c.post('/api/accounts', { name: 'Banca', currency: 'EUR', initial_balance: 100 })).json.id;
    const tx = (await c.post('/api/transactions', { amount: 4, currency: 'EUR', merchant: 'Prima spesa', account_id: acc, occurred_at: '2026-11-05 12:00:00' })).json.id;
    const file = await exportAll(c);
    await c.put(`/api/transactions/${tx}`, { amount: 12 });
    const current = await exportAll(c);
    let concurrent = '';
    const post = poster(c, async (table) => {
      if (table === 'transactions' && !concurrent) {
        concurrent = (await c.post('/api/transactions', { amount: 19.5, currency: 'EUR', merchant: 'Secondo telefono', account_id: acc })).json.id;
      }
    });
    await runRestore(file as any, current as any, post, () => {}, () => exportAll(c) as any);
    expect((await c.get(`/api/transactions/${concurrent}`)).status).toBe(200);
    expect(await balanceOf(c, acc)).toBe(100_000 - 4_000 - 19_500);
    // Annullamento (es. errore a metà): lo stato di prima più l'acquisto nuovo.
    const now = await exportAll(c);
    await runRestore(rollbackTarget(current as any, file as any, now as any), now as any, poster(c));
    expect((await c.get(`/api/transactions/${concurrent}`)).status).toBe(200);
    expect(await balanceOf(c, acc)).toBe(100_000 - 12_000 - 19_500);
  });
});

describe('verifica 30 nov · segno delle modifiche per il backup', () => {
  it('162 · riunire le quote di una spesa cambia il segno letto dal backup', async () => {
    const c = await guest();
    const id = (await c.post('/api/transactions', { amount: 100, currency: 'EUR', merchant: 'Divisa', occurred_at: '2026-11-20 10:00:00' })).json.id;
    await c.post(`/api/transactions/${id}/split`, { parts: [{ amount: 60 }, { amount: 40 }] });
    const s0 = (await c.get('/api/backup/stamp')).json.stamp;
    // Un altro bilancio che scrive non conta; e la modifica di questo resta vista anche dopo molte scritture altrui
    // (audit del 10 dic, D06: prima il segno guardava solo le ultime 5.000 righe di tutti).
    const other = await guest();
    await other.post('/api/transactions', { amount: 5, currency: 'EUR', merchant: 'Altro bilancio', occurred_at: '2026-11-20 10:00:00' });
    expect((await c.get(`/api/backup/stamp?since=${s0}`)).json.moved).toBe(false);
    await c.post(`/api/transactions/${id}/unsplit`);
    await other.post('/api/transactions', { amount: 6, currency: 'EUR', merchant: 'Altro bilancio', occurred_at: '2026-11-20 11:00:00' });
    expect((await c.get(`/api/backup/stamp?since=${s0}`)).json.moved).toBe(true);
    expect((await c.get('/api/backup/stamp?since=-1')).status).toBe(400);
  });
});

describe('verifica 30 nov · giroconti e cambi nelle modifiche', () => {
  const atm = async (c: Client) => {
    const url = await phone(c);
    const banca = (await c.post('/api/accounts', { name: 'Banca', currency: 'EUR', initial_balance: 800 })).json.id;
    await c.post(url, { title: 'Nuova banca', text: 'Cash withdrawal 100.00 EUR ATM CENTRO', ref: `atm-${Math.random()}` });
    const legs = (await items(c)).filter((t) => t.type === 'transfer');
    const out = legs.find((t) => t.amount < 0);
    const inn = legs.find((t) => t.amount > 0);
    await c.put(`/api/transactions/${out.id}`, { account_id: banca });
    return { out: out.id as string, inn: inn.id as string };
  };
  it('168 · due modifiche simultanee ai due lati non distruggono denaro: i lati restano opposti (o una è rifiutata)', async () => {
    const c = await guest();
    for (let i = 0; i < 8; i++) {
      const { out, inn } = await atm(c);
      const [a, b] = await Promise.all([c.put(`/api/transactions/${out}`, { amount: 60 }), c.put(`/api/transactions/${inn}`, { amount: 80 })]);
      const o = (await c.get(`/api/transactions/${out}`)).json;
      const n = (await c.get(`/api/transactions/${inn}`)).json;
      expect(o.amount + n.amount).toBe(0);
      expect([a.status, b.status].filter((s) => s === 200).length).toBeGreaterThanOrEqual(1);
    }
    // In sequenza entrambe passano e l'ultima vince su tutti e due i lati.
    const { out, inn } = await atm(c);
    expect((await c.put(`/api/transactions/${out}`, { amount: 60 })).status).toBe(200);
    expect((await c.put(`/api/transactions/${inn}`, { amount: 80 })).status).toBe(200);
    expect((await c.get(`/api/transactions/${out}`)).json.amount).toBe(-80_000);
  });
  it('167 · cambiare l’ora di un lato di un giroconto in due valute non tocca valuta e importo dell’altro', async () => {
    const c = await guest();
    const { out, inn } = await atm(c);
    // Il lato contanti diventa in rupie (come un giroconto Wallet EUR → IDR): da qui le valute sono diverse.
    expect((await c.put(`/api/transactions/${inn}`, { amount: 1_720_000, currency: 'IDR' })).status).toBe(200);
    expect((await c.get(`/api/transactions/${out}`)).json).toMatchObject({ amount: -100_000, currency: 'EUR' });
    const day = (await c.get(`/api/transactions/${out}`)).json.occurred_at.slice(0, 10);
    expect((await c.put(`/api/transactions/${out}`, { occurred_at: `${day} 19:05:00` })).status).toBe(200);
    const n = (await c.get(`/api/transactions/${inn}`)).json;
    expect(n).toMatchObject({ amount: 1_720_000_000, currency: 'IDR' });
    expect(n.occurred_at.slice(11, 16)).toBe('19:05');
  });
  it('174 · cambiare solo l’ora (o l’importo nello stesso giorno) tiene il cambio con cui la spesa era valutata', async () => {
    const c = await guest();
    // Spesa storica da 100 USD valutata 95 € (cambio 0,95), mentre il riferimento di quel giorno è 0,90.
    const row = { id: 'tx_audit174', type: 'expense', amount: -100_000, currency: 'USD', amount_eur: -95_000, fx_rate: 0.95, fx_date: '2026-11-10', occurred_at: '2026-11-10T12:00:00+08:00', occurred_utc: '2026-11-10T04:00:00.000Z', merchant: 'Storica', status: 'confirmed', source: 'manual', created_at: '2026-11-10T04:00:00.000Z', updated_at: '2026-11-10T04:00:00.000Z' };
    await c.post('/api/backup/import/begin', { mode: 'merge', format: 'ledgy-backup', version: 1 });
    await c.post('/api/backup/import/chunk', { mode: 'merge', table: 'transactions', rows: [row], maps: {} });
    const id = (await items(c)).find((t) => t.merchant === 'Storica').id;
    expect((await c.put(`/api/transactions/${id}`, { occurred_at: '2026-11-10 12:10:00' })).status).toBe(200);
    expect((await c.get(`/api/transactions/${id}`)).json.amount_eur).toBe(-95_000);
    await c.put(`/api/transactions/${id}`, { amount: 200 });
    expect((await c.get(`/api/transactions/${id}`)).json.amount_eur).toBe(-190_000);
  });
});

describe('verifica 30 nov · ricevute e rate automatiche', () => {
  const today = new Date().toISOString().slice(0, 10);
  const cron = async () => expect((await fetch(`${BASE}/__scheduled?cron=0+1+*+*+*`)).status).toBe(200);
  const rata = (c: Client, merchant: string, eur: number) =>
    c.post('/api/recurring', { merchant, period: 'month', every: 1, amount_eur: -eur * 1000, status: 'confirmed', next_date: today, auto_add: true });
  const netto = async (c: Client) => (await items(c)).reduce((s, t) => s + t.amount, 0);

  it('184 · la ricevuta di un negozio diverso con la stessa prima parola non cancella l’altra rata', async () => {
    const c = await guest();
    const url = await phone(c);
    await rata(c, 'Centro Tennis Aurora', 25);
    await rata(c, 'Apple Music', 10);
    await cron();
    expect(await netto(c)).toBe(-35_000);
    await c.post(url, { title: 'Revolut', text: 'Hai pagato 25,00 EUR a Centro Ottico Miro', ref: 'ottico' });
    await c.post(url, { title: 'Revolut', text: 'Hai pagato 10,00 EUR a Apple TV', ref: 'appletv' });
    const names = (await items(c)).map((t) => t.merchant).sort();
    expect(names).toEqual(['Apple Music', 'Apple TV', 'Centro Ottico Miro', 'Centro Tennis Aurora']);
    expect(await netto(c)).toBe(-70_000);
    const { sameMerchant } = await import('../../shared/merchants');
    expect(sameMerchant('Ottica Miro', 'Centro Ottico Miro')).toBe(false); // nomi lontani: restano separati
    expect(sameMerchant('APPLE.COM/BILL', 'Apple Music')).toBe(true);
    expect(sameMerchant('Starbucks Seminyak', 'STARBUCKS')).toBe(true);
  });

  it('185 · il reinvio della stessa ricevuta («duplicate») lascia invariati i movimenti', async () => {
    const c = await guest();
    const url = await phone(c);
    await rata(c, 'Centro Tennis Aurora', 25);
    await rata(c, 'Centro Ottico Miro', 25);
    await cron();
    const body = { title: 'Revolut', text: 'Hai pagato 25,00 EUR a Centro Tennis Aurora', ref: 'tennis-1' };
    const first = (await c.post(url, body)).json;
    expect(await netto(c)).toBe(-50_000);
    for (let i = 0; i < 2; i++) {
      const again = (await c.post(url, body)).json;
      expect(again).toMatchObject({ status: 'duplicate', transaction_id: first.transaction_id });
      expect((await items(c)).map((t) => t.merchant).sort()).toEqual(['Centro Ottico Miro', 'Centro Tennis Aurora']);
      expect(await netto(c)).toBe(-50_000);
    }
  });
});

describe('verifica 30 nov · comando iPhone v4/v5 (file della coda)', () => {
  const rec = (ref: string, at: string, text: string) => `=====LEDGY=====\nledgy-q1\n${ref}\n${at}\nRevolut\n${text}\n`;
  it('188 · un file grande (115 spese, oltre 400.000 caratteri) arriva tutto: nessuna spesa tagliata mentre il telefono svuota il file', async () => {
    const c = await guest();
    const url = await phone(c);
    const pad = ' '.repeat(3600);
    const file = Array.from({ length: 115 }, (_, i) =>
      rec(`q188-${i}`, `2026-11-${String(1 + (i % 28)).padStart(2, '0')}T10:${String(i % 60).padStart(2, '0')}:00+08:00`, `Paid ${i + 1}.00 USD at Negozio ${i}${pad}.`)).join('');
    expect(file.length).toBeGreaterThan(400_000);
    const r = await c.req('POST', `${url}/batch?v=5`, file, { 'content-type': 'text/plain' });
    expect(r.status).toBe(200);
    expect(r.json.count).toBe(115); // il telefono (v5) svuota il file solo con «count»: allora ci devono essere tutte
    // Il server registra una notifica per giro (`DRAIN_MAX`): servono almeno 115 giri, e due giri che si accavallano ne
    // fanno uno solo. Si guarda l'elenco quando possono essere finiti, non a ogni giro (sarebbe lento), e si dà margine:
    // con i giri contati la prova si fermava a volte a 114 (24 dic 2026).
    for (let i = 0; i < 400; i++) {
      await c.get('/api/sync?since=0');
      await new Promise((res) => setTimeout(res, 25));
      if (i >= 110 && i % 5 === 0 && (await items(c)).length >= 115) break;
    }
    const all = await items(c);
    expect(all).toHaveLength(115);
    expect(all.reduce((s, t) => s - t.amount, 0)).toBe((115 * 116 / 2) * 1000);
  }, 60_000);
  it('188 · un file oltre il limite è rifiutato senza «count»: il telefono lo tiene', async () => {
    const c = await guest();
    const url = await phone(c);
    const r = await c.req('POST', `${url}/batch?v=5`, rec('big', '2026-11-20T10:00:00+08:00', `Paid 1.00 USD at X${' '.repeat(5_100_000)}`), { 'content-type': 'text/plain' });
    expect(r.status).toBe(413);
    expect(r.json.count).toBeUndefined();
  });
});

describe('verifica 30 nov · scritture interrotte nella cattura', () => {
  const DOPO = 'SIMULA-DATABASE-DOPO';
  const drain = async (c: Client) => { for (let i = 0; i < 4; i++) { await c.get('/api/bootstrap'); await new Promise((r) => setTimeout(r, 150)); } };
  it('190 · prelievo da 40 € con un errore dopo la scrittura: dopo il reinvio un solo addebito e un solo accredito', async () => {
    const c = await guest();
    const url = await phone(c);
    const r = await c.post(url, { title: 'Nuova banca', text: `Cash withdrawal 40.00 EUR ATM CENTRO ${DOPO}`, ref: 'atm-190' });
    expect(r.status).toBe(202); // database «giù» a metà: la notifica resta in coda sul server
    expect((await items(c)).filter((t) => t.type === 'transfer')).toHaveLength(0); // niente lati a metà
    await drain(c);
    await c.post(url, { title: 'Nuova banca', text: `Cash withdrawal 40.00 EUR ATM CENTRO ${DOPO}`, ref: 'atm-190' }); // il telefono riprova
    const legs = (await items(c)).filter((t) => t.type === 'transfer').map((t) => t.amount).sort((a, b) => a - b);
    expect(legs).toEqual([-40_000, 40_000]);
    const b = await balances(c);
    expect(b['Contanti']).toBe(40_000);
  });
  it('190 · lo stesso per una spesa normale: un solo movimento', async () => {
    const c = await guest();
    const url = await phone(c);
    expect((await c.post(url, { title: 'Revolut', text: `Hai pagato 12,00 EUR a Pizzeria Sole ${DOPO}`, ref: 'sp-190' })).status).toBe(202);
    await drain(c);
    await c.post(url, { title: 'Revolut', text: `Hai pagato 12,00 EUR a Pizzeria Sole ${DOPO}`, ref: 'sp-190' });
    expect((await items(c)).map((t) => t.amount)).toEqual([-12_000]);
  });
});

describe('verifica 30 nov · rate automatiche e calendario', () => {
  const today = new Date().toISOString().slice(0, 10);
  const cron = async () => expect((await fetch(`${BASE}/__scheduled?cron=0+1+*+*+*`)).status).toBe(200);
  it('186 · un acquisto diverso nello stesso negozio non fa saltare la rata del mese', async () => {
    const c = await guest();
    const yesterday = new Date(Date.now() - 86400_000).toISOString().slice(0, 10);
    const o = await own(c);
    await c.post('/api/transactions', { amount: 145, currency: 'EUR', merchant: 'Servizi Aurora', category_id: o.cat_shop ?? null, occurred_at: `${yesterday} 10:00:00` });
    await c.post('/api/recurring', { merchant: 'Servizi Aurora', period: 'month', every: 1, amount_eur: -100_000, status: 'confirmed', next_date: today, auto_add: true });
    await cron();
    expect((await items(c)).map((t) => [t.amount, t.source]).sort()).toEqual([[-100_000, 'recurring'], [-145_000, 'manual']].sort());
    // Un pagamento simile (entro il 25%) è invece la rata stessa: niente doppione.
    const d = await guest();
    await d.post('/api/transactions', { amount: 110, currency: 'EUR', merchant: 'Servizi Aurora', occurred_at: `${yesterday} 10:00:00` });
    await d.post('/api/recurring', { merchant: 'Servizi Aurora', period: 'month', every: 1, amount_eur: -100_000, status: 'confirmed', next_date: today, auto_add: true });
    await cron();
    expect((await items(d)).map((t) => t.amount)).toEqual([-110_000]);
  });
  it('187 · la spesa vera che sostituisce una rata divisa a mano tiene la stessa divisione', async () => {
    const c = await guest();
    const cats = (await c.get('/api/bootstrap')).json.categories.filter((x: any) => x.kind === 'expense' && x.parent_id).slice(0, 2);
    await c.post('/api/recurring', { merchant: 'Abbonamento attività', period: 'month', every: 1, amount_eur: -100_000, status: 'confirmed', next_date: today, auto_add: true });
    await cron();
    const rata = (await items(c))[0];
    await c.post(`/api/transactions/${rata.id}/split`, { parts: [{ amount: 60, category_id: cats[0].id }, { amount: 40, category_id: cats[1].id }] });
    await c.post('/api/transactions', { amount: 100, currency: 'EUR', merchant: 'Abbonamento attività', occurred_at: `${today} 18:00:00` });
    const now = await items(c);
    expect(now.every((t) => t.source === 'manual')).toBe(true);
    expect(now.map((t) => [t.amount, t.category_id]).sort()).toEqual([[-60_000, cats[0].id], [-40_000, cats[1].id]].sort());
  });
  it('191 · una scrittura fallita non fa saltare la rata: al giro dopo si registra, una volta sola', async () => {
    const c = await guest();
    const m = 'Palestra SIMULA-DATABASE-GIU';
    await c.post('/api/recurring', { merchant: m, period: 'month', every: 1, amount_eur: -64_000, status: 'confirmed', next_date: today, auto_add: true });
    await c.post('/api/recurring', { merchant: 'Controllo 191', period: 'month', every: 1, amount_eur: -37_000, status: 'confirmed', next_date: today, auto_add: true });
    await cron();
    const rec = (await c.get(`/api/recurring/of/${encodeURIComponent(m)}?today=${today}`)).json.item;
    expect(rec.next_date).toBe(today); // non è avanzata
    expect((await items(c)).map((t) => t.amount)).toEqual([-37_000]);
    const acc = (await c.get('/api/bootstrap')).json.accounts[0].id;
    await c.put(`/api/recurring/${rec.id}`, { account_id: acc }); // database di nuovo disponibile
    await cron();
    await cron();
    expect((await items(c)).map((t) => t.amount).sort()).toEqual([-37_000, -64_000]);
  });
  it('192 · la rata del 31 resta del 31 dopo febbraio', async () => {
    const { nextDue, firstDue, domFor, nextDate } = await import('../../shared/recurring');
    // Il cron dopo febbraio: data salvata 28/02, giorno scelto 31.
    expect(firstDue('month', 1, null, '2027-02-28', 31)).toBe('2027-02-28');
    expect(nextDate('2027-02-28', 'month', 1, domFor('2027-02-28', '2027-02-28', 'month', 31))).toBe('2027-03-31');
    expect(nextDate('2027-03-31', 'month', 1, domFor('2027-03-31', '2027-03-31', 'month', 31))).toBe('2027-04-30');
    expect(nextDate('2027-04-30', 'month', 1, domFor('2027-04-30', '2027-04-30', 'month', 31))).toBe('2027-05-31');
    expect(nextDue('month', 1, '2027-02-28', '2027-02-28', '2027-03-01', 31).next).toBe('2027-03-31');
    // Il giorno si salva con la data scelta e resta dopo che il cron sposta la data al 28.
    const c = await guest();
    await c.post('/api/recurring', { merchant: 'Affitto 192', period: 'month', every: 1, amount_eur: -500_000, status: 'confirmed', next_date: '2027-01-31', auto_add: true });
    const rec = (await c.get('/api/recurring/of/Affitto%20192?today=2027-01-15')).json.item;
    expect(rec.next_date).toBe('2027-01-31');
    const row = (await c.get('/api/backup/export?table=recurring&after=0&limit=10')).json.rows.find((r: any) => r.merchant === 'Affitto 192');
    expect(row).toMatchObject({ last_date: '2027-01-31', day: 31 });
    // La data spostata al 28 dal cron non cambia il giorno scelto; scegliere a mano il 15 sì.
    await c.put(`/api/recurring/${rec.id}`, { next_date: '2027-03-15' });
    expect((await c.get('/api/backup/export?table=recurring&after=0&limit=10')).json.rows.find((r: any) => r.merchant === 'Affitto 192').day).toBe(15);
  });
});

describe('verifica 30 nov · doppioni fra telefoni', () => {
  it('189 · due pizzerie diverse con la stessa prima parola a 2 minuti non sono doppioni', async () => {
    const c = await guest();
    const a = await phone(c);
    const b = await phone(c);
    await c.post(a, { title: 'Revolut', text: 'Hai pagato 18,00 EUR a Pizzeria Sole', posted_at: '2026-11-29T20:00:00+08:00' });
    await c.post(b, { title: 'Jago', text: 'Hai pagato 18,00 EUR a Pizzeria Luna', posted_at: '2026-11-29T20:02:00+08:00' });
    const all = await items(c);
    expect(all.filter((t) => t.duplicate_of)).toHaveLength(0);
    expect((await c.get('/api/stats?from=2000-01-01&to=2100-01-01')).json.spent).toBe(36_000);
    // Lo stesso negozio scritto per intero e tagliato dalla banca resta un doppione.
    await c.post(a, { title: 'Revolut', text: 'Hai pagato 9,00 EUR a Starbucks Seminyak', posted_at: '2026-11-29T21:00:00+08:00' });
    await c.post(b, { title: 'Jago', text: 'Hai pagato 9,00 EUR a STARBUCKS SEMIN', posted_at: '2026-11-29T21:01:00+08:00' });
    expect((await items(c)).filter((t) => t.duplicate_of)).toHaveLength(1);
  });
  it('195 · eliminare un prelievo dal lato contanti libera la copia come dal lato banca', async () => {
    for (const side of ['in', 'out']) {
      const c = await guest();
      const a = await phone(c);
      const b = await phone(c);
      await c.post(a, { title: 'Nuova banca', text: 'Cash withdrawal 40.00 EUR ATM CENTRO', posted_at: '2026-11-29T10:00:00+08:00' });
      await c.post(b, { title: 'Altra app', text: 'Cash withdrawal 40.00 EUR ATM CENTRO', posted_at: '2026-11-29T10:01:00+08:00' });
      const legs = (await items(c)).filter((t) => t.type === 'transfer');
      expect(legs).toHaveLength(4);
      const orig = legs.find((t) => !t.duplicate_of && (side === 'in' ? t.amount > 0 : t.amount < 0));
      await c.del(`/api/transactions/${orig.id}`);
      const left = (await items(c)).filter((t) => t.type === 'transfer');
      expect([side, left.map((t) => [t.amount, !!t.duplicate_of]).sort()]).toEqual([side, [[-40_000, false], [40_000, false]]]);
      expect((await balances(c))['Contanti']).toBe(40_000);
    }
  });
});

describe('verifica 30 nov · unione di archivi', () => {
  const tx = (id: string, amount: number, extra: Record<string, unknown> = {}) => ({
    id, type: 'expense', account_id: null, amount, currency: 'CHF', amount_eur: 0, occurred_at: '2026-11-10T10:00:00+08:00', merchant: 'Coop', source: 'wallet', status: 'confirmed', ...extra,
  });
  const importTx = async (c: Client, rows: any[]) => {
    expect((await c.post('/api/backup/import/begin', { mode: 'merge', format: 'ledgy-backup', version: 1 })).status).toBe(200);
    const maps: Record<string, Record<string, string>> = {};
    for (const r of rows) { // un blocco per riga: la quota arriva in un blocco diverso dall'originale
      const res = await c.post('/api/backup/import/chunk', { mode: 'merge', table: 'transactions', rows: [r], maps });
      expect(res.status).toBe(200);
      if (res.json.map) maps.transactions = { ...(maps.transactions ?? {}), ...res.json.map };
    }
  };
  const chf = async (c: Client) => (await items(c)).reduce((s, t) => s + t.amount, 0);
  it('164 · «Aggiungi ai dati attuali» con lo stesso pagamento Wallet diviso in 60 e 40 non aggiunge la quota', async () => {
    const c = await guest();
    await importTx(c, [tx('tx_w1', -100_000, { external_id: 'wallet:abc' })]);
    expect(await chf(c)).toBe(-100_000);
    await importTx(c, [tx('tx_h', -60_000, { external_id: 'wallet:abc', split_group: 'tx_h' }), tx('tx_p', -40_000, { split_group: 'tx_h' })]);
    expect(await chf(c)).toBe(-100_000);
  });
  it('164 · lo stesso entrando da ospite con «Unisci»', async () => {
    const acc = await guest();
    const email = `u164-${Date.now()}@example.com`;
    expect((await acc.post('/api/register', { email, password: 'password-164-ok', choice: 'fresh' })).status).toBe(201);
    await importTx(acc, [tx('tx_w1', -100_000, { external_id: 'wallet:abc' })]);
    const g = await guest();
    await importTx(g, [tx('tx_h', -60_000, { external_id: 'wallet:abc', split_group: 'tx_h' }), tx('tx_p', -40_000, { split_group: 'tx_h' })]);
    expect((await g.post('/api/login', { email, password: 'password-164-ok', choice: 'merge' })).status).toBe(200);
    expect(await chf(g)).toBe(-100_000);
  });
});

describe('verifica 30 nov · divisioni, prelievi, cambi e rettifiche', () => {
  it('169 · dopo la divisione 70+30 la stessa ricevuta da 100 € è un doppione e un acquisto vero da 30 € no', async () => {
    const c = await guest();
    const a = await phone(c);
    const b = await phone(c);
    const first = (await c.post(a, { title: 'Revolut', text: 'Hai pagato 100,00 EUR a Mercato Centrale', posted_at: '2026-11-29T10:00:00+08:00' })).json.transaction_id;
    await c.post(`/api/transactions/${first}/split`, { parts: [{ amount: 70 }, { amount: 30 }] });
    await c.post(b, { title: 'Jago', text: 'Hai pagato 100,00 EUR a Mercato Centrale', posted_at: '2026-11-29T10:01:00+08:00' });
    await c.post(b, { title: 'Jago', text: 'Hai pagato 30,00 EUR a Mercato Centrale', posted_at: '2026-11-29T10:02:00+08:00' });
    const all = await items(c);
    expect(all.filter((t) => t.duplicate_of).map((t) => t.amount)).toEqual([-100_000]);
    expect((await c.get('/api/stats?from=2000-01-01&to=2100-01-01')).json.spent).toBe(130_000);
  });
  it('170 · un prelievo senza conto di origine non si conferma dai contanti o con le categorie, e i due lati non stanno sullo stesso conto', async () => {
    const c = await guest();
    const url = await phone(c);
    const banca = (await c.post('/api/accounts', { name: 'Banca', currency: 'EUR', initial_balance: 800 })).json.id;
    // Nessun conto «principale» diverso dai contanti: l'origine resta da scegliere.
    for (const a of (await c.get('/api/bootstrap')).json.accounts) if (a.id !== banca) await c.put(`/api/accounts/${a.id}`, { archived: true });
    await c.put(`/api/accounts/${banca}`, { archived: true });
    await c.post(url, { title: 'Nuova banca', text: 'Cash withdrawal 40.00 EUR ATM CENTRO', ref: 'atm-170' });
    await c.put(`/api/accounts/${banca}`, { archived: false });
    let legs = (await items(c)).filter((t) => t.type === 'transfer');
    const out = legs.find((t) => t.amount < 0);
    const inn = legs.find((t) => t.amount > 0);
    expect(out.account_id).toBeNull();
    const cats = (await c.get('/api/bootstrap')).json.categories.filter((x: any) => x.kind === 'expense' && x.parent_id);
    await c.post(`/api/transactions/${inn.id}/confirm`, { category_id: cats[0].id });
    await c.post(`/api/transactions/${out.id}/confirm`, { category_id: cats[0].id });
    await c.put(`/api/transactions/${inn.id}`, { account_id: inn.account_id });
    await c.post('/api/transactions/confirm-ready', {});
    legs = (await items(c)).filter((t) => t.type === 'transfer');
    expect(legs.every((t) => t.status === 'review')).toBe(true);
    expect((await c.put(`/api/transactions/${out.id}`, { account_id: inn.account_id })).status).toBe(400);
    await c.put(`/api/transactions/${out.id}`, { account_id: banca });
    legs = (await items(c)).filter((t) => t.type === 'transfer');
    expect(legs.every((t) => t.status === 'confirmed')).toBe(true);
    expect((await balances(c)).Banca).toBe(760_000);
  });
  it('171 · riunire quote in giorni diversi si rifiuta; con una quota senza cambio il totale in euro resta sconosciuto', async () => {
    const c = await guest();
    const id = (await c.post('/api/transactions', { amount: 100, currency: 'EUR', merchant: 'Corso', occurred_at: '2026-10-20 10:00:00' })).json.id;
    const ids = (await c.post(`/api/transactions/${id}/split`, { parts: [{ amount: 60 }, { amount: 40 }] })).json.ids;
    await c.put(`/api/transactions/${ids[1]}`, { occurred_at: '2026-11-05 10:00:00' });
    expect((await c.post(`/api/transactions/${id}/unsplit`)).status).toBe(400);
    const oct = (await c.get('/api/stats?from=2026-10-01&to=2026-11-01')).json.spent;
    expect(oct).toBe(60_000);
    // CHF (senza cambio nei test): una quota con il controvalore, l'altra senza.
    const d = await guest();
    const x = (await d.post('/api/transactions', { amount: 100, currency: 'CHF', merchant: 'Zurigo', occurred_at: '2026-11-20 10:00:00' })).json.id;
    const xs = (await d.post(`/api/transactions/${x}/split`, { parts: [{ amount: 60 }, { amount: 40 }] })).json.ids;
    await d.put(`/api/transactions/${xs[0]}`, { amount: 60 }); // nessun cambio: resta sconosciuto
    const r = await d.post(`/api/transactions/${x}/unsplit`);
    expect(r.status).toBe(200);
    const after = (await d.get(`/api/transactions/${x}`)).json;
    expect(after).toMatchObject({ amount: -100_000, amount_eur: 0, fx_rate: null, status: 'review' });
  });
  it('172 · dividere una spesa senza cambio lascia le parti da rivedere', async () => {
    const c = await guest();
    const cats = (await c.get('/api/bootstrap')).json.categories.filter((x: any) => x.kind === 'expense' && x.parent_id);
    const id = (await c.post('/api/transactions', { amount: 500_000, currency: 'VND', merchant: 'Pho', category_id: cats[0].id })).json.id;
    await c.post(`/api/transactions/${id}/split`, { parts: [{ amount: 300_000, category_id: cats[0].id }, { amount: 200_000, category_id: cats[1].id }] });
    const parts = await items(c);
    expect(parts.map((t) => t.status)).toEqual(['review', 'review']);
    expect(parts.every((t) => String(t.review_reason).includes('Cambio non disponibile'))).toBe(true);
  });
  it('175 · una spesa con il solo controvalore in euro (come da Wallet) conta nei filtri e nel totale, e cambiarla non azzera gli euro', async () => {
    const c = await guest();
    const rows = [{ id: 'tx_w175', type: 'expense', account_id: null, amount: -100_000, currency: 'CHF', amount_eur: -105_000, occurred_at: '2026-11-10T10:00:00+08:00', merchant: 'Coop', source: 'wallet', status: 'confirmed', external_id: 'wallet:175' }];
    await c.post('/api/backup/import/begin', { mode: 'merge', format: 'ledgy-backup', version: 1 });
    await c.post('/api/backup/import/chunk', { mode: 'merge', table: 'transactions', rows, maps: {} });
    const list = (await c.get('/api/transactions?limit=10&min=100000&max=110000&sum=1')).json;
    expect(list.items).toHaveLength(1);
    expect((await c.get('/api/stats?from=2000-01-01&to=2100-01-01')).json.missing_fx ?? 0).toBe(0);
    await c.put(`/api/transactions/${list.items[0].id}`, { amount: 200 });
    expect((await c.get(`/api/transactions/${list.items[0].id}`)).json.amount_eur).toBe(-210_000);
  });
  it('176 · spesa e rimborso uguali allo stesso cambio si annullano al centesimo', async () => {
    const c = await guest();
    const acc = (await c.post('/api/accounts', { name: 'Conto 176', currency: 'EUR', initial_balance: 100 })).json.id;
    // 90 IDR × 0,00005 = 0,0045 €: esattamente a metà, il caso in cui l'arrotondamento non era simmetrico.
    for (const amount of [90, 10.13]) {
      const cur = amount === 90 ? 'IDR' : 'SGD';
      await c.post('/api/transactions', { amount, currency: cur, merchant: 'Kopi', account_id: acc, occurred_at: '2026-11-20 10:00:00' });
      await c.post('/api/transactions', { amount, currency: cur, merchant: 'Kopi', type: 'income', account_id: acc, occurred_at: '2026-11-20 11:00:00' });
    }
    expect((await items(c)).reduce((s, t) => s + t.amount_eur, 0)).toBe(0);
    expect((await balances(c))['Conto 176']).toBe(100_000);
  });
  it('177 · riunire mentre un altro dispositivo cambia una quota: o vale la quota nuova o la riunione è rifiutata', async () => {
    const c = await guest();
    for (let i = 0; i < 12; i++) {
      const id = (await c.post('/api/transactions', { amount: 100, currency: 'EUR', merchant: `Riunisci ${i}`, occurred_at: '2026-11-20 10:00:00' })).json.id;
      const ids = (await c.post(`/api/transactions/${id}/split`, { parts: [{ amount: 40 }, { amount: 60 }] })).json.ids;
      const [u, e] = await Promise.all([c.post(`/api/transactions/${id}/unsplit`), c.put(`/api/transactions/${ids[1]}`, { amount: 70 })]);
      const live = (await items(c, `&q=${encodeURIComponent(`Riunisci ${i}`)}`)).reduce((s, t) => s + t.amount, 0);
      if (u.status === 200 && e.status === 200) expect(live).toBe(-110_000);
      else expect([-100_000, -110_000]).toContain(live);
    }
  });
  it('178 · cambiare in EUR un conto in VND con movimenti senza cambio si rifiuta', async () => {
    const c = await guest();
    const acc = (await c.post('/api/accounts', { name: 'Dong', currency: 'VND', initial_balance: 0 })).json.id;
    await c.post('/api/transactions', { amount: 500_000, currency: 'VND', type: 'income', merchant: 'Stipendio', account_id: acc });
    expect((await c.put(`/api/accounts/${acc}`, { currency: 'EUR' })).status).toBe(400);
    expect((await c.get('/api/bootstrap')).json.accounts.find((a: any) => a.id === acc)).toMatchObject({ currency: 'VND', balance: 500_000_000 });
  });
  it('179 · la correzione del saldo si rifiuta finché un movimento del conto non ha il cambio', async () => {
    const c = await guest();
    const acc = (await c.post('/api/accounts', { name: 'Conto 179', currency: 'EUR', initial_balance: 500 })).json.id;
    await c.post('/api/transactions', { amount: 100, currency: 'CHF', merchant: 'Zurigo', account_id: acc });
    const r = await c.post(`/api/accounts/${acc}/adjust`, { balance: 400 });
    expect(r.status).toBe(400);
    expect((await items(c)).filter((t) => t.source === 'adjustment')).toHaveLength(0);
  });
  it('183 · scegliendo la categoria a mano restano nome ed etichette della regola', async () => {
    const c = await guest();
    const cats = (await c.get('/api/bootstrap')).json.categories.filter((x: any) => x.kind === 'expense' && x.parent_id);
    await c.post('/api/rules', { name: 'Zoe', definition: { conditions: [{ field: 'merchant', op: 'contains', value: 'Zoe commerciale' }], actions: { merchant: 'Cartoleria centrale', category_id: cats[0].id, labels: ['Libri del corso'] } } });
    const id = (await c.post('/api/transactions', { amount: 9, currency: 'EUR', merchant: 'Zoe commerciale', category_id: cats[1].id })).json.id;
    const t = (await c.get(`/api/transactions/${id}`)).json;
    expect(t).toMatchObject({ merchant: 'Cartoleria centrale', category_id: cats[1].id });
    expect(t.labels).toEqual(['Libri del corso']);
  });
});
