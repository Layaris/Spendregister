import { isCurrencyCode } from '../shared/money';
import { Hono } from 'hono';
import { addFlow, balanceDetails, balanceRange, balanceSeries } from '../shared/balance';
import { getEurRate } from './fx';
import { seedCategoryId } from './seed';
import { cardFxAll } from './cards';
import { feesView } from '../shared/cardfx';
import { monthsView, statsSums } from '../shared/stats';
import { bad, fxMissingSql, intBetween, placeholders, requestDay, uid, utcToday, type AppContext, type AppEnv } from './lib';
import { computeIncome, defaultPlan, incomeRange, readPlan, resolvePlan, type AccRow, type CatRow, type IncomeRow, type TransferRow } from '../shared/income';
import { countriesView, isPlaceCode, placeView } from '../shared/countries';
import { countryFilter, loadPlaces } from './places';
import { civilToday, DEFAULT_TIMEZONE, isDay, lastMonths, periodForecast, previousPeriod, sameDaysBefore, shiftDay } from '../shared/time';

export const statsApi = new Hono<AppEnv>();

/** Il periodo della richiesta: `from` incluso e `to` escluso, due giorni veri (altrimenti 400). */
function period(c: AppContext): { from: string; to: string } {
  const from = c.req.query('from');
  const to = c.req.query('to');
  if (!isDay(from) || !isDay(to)) bad('Servono from e to');
  return { from, to };
}

/** Riepilogo di un periodo: date locali YYYY-MM-DD, `to` escluso. I trasferimenti non contano. */
statsApi.get('/', async (c) => {
  const { from, to } = period(c);
  const db = c.env.DB;
  const u = uid(c);
  // Solo le spese in una valuta (`currency=THB`, app di prima) o in un paese (`country=TH`: dove eri quel giorno,
  // shared/countries.ts; giorni calcolati una volta per il periodo e quello prima).
  const cur = isCurrencyCode(c.req.query('currency')) ? c.req.query('currency')! : null;
  const code = isPlaceCode(c.req.query('country')) ? c.req.query('country')! : null;
  const [prevFrom, prevTo] = previousPeriod(from, to);
  const today = civilToday(c.req.query('today'));
  const same = sameDaysBefore(from, to, today);
  const place = code ? await countryFilter(db, u, code, prevFrom, to) : null;
  const base = `user_id = ? AND deleted_at IS NULL AND duplicate_of IS NULL AND type <> 'transfer' AND occurred_at >= ? AND occurred_at < ?${cur ? ' AND currency = ?' : ''}${place ? ` AND ${place.sql}` : ''}`;
  const args = (a: string, b: string) => [u, a, b, ...(cur ? [cur] : []), ...(place?.args ?? [])];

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
                       COALESCE(SUM(CASE WHEN amount_eur > 0 THEN amount_eur ELSE 0 END), 0) AS income,
                       COALESCE(SUM(CASE WHEN amount_eur < 0 AND occurred_at < ? THEN -amount_eur ELSE 0 END), 0) AS same_spent,
                       COALESCE(SUM(CASE WHEN amount_eur > 0 AND occurred_at < ? THEN amount_eur ELSE 0 END), 0) AS same_income
                FROM transactions WHERE ${base}`)
      .bind(same?.[1] ?? prevTo, same?.[1] ?? prevTo, ...args(prevFrom, prevTo)).first<{ spent: number; income: number; same_spent: number; same_income: number }>(),
    db.prepare('SELECT id, parent_id FROM categories WHERE user_id = ?').bind(u).all<{ id: string; parent_id: string | null }>(),
    // Movimenti senza cambio: valgono 0 € nei totali finché il cambio non arriva (caso 23, lo si dice).
    // Per tipo, così un'entrata senza cambio non si descrive come una spesa (caso 258).
    db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN amount < 0 THEN 1 ELSE 0 END), 0) AS e FROM transactions WHERE ${base} AND ${fxMissingSql()}`).bind(...args(from, to)).first<{ n: number; e: number }>(),
  ]);
  const parentOf = new Map(cats.results.map((c) => [c.id, c.parent_id ?? c.id]));
  // Le somme stanno in shared/stats.ts: la copia sul telefono le rifà con le stesse righe (shared/local.ts).
  const { totals, by_category, by_subcategory, income_by_category, by_nature, by_card, links } = statsSums(groups.results, parentOf,c.req.query('links')==='1');

  // Previsione a fine periodo: media giornaliera finora, proiettata sui giorni rimanenti.
  const { totalDays, elapsed, spent_to_date, planned, forecast } = periodForecast(daily.results, from, to, today);

  return c.json({
    from, to, spent: totals.spent, income: totals.income, count: totals.count,
    previous: { from: prevFrom, to: prevTo, spent: prev?.spent ?? 0, income: prev?.income ?? 0 },
    previous_same: same && { from: same[0], to: same[1], spent: prev?.same_spent ?? 0, income: prev?.same_income ?? 0 },
    forecast, spent_to_date, planned, missing_fx: missing?.n ?? 0,
    missing_fx_by_type: { expense: missing?.e ?? 0, income: (missing?.n ?? 0) - (missing?.e ?? 0) }, days: { total: totalDays, elapsed },
    by_category, by_subcategory, income_by_category,
    by_nature, by_merchant: byMerchant.results, by_card, links, daily: daily.results,
  });
});

