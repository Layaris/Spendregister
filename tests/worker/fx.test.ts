// Casi 40 e 41 dell'audit: data effettiva della quotazione e cambio di riserva mai successivo al movimento.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getEurRate } from '../../worker/fx';
import { memoryD1 } from './d1mem';

afterEach(() => vi.unstubAllGlobals());

describe('cambi (audit 30 nov)', () => {
  it('40 · il cambio del venerdì resta del venerdì anche per il sabato e dalla cache', async () => {
    const db = memoryD1();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url).includes('frankfurter') && String(url).includes('2026-11-07')
      ? new Response(JSON.stringify({ rate: 0.65, date: '2026-11-06' })) : new Response('', { status: 404 }))));
    expect(await getEurRate(db, 'SGD', '2026-11-07')).toMatchObject({ eurPerUnit: 0.65, date: '2026-11-06' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 500 })));
    expect(await getEurRate(db, 'SGD', '2026-11-07')).toMatchObject({ eurPerUnit: 0.65, date: '2026-11-06' });
  });

  it('41 · senza fornitori vale l’ultimo cambio non successivo alla data; senza quotazioni precedenti il cambio manca', async () => {
    const db = memoryD1();
    await db.prepare("INSERT INTO fx_rates (date, currency, eur_per_unit, source) VALUES ('2026-10-30', 'SGD', 0.62, 'prova'), ('2026-11-20', 'SGD', 0.78, 'prova')").run();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    expect(await getEurRate(db, 'SGD', '2026-11-01')).toMatchObject({ eurPerUnit: 0.62, date: '2026-10-30' });
    expect((await getEurRate(db, 'SGD', '2026-11-01'))!.source).toContain('ultimo disponibile');
    expect(await getEurRate(db, 'SGD', '2026-10-01')).toBeNull();
  });
});
