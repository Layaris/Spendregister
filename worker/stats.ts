import { Hono } from 'hono';
import { balanceRange, balanceSeries } from '../shared/balance';
import { getEurRate } from './fx';
import { seedId } from './seed';
import { cardFxAll, fxFeeEstimate } from './cards';
import { bad, uid, type AppEnv } from './lib';
import { countryOf, staysOf, type DayRow } from '../shared/countries';
import { civilToday, periodForecast, previousPeriod } from '../shared/time';

export const statsApi = new Hono<AppEnv>();


/** Riepilogo di un periodo: date locali YYYY-MM-DD, `to` escluso. I trasferimenti non contano. */
statsApi.get('/', async (c) => {
  const from = c.req.query('from');
  const to = c.req.query('to');
  if (!from || !to) bad('Servono from e to');
  const db = c.env.DB;
  const u = uid(c);
  // Paese: solo le spese in una valuta (`currency=THB`).
  const cur = /^[A-Z]{3}$/.test(c.req.query('currency') ?? '') ? c.req.query('currency')! : null;
  const base = `user_id = ? AND deleted_at IS NULL AND duplicate_of IS NULL AND type <> 'transfer' AND occurred_at >= ? AND occurred_at < ?${cur ? ' AND currency = ?' : ''}`;
  const args = (a: string, b: string) => (cur ? [u, a, b, cur] : [u, a, b]);
  const [prevFrom, prevTo] = previousPeriod(from, to);

  // Quattro passaggi sul periodo (prima erano nove): gruppi per categoria/tipo/carta, giorni, negozi, periodo prima.
  // Le somme per categoria madre, tipo e carta si fanno qui dai gruppi, che sono poche centinaia di righe anche per anni.
  const [groups, daily, byMerchant, prev, cats, missing] = await Promise.all([
    db.prepare(`SELECT category_id, nature, card, CASE WHEN amount_eur < 0 THEN -1 WHEN amount_eur > 0 THEN 1
                       WHEN fx_rate IS NOT NULL AND amount < 0 THEN -1 WHEN fx_rate IS NOT NULL AND amount > 0 THEN 1 ELSE 0 END AS sign,
                       SUM(amount_eur) AS total, COUNT(*) AS count FROM transactions WHERE ${base}
                GROUP BY category_id, nature, card, sign`).bind(...args(from, to))
      .all<{ category_id: string | null; nature: string | null; card: string | null; sign: number; total: number; count: number }>(),
    db.prepare(`SELECT substr(occurred_at, 1, 10) AS day, SUM(CASE WHEN amount_eur < 0 THEN -amount_eur ELSE 0 END) AS spent,
                       SUM(CASE WHEN amount_eur > 0 THEN amount_eur ELSE 0 END) AS income,
                       SUM(CASE WHEN amount_eur < 0 AND nature = 'must' THEN -amount_eur ELSE 0 END) AS must,
                       SUM(CASE WHEN amount_eur < 0 AND nature = 'need' THEN -amount_eur ELSE 0 END) AS need,
                       SUM(CASE WHEN amount_eur < 0 AND nature = 'want' THEN -amount_eur ELSE 0 END) AS want
                FROM transactions WHERE ${base} GROUP BY day ORDER BY day`).bind(...args(from, to))
      .all<{ day: string; spent: number; income: number; must: number; need: number; want: number }>(),
    db.prepare(`SELECT merchant, SUM(-amount_eur) AS total, COUNT(*) AS count FROM transactions
                WHERE amount_eur < 0 AND merchant IS NOT NULL AND ${base} GROUP BY merchant ORDER BY total DESC, merchant LIMIT 10`).bind(...args(from, to))
      .all<{ merchant: string; total: number; count: number }>(),
    db.prepare(`SELECT COALESCE(SUM(CASE WHEN amount_eur < 0 THEN -amount_eur ELSE 0 END), 0) AS spent,
                       COALESCE(SUM(CASE WHEN amount_eur > 0 THEN amount_eur ELSE 0 END), 0) AS income FROM transactions WHERE ${base}`)
      .bind(...args(prevFrom, prevTo)).first<{ spent: number; income: number }>(),
    db.prepare('SELECT id, parent_id FROM categories WHERE user_id = ?').bind(u).all<{ id: string; parent_id: string | null }>(),
    // Movimenti senza cambio: valgono 0 € nei totali finché il cambio non arriva (caso 23, lo si dice).
    // Per tipo, così un'entrata senza cambio non si descrive come una spesa (caso 258).
    db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN amount < 0 THEN 1 ELSE 0 END), 0) AS e FROM transactions WHERE ${base} AND currency <> 'EUR' AND fx_rate IS NULL AND amount <> 0 AND amount_eur = 0`).bind(...args(from, to)).first<{ n: number; e: number }>(),
  ]);
  const parentOf = new Map(cats.results.map((c) => [c.id, c.parent_id ?? c.id]));
  type Sum = { total: number; count: number };
  const add = <K>(m: Map<K, Sum>, k: K, total: number, count: number) => {
    const cur = m.get(k) ?? { total: 0, count: 0 };
    cur.total += total;
    cur.count += count;
    m.set(k, cur);
  };
  const byDesc = (x: { total: number }, y: { total: number }) => y.total - x.total;
  const totals = { spent: 0, income: 0, count: 0 };
  const catSum = new Map<string | null, Sum>();
  const subSum = new Map<string | null, Sum>();
  const incomeSum = new Map<string | null, Sum>();
  const natureSum = new Map<string | null, Sum>();
  const cardSum = new Map<string | null, Sum>();
  for (const g of groups.results) {
    totals.count += g.count;
    if (g.sign < 0) {
      const spent = -g.total;
      totals.spent += spent;
      add(catSum, g.category_id ? parentOf.get(g.category_id) ?? null : null, spent, g.count);
      add(subSum, g.category_id, spent, g.count);
      add(natureSum, g.nature, spent, g.count);
      add(cardSum, g.card, spent, g.count);
    } else if (g.sign > 0) {
      totals.income += g.total;
      add(incomeSum, g.category_id, g.total, g.count);
    }
  }
  const byCategory = { results: [...catSum].map(([category_id, v]) => ({ category_id, ...v })).sort(byDesc) };
  const bySub = { results: [...subSum].map(([category_id, v]) => ({ category_id, parent_id: category_id ? parentOf.get(category_id) ?? null : null, ...v })).sort(byDesc) };
  const incomeByCategory = { results: [...incomeSum].map(([category_id, v]) => ({ category_id, ...v })).sort(byDesc) };
  const byNature = { results: [...natureSum].map(([nature, v]) => ({ nature, total: v.total })) };
  const byCard = { results: [...cardSum].map(([card, v]) => ({ card, ...v })).sort(byDesc) };

  // Previsione a fine periodo: media giornaliera finora, proiettata sui giorni rimanenti.
  const today = civilToday(c.req.query('today'));
  const spent = totals?.spent ?? 0;
  const { totalDays, elapsed, spent_to_date, planned, forecast } = periodForecast(daily.results, from, to, today);

  return c.json({
    from, to, spent, income: totals?.income ?? 0, count: totals?.count ?? 0,
    previous: { from: prevFrom, to: prevTo, spent: prev?.spent ?? 0, income: prev?.income ?? 0 },
    forecast, spent_to_date, planned, missing_fx: missing?.n ?? 0,
    missing_fx_by_type: { expense: missing?.e ?? 0, income: (missing?.n ?? 0) - (missing?.e ?? 0) }, days: { total: totalDays, elapsed },
    by_category: byCategory.results, by_subcategory: bySub.results, income_by_category: incomeByCategory.results,
    by_nature: byNature.results, by_merchant: byMerchant.results, by_card: byCard.results, daily: daily.results,
  });
});

/** Saldo storico di tutti i conti: il giorno finale è escluso e gli intervalli lunghi si campionano a 1.100 punti. */
statsApi.get('/balance', async (c) => {
  const range = balanceRange(c.req.query(), civilToday(c.req.query('today')));
  if (!range) return c.json({ series: [] });
  const db = c.env.DB;
  const u = uid(c);
  // `scope=active`: solo i conti attivi, come il totale della Home, così valore, curva e variazione hanno lo stesso
  // perimetro (caso 59). Senza: tutto lo storico (Statistiche), conti archiviati e movimenti senza conto compresi.
  const active = c.req.query('scope') === 'active';
  const acc = active ? ' AND archived = 0' : '';
  const { results: accounts } = await db.prepare(`SELECT currency, initial_balance FROM accounts WHERE user_id = ? AND initial_balance <> 0${acc}`).bind(u).all<{ currency: string; initial_balance: number }>();
  let initial = 0;
  for (const a of accounts) {
    const rate = await getEurRate(db, a.currency, new Date().toISOString().slice(0, 10));
    initial += rate ? Math.round(a.initial_balance * rate.eurPerUnit) : 0;
  }
  const inActive = active ? ' AND account_id IN (SELECT id FROM accounts WHERE user_id = ?1 AND archived = 0)' : '';
  // Saldo prima dell'inizio = totale di sempre (tabella dei totali) − movimenti da `start` in poi: niente somma di tutto lo storico.
  // Oggi la curva vale quanto i conti nella Home: i movimenti nella valuta del loro conto al cambio di oggi, gli altri col
  // loro controvalore (caso 221: +100 USD valutati 70 € e −100 USD valutati 90 € davano −20 € invece di zero).
  const { results: groups } = await db.prepare(`SELECT t.currency AS cur, a.currency AS acur, SUM(t.amount) AS amount, SUM(t.amount_eur) AS eur FROM account_totals t
      LEFT JOIN accounts a ON a.id = t.account_id AND a.user_id = t.user_id WHERE t.user_id = ?1${inActive.replace('account_id', 't.account_id')} GROUP BY t.currency, a.currency`)
    .bind(u).all<{ cur: string; acur: string | null; amount: number; eur: number }>();
  let now = 0;
  for (const g of groups) {
    const rate = g.cur === g.acur && g.cur !== 'EUR' ? (await getEurRate(db, g.cur, new Date().toISOString().slice(0, 10)))?.eurPerUnit : null;
    now += rate ? Math.round(g.amount * rate) : g.eur;
  }
  const all = { v: now };
  const { results } = await db
    .prepare(`SELECT substr(occurred_at, 1, 10) AS day, SUM(amount_eur) AS delta FROM transactions WHERE user_id = ?1 AND deleted_at IS NULL AND duplicate_of IS NULL AND occurred_at >= ?2${inActive} GROUP BY day ORDER BY day`)
    .bind(u, range.start).all<{ day: string; delta: number }>();
  const after = results.reduce((sum, row) => sum + row.delta, 0);
  return c.json({ series: balanceSeries(range, initial + (all?.v ?? 0) - after, results) });
});

/**
 * Costi bancari del periodo per carta: commissioni (categoria Commissioni bancarie e sotto), prelievi e cambi
 * (spostamenti dei prelievi e vecchie spese in Prelievi e cambio valuta). Il ricarico sul cambio non si può
 * calcolare: le notifiche dicono quanto hai pagato in valuta, non quanto ti ha addebitato la banca in euro.
 */
statsApi.get('/fees', async (c) => {
  const from = c.req.query('from');
  const to = c.req.query('to');
  if (!from || !to) bad('Servono from e to');
  const u = uid(c);
  const fees = seedId('cat_fin_fees', u);
  const atm = seedId('cat_fin_atm', u);
  const [{ results: rows }, cardsFx] = await Promise.all([
    c.env.DB.prepare(`SELECT COALESCE(t.card, '') AS card, t.currency,
      SUM(CASE WHEN t.type = 'expense' AND (t.category_id = ?2 OR t.category_id IN (SELECT id FROM categories WHERE parent_id = ?2 AND user_id = ?1)) THEN -t.amount_eur ELSE 0 END) AS fees,
      SUM(CASE WHEN t.type = 'expense' AND (t.category_id = ?2 OR t.category_id IN (SELECT id FROM categories WHERE parent_id = ?2 AND user_id = ?1)) THEN 1 ELSE 0 END) AS fees_n,
      SUM(CASE WHEN (t.type = 'expense' AND t.category_id = ?3) OR (t.type = 'transfer' AND t.transfer_group IS NOT NULL AND t.source = 'capture' AND t.amount < 0) THEN abs(t.amount_eur) ELSE 0 END) AS cash,
      SUM(CASE WHEN (t.type = 'expense' AND t.category_id = ?3) OR (t.type = 'transfer' AND t.transfer_group IS NOT NULL AND t.source = 'capture' AND t.amount < 0) THEN 1 ELSE 0 END) AS cash_n,
      SUM(CASE WHEN t.type = 'expense' OR (t.type = 'transfer' AND t.transfer_group IS NOT NULL AND t.source = 'capture' AND t.amount < 0) THEN abs(t.amount_eur) ELSE 0 END) AS paid
    FROM transactions t INDEXED BY tx_user_occurred
    WHERE t.user_id = ?1 AND t.deleted_at IS NULL AND t.duplicate_of IS NULL AND t.occurred_at >= ?4 AND t.occurred_at < ?5
    GROUP BY COALESCE(t.card, ''), t.currency`)
      .bind(u, fees, atm, from, to).all<{ card: string; currency: string; fees: number; fees_n: number; cash: number; cash_n: number; paid: number }>(),
    cardFxAll(c.env.DB, u),
  ]);
  // Costo del cambio stimato: ricarico della carta sulle spese in una valuta diversa dalla sua (es. rupie su una carta in dollari).
  const fxBy = new Map(cardsFx.map((f) => [f.card, f]));
  const by = new Map<string, { card: string; fees: number; fees_n: number; cash: number; cash_n: number; fx: number; fx_pct: number | null }>();
  for (const r of rows) {
    const x = by.get(r.card) ?? { card: r.card, fees: 0, fees_n: 0, cash: 0, cash_n: 0, fx: 0, fx_pct: null };
    x.fees += r.fees; x.fees_n += r.fees_n; x.cash += r.cash; x.cash_n += r.cash_n;
    const f = fxBy.get(r.card);
    const est = fxFeeEstimate(f, r.currency, r.paid);
    if (est != null) { x.fx += est; x.fx_pct = (f!.markup_bp ?? 0) / 100; }
    by.set(r.card, x);
  }
  const results = [...by.values()].filter((x) => x.fees > 0 || x.cash > 0 || x.fx > 0).sort((p, q) => q.fees + q.fx - (p.fees + p.fx));
  return c.json({ cards: results, fees: results.reduce((a, r) => a + r.fees, 0), cash: results.reduce((a, r) => a + r.cash, 0), fx: results.reduce((a, r) => a + r.fx, 0) });
});

/**
 * Spese per paese (dalla valuta): totale, giorni, media al giorno e i soggiorni trovati da soli.
 * "Casa" è la valuta con più giorni di spesa negli ultimi 6 mesi: i suoi giorni non sono soggiorni.
 */
statsApi.get('/countries', async (c) => {
  const from = c.req.query('from');
  const to = c.req.query('to');
  if (!from || !to) bad('Servono from e to');
  const u = uid(c);
  const homeFrom = new Date(Date.parse(`${to}T00:00:00Z`) - 183 * 86400_000).toISOString().slice(0, 10);
  const start = homeFrom < from ? homeFrom : from;
  // Anche l'importo nella valuta del paese e quante spese non hanno il cambio: 300 CNY non diventano «0,00 €» (caso 155).
  const rows = (await c.env.DB.prepare(`SELECT currency, substr(occurred_at, 1, 10) AS day, SUM(-amount_eur) AS spent, COUNT(*) AS count,
        SUM(-amount) AS amount, COUNT(CASE WHEN currency <> 'EUR' AND fx_rate IS NULL AND amount <> 0 AND amount_eur = 0 THEN 1 END) AS missing
      FROM transactions INDEXED BY tx_user_occurred
      WHERE user_id = ? AND deleted_at IS NULL AND duplicate_of IS NULL AND type = 'expense' AND occurred_at >= ? AND occurred_at < ?
      GROUP BY currency, day`).bind(u, start, to).all<DayRow>()).results;
  const homeDays = new Map<string, number>();
  for (const r of rows) if (r.day >= homeFrom) homeDays.set(r.currency, (homeDays.get(r.currency) ?? 0) + 1);
  const home = [...homeDays.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const byCur = new Map<string, DayRow[]>();
  for (const r of rows) if (r.day >= from) byCur.set(r.currency, [...(byCur.get(r.currency) ?? []), r]);
  const countries = [...byCur.entries()].map(([currency, days]) => {
    const spent = days.reduce((a, d) => a + d.spent, 0);
    const count = days.reduce((a, d) => a + d.count, 0);
    return {
      currency, ...countryOf(currency), home: currency === home, spent, count, days: days.length,
      amount: days.reduce((a, d) => a + (d.amount ?? 0), 0), missing: days.reduce((a, d) => a + (d.missing ?? 0), 0),
      per_day: Math.round(spent / Math.max(1, days.length)),
      stays: currency === home ? [] : staysOf(days),
    };
  }).sort((a, b) => b.spent - a.spent);
  return c.json({ home, countries });
});

/** Mese per mese: spesa di ogni categoria principale negli ultimi N mesi interi più quello in corso (al massimo 12). */
statsApi.get('/months', async (c) => {
  const today = /^\d{4}-\d{2}-\d{2}$/.test(c.req.query('today') ?? '') ? c.req.query('today')! : new Date().toISOString().slice(0, 10);
  const n = Math.min(Math.max(Number(c.req.query('months')) || 6, 2), 12);
  const [y, m] = today.split('-').map(Number);
  const months = Array.from({ length: n }, (_, i) => new Date(Date.UTC(y, m - 1 - (n - 1 - i), 1)).toISOString().slice(0, 7));
  const u = uid(c);
  const db = c.env.DB;
  const [rows, cats] = await Promise.all([
    db.prepare(`SELECT substr(occurred_at, 1, 7) AS m, category_id, SUM(-amount_eur) AS total FROM transactions INDEXED BY tx_user_occurred
      WHERE user_id = ? AND deleted_at IS NULL AND duplicate_of IS NULL AND type = 'expense' AND occurred_at >= ? AND occurred_at < date(?, '+1 day')
      GROUP BY m, category_id`).bind(u, `${months[0]}-01`, today).all<{ m: string; category_id: string | null; total: number }>(),
    db.prepare('SELECT id, parent_id FROM categories WHERE user_id = ?').bind(u).all<{ id: string; parent_id: string | null }>(),
  ]);
  const parentOf = new Map(cats.results.map((x) => [x.id, x.parent_id ?? x.id]));
  const by = new Map<string, number[]>();
  for (const r of rows.results) {
    const k = (r.category_id ? parentOf.get(r.category_id) : null) ?? '';
    const i = months.indexOf(r.m);
    if (i < 0) continue;
    const arr = by.get(k) ?? new Array(n).fill(0);
    arr[i] += r.total;
    by.set(k, arr);
  }
  // A parità di totale in ordine di id (senza categoria prima): uguale alla copia sul telefono (shared/local.ts).
  const id = (x: { category_id: string | null }) => x.category_id ?? '';
  const categories = [...by].map(([category_id, values]) => ({ category_id: category_id || null, values, total: values.reduce((a, b) => a + b, 0) }))
    .sort((a, b) => b.total - a.total || (id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0));
  const totals = months.map((_, i) => categories.reduce((a, x) => a + x.values[i], 0));
  return c.json({ months, categories, totals, current_partial: true });
});
