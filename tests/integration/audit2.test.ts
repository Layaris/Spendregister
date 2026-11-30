// Regressioni della seconda verifica del 30 novembre 2026 (casi 161-195, rapporto «verifica dopo le 160 correzioni»).
// Dati sintetici su Worker e D1 locali, cambi fissi (IDR 0,00005, SGD 0,7, USD 0,9, AED 0,25; CHF e VND senza cambio).
import { describe, expect, it } from 'vitest';
import { RESTORE_ORDER, rollbackTarget, runRestore } from '../../shared/restore';
import { BASE, Client, guest, items, own, phone } from './helpers';

export const exportAll = async (c: Client) => {
  const tables: Record<string, any[]> = {};
  for (const t of RESTORE_ORDER) {
    tables[t] = [];
    for (let after = 0; ;) {
      const r = (await c.get(`/api/backup/export?table=${t}&after=${after}&limit=1000`)).json;
      tables[t].push(...r.rows);
      if (r.next == null) break;
      after = r.next;
    }
  }
  return { format: 'ledgy-backup', version: 1, exported_at: new Date().toISOString(), tables };
};
const poster = (c: Client, onChunk?: (table: string) => Promise<void>) => (async (path: string, json: any) => {
  if (onChunk && path === '/backup/import/chunk') await onChunk(json.table);
  const r = await c.post(`/api${path}`, json);
  if (r.status !== 200) throw new Error(r.json?.error ?? `HTTP ${r.status}`);
  return r.json;
}) as any;
const balanceOf = async (c: Client, id: string) => (await c.get('/api/bootstrap')).json.accounts.find((a: any) => a.id === id)?.balance;
void BASE; void own; void phone;

describe('verifica 30 nov · backup e ripristino', () => {
  it('161 · un acquisto confermato da un altro telefono durante «Sostituisci» resta, e anche l’annullamento lo conserva', async () => {
    const c = await guest();
    const acc = (await c.post('/api/accounts', { name: 'Banca', currency: 'EUR', initial_balance: 100 })).json.id;
    const tx = (await c.post('/api/transactions', { amount: 4, currency: 'EUR', merchant: 'Prima spesa', account_id: acc, occurred_at: '2026-11-05 12:00:00' })).json.id;
    const file = await exportAll(c);
    await c.put(`/api/transactions/${tx}`, { amount: 12 });
    const current = await exportAll(c);
    let concurrent = '';
    const post = poster(c, async (table) => {
      if (table === 'transactions' && !concurrent) {
        concurrent = (await c.post('/api/transactions', { amount: 19.5, currency: 'EUR', merchant: 'Secondo telefono', account_id: acc })).json.id;
      }
    });
    await runRestore(file as any, current as any, post, () => {}, () => exportAll(c) as any);
    expect((await c.get(`/api/transactions/${concurrent}`)).status).toBe(200);
    expect(await balanceOf(c, acc)).toBe(100_000 - 4_000 - 19_500);
    // Annullamento (es. errore a metà): lo stato di prima più l'acquisto nuovo.
    const now = await exportAll(c);
    await runRestore(rollbackTarget(current as any, file as any, now as any), now as any, poster(c));
    expect((await c.get(`/api/transactions/${concurrent}`)).status).toBe(200);
    expect(await balanceOf(c, acc)).toBe(100_000 - 12_000 - 19_500);
  });
});

describe('verifica 30 nov · segno delle modifiche per il backup', () => {
  it('162 · riunire le quote di una spesa cambia il segno letto dal backup', async () => {
    const c = await guest();
    const id = (await c.post('/api/transactions', { amount: 100, currency: 'EUR', merchant: 'Divisa', occurred_at: '2026-11-20 10:00:00' })).json.id;
    await c.post(`/api/transactions/${id}/split`, { parts: [{ amount: 60 }, { amount: 40 }] });
    const s0 = (await c.get('/api/backup/stamp')).json.stamp;
    expect((await c.get('/api/backup/stamp')).json.stamp).toBe(s0);
    await c.post(`/api/transactions/${id}/unsplit`);
    expect((await c.get('/api/backup/stamp')).json.stamp).toBeGreaterThan(s0);
  });
});
