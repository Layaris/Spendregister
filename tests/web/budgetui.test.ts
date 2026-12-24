import { describe, expect, it } from 'vitest';
import { budgetTone, share } from '../../src/budgetBar';
import { spentLabel, typedBudget } from '../../src/pages/Budget';
import { eurRound, eurShort, partialTotalNote, periodChange, setDisplayCurrency } from '../../src/util';

// Audit del 12 dic 2026, secondo giro.
describe('tetto a zero: ogni spesa è già oltre', () => {
  // Con il totale «percentuale delle entrate» e un mese prima senza entrate il tetto vale 0 €: la barra restava verde e
  // vuota e diceva «Spesi · 0,0%» accanto a «Hai superato di 3.599,92 €».
  it.each([
    ['tetto zero e spesa', 3_599_920, 0],
    ['tetto negativo (riporto sforato) e spesa', 50_000, -10_000],
  ])('%s', (_n, spent, amount) => {
    expect(share(spent, amount)).toBeGreaterThan(100);
    expect(budgetTone(share(spent, amount))).toBe('var(--neg)');
    expect(spentLabel(spent, amount)).toBe('Spesi');
  });
  it('senza tetto e senza spese resta a zero, e col tetto la percentuale si vede', () => {
    expect(share(0, 0)).toBe(0);
    expect(budgetTone(share(0, 0))).toBe('var(--pos)');
    expect(spentLabel(120_000, 300_000)).toBe('Spesi · 40%');
  });
});

// R2 (20 dic 2026): 5 Rp valgono meno di un millesimo di euro e arrivavano al server come 0, cioè «togli il budget».
it('un budget scritto in rupie che in euro vale zero non si salva', () => {
  const idr = { currency: 'IDR', perEur: 20_000 };
  expect(typeof typedBudget('5', idr)).toBe('string');
  expect(typedBudget('2.000.000', idr)).toBe(100_000);
});

describe('variazione rispetto al periodo prima: stessa regola in Home e Statistiche', () => {
  it.each([
    ['periodo prima quasi vuoto', 300_000, 500, null],
    ['periodo prima a zero', 300_000, 0, null],
    ['differenza assurda', 20_000_000, 20_000, null],
    ['differenza leggibile', 120_000, 100_000, 20],
    ['in calo', 80_000, 100_000, -20],
    ['periodo prima negativo (flusso)', -50_000, -100_000, 50],
  ])('%s', (_n, now, before, want) => {
    expect(periodChange(now, before)).toBe(want);
  });
});

// Audit del 12 dic 2026, quinto giro: «Mese per mese» toglieva i centesimi tagliando la stringa, non arrotondando.
describe('importi senza centesimi (Mese per mese)', () => {
  it.each([
    ['sotto l’euro i centesimi restano', 750, '0,75 €'],
    ['per eccesso', 1_990, '2 €'],
    ['per difetto', 19_490, '19 €'],
    ['tondo', 339_000, '339 €'],
  ])('%s', (_n, milli, want) => {
    expect(eurRound(milli)).toBe(want);
  });
});

// Quarto giro, 24 dic 2026: con le rupie come valuta gli importi sopra le sei colonne dei mesi erano larghi il doppio della colonna.
describe('importi sopra le colonne dei mesi', () => {
  it.each([
    ['EUR', 1, 3_150_000, '3.150 €'],
    ['EUR', 1, 12_345_000, '12.345 €'],
    ['EUR', 1, 123_456_000, '123 mila'],
    ['IDR', 1, 9_999_000, '9.999 Rp'],
    ['IDR', 1, 45_000_000, '45 mila'],
    ['IDR', 1, 999_700_000, '1 mln'],
    ['IDR', 1, 1_398_020_000, '1,4 mln'],
    ['IDR', 1, 82_178_218_000, '82,2 mln'],
    ['IDR', 1, 482_178_218_000, '482 mln'],
    ['IDR', 1, 3_025_615_386_000, '3 mld'],
    ['IDR', 1, -850_000_000, '−850 mila'],
    ['AED', 1, 4_250_000, '4.250'],
  ])('%s ×%s %s → %s', (currency, perEur, milli, want) => {
    setDisplayCurrency(currency, perEur);
    try { expect(eurShort(milli).replace(/\u00a0/g, ' ')).toBe(want); } finally { setDisplayCurrency('EUR', 1); }
  });
});

// Audit del 19 dic 2026 (C47): un conto in una valuta senza cambio resta fuori dal «Saldo totale dei conti», che
// mostrava il totale degli altri come se fosse completo.
describe('saldo totale con un conto senza cambio', () => {
  const conto = (currency: string, balance: number, balance_eur: number | null) => ({ currency, balance, balance_eur });
  it.each([
    ['tutti i conti hanno il cambio', [conto('EUR', 100_000, 100_000), conto('IDR', 5_000_000, 250)], null],
    ['un conto in franchi senza cambio', [conto('EUR', 100_000, 100_000), conto('CHF', 500_000, null)], 'Totale parziale: senza i conti in CHF (cambio non disponibile)'],
    ['il conto senza cambio è vuoto', [conto('EUR', 100_000, 100_000), conto('CHF', 0, null)], null],
  ])('%s', (_n, conti, attesa) => expect(partialTotalNote(conti)).toBe(attesa));
});

describe('Da rivedere: prelievo da un conto sconosciuto (22 dic 2026)', () => {
  it('in elenco resta il lato che esce, dove si sceglie il conto', async () => {
    const { withoutArrivals } = await import('../../src/ReviewChecks');
    const leg = (id: string, amount: number, transfer_group: string, review_reason = 'Scegli il conto da cui hai prelevato') => ({ id, type: 'transfer' as const, amount, transfer_group, review_reason });
    const rows = [leg('entra', 50, 'a'), leg('esce', -50, 'a'), leg('sola', 20, 'b'), leg('cambio', 30, 'c', 'Cambio non disponibile'), leg('cambio2', -30, 'c', 'Cambio non disponibile')];
    expect(withoutArrivals(rows).map((r) => r.id)).toEqual(['esce', 'sola', 'cambio', 'cambio2']);
  });
});
