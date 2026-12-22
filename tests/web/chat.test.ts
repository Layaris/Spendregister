// Caso 160: uscendo dal profilo la conversazione dell'Assistente (sessionStorage 'ledgy-chat') si cancella.
import { describe, expect, it, vi } from 'vitest';

class Mem {
  data = new Map<string, string>();
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { this.data.set(k, v); }
  removeItem(k: string) { this.data.delete(k); }
  key(i: number) { return [...this.data.keys()][i] ?? null; }
  get length() { return this.data.size; }
}

describe('uscita dal profilo', () => {
  it('160 · clearCache (logout e cambio di account) toglie conversazione, bozze dell’Assistente e filtri dei Movimenti', async () => {
    const session = new Mem();
    const local = new Mem();
    vi.stubGlobal('sessionStorage', session);
    vi.stubGlobal('localStorage', new Proxy(local, { ownKeys: (t) => [...t.data.keys()], getOwnPropertyDescriptor: (t, k) => (t.data.has(String(k)) ? { enumerable: true, configurable: true, value: t.data.get(String(k)) } : undefined) }));
    session.setItem('ledgy-chat', JSON.stringify([{ role: 'user', text: 'Quanto ho speso?' }, { role: 'assistant', text: '40 EUR' }]));
    session.setItem('ledgy-filters', JSON.stringify({ trip: 'trip_a' }));
    local.setItem('ledgy-c:/bootstrap', '{}');
    const { clearCache } = await import('../../src/api');
    clearCache();
    expect(session.getItem('ledgy-chat')).toBeNull();
    expect(session.getItem('ledgy-filters')).toBeNull();
    expect(local.getItem('ledgy-c:/bootstrap')).toBeNull();
    vi.unstubAllGlobals();
  });
});
