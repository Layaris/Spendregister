import { describe, expect, it } from 'vitest';
import { detailForm } from '../../src/txForm';

describe('dettaglio con modifiche fatte senza rete (caso 194)', () => {
  const t = { merchant: 'Toko', note: null, labels: [], occurred_at: '2026-11-20T10:00:00+08:00', card: null, amount: -12_000 };
  it('riaprendo il movimento si vedono le etichette in attesa, così la seconda modifica le tiene', () => {
    const f = detailForm(t, { note: 'Quaderni', labels: ['Famiglia'] });
    expect(f).toMatchObject({ note: 'Quaderni', labels: 'Famiglia', merchant: 'Toko', amount: '12' });
    // L'utente aggiunge «Scuola» all'elenco mostrato: la modifica che parte le contiene entrambe.
    const typed = `${f.labels}, Scuola`;
    expect(typed.split(',').map((x) => x.trim()).filter(Boolean)).toEqual(['Famiglia', 'Scuola']);
  });
  it('senza modifiche in attesa valgono i dati del server', () => {
    expect(detailForm({ ...t, labels: ['Bali'] }, null).labels).toBe('Bali');
  });
});

describe('dopo «Salva» in Aggiungi (U36)', () => {
  it.each([
    ['spesa nuova', { id: 'tx1' }, 'expense', { path: '/m/tx1', message: 'Spesa salvata' }],
    ['già registrata', { id: 'tx1', repeated: true }, 'expense', { path: '/m/tx1', message: 'Movimento già registrato. Puoi verificarlo nel dettaglio.' }],
    ['scartata dallo svuotamento del bilancio', { discarded: true }, 'expense', { path: '/', saved: false }],
  ] as const)('%s', async (_n, result, kind, want) => {
    const { afterSave } = await import('../../src/txForm');
    expect(afterSave(result as never, kind)).toMatchObject(want);
  });
});
