// Copia completa dei dati sul telefono: le stesse risposte delle API del server (GET), calcolate dalla copia locale.
// Ogni funzione rifà la query del server che ha lo stesso percorso (worker/*.ts); i test d'integrazione confrontano
// le due risposte sullo stesso archivio (tests/integration, "copia completa"). Se cambi una query del server,
// cambia anche qui.
import { displayValue, roundMilli } from './money';
import { foldSearch } from './text';
import { appLabel } from './apps';
import { balanceRange, balanceSeries } from './balance';
import { civilToday, DEFAULT_TIMEZONE, isDay, periodForecast, previousPeriod, zonedIso } from './time';
import { fxFeeEstimate, type CardFx } from './cardfx';
import { COUNTRY_FROM, COUNTRY_TO, countriesView, daysIn, isCountryCode, isPlaceSource, placeDays, placeRows, placeView, placeWindow, type PlaceRow, type PlaceTrip } from './countries';
import { budgetAlert, findDuplicates, hideDismissed, silentDevices, type Alert } from './insights';
import { groupOccurrences, recurringView, REPLACED_DAYS, REPLACED_NOTE, type Period } from './recurring';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Row = Record<string, any>;

export interface SyncExtras {
  user_id: string;
  today: string;
  rates: Record<string, number | null>;
  devices: Array<{ name: string; last_capture_at: string | null }>;
  card_sources?: Array<{ key: string; card: string }>;
  parsers?: Array<{ name: string; app: string }>;
  settings: Row & { features?: Record<string, boolean>; dismissed_alerts?: string[] };
  account: { email: string | null };
}

export interface SyncResponse extends SyncExtras {
  cursor: number;
  reset?: boolean;
  changes?: Record<string, Row[]>;
  removed?: Record<string, string[]>;
}

export const LOCAL_TABLES = ['accounts', 'categories', 'labels', 'transactions', 'budgets', 'recurring', 'trips', 'trip_items', 'card_settings', 'merchant_aliases'] as const;
export type LocalTable = (typeof LOCAL_TABLES)[number];

export function keyOf(table: string, r: Row): string {
  switch (table) {
    case 'budgets': return r.category_id;
    case 'trip_items': return `${r.trip_id}|${r.transaction_id}`;
    case 'card_settings': return r.card;
    case 'merchant_aliases': return r.alias;
    default: return r.id;
  }
}

/** Stato salvato sul telefono. */
export interface LocalSnapshot { cursor: number; extras: SyncExtras; tables: Record<string, Row[]> }

// ---- piccoli aiuti uguali a SQLite ----
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** COLLATE NOCASE di SQLite: solo le lettere A-Z diventano minuscole. */
// Stessa ricerca senza maiuscole del server (shared/text.ts), lettere accentate comprese (caso 37).
const fold = foldSearch;
const nocaseEq = (a: string | null | undefined, b: string | null | undefined) => a != null && b != null && fold(a) === fold(b);
const shift = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const plusDay = (day: string) => shift(day, 1);
const monthStart = (day: string, add = 0) => {
  const [y, m] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + add, 1)).toISOString().slice(0, 10);
};
const parseJson = <T>(s: unknown, fallback: T): T => {
  if (typeof s !== 'string' || !s) return fallback;
  try { return JSON.parse(s) as T; } catch { return fallback; }
};
const live = (t: Row) => t.deleted_at == null && t.duplicate_of == null;
/** Spesa in un'altra valuta senza cambio (il controvalore 0 non è uno zero vero). */
// Senza cambio: né tasso né controvalore (un movimento importato da Wallet ha il controvalore senza tasso, caso 175).
const fxMissingRow = (t: Row) => t.currency !== 'EUR' && t.fx_rate == null && t.amount !== 0 && !t.amount_eur;
const sumBy = <T>(xs: T[], f: (x: T) => number) => xs.reduce((a, x) => a + f(x), 0);

export class LocalDb {
  cursor: number;
  extras: SyncExtras;
  tables: Record<string, Map<string, Row>>;
  /** Movimenti ordinati per occurred_at (per i periodi): ricostruiti dopo ogni modifica. */
  private byTime: Row[] | null = null;

  constructor(s: LocalSnapshot) {
    this.cursor = s.cursor;
    this.extras = s.extras;
    this.tables = {};
    for (const t of LOCAL_TABLES) this.tables[t] = new Map((s.tables[t] ?? []).map((r) => [keyOf(t, r), r]));
  }

  snapshot(): LocalSnapshot {
    const tables: Record<string, Row[]> = {};
    for (const t of LOCAL_TABLES) tables[t] = [...this.tables[t].values()];
    return { cursor: this.cursor, extras: this.extras, tables };
  }

  /** Applica la risposta di GET /api/sync (non `reset`). */
  apply(r: SyncResponse): boolean {
    let changed = false;
    for (const [t, rows] of Object.entries(r.changes ?? {})) {
      const m = this.tables[t];
      if (!m) continue;
      for (const row of rows) { m.set(keyOf(t, row), row); changed = true; }
    }
    for (const [t, keys] of Object.entries(r.removed ?? {})) {
      const m = this.tables[t];
      if (!m) continue;
      for (const k of keys) if (m.delete(k)) changed = true;
    }
    const { cursor, reset, changes, removed, ...extras } = r;
    void reset; void changes; void removed;
    if (JSON.stringify(extras) !== JSON.stringify(this.extras)) changed = true;
    this.extras = extras;
    this.cursor = cursor;
    if (changed) this.byTime = null;
    return changed;
  }

