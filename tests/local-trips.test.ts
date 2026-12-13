import { describe, expect, it } from 'vitest';
import { LocalDb, type Row } from '../shared/local';

const extras = { user_id: 'u', today: '2026-12-12', rates: {}, devices: [], settings: {}, account: { email: null } };
const trip = { id: 'a', name: 'Roma', start_date: '2026-12-01', end_date: '2026-12-02' };
const expense = (id: string, occurred_at: string, fields: Row = {}) => ({
  id, occurred_at, type: 'expense', amount: -1000, amount_eur: -1000, currency: 'EUR', ...fields,
});

describe('viaggi nella copia sul telefono', () => {
  it('conta una volta le scelte esplicite e le applica al solo viaggio indicato', () => {
    const db = new LocalDb({ cursor: 1, extras, tables: {
      trips: [trip, { ...trip, id: 'b', start_date: '2026-12-02' }],
      transactions: [
        expense('volo', '2026-10-01T20:00:00+02:00', { amount_eur: -90000 }),
        expense('normale', '2026-11-30', { amount_eur: -61000 }),
        expense('primo', '2026-12-01T00:00:00+08:00'),
        expense('ultimo', '2026-12-02T23:59:59-03:00'),
        expense('dopo', '2026-12-03T00:00:00+08:00'),
        expense('taxi', '2026-12-02', { currency: 'CHF', amount_eur: 0, fx_rate: null }),
        expense('casa', '2026-12-02', { amount_eur: -80000 }),
        expense('doppio', '2026-12-02', { duplicate_of: 'ultimo' }),
        expense('eliminata', '2026-11-01', { deleted_at: '2026-12-04' }),
        expense('accredito', '2026-12-02', { type: 'income', amount_eur: 500 }),
      ],
      trip_items: [
        ...['volo', 'ultimo', 'eliminata', 'assente'].map(transaction_id => ({ trip_id: 'a', transaction_id, mode: 'in' })),
        { trip_id: 'a', transaction_id: 'casa', mode: 'out' },
        { trip_id: 'b', transaction_id: 'taxi', mode: 'out' },
      ],
    } });
    expect(db.trips().items).toMatchObject([
      { id: 'b', spent: 81000, missing: 0 },
      { id: 'a', spent: 92000, missing: 1 },
    ]);
    // 61 giorni di storico dal 1º ottobre, il volo del viaggio non pesa nella media normale.
    expect(db.tripDetail('a')).toMatchObject({
      count: 5, normal_per_day: 1000, per_day: 46000,
      by_currency: [{ currency: 'EUR', eur: 92000 }, { currency: 'CHF', eur: 0, pending: 1000, missing: 1 }],
    });
    for (const { id, spent, missing } of db.trips().items) {
      expect(db.tripDetail(id)).toMatchObject({ spent, missing, duplicates: 1, income: 500 });
    }
  });

  it('aggiorna il riepilogo dopo lo spostamento o la rimozione di una spesa e dopo le scelte manuali', () => {
    const db = new LocalDb({ cursor: 1, extras, tables: {
      trips: [trip], transactions: [expense('x', '2026-12-01'), expense('y', '2026-12-02')],
    } });
    const spent = () => db.trips().items[0].spent;
    expect(spent()).toBe(2000);
    db.apply({ cursor: 2, ...extras, changes: { transactions: [expense('x', '2026-11-29')] } });
    expect(spent()).toBe(1000);
    db.apply({ cursor: 3, ...extras, changes: { trip_items: [{ trip_id: 'a', transaction_id: 'x', mode: 'in' }] } });
    expect(spent()).toBe(2000);
    db.apply({ cursor: 4, ...extras, removed: { transactions: ['y'], trip_items: ['a|x'] } });
    expect(spent()).toBe(0);
  });

  it('mantiene la somma del dettaglio anche al limite della precisione intera', () => {
    const transactions = [2 ** 52, 2 ** 52, 1, 1].map((amount, i) =>
      expense(String(i), '2026-12-01', { amount: -amount, amount_eur: -amount }));
    const db = new LocalDb({ cursor: 1, extras, tables: {
      trips: [trip], transactions, trip_items: [{ trip_id: 'a', transaction_id: '0', mode: 'in' }],
    } });
    expect(db.trips().items[0].spent).toBe(db.tripDetail('a')?.spent);
  });

  it('mantiene l’ordine del dettaglio se i millesimi frazionari danno una somma intera', () => {
    const transactions = [-0.1, -4.1, -0.8].map((amount_eur, i) =>
      expense(String(i), '2026-12-01T0' + [2, 3, 1][i] + ':00:00+08:00', { amount_eur }));
    const db = new LocalDb({ cursor: 1, extras, tables: { trips: [trip], transactions } });
    db.bootstrap();
    expect(db.trips().items[0].spent).toBe(db.tripDetail('a')?.spent);
  });

  it('con indice pronto non rilegge tutto lo storico per viaggio, anche dopo un cambio di impostazioni', () => {
    let reads = 0;
    const transactions = Array.from({ length: 1000 }, (_, i) => ({
      ...expense(String(i), '2020-01-01'),
      get occurred_at() { reads++; return '2020-01-01'; },
    }));
    const trips = Array.from({ length: 30 }, (_, i) => ({ ...trip, id: String(i) }));
    const db = new LocalDb({ cursor: 1, extras, tables: { transactions, trips } });
    db.bootstrap();
    reads = 0;
    db.apply({ cursor: 2, ...extras, settings: { theme: 'light' } });
    expect(db.trips().items).toHaveLength(30);
    expect(reads).toBeLessThan(transactions.length);
  });
});
