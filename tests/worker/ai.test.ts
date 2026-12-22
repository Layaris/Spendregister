// Categoria trovata dopo la cattura (AI del server o Apple Intelligence): arriva dopo secondi.
import { describe, expect, it } from 'vitest';
import { applyCategory } from '../../worker/ai';
import { categoryFromHistory } from '../../worker/transactions';
import { memoryD1 } from './d1mem';

describe('categoria trovata dopo la cattura', () => {
  it('non sostituisce la categoria che l’utente ha scelto nel frattempo, né riporta il movimento «da rivedere»', async () => {
    const db = memoryD1();
    const now = '2026-12-08T10:00:00.000Z';
    await db.prepare("INSERT INTO users (id, created_at) VALUES ('u', ?)").bind(now).run();
    await db.prepare("INSERT INTO categories (id, user_id, name, kind) VALUES ('scelta', 'u', 'Ristoranti', 'expense'), ('ai', 'u', 'Massaggi e spa', 'expense')").run();
    const tx = (id: string, category: string | null, status: string, reason: string | null) => db.prepare(`INSERT INTO transactions
        (id, user_id, type, amount, currency, amount_eur, occurred_at, occurred_utc, source, status, review_reason, category_id, created_at, updated_at)
        VALUES (?, 'u', 'expense', -10000, 'EUR', -10000, ?, ?, 'capture', ?, ?, ?, ?, ?)`).bind(id, now, now, status, reason, category, now, now).run();
    await tx('senza', null, 'review', 'Categoria da scegliere');
    await tx('scelta-a-mano', 'scelta', 'confirmed', null);
    // Com'era il movimento quando si è chiesto all'AI: senza categoria, da rivedere con un possibile doppione.
    const before = { review_reason: 'Categoria da scegliere · Possibile doppione', duplicate_of: null, capture_id: null };
    await applyCategory(db, 'u', { id: 'senza', ...before, review_reason: 'Categoria da scegliere' }, 'ai', 'categoria dall’AI');
    await applyCategory(db, 'u', { id: 'scelta-a-mano', ...before }, 'ai', 'categoria dall’AI');
    const rows = (await db.prepare('SELECT id, category_id, status FROM transactions ORDER BY id').all<{ id: string; category_id: string; status: string }>()).results;
    expect(rows).toEqual([
      { id: 'scelta-a-mano', category_id: 'scelta', status: 'confirmed' },
      { id: 'senza', category_id: 'ai', status: 'confirmed' },
    ]);
  });
});

describe('categoria dallo storico del negozio', () => {
  it('un’entrata rimasta in una categoria di spesa (vecchio errore dell’AI) non la passa alle entrate dopo', async () => {
    const db = memoryD1();
    const at = (d: number) => `2026-11-${String(d).padStart(2, '0')}T10:00:00.000Z`;
    await db.prepare("INSERT INTO users (id, created_at) VALUES ('u', ?)").bind(at(1)).run();
    await db.prepare("INSERT INTO categories (id, user_id, name, kind) VALUES ('spesa', 'u', 'Ristoranti', 'expense'), ('entrata', 'u', 'Stipendio', 'income')").run();
    const tx = (id: string, category: string, day: number) => db.prepare(`INSERT INTO transactions
        (id, user_id, type, amount, currency, amount_eur, occurred_at, occurred_utc, merchant, source, status, category_id, created_at, updated_at)
        VALUES (?, 'u', 'income', 10000, 'EUR', 10000, ?, ?, 'ACME Payroll', 'capture', 'confirmed', ?, ?, ?)`).bind(id, at(day), at(day), category, at(day), at(day)).run();
    await tx('giusta', 'entrata', 2);
    await tx('sbagliata', 'spesa', 3); // la più recente: prima vinceva lei
    expect(await categoryFromHistory(db, 'u', 'ACME Payroll', 'income')).toBe('entrata');
    expect(await categoryFromHistory(db, 'u', 'ACME Payroll', 'expense')).toBeNull();
  });
});