  private rows(t: LocalTable): Row[] { return [...this.tables[t].values()]; }
  private get uid() { return this.extras.user_id; }
  /** Categoria iniziale `base` di questo account, anche col suffisso di un altro profilo (come seedCategoryId del server). */
  private seed(base: string) {
    const own = `${base}~${this.uid}`;
    if (this.tables.categories.has(own)) return own;
    const other = this.rows('categories').filter((c) => String(c.id).startsWith(`${base}~`)).sort((a, b) => (a.archived ? 1 : 0) - (b.archived ? 1 : 0) || cmp(a.id, b.id))[0];
    return other ? String(other.id) : own;
  }
  private txs(): Row[] {
    if (!this.byTime) this.byTime = this.rows('transactions').sort((a, b) => cmp(a.occurred_at, b.occurred_at));
    return this.byTime;
  }
  /** Movimenti con occurred_at in [from, to) (stringhe come in SQLite). */
  private period(from: string, to: string | null): Row[] {
    const all = this.txs();
    let lo = 0;
    let hi = all.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (all[mid].occurred_at < from) lo = mid + 1; else hi = mid; }
    const out: Row[] = [];
    for (let i = lo; i < all.length && (to == null || all[i].occurred_at < to); i++) out.push(all[i]);
    return out;
  }
  private parentOf(): Map<string, string> {
    return new Map(this.rows('categories').map((c) => [c.id, c.parent_id ?? c.id]));
  }
  private withChildren(cat: string): Set<string> {
    const s = new Set([cat]);
    for (const c of this.rows('categories')) if (c.parent_id === cat) s.add(c.id);
    return s;
  }
  private features(): Record<string, boolean> { return this.extras.settings.features ?? {}; }

  /** Risposta locale per un GET dell'API, o `undefined` se questo percorso lo sa solo il server. */
  get(path: string, now = new Date()): unknown | undefined {
    const [p, qs = ''] = path.split('?');
    const q: Record<string, string> = Object.fromEntries(new URLSearchParams(qs));
    const utcToday = now.toISOString().slice(0, 10);
    switch (p) {
      case '/bootstrap': return this.bootstrap();
      case '/transactions': return this.transactions(q);
      case '/stats': return q.from && q.to ? this.stats(q.from, q.to, q.currency, civilToday(q.today, now), q.country) : undefined;
      case '/stats/balance': return this.balance(q, now);
      case '/stats/fees': return q.from && q.to ? this.fees(q.from, q.to) : undefined;
      case '/stats/countries': return isDay(q.from) && isDay(q.to) ? this.countries(q.from, q.to) : undefined;
      case '/stats/place': return isDay(q.day) ? this.place(q.day) : undefined;
      case '/stats/months': return this.months(q, utcToday);
      case '/budgets': {
        // Come il server: senza la data dell'app vale il giorno nel fuso del bilancio.
        const today = isDay(q.today) ? q.today : zonedIso(now, this.extras.settings.timezone ?? DEFAULT_TIMEZONE).slice(0, 10);
        const month = /^\d{4}-\d{2}$/.test(q.month ?? '') ? q.month : today.slice(0, 7);
        return this.budgetView(month, today);
      }
      case '/insights': return this.insights(isDay(q.today) ? q.today : zonedIso(now, this.extras.settings.timezone ?? DEFAULT_TIMEZONE).slice(0, 10));
      case '/recurring': return this.recurring(isDay(q.today) ? q.today : utcToday);
      case '/cards': return this.cards(now, q.month);
      case '/trips': return this.trips();
      case '/fx': {
        const cur = (q.currency ?? 'EUR').toUpperCase();
        if (q.date || (cur !== 'EUR' && !(cur in this.extras.rates))) return undefined;
        return { currency: cur, eurPerUnit: cur === 'EUR' ? 1 : this.extras.rates[cur] };
      }
      default: {
        // Dettaglio di un viaggio anche senza rete, dalla stessa copia dell'elenco (caso 135).
        const trip = p.match(/^\/trips\/([^/]+)$/);
        if (trip && trip[1] !== 'of') return this.tripDetail(decodeURIComponent(trip[1]));
        const m = p.match(/^\/transactions\/([^/]+)$/);
        if (m && !['recategorize', 'confirm-ready'].includes(m[1])) return this.detail(decodeURIComponent(m[1]));
        return undefined;
      }
    }
  }

  // ---- /bootstrap (worker/catalog.ts) ----
  bootstrap() {
    const rates = this.extras.rates;
    const accounts = this.rows('accounts').filter((a) => !a.archived).sort((a, b) => a.position - b.position || cmp(a.name, b.name));
    const sums = new Map<string, { same: number; other: number }>();
    const accCur = new Map(this.rows('accounts').map((a) => [a.id, a.currency]));
    for (const t of this.txs()) {
      if (!live(t) || !t.account_id) continue;
      const s = sums.get(t.account_id) ?? { same: 0, other: 0 };
      if (t.currency === accCur.get(t.account_id)) s.same += t.amount;
      else s.other += t.amount_eur;
      sums.set(t.account_id, s);
    }
    return {
      accounts: accounts.map((a) => {
        const s = sums.get(a.id) ?? { same: 0, other: 0 };
        const rate = a.currency !== 'EUR' ? rates[a.currency] ?? null : 1;
        const extra = s.other && rate ? Math.round(s.other / rate) : 0;
        const balance = roundMilli((a.initial_balance ?? 0) + s.same + extra, a.currency);
        // Movimenti in euro su un conto senza cambio: non entrano nel saldo nativo, si dicono a parte (caso 47).
        return { ...a, balance, balance_eur: rate ? Math.round(balance * rate) : null, unconverted_eur: s.other && !rate ? s.other : 0 };
      }),
      categories: this.rows('categories').filter((c) => !c.archived).sort((a, b) => a.position - b.position || cmp(a.name, b.name)),
      archived_categories: this.rows('categories').filter((c) => c.archived).sort((a, b) => a.position - b.position || cmp(a.name, b.name))
        .map((c) => ({ id: c.id, name: c.name, parent_id: c.parent_id, kind: c.kind, color: c.color, icon: c.icon })),
      archived_accounts: this.rows('accounts').filter((a) => a.archived).sort((a, b) => a.position - b.position || cmp(a.name, b.name))
        .map((a) => ({ id: a.id, name: a.name, currency: a.currency })),
      labels: this.rows('labels').sort((a, b) => cmp(a.name, b.name)),
      review_count: this.rows('transactions').filter((t) => t.status === 'review' && t.deleted_at == null).length,
      settings: this.extras.settings,
      account: this.extras.account,
    };
  }

  // ---- /transactions (worker/transactions.ts) ----
  private shape(t: Row) {
    const names = new Map(this.rows('labels').map((l) => [l.id, l.name]));
    const { label_ids, ...rest } = t;
    const labels = String(label_ids ?? '').split(',').filter(Boolean).map((id) => names.get(id)).filter((x): x is string => !!x);
    return { ...rest, labels, review_choices: parseJson<string[]>(t.review_choices, []), rule_ids: parseJson<string[]>(t.rule_ids, []) };
  }

  private inTrip(tripId: string): (t: Row) => boolean {
    const trip = this.tables.trips.get(tripId);
    const items = this.rows('trip_items').filter((i) => i.trip_id === tripId);
    const out = new Set(items.filter((i) => i.mode === 'out').map((i) => i.transaction_id));
    const inn = new Set(items.filter((i) => i.mode === 'in').map((i) => i.transaction_id));
    const end = trip ? plusDay(trip.end_date) : null;
    return (t) => (!!trip && t.occurred_at >= trip.start_date && t.occurred_at < end! && !out.has(t.id)) || inn.has(t.id);
  }

  transactions(q: Record<string, string>) {
    const like = q.q ? fold(q.q) : null;
    const cats = q.category && q.category !== '-' ? (q.exact === '1' ? new Set<string | null>([q.category]) : this.withChildren(q.category)) : null;
    const dcur = /^[A-Z]{3}$/.test(q.dcur ?? '') && q.dcur !== 'EUR' ? q.dcur : null;
    const dRate = dcur ? this.extras.rates[dcur] ?? null : null;
    const perEur = dRate ? 1 / dRate : null;
    const base = dcur && perEur ? dcur : null;
    const val = (t: Row) => displayValue(t as { currency: string; amount: number; amount_eur: number }, base, perEur);
    const unknown = (t: Row) => fxMissingRow(t) && t.currency !== base;
    const trip = q.trip ? this.inTrip(q.trip) : null;
    const inCountry = isCountryCode(q.country) ? this.inCountry(q.country, q.from || COUNTRY_FROM, q.to || COUNTRY_TO) : null;
    const min = q.min && Number.isFinite(Number(q.min)) ? Number(q.min) : null;
    const max = q.max && Number.isFinite(Number(q.max)) ? Number(q.max) : null;
    const rows = (q.from ? this.period(q.from, q.to || null) : this.rows('transactions')).filter((t) => {
      if (t.deleted_at != null) return false;
      if (q.to && !(t.occurred_at < q.to)) return false;
      if (q.status && t.status !== q.status) return false;
      if (q.account && t.account_id !== q.account) return false;
      if (q.category === '-' && t.category_id != null) return false;
      if (cats && !cats.has(t.category_id)) return false;
      if (q.merchant && t.merchant !== q.merchant) return false;
      if (q.currency && /^[A-Z]{3}$/.test(q.currency) && t.currency !== q.currency) return false;
      if (inCountry && !inCountry(t)) return false;
      if (like && ![t.merchant, t.merchant_raw, t.note, t.card, t.place].some((v) => v != null && fold(String(v)).includes(like))) return false;
      if (q.type && ['expense', 'income', 'transfer'].includes(q.type) && t.type !== q.type) return false;
      if (q.card) { if (q.card === '-' ? t.card != null : t.card !== q.card) return false; }
      if (q.label && !String(t.label_ids ?? '').split(',').includes(q.label)) return false;
      if ((min != null || max != null) && unknown(t)) return false;
      if (min != null && !(Math.abs(val(t)) >= min)) return false;
      if (max != null && !(Math.abs(val(t)) <= max)) return false;
      if (trip && !trip(t)) return false;
      return true;
    });
    rows.sort((a, b) => cmp(b.occurred_utc, a.occurred_utc) || cmp(b.created_at, a.created_at) || cmp(b.id, a.id));
    const limit = Math.min(Math.max(Math.floor(Number(q.limit)) || 100, 1), 500);
    const offset = Math.max(Math.floor(Number(q.offset)) || 0, 0);
    const page = rows.slice(offset, offset + limit);
    const items = page.map((t) => this.shape(t));
    const out: Row = { items, limit, offset, currency: base ?? 'EUR' };
    if (q.day_net === '1') {
      const net = new Map<string, number>(page.map((t) => [t.occurred_at.slice(0, 10), 0]));
      for (const t of rows) {
        const day = t.occurred_at.slice(0, 10);
        if (net.has(day) && t.type !== 'transfer' && t.duplicate_of == null) net.set(day, net.get(day)! + val(t));
      }
      out.day_net = Object.fromEntries(net);
    }
    if (q.sum && !offset) {
      out.summary = {
        count: rows.length,
        spent: -sumBy(rows.filter((t) => t.type === 'expense' && t.duplicate_of == null), val) || 0,
        income: sumBy(rows.filter((t) => t.type === 'income' && t.duplicate_of == null), val),
        missing_fx: rows.filter((t) => t.type !== 'transfer' && t.duplicate_of == null && unknown(t)).length,
      };
    }
    return out;
  }

  /** Dettaglio senza rete: i dati del movimento (testo della notifica e nomi delle regole solo dal server). */
  detail(id: string) {
    const t = this.tables.transactions.get(id);
    if (!t || t.deleted_at != null) return undefined;
    const fx = (t.card ? this.tables.card_settings.get(t.card) : null) as CardFx | null ?? null;
    const split = t.split_group
      ? this.rows('transactions').filter((x) => x.split_group === t.split_group && x.deleted_at == null)
        .sort((a, b) => cmp(a.created_at, b.created_at) || cmp(a.id, b.id))
        .map((x) => ({ id: x.id, amount: x.amount, currency: x.currency, amount_eur: x.amount_eur, category_id: x.category_id }))
      : null;
    return { ...this.shape(t), capture: null, rules: [], card_fx: fx ? { ...fx } : null, fx_fee: fxFeeEstimate(fx, t.currency, t.amount_eur), split };
  }

  // ---- /stats (worker/stats.ts) ----
  stats(from: string, to: string, currency: string | undefined, today: string, country?: string) {
    const cur = /^[A-Z]{3}$/.test(currency ?? '') ? currency! : null;
    const [prevFrom, prevTo] = previousPeriod(from, to);
    const inCountry = isCountryCode(country) ? this.inCountry(country, prevFrom, to) : null;
    const inBase = (t: Row) => live(t) && t.type !== 'transfer' && (!cur || t.currency === cur) && (!inCountry || inCountry(t));
    const rows = this.period(from, to).filter(inBase);
    const parentOf = this.parentOf();
    type Sum = { total: number; count: number };
    const add = <K>(m: Map<K, Sum>, k: K, total: number, count: number) => {
      const s = m.get(k) ?? { total: 0, count: 0 };
      s.total += total; s.count += count; m.set(k, s);
    };
    // Gruppi come nel server (categoria, tipo, carta, segno), poi le somme.
    const groups = new Map<string, { category_id: string | null; nature: string | null; card: string | null; sign: number; total: number; count: number }>();
    for (const t of rows) {
      // Importi minuscoli con il cambio (60 IDR → 0 €): contano lo stesso (caso 283).
      const sign = t.amount_eur < 0 ? -1 : t.amount_eur > 0 ? 1 : t.fx_rate != null && t.amount < 0 ? -1 : t.fx_rate != null && t.amount > 0 ? 1 : 0;
      const k = JSON.stringify([t.category_id, t.nature, t.card, sign]);
      const g = groups.get(k) ?? { category_id: t.category_id, nature: t.nature, card: t.card, sign, total: 0, count: 0 };
      g.total += t.amount_eur; g.count += 1; groups.set(k, g);
    }
    const gl = [...groups.values()].sort((a, b) => cmpNull(a.category_id, b.category_id) || cmpNull(a.nature, b.nature) || cmpNull(a.card, b.card) || a.sign - b.sign);
    const totals = { spent: 0, income: 0, count: 0 };
    const catSum = new Map<string | null, Sum>();
    const subSum = new Map<string | null, Sum>();
    const incomeSum = new Map<string | null, Sum>();
    const natureSum = new Map<string | null, Sum>();
    const cardSum = new Map<string | null, Sum>();
    for (const g of gl) {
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
    const byDesc = (x: { total: number }, y: { total: number }) => y.total - x.total;
    const daily = new Map<string, { day: string; spent: number; income: number; must: number; need: number; want: number }>();
    for (const t of rows) {
      const day = t.occurred_at.slice(0, 10);
      const d = daily.get(day) ?? { day, spent: 0, income: 0, must: 0, need: 0, want: 0 };
      if (t.amount_eur < 0) {
        d.spent += -t.amount_eur;
        if (t.nature === 'must') d.must += -t.amount_eur;
        if (t.nature === 'need') d.need += -t.amount_eur;
        if (t.nature === 'want') d.want += -t.amount_eur;
      } else if (t.amount_eur > 0) d.income += t.amount_eur;
      daily.set(day, d);
    }
    const merch = new Map<string, Sum>();
    for (const t of rows) if (t.amount_eur < 0 && t.merchant != null) add(merch, t.merchant as string, -t.amount_eur, 1);
    const prev = this.period(prevFrom, prevTo).filter(inBase);
    const dailyRows = [...daily.values()].sort((a, b) => cmp(a.day, b.day));
    const { totalDays, elapsed, spent_to_date, planned, forecast } = periodForecast(dailyRows, from, to, today);
    return {
      from, to, spent: totals.spent, income: totals.income, count: totals.count,
      previous: { from: prevFrom, to: prevTo, spent: sumBy(prev.filter((t) => t.amount_eur < 0), (t) => -t.amount_eur), income: sumBy(prev.filter((t) => t.amount_eur > 0), (t) => t.amount_eur) },
      forecast, spent_to_date, planned, missing_fx: rows.filter(fxMissingRow).length,
      missing_fx_by_type: { expense: rows.filter((t) => fxMissingRow(t) && t.amount < 0).length, income: rows.filter((t) => fxMissingRow(t) && t.amount > 0).length },
      days: { total: totalDays, elapsed },
      by_category: [...catSum].map(([category_id, v]) => ({ category_id, ...v })).sort(byDesc),
      by_subcategory: [...subSum].map(([category_id, v]) => ({ category_id, parent_id: category_id ? parentOf.get(category_id) ?? null : null, ...v })).sort(byDesc),
      income_by_category: [...incomeSum].map(([category_id, v]) => ({ category_id, ...v })).sort(byDesc),
      by_nature: [...natureSum].map(([nature, v]) => ({ nature, total: v.total })),
      by_merchant: [...merch].map(([merchant, v]) => ({ merchant, ...v })).sort((a, b) => b.total - a.total || cmp(a.merchant, b.merchant)).slice(0, 10),
      by_card: [...cardSum].map(([card, v]) => ({ card, ...v })).sort(byDesc),
      daily: dailyRows,
    };
  }

  /** Saldo totale giorno per giorno (worker/stats.ts, /stats/balance). */
  balance(q: Record<string, string>, now: Date) {
    const range = balanceRange(q, civilToday(q.today, now));
    if (!range) return { series: [] };
    let initial = 0;
    const active = q.scope === 'active';
    const activeIds = new Set(this.rows('accounts').filter((a) => !a.archived).map((a) => a.id));
    const inScope = (t: Row) => !active || activeIds.has(t.account_id);
    for (const a of this.rows('accounts')) {
      if (!a.initial_balance || (active && a.archived)) continue;
      const rate = a.currency === 'EUR' ? 1 : this.extras.rates[a.currency] ?? null;
      initial += rate ? Math.round(a.initial_balance * rate) : 0;
    }
    // Come worker/stats.ts: oggi la curva vale quanto i conti (caso 221).
    const accCur = new Map(this.rows('accounts').map((a) => [a.id, a.currency]));
    const groups = new Map<string, { cur: string; acur: string | null; amount: number; eur: number }>();
    for (const t of this.rows('transactions')) {
      if (!live(t) || !inScope(t)) continue;
      const acur = (t.account_id && accCur.get(t.account_id)) ?? null;
      const k = `${t.currency}|${acur ?? ''}`;
      const g = groups.get(k) ?? { cur: t.currency, acur, amount: 0, eur: 0 };
      g.amount += t.amount; g.eur += t.amount_eur;
      groups.set(k, g);
    }
    let all = 0;
    for (const g of groups.values()) {
      const rate = g.cur === g.acur && g.cur !== 'EUR' ? this.extras.rates[g.cur] ?? null : null;
      all += rate ? Math.round(g.amount * rate) : g.eur;
    }
    const deltas = new Map<string, number>();
    let after = 0;
    for (const t of this.period(range.start, null)) {
      if (!live(t) || !inScope(t)) continue;
      const d = t.occurred_at.slice(0, 10);
      deltas.set(d, (deltas.get(d) ?? 0) + t.amount_eur);
      after += t.amount_eur;
    }
    return { series: balanceSeries(range, initial + all - after, [...deltas].map(([day, delta]) => ({ day, delta }))) };
  }

  /** Costi bancari per carta (worker/stats.ts, /stats/fees). */
  fees(from: string, to: string) {
    const fees = this.withChildren(this.seed('cat_fin_fees'));
    const atm = this.seed('cat_fin_atm');
    const cash = (t: Row) => (t.type === 'expense' && t.category_id === atm) || (t.type === 'transfer' && t.transfer_group != null && t.source === 'capture' && t.amount < 0);
    const groups = new Map<string, { card: string; currency: string; fees: number; fees_n: number; cash: number; cash_n: number; paid: number }>();
    for (const t of this.period(from, to)) {
      if (!live(t)) continue;
      const card = t.card ?? '';
      const k = `${card}\u0000${t.currency}`;
      const g = groups.get(k) ?? { card, currency: t.currency, fees: 0, fees_n: 0, cash: 0, cash_n: 0, paid: 0 };
      if (t.type === 'expense' && fees.has(t.category_id)) { g.fees += -t.amount_eur; g.fees_n += 1; }
      if (cash(t)) { g.cash += Math.abs(t.amount_eur); g.cash_n += 1; }
      if (t.type === 'expense' || (t.type === 'transfer' && t.transfer_group != null && t.source === 'capture' && t.amount < 0)) g.paid += Math.abs(t.amount_eur);
      groups.set(k, g);
    }
    const fxBy = new Map(this.rows('card_settings').map((f) => [f.card, f as CardFx]));
    const by = new Map<string, { card: string; fees: number; fees_n: number; cash: number; cash_n: number; fx: number; fx_pct: number | null }>();
    for (const r of [...groups.values()].sort((a, b) => cmp(a.card, b.card) || cmp(a.currency, b.currency))) {
      const x = by.get(r.card) ?? { card: r.card, fees: 0, fees_n: 0, cash: 0, cash_n: 0, fx: 0, fx_pct: null };
      x.fees += r.fees; x.fees_n += r.fees_n; x.cash += r.cash; x.cash_n += r.cash_n;
      const f = fxBy.get(r.card);
      const est = fxFeeEstimate(f, r.currency, r.paid);
      if (est != null) { x.fx += est; x.fx_pct = (f!.markup_bp ?? 0) / 100; }
      by.set(r.card, x);
    }
    const results = [...by.values()].filter((x) => x.fees > 0 || x.cash > 0 || x.fx > 0).sort((p, q) => q.fees + q.fx - (p.fees + p.fx));
    return { cards: results, fees: sumBy(results, (r) => r.fees), cash: sumBy(results, (r) => r.cash), fx: sumBy(results, (r) => r.fx) };
  }

  /** Movimenti, viaggi e abbonamenti per sapere dove eri dal giorno `from` a `to` (worker/places.ts, loadPlaces). */
  private placeInputs(from: string, to: string): { rows: PlaceRow[]; trips: PlaceTrip[] } {
    const w = placeWindow(from, to);
    const txs = this.period(w.from, w.to).filter((t) => isPlaceSource(t as { type: string; source: string; amount: number })).map((t) => ({
      id: t.id, occurred_at: t.occurred_at, currency: t.currency, type: t.type, source: t.source, amount: t.amount, amount_eur: t.amount_eur,
      fx_rate: t.fx_rate ?? null, merchant: t.merchant ?? null, split_group: t.split_group ?? null, country: t.country ?? null, phone_tz: t.phone_tz ?? null,
    }));
    const trips = this.rows('trips').filter((tr) => tr.country != null)
      .map((tr) => ({ id: tr.id, name: tr.name, country: tr.country, start_date: tr.start_date, end_date: tr.end_date }));
    const subs = this.rows('recurring').filter((r) => r.status === 'confirmed')
      .map((r) => ({ merchant: r.merchant, amount_eur: r.amount_eur, amount: r.amount ?? null, currency: r.currency ?? null, auto_add: r.auto_add }));
    return { rows: placeRows(txs, subs), trips };
  }

  /** Filtro «paese» (worker/places.ts, countryFilter): scelto a mano, oppure senza scelta e il giorno è lì. */
  private inCountry(code: string, from: string, to: string): (t: Row) => boolean {
    const { rows, trips } = this.placeInputs(from, to);
    const days = new Set(daysIn(placeDays(rows, trips, placeWindow(from, to)), code).filter((d) => d >= from && d < to));
    return (t) => t.country === code || (t.country == null && days.has(t.occurred_at.slice(0, 10)));
  }

  /** Spese per paese (worker/stats.ts, /stats/countries). */
  countries(from: string, to: string) {
    const { rows, trips } = this.placeInputs(from, to);
    return countriesView(rows, trips, from, to);
  }

  /** Dove eri un giorno (worker/stats.ts, /stats/place). */
  place(day: string) {
    const { rows, trips } = this.placeInputs(day, plusDay(day));
    return placeView(rows, trips, day);
  }

  /** Mese per mese (worker/stats.ts, /stats/months). */
  months(q: Record<string, string>, utcToday: string) {
    const today = isDay(q.today) ? q.today : utcToday;
    const n = Math.min(Math.max(Math.floor(Number(q.months)) || 6, 2), 12);
    const [y, m] = today.split('-').map(Number);
    const months = Array.from({ length: n }, (_, i) => new Date(Date.UTC(y, m - 1 - (n - 1 - i), 1)).toISOString().slice(0, 7));
    const parentOf = this.parentOf();
    const grouped = new Map<string, { m: string; category_id: string | null; total: number }>();
    for (const t of this.period(`${months[0]}-01`, plusDay(today))) {
      if (!live(t) || t.type !== 'expense') continue;
      const k = JSON.stringify([t.occurred_at.slice(0, 7), t.category_id]);
      const g = grouped.get(k) ?? { m: t.occurred_at.slice(0, 7), category_id: t.category_id, total: 0 };
      g.total += -t.amount_eur; grouped.set(k, g);
    }
    const by = new Map<string, number[]>();
    for (const r of [...grouped.values()].sort((a, b) => cmp(a.m, b.m) || cmpNull(a.category_id, b.category_id))) {
      const k = (r.category_id ? parentOf.get(r.category_id) : null) ?? '';
      const i = months.indexOf(r.m);
      if (i < 0) continue;
      const arr = by.get(k) ?? new Array(n).fill(0);
      arr[i] += r.total;
      by.set(k, arr);
    }
    const categories = [...by].map(([category_id, values]) => ({ category_id: category_id || null, values, total: values.reduce((a, b) => a + b, 0) }))
      .sort((a, b) => b.total - a.total || cmpNull(a.category_id, b.category_id));
    return { months, categories, totals: months.map((_, i) => sumBy(categories, (x) => x.values[i])), current_partial: true };
  }

  // ---- /budgets (worker/budgets.ts) ----
  budgetView(month: string, today: string) {
    const [yy, mm] = month.split('-').map(Number);
    const from = `${month}-01`;
    const to = `${mm === 12 ? `${yy + 1}-01` : `${yy}-${String(mm + 1).padStart(2, '0')}`}-01`;
    const totalDays = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400_000);
    const elapsed = today < from ? 0 : today >= to ? totalDays : Number(today.slice(8, 10));
    const exp = this.period(from, to).filter((t) => live(t) && t.type === 'expense');
    const budgets = this.rows('budgets').sort((a, b) => cmp(a.category_id, b.category_id));
    const spent = Math.max(0, -sumBy(exp, (t) => t.amount_eur));
    const totalRow = budgets.find((r) => r.category_id === '*');
    const funded = new Set(budgets.map((r) => r.category_id));
    const cats = budgets.filter((r) => r.category_id !== '*').map((r) => {
      const children = this.withChildren(r.category_id);
      const s = Math.max(0, -sumBy(exp.filter((t) => t.category_id === r.category_id || (children.has(t.category_id) && !funded.has(t.category_id))), (t) => t.amount_eur));
      return { category_id: r.category_id as string, amount: r.amount as number, spent: s, left: r.amount - s, pct: r.amount > 0 ? Math.round((s / r.amount) * 100) : 0 };
    }).sort((a, b) => b.pct - a.pct);
    const daysLeft = today < from ? totalDays : today >= to ? 1 : totalDays - elapsed + 1;
    let total: { amount: number; spent: number; left: number; per_day: number; percent: number | null; base_month: string | null; base_income: number | null; base_missing: number } | null = null;
    let rest: { amount: number; spent: number; left: number } | null = null;
    if (totalRow) {
      // Budget in percentuale delle entrate del mese prima (worker/budgets.ts, caso 31).
      const pct = (totalRow.percent ?? null) as number | null;
      const baseMonth = mm === 1 ? `${yy - 1}-12` : `${yy}-${String(mm - 1).padStart(2, '0')}`;
      const inc = pct != null ? this.period(`${baseMonth}-01`, from).filter((t) => live(t) && t.type === 'income') : [];
      const income = pct != null ? Math.max(0, sumBy(inc, (t) => t.amount_eur)) : null;
      const amount = pct != null ? Math.max(0, Math.round((income! * pct) / 10_000 / 10) * 10) : totalRow.amount;
      const left = amount - spent;
      total = { amount, spent, left, per_day: Math.max(0, Math.floor(left / daysLeft / 10) * 10), percent: pct, base_month: pct != null ? baseMonth : null, base_income: income, base_missing: pct != null ? inc.filter(fxMissingRow).length : 0 };
      const carved = sumBy(cats, (c) => c.amount);
      const inCats = sumBy(cats, (c) => c.spent);
      const over = sumBy(cats, (c) => Math.max(0, c.spent - c.amount));
      const restAmount = amount - carved;
      const restSpent = spent - inCats;
      rest = { amount: restAmount, spent: restSpent, left: restAmount - restSpent - over };
    }
    return { month, days: { total: totalDays, elapsed }, total, categories: cats, rest, spent, missing_fx: exp.filter(fxMissingRow).length };
  }

  // ---- /insights (worker/insights.ts) ----
  insights(today: string) {
    const features = this.features();
    const out: { alerts: Alert[]; forecast: unknown; week: unknown } = { alerts: [], forecast: null, week: null };
    const L = (t: Row) => live(t);
    if (features.alerts) {
      out.alerts.push(...silentDevices(this.extras.devices as Array<{ name: string; last_capture_at: string | null }>, today));
      // Spesa insolita: almeno il doppio della media dello stesso negozio (almeno 3 spese prima) e 10 € in più.
      const recent = this.period(shift(today, -7), null).filter((t) => L(t) && t.type === 'expense' && t.merchant != null)
        .sort((a, b) => cmp(b.occurred_at, a.occurred_at)).slice(0, 40).sort((a, b) => cmp(a.id, b.id));
      if (recent.length) {
        const yearAgo = shift(today, -365);
        const pool = this.period(yearAgo, null).filter((x) => L(x) && x.type === 'expense' && x.merchant != null);
        for (const r of recent) {
          const xs = pool.filter((x) => x.id !== r.id && x.occurred_at < r.occurred_at && nocaseEq(x.merchant, r.merchant));
          const n = xs.length;
          const avg = n ? sumBy(xs, (x) => -x.amount_eur) / n : null;
          const amount = -r.amount_eur;
          if (n >= 3 && avg && amount >= avg * 2 && amount - avg >= 10_000) {
            out.alerts.push({ id: `unusual:${r.id}`, kind: 'unusual', tx: r.id, amount, avg: Math.round(avg), merchant: r.merchant });
          }
        }
      }
      const dups = this.period(shift(today, -15), null).filter((t) => L(t) && t.type !== 'transfer').slice(0, 2000)
        .map((t) => ({ id: t.id, merchant: t.merchant, amount: t.amount, currency: t.currency, type: t.type, amount_eur: t.amount_eur, occurred_utc: t.occurred_utc, split_group: t.split_group }));
      for (const d of findDuplicates(dups, shift(today, -14))) out.alerts.push(d);
      const feeCats = this.withChildren(this.seed('cat_fin_fees'));
      const feeBy = new Map<string, number>();
      // Solo fino a oggi: una commissione con data futura non è «di questo mese» già pagata (caso 141).
      for (const t of this.period(monthStart(today), plusDay(today))) {
        if (!L(t) || t.type !== 'expense' || !feeCats.has(t.category_id)) continue;
        const k = t.card ?? '';
        feeBy.set(k, (feeBy.get(k) ?? 0) - t.amount_eur);
      }
      const fees = [...feeBy].map(([card, total]) => ({ card, total })).sort((a, b) => b.total - a.total || cmp(a.card, b.card));
      const feeTotal = sumBy(fees, (f) => f.total);
      if (feeTotal >= 1000) out.alerts.push({ id: `fees:${today.slice(0, 7)}`, kind: 'fees', amount: feeTotal, cards: fees.filter((f) => f.card) });
      const budget = this.budgetView(today.slice(0, 7), today);
      for (const b of budget.categories) {
        const a = budgetAlert(b.category_id, b.spent, b.amount, b.left, today.slice(0, 7));
        if (a) out.alerts.push(a);
      }
      if (budget.total && budget.total.amount > 0) {
        const a = budgetAlert('*', budget.total.spent, budget.total.amount, budget.total.left, today.slice(0, 7));
        if (a) out.alerts.push(a);
      }
      out.alerts = hideDismissed(out.alerts, this.extras.settings.dismissed_alerts);
    }
    if (features.forecast) {
      const from = monthStart(today, -3);
      const cur = monthStart(today);
      const pastG = new Map<string, { m: string; type: string; category_id: string | null; total: number }>();
      for (const t of this.period(from, cur)) {
        if (!L(t) || t.type === 'transfer') continue;
        const k = JSON.stringify([t.occurred_at.slice(0, 7), t.type, t.category_id]);
        const g = pastG.get(k) ?? { m: t.occurred_at.slice(0, 7), type: t.type, category_id: t.category_id, total: 0 };
        g.total += t.amount_eur; pastG.set(k, g);
      }
      const nowG = new Map<string, { type: string; category_id: string | null; total: number }>();
      for (const t of this.period(cur, plusDay(today))) {
        if (!L(t) || t.type === 'transfer') continue;
        const k = JSON.stringify([t.type, t.category_id]);
        const g = nowG.get(k) ?? { type: t.type, category_id: t.category_id, total: 0 };
        g.total += t.amount_eur; nowG.set(k, g);
      }
      const past = [...pastG.values()].sort((a, b) => cmp(a.m, b.m) || cmp(a.type, b.type) || cmpNull(a.category_id, b.category_id));
      const nowRows = [...nowG.values()].sort((a, b) => cmp(a.type, b.type) || cmpNull(a.category_id, b.category_id));
      const months = new Set(past.map((r) => r.m)).size;
      if (months >= 2) {
        const avg = new Map<string, number>();
        let avgIncome = 0;
        for (const r of past) {
          if (r.type === 'income') avgIncome += r.total / months;
          else avg.set(r.category_id ?? '', (avg.get(r.category_id ?? '') ?? 0) - r.total / months);
        }
        const spentNow = new Map<string, number>();
        let incomeNow = 0;
        for (const r of nowRows) {
          if (r.type === 'income') incomeNow += r.total;
          else spentNow.set(r.category_id ?? '', (spentNow.get(r.category_id ?? '') ?? 0) - r.total);
        }
        let expected = 0;
        let spent = 0;
        for (const k of new Set([...avg.keys(), ...spentNow.keys()])) {
          expected += Math.max(avg.get(k) ?? 0, spentNow.get(k) ?? 0);
          spent += spentNow.get(k) ?? 0;
        }
        out.forecast = { months, spent: Math.round(spent), expected_spend: Math.round(expected), income: Math.round(incomeNow), expected_income: Math.round(Math.max(avgIncome, incomeNow)) };
      } else out.forecast = { months, spent: null };
    }
    if (features.weekly_summary) {
      const week = this.period(shift(today, -6), plusDay(today)).filter((t) => L(t) && t.type === 'expense');
      const prev = this.period(shift(today, -13), shift(today, -6)).filter((t) => L(t) && t.type === 'expense');
      const byCat = new Map<string | null, number>();
      for (const t of week) byCat.set(t.category_id, (byCat.get(t.category_id) ?? 0) - t.amount_eur);
      const top = [...byCat].map(([category_id, total]) => ({ category_id, total })).sort((a, b) => b.total - a.total || cmpNull(a.category_id, b.category_id)).slice(0, 3);
      out.week = { from: shift(today, -6), to: today, spent: -sumBy(week, (t) => t.amount_eur) || 0, count: week.length, previous: -sumBy(prev, (t) => t.amount_eur) || 0, top };
    }
    return out;
  }

  // ---- /recurring (worker/recurring.ts) ----
  recurring(today: string) {
    const since = shift(today, -800);
    const end = plusDay(today);
    const saved = this.rows('recurring').map((r) => ({
      id: r.id, merchant: r.merchant, category_id: r.category_id, amount_eur: r.amount_eur, period: r.period as Period, every: r.every, status: r.status,
      last_date: r.last_date, auto_add: r.auto_add, account_id: r.account_id, amount: r.amount, currency: r.currency, updated_at: r.updated_at, day: r.day ?? null,
      rejected_tx: r.rejected_tx ?? null,
    }));
    const occ = (t: Row) => ({
      id: t.id, source: t.source,
      merchant: t.merchant, day: t.occurred_at.slice(0, 10), amount_eur: t.amount_eur, category_id: t.category_id, amount: t.amount, currency: t.currency,
      account_id: t.account_id, group: t.split_group ?? t.id, fx_missing: t.fx_rate == null && t.currency !== 'EUR' && t.amount !== 0 && !t.amount_eur ? 1 : 0,
    });
    const rows = this.period(since, null).filter((t) => live(t) && t.type === 'expense' && t.merchant != null && t.occurred_at < end).map(occ);
    const confirmedNames = saved.filter((r) => r.status === 'confirmed').map((r) => r.merchant);
    const mine = this.txs().filter((t) => live(t) && t.type === 'expense' && t.merchant != null && t.occurred_at < end && confirmedNames.some((n) => nocaseEq(n, t.merchant))).map(occ);
    // Rate di Ledgy tolte perché è arrivata la spesa vera (worker/recurring.ts).
    const replaced = this.period(shift(today, -REPLACED_DAYS), null)
      .filter((t) => t.source === 'recurring' && t.deleted_at != null && t.note === REPLACED_NOTE)
      .map((t) => ({ external_id: t.external_id ?? null, day: t.occurred_at.slice(0, 10) }));
    const main = this.rows('accounts').filter((a) => !a.archived).sort((a, b) => a.position - b.position || (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0))[0];
    return recurringView(saved, groupOccurrences(rows), groupOccurrences(mine), today, replaced, main?.id ?? null);
  }

  // ---- /cards (worker/cards.ts) ----
  cards(now: Date, monthParam?: string) {
    const month = /^\d{4}-\d{2}$/.test(monthParam ?? '') ? monthParam! : zonedIso(now, this.extras.settings.timezone ?? DEFAULT_TIMEZONE).slice(0, 7);
    const map = new Map<string, { name: string; count: number; month_spent: number; sources: string[] }>();
    const get = (name: string) => {
      if (!map.has(name)) map.set(name, { name, count: 0, month_spent: 0, sources: [] });
      return map.get(name)!;
    };
    for (const t of this.txs()) {
      if (!live(t) || t.card == null || t.card === '') continue;
      const x = get(t.card);
      if (t.type !== 'expense') continue;
      x.count += 1;
      if (t.amount_eur < 0 && t.occurred_at.slice(0, 7) === month) x.month_spent += -t.amount_eur;
    }
    const add = (name: string, key: string) => { const x = get(name); const label = appLabel(key) ?? key; if (!x.sources.includes(label)) x.sources.push(label); };
    for (const s of this.extras.card_sources ?? []) if (s.card) add(s.card, s.key);
    for (const p of this.extras.parsers ?? []) add(p.name, p.app.toLowerCase());
    const fx = new Map(this.rows('card_settings').map((f) => [f.card, f]));
    return { items: [...map.values()].map((x) => ({ ...x, fx: fx.get(x.name) ?? null })).sort((a, b) => b.month_spent - a.month_spent || b.count - a.count || a.name.localeCompare(b.name)) };
  }

  // ---- /trips/:id (worker/trips.ts) ----
  tripDetail(id: string) {
    const trip = this.tables.trips.get(id);
    if (!trip) return undefined;
    const inTrip = this.inTrip(id);
    const rows = this.rows('transactions').filter((t) => live(t) && inTrip(t));
    const exp = rows.filter((t) => t.type === 'expense');
    const days = Math.round((Date.parse(`${trip.end_date}T00:00:00Z`) - Date.parse(`${trip.start_date}T00:00:00Z`)) / 86400_000) + 1;
    const before = shift(trip.start_date, -90);
    const spent = -sumBy(exp, (t) => t.amount_eur) || 0;
    const normal = -sumBy(this.rows('transactions').filter((t) => live(t) && t.type === 'expense' && t.occurred_at >= before && t.occurred_at < trip.start_date && !inTrip(t)), (t) => t.amount_eur) || 0;
    const byCat = new Map<string | null, { category_id: string | null; total: number; count: number }>();
    for (const t of exp) { const x = byCat.get(t.category_id) ?? { category_id: t.category_id, total: 0, count: 0 }; x.total -= t.amount_eur; x.count++; byCat.set(t.category_id, x); }
    const byCur = new Map<string, { currency: string; amount: number; eur: number; missing: number; pending: number }>();
    for (const t of exp) { const x = byCur.get(t.currency) ?? { currency: t.currency, amount: 0, eur: 0, missing: 0, pending: 0 }; x.amount -= t.amount; x.eur -= t.amount_eur; if (fxMissingRow(t)) { x.missing++; x.pending -= t.amount; } byCur.set(t.currency, x); }
    const by_currency = [...byCur.values()].sort((a, b) => b.eur - a.eur || cmp(a.currency, b.currency));
    return {
      id: trip.id, name: trip.name, place: trip.place, start_date: trip.start_date, end_date: trip.end_date, country: trip.country ?? null, days, count: rows.length, spent,
      income: sumBy(rows.filter((t) => t.type === 'income'), (t) => t.amount_eur) || 0, per_day: Math.round(spent / days), normal_per_day: normal ? Math.round(normal / 90) : null,
      by_category: [...byCat.values()].sort((a, b) => b.total - a.total || cmpNull(a.category_id, b.category_id)), by_currency,
      duplicates: this.rows('transactions').filter((t) => t.deleted_at == null && t.duplicate_of != null && inTrip(t)).length,
      missing: by_currency.reduce((a, r) => a + r.missing, 0),
    };
  }

  // ---- /trips (worker/trips.ts) ----
  trips() {
    return {
      items: this.rows('trips').sort((a, b) => cmp(b.start_date, a.start_date)).map((tr) => {
        const inTrip = this.inTrip(tr.id);
        const exp = this.rows('transactions').filter((t) => live(t) && t.type === 'expense' && inTrip(t));
        const spent = -sumBy(exp, (t) => t.amount_eur) || 0;
        return { id: tr.id, name: tr.name, place: tr.place, start_date: tr.start_date, end_date: tr.end_date, country: tr.country ?? null, spent, missing: exp.filter(fxMissingRow).length };
      }),
    };
  }
}

/** Ordine di SQLite: NULL prima di tutto. */
function cmpNull(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a == null) return -1;
  if (b == null) return 1;
  return cmp(a, b);
}