/** Saldo storico di tutti i conti: il giorno finale è escluso e gli intervalli lunghi si campionano a 1.100 punti. */
statsApi.get('/explain', async c => {
  const db = c.env.DB, u = uid(c);
  const date = c.req.query('date'), today = civilToday(c.req.query('today'));
  if (!date || !isDay(date) || date > today) bad('Scegli una data fino a oggi');
  const from = shiftDay(date, 1), tomorrow = shiftDay(today, 1);
  const active = 'user_id = ?1 AND account_id IN (SELECT id FROM accounts WHERE user_id = ?1 AND archived = 0)';
  const live = active + ' AND deleted_at IS NULL AND duplicate_of IS NULL';
  const [initial, booked, groups, future, before] = await db.batch<Record<string, string | number | null>>([
    db.prepare('SELECT currency, initial_balance FROM accounts WHERE user_id = ? AND archived = 0 AND initial_balance <> 0').bind(u),
    db.prepare(`SELECT SUM(amount_eur) AS total FROM account_totals WHERE ${active}`).bind(u),
    db.prepare(`SELECT CASE WHEN occurred_at >= ?3 THEN 'future' ELSE type END AS kind,
      SUM(amount_eur) AS total, SUM(CASE WHEN ${fxMissingSql()} THEN 1 ELSE 0 END) AS missing
      FROM transactions WHERE ${live} AND occurred_at >= ?2 GROUP BY 1`).bind(u, from, tomorrow),
    db.prepare(`SELECT id, substr(occurred_at,1,10) AS day, merchant, amount_eur AS amount FROM transactions
      WHERE ${live} AND occurred_at >= ?2 ORDER BY occurred_at, id LIMIT 12`).bind(u, tomorrow),
    // Anche un movimento senza cambio di prima della data lascia incompleto il saldo di partenza: senza contarlo
    // l'avviso spariva spostando la data dopo di lui (audit del 19 dic 2026, N1).
    db.prepare(`SELECT COUNT(*) AS missing FROM transactions WHERE ${live} AND occurred_at < ?2 AND ${fxMissingSql()}`).bind(u, from),
  ]);
  const info = balanceDetails(0, Number(booked.results[0]?.total ?? 0), 0);
  const rates = new Map<string, number | null>();
  for (const row of initial.results) {
    const cur = String(row.currency);
    if (!rates.has(cur)) rates.set(cur, (await getEurRate(db, cur, utcToday()))?.eurPerUnit ?? null);
    const rate = rates.get(cur);
    if (rate) info.start += Math.round(Number(row.initial_balance) * rate);
    else info.missing++;
  }
  info.missing += Number(before.results[0]?.missing ?? 0);
  for (const row of groups.results) {
    addFlow(info, row.kind as Parameters<typeof addFlow>[1], Number(row.total));
    info.missing += Number(row.missing);
  }
  return c.json({ ...info, upcoming: future.results });
});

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
  // Un cambio per valuta, non uno per conto: ogni `getEurRate` è una lettura (o una chiamata ai fornitori).
  const day = utcToday();
  const rates = new Map<string, Promise<number | null>>();
  const rateOf = (cur: string) => {
    if (!rates.has(cur)) rates.set(cur, getEurRate(db, cur, day).then((r) => r?.eurPerUnit ?? null));
    return rates.get(cur)!;
  };
  let initial = 0;
  for (const a of accounts) {
    const rate = await rateOf(a.currency);
    initial += rate ? Math.round(a.initial_balance * rate) : 0;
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
    const rate = g.cur === g.acur && g.cur !== 'EUR' ? await rateOf(g.cur) : null;
    now += rate ? Math.round(g.amount * rate) : g.eur;
  }
  const { results } = await db
    .prepare(`SELECT substr(occurred_at, 1, 10) AS day, SUM(amount_eur) AS delta FROM transactions WHERE user_id = ?1 AND deleted_at IS NULL AND duplicate_of IS NULL AND occurred_at >= ?2${inActive} GROUP BY day ORDER BY day`)
    .bind(u, range.start).all<{ day: string; delta: number }>();
  const after = results.reduce((sum, row) => sum + row.delta, 0);
  return c.json({ series: balanceSeries(range, initial + now - after, results) });
});

