// Avvisi chiusi con la X (1 dic 2026): restano chiusi nell'account, non solo nel browser che li ha chiusi.
import { describe, expect, it } from 'vitest';
import { Client, exportFile, guest, same } from './helpers';

const day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
const add = (c: Client, amount: number, d: string) =>
  c.post('/api/transactions', { amount, currency: 'EUR', merchant: 'Warung Avvisi', occurred_at: `${d}T10:00:00+08:00` }).then((r) => r.json.id as string);

describe('avvisi chiusi', () => {
  it('un avviso chiuso non torna: né riaprendo, né su un altro telefono e nemmeno dalla copia sul telefono; sono nel backup', async () => {
    const c = await guest();
    for (const n of [-40, -30, -20]) await add(c, 5, day(n));
    const odd = await add(c, 60, day(0));
    const today = day(0);
    const path = `/insights?today=${today}`;
    const ids = async (x: Client) => ((await x.get(`/api${path}`)).json.alerts as any[]).map((a) => a.id);
    expect(await ids(c)).toEqual([`unusual:${odd}`]);

    // Due X toccate insieme (anche lo stesso avviso due volte): nessuna si perde.
    const both = await Promise.all([c.put('/api/settings', { dismiss_alerts: [`unusual:${odd}`] }), c.put('/api/settings', { dismiss_alerts: ['budget:*:2026-01:80'] })]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect((await c.put('/api/settings', { dismiss_alerts: [`unusual:${odd}`] })).status).toBe(200);
    expect(await ids(c)).toEqual([]);
    expect((await c.get('/api/bootstrap')).json.settings.dismissed_alerts.sort()).toEqual(['budget:*:2026-01:80', `unusual:${odd}`]);

    // Un altro telefono dello stesso account (stessa sessione, browser senza memoria) e la copia sul telefono.
    const other = new Client('10.161.0.9');
    other.cookie = c.cookie;
    expect(await ids(other)).toEqual([]);
    await same(c, path);

    // Nel backup, così un ripristino non li fa tornare.
    const file = await exportFile(c);
    expect(JSON.parse(file.tables.settings.find((r: any) => r.key === 'dismissed_alerts').value)).toContain(`unusual:${odd}`);

    // Elenchi non validi rifiutati.
    for (const bad of [[], ['x'.repeat(201)], [3], 'unusual:1', Array.from({ length: 51 }, (_, i) => `a:${i}`)]) {
      expect((await c.put('/api/settings', { dismiss_alerts: bad })).status).toBe(400);
    }
  });
});
