// Somme delle Statistiche, uguali sul server (worker/stats.ts) e nella copia sul telefono (shared/local.ts):
// i due chiamanti preparano solo le righe (SQL di là, scorrimento della copia di qua) e i conti si fanno qui una
// volta sola, come già per /stats/fees e /cards (shared/cardfx.ts, pulizia del 9 dic 2026).

/** Una somma: euro in millesimi e numero di movimenti. */
interface Sum { total: number; count: number }

/** Un gruppo di /stats: categoria, natura, carta e segno dell'importo, con somma e conteggio. */
export interface StatsGroup {
  category_id: string | null;
  nature: string | null;
  card: string | null;
  sign: number;
  total: number;
  count: number;
}

/** Una riga di /stats/months: mese (YYYY-MM), categoria del movimento e spesa già sommata. */
export interface MonthRow { m: string; category_id: string | null; total: number }

const add = <K>(m: Map<K, Sum>, k: K, total: number, count: number) => {
  const cur = m.get(k) ?? { total: 0, count: 0 };
  cur.total += total;
  cur.count += count;
  m.set(k, cur);
};

const byDesc = (x: { total: number }, y: { total: number }) => y.total - x.total;

/** Ordine di SQLite fra due id: NULL (nessuna categoria) prima di tutto. */
const byId = (a: string | null, b: string | null) => {
  const x = a ?? '';
  const y = b ?? '';
  return x < y ? -1 : x > y ? 1 : 0;
};

/**
 * Totali e ripartizioni di /stats. I gruppi arrivano già nello stesso ordine dai due lati (il GROUP BY del server e
 * l'ordinamento della copia), perché la somma di numeri a virgola dipende dall'ordine.
 */
export function statsSums(groups: StatsGroup[], parentOf: Map<string, string>, includeLinks=false) {
  const totals = { spent: 0, income: 0, count: 0 };
  const catSum = new Map<string | null, Sum>();
  const subSum = new Map<string | null, Sum>();
  const incomeSum = new Map<string | null, Sum>();
  const natureSum = new Map<string | null, Sum>();
  const links = new Map<string|null,Map<string|null,Sum>>();
  const cardSum = new Map<string | null, Sum>();
  for (const g of groups) {
    totals.count += g.count;
    if (g.sign < 0) {
      const spent = -g.total;
      totals.spent += spent;
      const id = g.category_id ? parentOf.get(g.category_id) ?? null : null;
      add(catSum, id, spent, g.count);
      // Solo per Statistiche, sugli stessi gruppi: nessuna seconda lettura dei movimenti.
      if (includeLinks) {
        const group = links.get(id) ?? new Map<string | null, Sum>();
        add(group, g.card, spent, g.count);
        links.set(id, group);
      }
      add(subSum, g.category_id, spent, g.count);
      add(natureSum, g.nature, spent, g.count);
      add(cardSum, g.card, spent, g.count);
    } else if (g.sign > 0) {
      totals.income += g.total;
      add(incomeSum, g.category_id, g.total, g.count);
    }
  }
  return {
    totals,
    by_category: [...catSum].map(([category_id, v]) => ({ category_id, ...v })).sort(byDesc),
    by_subcategory: [...subSum].map(([category_id, v]) => ({ category_id, parent_id: category_id ? parentOf.get(category_id) ?? null : null, ...v })).sort(byDesc),
    income_by_category: [...incomeSum].map(([category_id, v]) => ({ category_id, ...v })).sort(byDesc),
    by_nature: [...natureSum].map(([nature, v]) => ({ nature, total: v.total })),
    links: includeLinks ? [...links].flatMap(([category_id,cards])=>
      [...cards].map(([card,v])=>({category_id,card,...v}))).sort(byDesc) : undefined,
    by_card: [...cardSum].map(([card, v]) => ({ card, ...v })).sort(byDesc),
  };
}

/**
 * Mese per mese (/stats/months): una riga per categoria principale con la spesa di ogni mese. A parità di totale
 * decide l'id (senza categoria prima), così server e copia danno la stessa lista.
 */
export function monthsView(rows: MonthRow[], months: string[], parentOf: Map<string, string>) {
  const by = new Map<string, number[]>();
  for (const r of rows) {
    const k = (r.category_id ? parentOf.get(r.category_id) : null) ?? '';
    const i = months.indexOf(r.m);
    if (i < 0) continue;
    const arr = by.get(k) ?? new Array(months.length).fill(0);
    arr[i] += r.total;
    by.set(k, arr);
  }
  const categories = [...by].map(([category_id, values]) => ({ category_id: category_id || null, values, total: values.reduce((a, b) => a + b, 0) }))
    .sort((a, b) => b.total - a.total || byId(a.category_id, b.category_id));
  return { months, categories, totals: months.map((_, i) => categories.reduce((a, x) => a + x.values[i], 0)), current_partial: true };
}