/**
 * Costi bancari del periodo per carta: commissioni (categoria Commissioni bancarie e sotto), prelievi e cambi
 * (spostamenti dei prelievi e vecchie spese in Prelievi e cambio valuta). Il ricarico sul cambio non si può
 * calcolare: le notifiche dicono quanto hai pagato in valuta, non quanto ti ha addebitato la banca in euro.
 */
statsApi.get('/fees', async (c) => {
  const { from, to } = period(c);
  const u = uid(c);
  const [fees, atm] = await Promise.all([seedCategoryId(c.env.DB, u, 'cat_fin_fees'), seedCategoryId(c.env.DB, u, 'cat_fin_atm')]);
  const [{ results: rows }, cardsFx] = await Promise.all([
    c.env.DB.prepare(`SELECT COALESCE(t.card, '') AS card, t.currency,
      SUM(CASE WHEN t.type = 'expense' AND (t.category_id = ?2 OR t.category_id IN (SELECT id FROM categories WHERE parent_id = ?2 AND user_id = ?1)) THEN -t.amount_eur ELSE 0 END) AS fees,
      SUM(CASE WHEN t.type = 'expense' AND (t.category_id = ?2 OR t.category_id IN (SELECT id FROM categories WHERE parent_id = ?2 AND user_id = ?1)) THEN 1 ELSE 0 END) AS fees_n,
      SUM(CASE WHEN (t.type = 'expense' AND t.category_id = ?3) OR (t.type = 'transfer' AND t.transfer_group IS NOT NULL AND t.source = 'capture' AND t.amount < 0) THEN abs(t.amount_eur) ELSE 0 END) AS cash,
      SUM(CASE WHEN (t.type = 'expense' AND t.category_id = ?3) OR (t.type = 'transfer' AND t.transfer_group IS NOT NULL AND t.source = 'capture' AND t.amount < 0) THEN 1 ELSE 0 END) AS cash_n,
      SUM(CASE WHEN t.type = 'expense' OR (t.type = 'transfer' AND t.transfer_group IS NOT NULL AND t.source = 'capture' AND t.amount < 0) THEN abs(t.amount_eur) ELSE 0 END) AS paid,
      SUM(CASE WHEN (t.type = 'expense' OR (t.type = 'transfer' AND t.transfer_group IS NOT NULL AND t.source = 'capture' AND t.amount < 0))
        AND ${fxMissingSql('t')} THEN 1 ELSE 0 END) AS paid_missing
    FROM transactions t INDEXED BY tx_user_occurred
    WHERE t.user_id = ?1 AND t.deleted_at IS NULL AND t.duplicate_of IS NULL AND t.occurred_at >= ?4 AND t.occurred_at < ?5
    GROUP BY COALESCE(t.card, ''), t.currency`)
      .bind(u, fees, atm, from, to).all<{ card: string; currency: string; fees: number; fees_n: number; cash: number; cash_n: number; paid: number; paid_missing: number }>(),
    cardFxAll(c.env.DB, u),
  ]);
  return c.json(feesView(rows, cardsFx, { fees, cash: atm }));
});

/**
 * Spese per paese: il paese di ogni spesa è dove eri quel giorno (shared/countries.ts), non la valuta. Per paese:
 * totale, giorni, media al giorno, di cui abbonamenti, giorni stimati e i soggiorni trovati da soli.
 * "Casa" è il paese con più giorni di spesa negli ultimi 6 mesi: i suoi giorni non sono soggiorni.
 */
statsApi.get('/countries', async (c) => {
  const { from, to } = period(c);
  const { rows, trips } = await loadPlaces(c.env.DB, uid(c), from, to);
  return c.json(countriesView(rows, trips, from, to));
});

/** Dove eri un giorno e perché (dettaglio di una spesa). */
statsApi.get('/place', async (c) => {
  const day = c.req.query('day');
  if (!isDay(day)) bad('Serve il giorno');
  const { rows, trips } = await loadPlaces(c.env.DB, uid(c), day, shiftDay(day, 1));
  return c.json(placeView(rows, trips, day));
});

