import { describe, expect, it } from 'vitest';
import { LocalDb, type Row } from '../shared/local';
import { afterSkips } from '../shared/recurring';

const extras = { user_id: 'u', today: '2026-12-19', rates: { USD: 0.9 }, devices: [], settings: {}, account: { email: null } };
const account = { id: 'a', name: 'Banca', currency: 'EUR', initial_balance: 30000 };
const tx = (id: string, fields: Row = {}) => ({
  id, occurred_at: '2026-12-01', account_id: 'a', type: 'expense', amount: -1000, amount_eur: -1000, currency: 'EUR', ...fields,
});

describe('Totali nella copia sul telefono', () => {
  it('dopo modifiche e rimozioni coincide con una nuova copia. Si aggiornano anche il cambio, i conti attivi e le revisioni', () => {
    const db = new LocalDb({ cursor: 1, extras, tables: { accounts: [account], transactions: [tx('1'), tx('2', { duplicate_of: '1' })] } });
    const check = () => {
      const copy = new LocalDb(db.snapshot());
      for (const path of ['/bootstrap', '/stats/balance?days=10&scope=active', '/stats/explain?date=2026-12-01&today=2026-12-19']) {
        expect(db.get(path)).toEqual(copy.get(path));
      }
    };
    expect(db.bootstrap().accounts[0].balance).toBe(29000);
    db.apply({ ...extras, cursor: 2, changes: { transactions: [tx('1', { status: 'review', amount_eur: -1800, amount: -2000, currency: 'USD' })] } });
    check();
    expect(db.bootstrap().review_count).toBe(1);
    expect(db.bootstrap().accounts[0].balance).toBe(28200);
    db.apply({ ...extras, cursor: 3, rates: { USD: 0.85 }, changes: { accounts: [{ ...account, currency: 'USD' }] } });
    check();
    expect(db.bootstrap().accounts[0].balance_eur).toBe(23800);
    db.apply({ ...extras, cursor: 4, changes: { accounts: [{ ...account, archived: 1 }] } });
    check();
    db.apply({ ...extras, cursor: 5, changes: { accounts: [account] }, removed: { transactions: ['1'] } });
    check();
    expect(db.bootstrap().review_count).toBe(0);
    expect(db.bootstrap().accounts[0].balance).toBe(30000);
  });
  it('un aggiornamento delle impostazioni non rilegge le vecchie spese nelle tre viste', () => {
    let reads = 0;
    const transactions = Array.from({ length: 1000 }, (_, i) => ({ ...tx(String(i)), get amount_eur() { reads++; return -1000; } }));
    const db = new LocalDb({ cursor: 1, extras, tables: { accounts: [account], transactions } });
    db.bootstrap();
    reads = 0;
    db.apply({ ...extras, cursor: 2, settings: { theme: 'yuhi' } });
    db.bootstrap();
    db.get('/stats/balance?days=7&today=2026-12-19');
    db.get('/stats/explain?date=2026-12-10&today=2026-12-19');
    expect(reads).toBe(0);
  });
  it('stesso orario per 15 spese future, le prime 12 come sul server, il totale di tutte', () => {
    const transactions = Array.from({ length: 15 }, (_, i) => tx(String(15 - i).padStart(2, '0'), { occurred_at: '2026-12-21T10:00' }));
    const db = new LocalDb({ cursor: 1, extras, tables: { accounts: [account], transactions } });
    const r = db.get('/stats/explain?date=2026-12-01&today=2026-12-19') as { future: number; upcoming: Row[] };
    expect(r.future).toBe(-15000);
    expect(r.upcoming.map(t => Number(t.id))).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  });
  it('salta il 31 gennaio e il 28 febbraio senza spostare il 31 marzo', () => {
    expect(afterSkips('2027-01-31', { last_date: '2026-12-31', period: 'month', every: 1, day: 31,
      skipped_dates: '["2027-01-31","2027-02-28"]' })).toBe('2027-03-31');
  });
});
