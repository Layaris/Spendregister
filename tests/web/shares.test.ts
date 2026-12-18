import { describe, expect, it } from 'vitest';
import { percentageShares } from '../../src/shares';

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
