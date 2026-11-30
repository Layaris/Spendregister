// Filtri dei Movimenti nell'interfaccia (casi 20 e 29 dell'audit del 30 nov 2026).
import { describe, expect, it } from 'vitest';
import { amountFilter, periodChip } from '../../src/pages/Movements';

describe('filtri dei movimenti', () => {
  it('20 · con la sola data iniziale l’etichetta non dice «oggi»', () => {
    expect(periodChip('2026-11-01')).not.toContain('oggi');
    expect(periodChip('2026-11-01')).toMatch(/^dal /);
    expect(periodChip(undefined, '2026-11-30')).toMatch(/^fino al /);
  });
  it('29 · un importo scritto in lettere è un errore, non un filtro che non filtra', () => {
    expect(amountFilter('dieci', 'EUR')).toEqual({ milli: null, error: '«dieci» non è un importo' });
    expect(amountFilter('10,50', 'EUR')).toEqual({ milli: 10_500, error: null });
    expect(amountFilter('', 'EUR')).toEqual({ milli: null, error: null });
  });
});

describe('grafici delle statistiche', () => {
  it('33 e 34 · dal 1990 a novembre 2026: poche barre, ultima spesa compresa, somma intera', async () => {
    const { bucketize } = await import('../../src/util');
    const rows = [{ day: '1990-01-05', spent: 10_000 }, { day: '2010-01-03', spent: 20_000 }, { day: '2026-11-15', spent: 9_000 }];
    const { unit, buckets } = bucketize('1990-01-01', '2026-12-01', rows, ['spent']);
    expect(unit).toBe('year');
    expect(buckets.length).toBeLessThanOrEqual(40);
    expect(buckets.at(-1)!.key).toBe('2026');
    expect(buckets.reduce((a, b) => a + b.spent, 0)).toBe(39_000);
    const m = bucketize('2025-01-01', '2026-12-01', rows, ['spent']);
    expect(m.unit).toBe('month');
    expect(m.buckets.at(-1)!.key).toBe('2026-11');
    expect(m.buckets).toHaveLength(23);
  });
});

describe('collegamenti dalle statistiche', () => {
  it('26 e 27 · la categoria si apre con lo stesso periodo; l’ultimo giorno è il 30 in ogni fuso', async () => {
    process.env.TZ = 'Pacific/Auckland';
    const { catLink } = await import('../../src/pages/Stats');
    expect(catLink('cat_food', '2026-11-01', '2026-12-01')).toBe('/movimenti/cat_food?from=2026-11-01&to=2026-11-30');
    expect(catLink(null, '2026-11-01', '2026-12-01')).toBe('/movimenti/-?from=2026-11-01&to=2026-11-30');
  });
});

describe('nascondi gli importi', () => {
  it('138 · con la modalità discreta nessuna cifra resta leggibile nei testi; tolta, tornano', async () => {
    const u = await import('../../src/util');
    u.setHiddenAmounts(true);
    const text = `Ti restano ${u.eur(10_000)} · ${u.formatMoney(90_000, 'EUR')} di ${u.formatMoney(100_000, 'EUR')}`;
    expect(text).not.toMatch(/\d/);
    u.setHiddenAmounts(false);
    expect(u.eur(10_000)).toMatch(/10,00/);
  });
});

describe('valute', () => {
  it('147 · le valute dei totali si possono usare anche per spese e conti', async () => {
    const { CURRENCIES } = await import('../../src/util');
    for (const c of ['EUR', 'USD', 'AED', 'PHP', 'IDR', 'SGD', 'CNY', 'THB']) expect(CURRENCIES).toContain(c);
  });
});
