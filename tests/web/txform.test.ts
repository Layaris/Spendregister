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

describe('audit Fable medio del 9 dic 2026', () => {
  // F3: fra 60 e 89 minuti si leggeva «1 ore fa» (Altro › Cattura, AI, telefoni).
  it('F3, F14 testi al singolare e media al giorno di un viaggio in corso', async () => {
    const { relativeTime } = await import('../../src/util');
    const ago = (min: number) => relativeTime(new Date(Date.now() - min * 60_000).toISOString());
    expect(ago(70)).toBe('1 ora fa');
    expect(ago(130)).toBe('2 ore fa');
    expect(ago(60 * 24 * 2 + 5)).toBe('2 giorni fa');
    const { countOf, tripPerDay } = await import('../../src/util');
    // F14: a viaggio in corso la spesa al giorno si divide per i giorni passati, non per tutti quelli del viaggio.
    const trip = { spent: 100_000, days: 10, start_date: '2026-12-08', end_date: '2026-12-17', per_day: 10_000 };
    expect([tripPerDay(trip, '2026-12-09'), tripPerDay(trip, '2026-12-17'), tripPerDay(trip, '2026-12-20'), tripPerDay(trip, '2026-12-01')]).toEqual([50_000, 10_000, 10_000, 10_000]);
    expect([countOf(1, 'movimento', 'movimenti'), countOf(3, 'movimento', 'movimenti')]).toEqual(['1 movimento', '3 movimenti']);
  });
});