/** Mese per mese: spesa di ogni categoria principale negli ultimi N mesi interi più quello in corso (al massimo 12). */
statsApi.get('/months', async (c) => {
  const today = civilToday(c.req.query('today'));
  const n = intBetween(c.req.query('months'), 6, 2, 12);
  const months = lastMonths(today, n);
  const u = uid(c);
  const db = c.env.DB;
  const [rows, cats] = await Promise.all([
    db.prepare(`SELECT substr(occurred_at, 1, 7) AS m, category_id, SUM(-amount_eur) AS total FROM transactions INDEXED BY tx_user_occurred
      WHERE user_id = ? AND deleted_at IS NULL AND duplicate_of IS NULL AND type = 'expense' AND occurred_at >= ? AND occurred_at < date(?, '+1 day')
      GROUP BY m, category_id`).bind(u, `${months[0]}-01`, today).all<{ m: string; category_id: string | null; total: number }>(),
    db.prepare('SELECT id, parent_id FROM categories WHERE user_id = ?').bind(u).all<{ id: string; parent_id: string | null }>(),
  ]);
  const parentOf = new Map(cats.results.map((x) => [x.id, x.parent_id ?? x.id]));
  // La tabella sta in shared/stats.ts: stesse righe e stesso ordine nella copia sul telefono (shared/local.ts).
  return c.json(monthsView(rows.results, months, parentOf));
});

/**
 * Ripartizione del reddito del periodo (shared/income.ts): entrate che contano come reddito, spese nei gruppi del piano,
 * messo via. Solo fino a oggi compreso (`today` dell'app). Due letture raggruppate: movimenti per mese, categoria, conto e
 * tipo; lati dei giroconti nei conti di destinazione (solo se il piano ne ha). I dettagli si aprono dai Movimenti.
 */
statsApi.get('/income', async (c) => {
  const { from, to } = period(c);
  if (to <= from) bad('Periodo vuoto');
  const today = await requestDay(c);
  const u = uid(c);
  const db = c.env.DB;
  const [user, cats, accs] = await Promise.all([
    db.prepare('SELECT income_plan, timezone FROM users WHERE id = ?').bind(u).first<{ income_plan: string | null; timezone: string | null }>(),
    db.prepare('SELECT id, parent_id, kind, nature, archived FROM categories WHERE user_id = ?').bind(u).all<CatRow>(),
    db.prepare('SELECT id, type FROM accounts WHERE user_id = ?').bind(u).all<AccRow>(),
  ]);
  const saved = readPlan(user?.income_plan ?? null);
  const plan = saved ? resolvePlan(saved, cats.results, accs.results) : defaultPlan(cats.results, accs.results);
  const range = incomeRange(from, to, today);
  const MISSING = fxMissingSql();
  const marked = Object.keys(plan.accounts).filter((a) => accs.results.some((x) => x.id === a));
  // D1 accetta 100 parametri: con più di 90 conti scelti si leggono tutti i giroconti del periodo e si tengono quelli dei
  // conti scelti (il piano ne ammette 200; prima si guardavano i primi 90 e «Messo via» dipendeva dall'ordine, audit del
  // 10 dic, D08). Le righe lette sono le stesse: l'indice per data scorre comunque tutto il periodo.
  const listed = marked.length <= 90 ? marked : [];
  const markedSet = new Set(marked);
  const [rows, transfers] = await Promise.all([
    db.prepare(`SELECT substr(occurred_at, 1, 7) AS month, category_id, account_id, type, SUM(amount_eur) AS total, COUNT(*) AS count,
                       COUNT(CASE WHEN ${MISSING} THEN 1 END) AS missing, COUNT(CASE WHEN status = 'review' THEN 1 END) AS review
                FROM transactions WHERE user_id = ? AND deleted_at IS NULL AND duplicate_of IS NULL AND type <> 'transfer'
                  AND occurred_at >= ? AND occurred_at < ? GROUP BY month, category_id, account_id, type`)
      .bind(u, range.from, range.to).all<IncomeRow>(),
    marked.length
      ? db.prepare(`SELECT substr(t.occurred_at, 1, 7) AS month, t.account_id, t.amount, t.amount_eur,
                         CASE WHEN ${fxMissingSql('t')} THEN 1 ELSE 0 END AS missing,
                         (SELECT o.account_id FROM transactions o WHERE o.user_id = t.user_id AND o.transfer_group = t.transfer_group
                            AND o.id <> t.id AND o.deleted_at IS NULL ORDER BY o.id LIMIT 1) AS other
                  FROM transactions t WHERE t.user_id = ? AND t.deleted_at IS NULL AND t.duplicate_of IS NULL AND t.type = 'transfer'
                    AND t.source <> 'adjustment' AND t.occurred_at >= ? AND t.occurred_at < ?${listed.length ? ` AND t.account_id IN (${placeholders(listed)})` : ''}
                  ORDER BY t.occurred_at, t.id`)
        .bind(u, range.from, range.to, ...listed).all<TransferRow>()
      : { results: [] as TransferRow[] },
  ]);
  return c.json(computeIncome({ from, to, today, plan, saved: !!saved, categories: cats.results, rows: rows.results,
    transfers: transfers.results.filter((t) => t.account_id != null && markedSet.has(t.account_id)), timezone: user?.timezone ?? DEFAULT_TIMEZONE }));
});