describe('una sola chiamata all’AI per movimento (U23)', () => {
  it('due richieste insieme (cron e sincronizzazione) chiamano l’AI una volta sola', async () => {
    const { vi } = await import('vitest');
    const { aiCategorizeLater } = await import('../../worker/ai');
    let calls = 0;
    vi.stubGlobal('fetch', async () => { calls++; return new Response('{}', { status: 500 }); });
    try {
      const db = memoryD1();
      const now = '2026-12-08T10:00:00.000Z';
      await db.prepare("INSERT INTO users (id, created_at) VALUES ('u', ?)").bind(now).run();
      await db.prepare("INSERT INTO ai_settings (user_id, enabled, gemini_key, updated_at) VALUES ('u', 1, 'chiave', ?)").bind(now).run();
      await db.prepare("INSERT INTO categories (id, user_id, name, kind) VALUES ('c', 'u', 'Ristoranti', 'expense')").run();
      const tx = (id: string) => db.prepare(`INSERT INTO transactions (id, user_id, type, amount, currency, amount_eur, occurred_at, occurred_utc, merchant, source, status, review_reason, created_at, updated_at)
          VALUES (?, 'u', 'expense', -10000, 'EUR', -10000, ?, ?, 'Warung', 'capture', 'review', 'Categoria da scegliere', ?, ?)`).bind(id, now, now, now, now).run();
      await tx('uno');
      await aiCategorizeLater({ DB: db } as never, 'u', 'uno');
      const once = calls;
      expect(once).toBeGreaterThan(0);
      await tx('due');
      calls = 0;
      await Promise.all([aiCategorizeLater({ DB: db } as never, 'u', 'due'), aiCategorizeLater({ DB: db } as never, 'u', 'due')]);
      expect(calls).toBe(once);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('Gemini che non risponde', () => {
  it('dopo il tempo massimo si passa a NanoGPT invece di aspettare per sempre', async () => {
    const { vi } = await import('vitest');
    const { askAi } = await import('../../worker/ai');
    // Il tempo massimo «scade» subito; senza segnale la richiesta resterebbe appesa e la prova andrebbe in timeout.
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort());
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => (url.includes('nano')
      ? Promise.resolve(new Response(JSON.stringify({ choices: [{ message: { content: 'eccomi' } }] })))
      : new Promise<Response>((_ok, fail) => { if (init.signal?.aborted) fail(init.signal.reason); })));
    try {
      const db = memoryD1();
      await db.prepare("INSERT INTO users (id, created_at) VALUES ('u', '2026-12-08')").run();
      await db.prepare("INSERT INTO ai_settings (user_id, enabled, gemini_key, nanogpt_key, updated_at) VALUES ('u', 1, 'a', 'b', '2026-12-08')").run();
      expect(await askAi({ DB: db } as never, 'u', 'ciao', { search: true })).toEqual({ text: 'eccomi', provider: 'nanogpt' });
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  }, 2000);
});

describe('risposte di Gemini', () => {
  // Come risponde Google (documentazione di dicembre 2026): il ragionamento dei Flash consuma maxOutputTokens, i Flash-Lite
  // di base non ragionano, una chiave sbagliata è un 400 con API_KEY_INVALID.
  it.each([
    ['gemini-3.8-flash', 'buona', 'eccomi'],
    ['gemini-3.5-flash-lite', 'buona', 'eccomi'],
    ['gemini-3.5-flash-lite', 'sbagliata', 'invalid_key'],
  ])('%s con una chiave %s: %s', async (model, key, want) => {
    const { vi } = await import('vitest');
    const { askAi } = await import('../../worker/ai');
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if ((init.headers as Record<string, string>)['x-goog-api-key'] !== 'buona') {
        return new Response(JSON.stringify({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] } }), { status: 400 });
      }
      const g = JSON.parse(init.body as string).generationConfig;
      const thinking = url.includes('lite') ? 0 : g.thinkingConfig?.thinkingLevel === 'low' ? 1000 : 4000;
      return new Response(JSON.stringify({ candidates: [g.maxOutputTokens - thinking > 100 ? { content: { parts: [{ text: 'eccomi' }] } } : { finishReason: 'MAX_TOKENS' }] }));
    });
    try {
      const db = memoryD1();
      await db.prepare("INSERT INTO users (id, created_at) VALUES ('u', '2026-12-08')").run();
      await db.prepare("INSERT INTO ai_settings (user_id, enabled, gemini_key, gemini_model, updated_at) VALUES ('u', 1, ?, ?, '2026-12-08')").bind(key, model).run();
      expect(await askAi({ DB: db } as never, 'u', 'ciao', { search: true }).then((r) => r.text, (e) => e.code)).toBe(want);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
