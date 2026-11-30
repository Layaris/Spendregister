// Regressioni della terza verifica del 30 nov / 1 dic 2026 (casi 196-232, docs/verifica-196-232.md).
// Dati sintetici su Worker e D1 locali, cambi fissi (IDR 0,00005, SGD 0,7, USD 0,9, AED 0,25; CHF, VND e CNY senza cambio).
import { describe, expect, it } from 'vitest';
import { BASE, balances, Client, guest, items, phone } from './helpers';

const acc = async (c: Client, name: string, currency: string, initial: number) => (await c.post('/api/accounts', { name, currency, initial_balance: initial })).json.id as string;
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
