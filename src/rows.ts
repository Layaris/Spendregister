// Tutti i movimenti di una richiesta, anche oltre i 500 che stanno in una risposta: li usano le schede di un conto e di un
// negozio e le entrate per nome (quarto giro). Dalla copia sul telefono sono pronti al primo disegno.
import { useEffect, useState } from 'react';
import { api, isUnreachable, localNow, retryWhenOnline, type Tx } from './api';
import { onLocalChange } from './localcopy';

const PAGE = 500;
interface Page { items: Tx[] }
const pathOf = (query: string, offset: number) => `/transactions?${query}&limit=${PAGE}&offset=${offset}`;

function now(query: string): Tx[] | null {
  const rows: Tx[] = [];
  for (;;) {
    const page = localNow(pathOf(query, rows.length)) as Page | undefined;
    if (!page) return null;
    rows.push(...page.items);
    if (page.items.length < PAGE) return rows;
  }
}
async function ask(query: string): Promise<Tx[]> {
  const rows: Tx[] = [];
  for (;;) {
    const page = await api<Page>(pathOf(query, rows.length));
    rows.push(...page.items);
    if (page.items.length < PAGE) return rows;
  }
}

export function useRows(query: string): { rows: Tx[] | null; error: string | null } {
  const [got, setGot] = useState(() => ({ query, rows: now(query) }));
  const [error, setError] = useState<string | null>(null);
  if (got.query !== query) setGot({ query, rows: now(query) });
  useEffect(() => {
    let alive = true;
    let failed = false;
    const read = () => {
      const here = now(query);
      if (here) { setGot({ query, rows: here }); setError(null); return; }
      ask(query).then((rows) => { if (alive) { failed = false; setGot({ query, rows }); setError(null); } },
        (e: Error) => { if (alive) { failed = isUnreachable(e); setError(e.message); } });
    };
    // Disegnate dalla copia un attimo fa: si rileggono solo quando cambia.
    if (!now(query)) read();
    const stop = [onLocalChange(read), retryWhenOnline(() => failed, read)];
    return () => { alive = false; for (const end of stop) end(); };
  }, [query]);
  return { rows: got.query === query ? got.rows : null, error };
}
