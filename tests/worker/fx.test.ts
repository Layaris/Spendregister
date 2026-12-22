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

  it.each([['SGD', '2026-12-05.esempio.test/x?'], ['SGD', '2026-02-31'], ['SG/D', '2026-11-07']])(
    'valuta «%s» e giorno «%s» non validi: nessuna richiesta ai fornitori e niente nella tabella dei cambi', async (currency, date) => {
      const db = memoryD1();
      // Il giorno finisce nel nome del server della riserva: con un testo qualunque il Worker chiamava l'indirizzo scelto
      // da chi chiedeva e salvava la risposta come cambio di tutti.
      const fetched = vi.fn(async () => new Response(JSON.stringify({ rate: 0.5, date: '2026-11-06', eur: { sgd: 2 } })));
      vi.stubGlobal('fetch', fetched);
      expect(await getEurRate(db, currency, date)).toBeNull();
      expect(fetched).not.toHaveBeenCalled();
      expect((await db.prepare('SELECT COUNT(*) AS n FROM fx_rates').first<{ n: number }>())?.n).toBe(0);
    });

  it('41 · senza fornitori vale l’ultimo cambio non successivo alla data; senza quotazioni precedenti il cambio manca', async () => {
    const db = memoryD1();
    await db.prepare("INSERT INTO fx_rates (date, currency, eur_per_unit, source) VALUES ('2026-10-30', 'SGD', 0.62, 'prova'), ('2026-11-20', 'SGD', 0.78, 'prova')").run();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    expect(await getEurRate(db, 'SGD', '2026-11-01')).toMatchObject({ eurPerUnit: 0.62, date: '2026-10-30' });
    expect((await getEurRate(db, 'SGD', '2026-11-01'))!.source).toContain('ultimo disponibile');
    expect(await getEurRate(db, 'SGD', '2026-10-01')).toBeNull();
  });
  it('fornitori fermi: la sincronizzazione non li richiama ogni minuto, una spesa sì (22 dic 2026)', async () => {
    const db = memoryD1();
    await db.prepare("INSERT INTO fx_rates (date, currency, eur_per_unit, source) VALUES ('2026-10-30', 'THB', 0.026, 'prova')").run();
    const down = vi.fn(async () => new Response('', { status: 503 }));
    vi.stubGlobal('fetch', down);
    await getEurRate(db, 'THB', '2026-11-02', true);
    const calls = down.mock.calls.length;
    expect(await getEurRate(db, 'THB', '2026-11-02', true)).toMatchObject({ eurPerUnit: 0.026 });
    expect(down.mock.calls.length).toBe(calls);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ rate: 0.027, date: '2026-11-02' }))));
    expect(await getEurRate(db, 'THB', '2026-11-02')).toMatchObject({ eurPerUnit: 0.027 });
  });

  it('un fornitore che non risponde non tiene ferma la richiesta: si passa al cambio salvato', async () => {
    const db = memoryD1();
    await db.prepare("INSERT INTO fx_rates (date, currency, eur_per_unit, source) VALUES ('2026-10-30', 'SGD', 0.62, 'prova')").run();
    // Il tempo massimo «scade» subito; senza segnale la richiesta resterebbe appesa per sempre (il test andrebbe in timeout).
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort());
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_ok, fail) => {
      if (init?.signal?.aborted) fail(init.signal.reason);
      init?.signal?.addEventListener('abort', () => fail(init.signal!.reason));
    })));
    expect(await getEurRate(db, 'SGD', '2026-11-01')).toMatchObject({ eurPerUnit: 0.62, date: '2026-10-30' });
    vi.restoreAllMocks();
  }, 2000);
});
