import { describe, expect, it } from 'vitest';
import { receiptShares, dayMatches } from '../../src/reviewMath';
import { readStages, stageFor } from '../../shared/stages';
import { visualPattern, paymentSpans, parseNotification } from '../../shared/notification';

describe('Inserimento guidato e tappe', () => {
  it.each([
    [true, [112500, 67500, 45000]],
    [false, [109375, 65625, 50000]],
  ] as const)('scontrino, shampoo scontato %s', (eligible, expected) => {
    const rows = [75000, 50000, 75000, 50000].map((v, i) => ({
      amount: v * 1000,
      category_id: ['a', 'a', 'b', 'c'][i],
      eligible: i !== 3 || eligible,
    }));
    expect(receiptShares(rows, 25000000, 1000)?.map((r) => r.amount / 1000)).toEqual(expected);
  });
  it('ripartisce i centesimi e blocca buoni impossibili', () => {
    const rows = ['a', 'b', 'c'].map((category_id) => ({ category_id, eligible: true, amount: 1000 }));
    expect(receiptShares(rows, 10, 10)?.map((r) => r.amount)).toEqual([990, 1000, 1000]);
    expect(receiptShares(rows, 3010, 10)).toBeNull();
  });
  it('non sceglie fra due importi uguali, restringe per ora e valuta', () => {
    const rows = ['09:10', '18:42'].map((time) => ({ occurred_at: '2026-12-05 ' + time, currency: 'CNY', amount: -18000 }));
    expect(dayMatches(rows, 18, 'CNY', null)).toEqual([0, 1]);
    expect(dayMatches(rows, 18, 'CNY', '18:42')).toEqual([1]);
    expect(dayMatches(rows, 18, 'EUR', null)).toEqual([]);
  });
  it('le tappe sono inclusive, senza sovrapposizioni o cambi automatici fra due viaggi', () => {
    const a = { name: 'Singapore', start: '2026-12-04', end: '2026-12-05', currency: 'SGD', account_id: 'a' };
    const b = { ...a, start: '2026-12-11', end: '2026-12-12' };
    const stages = readStages(JSON.stringify([b, a]), a.start, b.end);
    expect(stages).toEqual([a, b]);
    expect(stageFor(stages, '2026-12-11')).toEqual(b);
    expect(stageFor(stages, '2026-12-06')).toBeUndefined();
    expect(stageFor([a, a], a.end)).toBeUndefined();
    expect(readStages(JSON.stringify([a, a]), a.start, b.end)).toEqual([]);
  });
  it('lettore visivo isolato per fonte, non usa il saldo e non conferma avvisi diversi', () => {
    const text = 'Il tuo saldo è di 1.000,00 EUR dopo il pagamento di 85,00 EUR a Farmacia Luna.';
    const spans = paymentSpans(text);
    const pattern = visualPattern(text, spans[1], spans[0], [text.indexOf('Farmacia'), text.length - 1]);
    const parser = { id: '1', name: 'Viaggio', app: 'Banca', pattern, default_currency: null, flags: 'i', direction: 'expense' as const };
    const read = (body: string, app = 'Banca') => parseNotification({ text: body, app, title: 'Carta 1' }, [parser]);
    expect(read(text.replace('85,00', '23,40').replace('Luna', 'Verde'))).toMatchObject({
      amount: 23.4,
      merchant: 'Farmacia Verde',
      bank: 'Viaggio',
    });
    expect(read(text, 'Banca2')?.bank).not.toBe('Viaggio');
    expect(read('Vuoi autorizzare il pagamento di 85,00 EUR a Farmacia Luna?')).toBeNull();
    expect(read('Altro formato 55,00 EUR')).toBeNull();
    expect(read(text.replace('Farmacia Luna', 'Farmacia Luna. Nuovo pagamento di 19,00 EUR'))).toBeNull();
    const reversed = visualPattern(text, spans[0], spans[1], null);
    expect(parseNotification({ text, app: 'Banca' }, [{ ...parser, pattern: reversed }])).toBeNull();
  });
  // Date, ore, riferimenti e saldo cambiano a ogni avviso: col testo dell'esempio fisso il modello leggeva solo quello
  // (audit del 22 dic 2026). Le ultime cifre della carta invece la distinguono.
  it.each([
    ['data e ora', 'Hai pagato 12,50 EUR da BAR ROMA il 20/12/2026 alle 10:33', 'BAR ROMA', 'Hai pagato 7,00 EUR da LIDL il 3/1/2027 alle 9:05', 7],
    ['mese a parole e riferimento', 'Hai pagato 12,50 EUR da BAR ROMA il 20 dicembre 2026. Rif. 123456789012', 'BAR ROMA', 'Hai pagato 7,00 EUR da LIDL il 3 gennaio 2027. Rif. 998877665544', 7],
    ['saldo non segnato', 'Carta *1234: Rp 50.000 di WARUNG. Saldo Rp 1.200.000', 'WARUNG', 'Carta *1234: Rp 7.000 di LIDL. Saldo Rp 993.000', 7000],
    ['ora davanti alla valuta', '10:33 Rp 50.000 di WARUNG', 'WARUNG', '11:05 Rp 7.000 di LIDL', 7000],
    ['frase fissa «se non va a buon fine» in fondo', 'Transaksi Rp 50.000 di WARUNG berhasil. Jika transaksi gagal, dana akan dikembalikan', 'WARUNG', 'Transaksi Rp 7.000 di LIDL berhasil. Jika transaksi gagal, dana akan dikembalikan', 7000],
    ['un’altra carta', 'Carta *1234: Rp 50.000 di WARUNG', 'WARUNG', 'Carta *9999: Rp 7.000 di LIDL', null],
  ])('il modello guidato vale anche per gli avvisi dopo: %s', (_n, example, shop, next, amount) => {
    const pattern = visualPattern(example, paymentSpans(example)[0], null, [example.indexOf(shop), example.indexOf(shop) + shop.length]);
    const r = parseNotification({ text: next, app: 'Banca' }, [{ id: '1', name: 'V', app: 'Banca', pattern, default_currency: null, flags: 'i', direction: 'expense' }]);
    expect(r && [r.amount, r.merchant]).toEqual(amount && [amount, 'LIDL']);
  });
});
