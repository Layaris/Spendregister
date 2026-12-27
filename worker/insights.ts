// Avvisi (spesa insolita, possibili doppioni, commissioni, budget quasi finito), previsione di fine mese
// basata solo sullo storico e riepilogo della settimana. Tutto calcolato al volo con poche query aggregate.
import { Hono } from 'hono';
import { accountInfo } from './auth';
import { budgetView } from './budgets';
import { fxMissingSql, requestDay, uid, type AppEnv } from './lib';
import { monthStart, shiftDay } from '../shared/time';
import { seedCategoryId } from './seed';
import { budgetAlerts, findDuplicates, hideDismissed, monthForecast, silentDevices, type Alert } from '../shared/insights';
export { findDuplicates, type Alert };

export const insightsApi = new Hono<AppEnv>();

const LIVE = "t.user_id = ?1 AND t.deleted_at IS NULL AND t.duplicate_of IS NULL";

insightsApi.get('/', async (c) => {
  const db = c.env.DB;
  const u = uid(c);
  const today = await requestDay(c);
  const { features, dismissed_alerts } = await accountInfo(db, u);
  const out: { alerts: Alert[]; forecast: unknown; week: unknown } = { alerts: [], forecast: null, week: null };

  if (features.alerts) {
    const feeCategory = await seedCategoryId(db, u, 'cat_fin_fees');
    const [unusual, dups, fees, budget] = await Promise.all([
      // Spesa insolita: almeno il doppio della media dello stesso negozio (con almeno 3 spese prima) e almeno 10 € in più.
      // Le spese senza cambio sono importi sconosciuti, non 0 €: fuori dalla media e dal conteggio (audit dell'8 dic sera, A5).
      // Solo fino a oggi: 40 spese con una data futura nascondevano quella insolita di oggi (audit del 10 dic, D28).
      db.prepare(`WITH recent AS (SELECT t.id, t.merchant, -t.amount_eur AS amount, t.occurred_at FROM transactions t INDEXED BY tx_user_occurred
          WHERE ${LIVE} AND t.type = 'expense' AND t.merchant IS NOT NULL AND t.occurred_at >= ?2 AND t.occurred_at < date(?4, '+1 day') ORDER BY t.occurred_at DESC LIMIT 40)
        SELECT r.id, r.merchant, r.amount, AVG(-x.amount_eur) AS avg, COUNT(x.id) AS n FROM recent r
        LEFT JOIN transactions x INDEXED BY tx_user_merchant ON x.user_id = ?1 AND x.merchant = r.merchant COLLATE NOCASE AND x.type = 'expense'
          AND x.deleted_at IS NULL AND x.duplicate_of IS NULL AND x.id <> r.id AND x.occurred_at < r.occurred_at AND x.occurred_at >= ?3
          AND NOT (${fxMissingSql('x')})
        GROUP BY r.id`).bind(u, shiftDay(today, -7), shiftDay(today, -365), today).all<{ id: string; merchant: string; amount: number; avg: number | null; n: number }>(),
      // Possibili doppioni: stesso importo e negozio a meno di un'ora di distanza, negli ultimi 14 giorni.
      // Si leggono solo i movimenti di quei giorni e si confrontano qui (un join sulla tabella intera leggeva tutto lo storico).
      db.prepare(`SELECT t.id, t.merchant, t.amount, t.currency, t.type, t.amount_eur, t.occurred_utc, t.split_group FROM transactions t INDEXED BY tx_user_occurred
          WHERE ${LIVE} AND t.type <> 'transfer' AND t.occurred_at >= ?2 LIMIT 2000`).bind(u, shiftDay(today, -15))
        .all<{ id: string; merchant: string | null; amount: number; currency: string; type: string; amount_eur: number; occurred_utc: string; split_group: string | null }>(),
      // Commissioni bancarie del mese, per carta.
      db.prepare(`SELECT COALESCE(t.card, '') AS card, -SUM(t.amount_eur) AS total FROM transactions t INDEXED BY tx_user_occurred
        WHERE ${LIVE} AND t.type = 'expense' AND t.occurred_at >= ?2 AND t.occurred_at < date(?4, '+1 day') AND (t.category_id = ?3 OR t.category_id IN (SELECT id FROM categories WHERE parent_id = ?3 AND user_id = ?1))
        GROUP BY t.card ORDER BY total DESC, card`).bind(u, monthStart(today), feeCategory, today).all<{ card: string; total: number }>(),
      budgetView(db, u, today.slice(0, 7), today),
    ]);
    // Cattura ferma: un telefono che mandava spese non ne manda da più di 2 giorni (batteria, comando rotto, permessi).
    const { results: devs } = await db.prepare('SELECT name, last_capture_at FROM devices WHERE user_id = ? AND revoked_at IS NULL AND last_capture_at IS NOT NULL')
      .bind(u).all<{ name: string; last_capture_at: string }>();
    out.alerts.push(...silentDevices(devs, today));
    for (const r of unusual.results) {
      if (r.n >= 3 && r.avg && r.amount >= r.avg * 2 && r.amount - r.avg >= 10_000) {
        out.alerts.push({ id: `unusual:${r.id}`, kind: 'unusual', tx: r.id, amount: r.amount, avg: Math.round(r.avg), merchant: r.merchant });
      }
    }
    for (const d of findDuplicates(dups.results, shiftDay(today, -14))) out.alerts.push(d);
    const feeTotal = fees.results.reduce((s, f) => s + f.total, 0);
    if (feeTotal >= 1000) {
      out.alerts.push({ id: `fees:${today.slice(0, 7)}`, kind: 'fees', category_id: feeCategory, amount: feeTotal, cards: fees.results.filter((f) => f.card) });
    }
    out.alerts.push(...budgetAlerts(budget, today));
    // Chiusi con la X su qualunque telefono: non tornano (1 dic 2026, prima restavano solo nel browser).
    out.alerts = hideDismissed(out.alerts, dismissed_alerts);
  }

  if (features.forecast) {
    // Ultimi 3 mesi interi: media per categoria; servono almeno 2 mesi con movimenti.
    const from = monthStart(today, -3);
    const cur = monthStart(today);
    const [past, now, later] = await Promise.all([
      db.prepare(`SELECT substr(t.occurred_at, 1, 7) AS m, t.type, t.category_id, SUM(t.amount_eur) AS total FROM transactions t INDEXED BY tx_user_occurred
        WHERE ${LIVE} AND t.type <> 'transfer' AND t.occurred_at >= ?2 AND t.occurred_at < ?3
        GROUP BY m, t.type, t.category_id`).bind(u, from, cur).all<{ m: string; type: string; category_id: string | null; total: number }>(),
      db.prepare(`SELECT t.type, t.category_id, SUM(t.amount_eur) AS total FROM transactions t INDEXED BY tx_user_occurred
        WHERE ${LIVE} AND t.type <> 'transfer' AND t.occurred_at >= ?2 AND t.occurred_at < date(?3, '+1 day')
        GROUP BY t.type, t.category_id`).bind(u, cur, today).all<{ type: string; category_id: string | null; total: number }>(),
      // Movimenti con una data dopo oggi nei conti della Home: il saldo dei conti li conta già, la previsione parte dal
      // saldo di oggi (audit del 10 dic, D29: una spesa di febbraio abbassava il «Saldo a fine mese» di dicembre).
      db.prepare(`SELECT COALESCE(SUM(t.amount_eur), 0) AS total FROM transactions t INDEXED BY tx_user_occurred
        WHERE ${LIVE} AND t.occurred_at >= date(?2, '+1 day') AND t.account_id IN (SELECT id FROM accounts WHERE user_id = ?1 AND archived = 0)`)
        .bind(u, today).first<{ total: number }>(),
    ]);
    out.forecast = { ...monthForecast(past.results, now.results), after_today: later?.total ?? 0 };
  }

  if (features.weekly_summary) {
    const [w, prev, top] = await Promise.all([
      // Le spese senza cambio sono importi sconosciuti, non 0 €: si contano a parte e la Home non fa il confronto
      // (audit del 10 dic, D30: «−100% sulla settimana prima» con una sola spesa in dollari senza cambio).
      db.prepare(`SELECT COALESCE(-SUM(t.amount_eur), 0) AS spent, COUNT(*) AS n, COALESCE(SUM(${fxMissingSql('t')}), 0) AS missing FROM transactions t INDEXED BY tx_user_occurred WHERE ${LIVE} AND t.type = 'expense'
        AND t.occurred_at >= date(?2, '+1 day') AND t.occurred_at < date(?3, '+1 day')`).bind(u, shiftDay(today, -7), today).first<{ spent: number; n: number; missing: number }>(),
      db.prepare(`SELECT COALESCE(-SUM(t.amount_eur), 0) AS spent, COALESCE(SUM(${fxMissingSql('t')}), 0) AS missing FROM transactions t INDEXED BY tx_user_occurred WHERE ${LIVE} AND t.type = 'expense'
        AND t.occurred_at >= date(?2, '+1 day') AND t.occurred_at < date(?3, '+1 day')`).bind(u, shiftDay(today, -14), shiftDay(today, -7)).first<{ spent: number; missing: number }>(),
      db.prepare(`SELECT t.category_id, -SUM(t.amount_eur) AS total FROM transactions t INDEXED BY tx_user_occurred WHERE ${LIVE} AND t.type = 'expense'
        AND t.occurred_at >= date(?2, '+1 day') AND t.occurred_at < date(?3, '+1 day') GROUP BY t.category_id ORDER BY total DESC, t.category_id LIMIT 3`).bind(u, shiftDay(today, -7), today).all<{ category_id: string | null; total: number }>(),
    ]);
    out.week = { from: shiftDay(today, -6), to: today, spent: w?.spent ?? 0, count: w?.n ?? 0, previous: prev?.spent ?? 0, top: top.results,
      missing_fx: w?.missing ?? 0, previous_missing_fx: prev?.missing ?? 0 };
  }
  return c.json(out);
});
