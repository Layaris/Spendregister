import { describe, expect, it } from 'vitest';
import { percentageShares } from '../../src/shares';
import { splitTotal, splitWords, withFirstShare } from '../../src/pages/TxDetail';

describe('Quote di viaggio e parti di un movimento', () => {
  it('distribuisce gli ultimi decimi a parità di resto in ordine di apparizione', () => {
    expect(percentageShares([1, 1, 1], 3)).toEqual([33.4, 33.3, 33.3]);
    expect(percentageShares([432000, 180000, 108000], 720000)).toEqual([60, 25, 15]);
  });
  it('lascia visibili i residui durante la modifica ed evita le divisioni per zero', () => {
    expect(percentageShares([5, 2], 10)).toEqual([50, 20]);
    expect(percentageShares([5, 6], 10)).toEqual([50, 60]);
    expect(percentageShares([0, 0], 0)).toEqual([]);
  });
});

// Audit del 18 dic 2026: tre difetti del riquadro «Dividi» e di quello della spesa già divisa.
describe('Parti di un movimento diviso (audit del 18 dic 2026)', () => {
  const riga = (amount: string) => ({ amount, category_id: null });

  // Togliendo una parte la prima non si ricalcolava: 720.000 Rp divisi in 432.000 + 180.000 + 108.000 restavano
  // 612.000 dopo aver tolto la terza, e «Dividi» restava bloccato perché la somma non tornava.
  it('la prima parte riprende il resto quando se ne toglie un’altra', () => {
    const rows = [riga('432.000'), riga('180.000'), riga('108.000')];
    expect(withFirstShare(rows.filter((_, i) => i !== 2), 720_000, 'IDR')[0].amount).toBe('540.000');
    expect(withFirstShare(rows, 720_000, 'IDR')[0].amount).toBe('432.000');
    // Parti più grandi del totale: la prima resta com'è e lo squilibrio si vede.
    expect(withFirstShare([riga('100'), riga('900')], 500, 'EUR')[0].amount).toBe('100');
  });

  // Con quote di valute diverse il totale valeva la valuta del movimento aperto: «420.024 EUR» o «420.024 Rp».
  it.each([
    ['tutte in rupie', [[420_000_000, 21_000, 'IDR', 0.00005], [300_000_000, 15_000, 'IDR', 0.00005]], { amount: 720_000_000, currency: 'IDR' }],
    ['euro e rupie', [[24_000, 24_000, 'EUR', null], [420_000_000, 21_000, 'IDR', 0.00005]], { amount: 45_000, currency: 'EUR' }],
    ['una quota senza cambio', [[24_000, 24_000, 'EUR', null], [420_000_000, 0, 'IDR', null]], null],
  ])('totale della divisione, %s', (_n, quote, atteso) => {
    const parts = (quote as number[][]).map(([amount, amount_eur, currency, fx_rate], i) => ({
      id: `p${i}`, amount: -amount, amount_eur: -amount_eur, currency: currency as unknown as string, fx_rate: fx_rate as number | null, category_id: null,
    }));
    expect(splitTotal(parts)).toEqual(atteso);
  });

  // Un'entrata divisa (uno stipendio, un rimborso) era chiamata «Spesa divisa» e «Riunisci in una spesa».
  it('un’entrata divisa si chiama entrata', () => {
    expect(splitWords('income')).toMatchObject({ done: 'Entrata divisa', merge: 'Riunisci in un’entrata', title: 'Dividi l’entrata', joined: 'Parti riunite in un’entrata' });
    expect(splitWords('expense')).toMatchObject({ done: 'Spesa divisa', merge: 'Riunisci in una spesa', title: 'Dividi la spesa', joined: 'Parti riunite in una spesa' });
  });
});
