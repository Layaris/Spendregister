// Copia completa dei dati sul telefono: le stesse risposte delle API del server (GET), calcolate dalla copia locale.
// Ogni funzione rifà la query del server che ha lo stesso percorso (worker/*.ts); i test d'integrazione confrontano
// le due risposte sullo stesso archivio (tests/integration, "copia completa"). Se cambi una query del server,
// cambia anche qui.
import { displayValue, intBetween, isCurrencyCode, MAX_OFFSET, roundMilli } from './money';
import { foldSearch } from './text';
import { fxMissingRow } from './review';
import { addFlow, balanceDetails, balanceRange, balanceSeries } from './balance';
import { civilToday, daysBetween, DEFAULT_TIMEZONE, historyDays, isDay, lastMonths, monthStart, periodForecast, previousPeriod, sameDaysBefore, shiftDay, zonedIso } from './time';
import { cardsView, feesView, fxFeeEstimate, type CardFx } from './cardfx';
import { COUNTRY_FROM, COUNTRY_TO, countriesView, daysIn, isCountryCode, isPlaceSource, placeDays, placeRows, placeView, placeWindow, type PlaceRow, type PlaceSource, type PlaceTrip } from './countries';
import { fixedPayments } from './trips';
import { budgetRanges, computeBudget, isMonth, type BudgetRow, type SpendSums } from './budget';
import { budgetAlerts, findDuplicates, hideDismissed, monthForecast, silentDevices, type Alert } from './insights';
import { computeIncome, defaultPlan, resolvePlan, incomeRange, readPlan, type AccRow, type CatRow, type IncomeRow, type TransferRow } from './income';
import { paymentsUntil, recurringView, REPLACED_DAYS, REPLACED_NOTE, type Period } from './recurring';
import { monthsView, statsSums } from './stats';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Row = Record<string, any>;

export interface SyncExtras {
  user_id: string;
  today: string;
  rates: Record<string, number | null>;
  rate_dates?: Record<string, string>;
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

/**
 * Righe appena scaricate da /sync/full. I movimenti arrivano in ordine di data (l'indice che il server ha già) con il
 * numero di riga del database in `_r`: qui tornano nell'ordine di inserimento, come le altre tabelle e come arrivano
 * poi i movimenti nuovi, e `_r` si toglie. Le righe senza `_r` (arrivate dopo con /sync) restano in fondo, nel loro
 * ordine; una copia che non ne ha resta com'è.
 */
function insertOrder(rows: Row[]): Row[] {
  if (!rows.some((r) => r._r != null)) return rows;
  const numbered = rows.filter((r) => r._r != null).sort((a, b) => a._r - b._r);
  return [...numbered, ...rows.filter((r) => r._r == null)].map(({ _r, ...r }) => { void _r; return r; });
}

// ---- piccoli aiuti uguali a SQLite ----
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
// Stessa ricerca senza maiuscole del server (shared/text.ts), lettere accentate comprese (caso 37).
const fold = foldSearch;
/**
 * `= … COLLATE NOCASE` di SQLite, usato dal server per i negozi di «spesa insolita» e delle ricorrenti: solo le lettere
 * A-Z diventano minuscole, «CAFFÈ» e «Caffè» restano diversi (U09: la copia li univa e le risposte cambiavano).
 */
// Chiavi già calcolate: lo stesso nome torna su migliaia di movimenti (ricorrenti e «spesa insolita» lo piegano una
// volta per riga). Si svuota oltre 5.000 nomi, come merchantKey (shared/merchants.ts).
const nocaseMemo = new Map<string, string>();
const nocaseKey = (s: string) => {
  const known = nocaseMemo.get(s);
  if (known !== undefined) return known;
  if (nocaseMemo.size >= 5000) nocaseMemo.clear();
  const key = s.replace(/[A-Z]/g, (c) => c.toLowerCase());
  nocaseMemo.set(s, key);
  return key;
};
export const nocaseEq = (a: string | null | undefined, b: string | null | undefined) => a != null && b != null && nocaseKey(a) === nocaseKey(b);
const plusDay = (day: string) => shiftDay(day, 1);
const parseJson = <T>(s: unknown, fallback: T): T => {
  if (typeof s !== 'string' || !s) return fallback;
  try { return JSON.parse(s) as T; } catch { return fallback; }
};
const live = (t: Row) => t.deleted_at == null && t.duplicate_of == null;
/** Ordine della lista dei movimenti (worker/transactions.ts): dal più recente, poi l'inserimento, poi l'id. */
const byNewest = (a: Row, b: Row) => cmp(b.occurred_utc, a.occurred_utc) || cmp(b.created_at, a.created_at) || cmp(b.id, a.id);
const sumBy = <T>(xs: T[], f: (x: T) => number) => xs.reduce((a, x) => a + f(x), 0);

type CurrencyTotal = { amount: number; eur: number };
type LedgerTotals = { accounts: Map<string | null, Map<string, CurrencyTotal>>; review: number };

type TripChoices = Map<string, 'in' | 'out'>;

function tripInfo(trip: Row) {
  const { id, name, place, start_date, end_date } = trip;
  return { id, name, place, start_date, end_date, stages: trip.stages ?? null, country: trip.country ?? null };
}

export class LocalDb {
  cursor: number;
  extras: SyncExtras;
  tables: Record<string, Map<string, Row>>;
  /** Movimenti ordinati per occurred_at (per i periodi): ricostruiti solo se cambiano i movimenti. */
  private byTime: Row[] | null = null;
  /** Movimenti nell'ordine della lista (/transactions senza `from`): ricostruiti solo se cambiano i movimenti. */
  private byNew: Row[] | null = null;
  private totals: LedgerTotals | null = null;

  /** Come account_totals su D1. Qui restano solo importi registrati, prima di arrotondare o
   * applicare i cambi di oggi. Cambi, valuta del conto e conti archiviati si rileggono a ogni vista. */
  private ledgerTotals(): LedgerTotals {
    if (this.totals) return this.totals;
    const accounts: LedgerTotals['accounts'] = new Map();
    let review = 0;
    for (const t of this.txs()) {
      if (t.status === 'review' && t.deleted_at == null) review++;
      if (!live(t)) continue;
      const id = t.account_id ?? null;
      let currencies = accounts.get(id);
      if (!currencies) accounts.set(id, currencies = new Map());
      let sum = currencies.get(t.currency);
      if (!sum) currencies.set(t.currency, sum = { amount: 0, eur: 0 });
      sum.amount += t.amount;
      sum.eur += t.amount_eur;
    }
    return this.totals = { accounts, review };
  }

  constructor(s: LocalSnapshot) {
    this.cursor = s.cursor;
    this.extras = s.extras;
    this.tables = {};
    for (const t of LOCAL_TABLES) this.tables[t] = new Map(insertOrder(s.tables[t] ?? []).map((r) => [keyOf(t, r), r]));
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
    void reset;
    if (JSON.stringify(extras) !== JSON.stringify(this.extras)) changed = true;
    this.extras = extras;
    this.cursor = cursor;
    if (changes?.transactions?.length || removed?.transactions?.length) { this.byTime = null; this.byNew = null; this.totals = null; }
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
    if (!this.byTime) this.byTime = this.rows('transactions').sort((a, b) => cmp(a.occurred_at, b.occurred_at) || cmp(a.id, b.id));
    return this.byTime;
  }
  /**
   * Tutti i movimenti nell'ordine della lista, se sono già pronti o se `build` dice di prepararli: filtrarli basta,
   * perché `byNewest` finisce sull'id e due righe non finiscono mai a pari merito.
   */
  private txsNewest(build: boolean): Row[] | null {
    if (!this.byNew && build) this.byNew = this.rows('transactions').sort(byNewest);
    return this.byNew;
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
      // Date illeggibili: risponde il server con 400, come fa per /stats e /stats/fees (audit dell'8 dic sera, A4 e A12).
      case '/transactions': return (q.from && !isDay(q.from)) || (q.to && !isDay(q.to)) ? undefined : this.transactions(q);
      case '/stats': return isDay(q.from) && isDay(q.to) ? this.stats(q.from, q.to, q.currency, civilToday(q.today, now), q.country, q.links==='1') : undefined;
      case '/stats/explain': {
        const today = civilToday(q.today, now);
        if (!isDay(q.date) || q.date > today) return undefined;
        const active = new Set<string>();
        const info = balanceDetails(0, 0, 0);
        for (const a of this.rows('accounts')) {
          if (a.archived) continue;
          active.add(a.id);
          if (!a.initial_balance) continue;
          const rate = a.currency === 'EUR' ? 1 : this.extras.rates[a.currency];
          if (rate) info.start += Math.round(a.initial_balance * rate);
          else info.missing++;
        }
        const from = shiftDay(q.date, 1), tomorrow = shiftDay(today, 1);
        const { accounts } = this.ledgerTotals();
        for (const id of active) {
          const totals = accounts.get(id);
          if (totals) for (const value of totals.values()) info.start += value.eur;
        }
        // Senza cambio prima della data: il saldo di partenza è incompleto anche lui (come il server, N1).
        for (const t of this.rows('transactions')) if (t.occurred_at < from && live(t) && active.has(t.account_id) && fxMissingRow(t)) info.missing++;
        for (const t of this.period(from, null)) {
          if (!live(t) || !active.has(t.account_id)) continue;
          if (fxMissingRow(t)) info.missing++;
          const future = t.occurred_at >= tomorrow;
          addFlow(info, future ? 'future' : t.type, t.amount_eur);
          if (future && info.upcoming.length < 12) info.upcoming.push({ id: t.id, merchant: t.merchant, day: t.occurred_at.slice(0, 10), amount: t.amount_eur });
        }
        return info;
      }
      case '/stats/balance': return this.balance(q, now);
      case '/stats/fees': return isDay(q.from) && isDay(q.to) ? this.fees(q.from, q.to) : undefined;
      case '/stats/countries': return isDay(q.from) && isDay(q.to) ? this.countries(q.from, q.to) : undefined;
      case '/stats/place': return isDay(q.day) ? this.place(q.day) : undefined;
      case '/stats/months': return this.months(q, utcToday);
      case '/stats/income': {
        if (!isDay(q.from) || !isDay(q.to) || q.to <= q.from) return undefined;
        return this.income(q.from, q.to, isDay(q.today) ? q.today : zonedIso(now, this.extras.settings.timezone ?? DEFAULT_TIMEZONE).slice(0, 10));
      }
      case '/budgets': {
        // Come il server: senza la data dell'app vale il giorno nel fuso del bilancio.
        const today = isDay(q.today) ? q.today : zonedIso(now, this.extras.settings.timezone ?? DEFAULT_TIMEZONE).slice(0, 10);
        // Stesso controllo del mese del server (`isMonth`): «2026-13» dava giorni NaN (U19).
        const month = isMonth(q.month) ? q.month : today.slice(0, 7);
        return this.budgetView(month, today);
      }
      case '/insights': return this.insights(isDay(q.today) ? q.today : zonedIso(now, this.extras.settings.timezone ?? DEFAULT_TIMEZONE).slice(0, 10));
      case '/recurring': return this.recurring(isDay(q.today) ? q.today : utcToday);
      case '/cards': return this.cards(now, q.month);
      case '/trips': return this.trips();
      case '/fx': {
        const cur = (q.currency ?? 'EUR').toUpperCase();
        if (q.date || (cur !== 'EUR' && !(cur in this.extras.rates))) return undefined;
        const date = this.extras.rate_dates?.[cur];
        return { currency: cur, eurPerUnit: cur === 'EUR' ? 1 : this.extras.rates[cur], ...(date && { date }) };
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

  // ---- /stats/income (worker/stats.ts): le stesse due letture raggruppate del server ----
  income(from: string, to: string, today: string) {
    const categories = this.rows('categories').map((c) => ({ id: c.id, parent_id: c.parent_id ?? null, kind: c.kind, nature: c.nature ?? null, archived: c.archived })) as CatRow[];
    const accounts = this.rows('accounts').map((a) => ({ id: a.id, type: a.type ?? null })) as AccRow[];
    const saved = readPlan(this.extras.settings.income_plan ?? null);
    const plan = saved ? resolvePlan(saved, categories, accounts) : defaultPlan(categories, accounts);
    const range = incomeRange(from, to, today);
    const groups = new Map<string, IncomeRow>();
    const marked = new Set(Object.keys(plan.accounts).filter((a) => this.tables.accounts.has(a)));
    const transfers: TransferRow[] = [];
    // Lati dei giroconti per gruppo, letti una volta (come l'indice tx_transfer del server).
    let legs: Map<string, Row[]> | null = null;
    const otherLeg = (t: Row) => {
      if (t.transfer_group == null) return null;
      if (!legs) {
        legs = new Map();
        for (const o of this.rows('transactions')) if (o.transfer_group != null && o.deleted_at == null) legs.set(o.transfer_group, [...(legs.get(o.transfer_group) ?? []), o]);
      }
      return (legs.get(t.transfer_group) ?? []).filter((o) => o.id !== t.id).sort((a, b) => cmp(a.id, b.id))[0]?.account_id ?? null;
    };
    const rows = this.period(range.from, range.to).filter(live);
    for (const t of rows) {
      const month = String(t.occurred_at).slice(0, 7);
      if (t.type === 'transfer') {
        if (t.source === 'adjustment' || !marked.has(t.account_id)) continue;
        transfers.push({ month, account_id: t.account_id, amount: t.amount, amount_eur: t.amount_eur, missing: fxMissingRow(t) ? 1 : 0, other: otherLeg(t) });
        continue;
      }
      const k = JSON.stringify([month, t.category_id ?? null, t.account_id ?? null, t.type]);
      const g = groups.get(k) ?? { month, category_id: t.category_id ?? null, account_id: t.account_id ?? null, type: t.type, total: 0, count: 0, missing: 0, review: 0 };
      g.total += t.amount_eur; g.count += 1;
      if (fxMissingRow(t)) g.missing += 1;
      if (t.status === 'review') g.review += 1;
      groups.set(k, g);
    }
    return computeIncome({ from, to, today, plan, saved: !!saved, categories, rows: [...groups.values()], transfers, timezone: this.extras.settings.timezone ?? DEFAULT_TIMEZONE });
  }

  // ---- /bootstrap (worker/catalog.ts) ----
  bootstrap() {
    const rates = this.extras.rates;
    const accounts = this.rows('accounts').filter((a) => !a.archived).sort((a, b) => a.position - b.position || cmp(a.name, b.name));
    const sums = this.ledgerTotals();
    return {
      accounts: accounts.map((a) => {
        let same = 0, other = 0;
        const totals = sums.accounts.get(a.id);
        if (totals) for (const [currency, value] of totals) {
          if (currency === a.currency) same += value.amount;
          else other += value.eur;
        }
        const rate = a.currency !== 'EUR' ? rates[a.currency] ?? null : 1;
        const extra = other && rate ? Math.round(other / rate) : 0;
        const balance = roundMilli((a.initial_balance ?? 0) + same + extra, a.currency);
        // Movimenti in euro su un conto senza cambio: non entrano nel saldo nativo, si dicono a parte (caso 47).
        return { ...a, balance, balance_eur: rate ? Math.round(balance * rate) : null, unconverted_eur: other && !rate ? other : 0 };
      }),
      categories: this.rows('categories').filter((c) => !c.archived).sort((a, b) => a.position - b.position || cmp(a.name, b.name)),
      archived_categories: this.rows('categories').filter((c) => c.archived).sort((a, b) => a.position - b.position || cmp(a.name, b.name))
        .map((c) => ({ id: c.id, name: c.name, parent_id: c.parent_id, kind: c.kind, color: c.color, icon: c.icon })),
      archived_accounts: this.rows('accounts').filter((a) => a.archived).sort((a, b) => a.position - b.position || cmp(a.name, b.name))
        .map((a) => ({ id: a.id, name: a.name, currency: a.currency })),
      labels: this.rows('labels').sort((a, b) => cmp(a.name, b.name)),
      review_count: sums.review,
      settings: this.extras.settings,
      account: this.extras.account,
    };
  }

  // ---- /transactions (worker/transactions.ts) ----
  private labelNames(): Map<string, string> { return new Map(this.rows('labels').map((l) => [l.id, l.name])); }
  /** Un movimento come lo restituisce il server. `names`: id → nome delle etichette, costruita una volta per lettura. */
  private shape(t: Row, names = this.labelNames()) {
    const { label_ids, ...rest } = t;
    const labels = String(label_ids ?? '').split(',').filter(Boolean).map((id) => names.get(id)).filter((x): x is string => !!x);
    return { ...rest, labels, review_choices: parseJson<string[]>(t.review_choices, []), rule_ids: parseJson<string[]>(t.rule_ids, []) };
  }

  /** Scelte manuali per viaggio e movimento, con la stessa chiave doppia di trip_items. */
  private tripChoices(only?: string) {
    const choices = new Map<string, TripChoices>();
    for (const item of this.tables.trip_items.values()) {
      if (only != null && item.trip_id !== only) continue;
      if (item.mode !== 'in' && item.mode !== 'out') continue;
      let byTx = choices.get(item.trip_id);
      if (!byTx) {
        byTx = new Map();
        choices.set(item.trip_id, byTx);
      }
      byTx.set(item.transaction_id, item.mode);
    }
    return choices;
  }

  /** Pagamenti degli abbonamenti confermati: fuori dai viaggi se non contati a mano (shared/trips.ts, worker/places.ts). */
  private fixed(): Set<string> {
    const subs = this.rows('recurring').filter((r) => r.status === 'confirmed')
      .map((r) => ({ merchant: r.merchant, amount_eur: r.amount_eur, amount: r.amount ?? null, currency: r.currency ?? null, auto_add: r.auto_add }));
    if (!subs.length) return new Set();
    const names = new Set(subs.map((s) => nocaseKey(s.merchant)));
    const expense = (t: Row) => live(t) && t.type === 'expense';
    const rows = this.rows('transactions').filter((t) => expense(t) && t.merchant != null && names.has(nocaseKey(t.merchant)));
    const groups = new Set(rows.map((t) => t.split_group).filter(Boolean));
    const all = groups.size ? new Set([...rows, ...this.rows('transactions').filter((t) => expense(t) && groups.has(t.split_group))]) : rows;
    return fixedPayments([...all] as unknown as PlaceSource[], subs);
  }

  private inTrip(tripId: string, fixed = this.fixed()): (t: Row) => boolean {
    const trip = this.tables.trips.get(tripId);
    const choices = this.tripChoices(tripId).get(tripId);
    if (!trip) return (t) => choices?.get(t.id) === 'in';
    const end = plusDay(trip.end_date);
    return (t) => {
      const mode = choices?.get(t.id);
      return mode === 'in' || (mode !== 'out' && t.occurred_at >= trip.start_date && t.occurred_at < end && !fixed.has(t.id));
    };
  }

  transactions(q: Record<string, string>) {
    const like = q.q ? fold(q.q) : null;
    const cats = q.category && q.category !== '-' ? (q.exact === '1' ? new Set<string | null>([q.category]) : this.withChildren(q.category)) : null;
    const dcur = isCurrencyCode(q.dcur) && q.dcur !== 'EUR' ? q.dcur : null;
    const dRate = dcur ? this.extras.rates[dcur] ?? null : null;
    const perEur = dRate ? 1 / dRate : null;
    const base = dcur && perEur ? dcur : null;
    const val = (t: Row) => displayValue(t as { currency: string; amount: number; amount_eur: number }, base, perEur);
    const unknown = (t: Row) => fxMissingRow(t) && t.currency !== base;
    const trip = q.trip ? this.inTrip(q.trip) : null;
    const inCountry = isCountryCode(q.country) ? this.inCountry(q.country, q.from || COUNTRY_FROM, q.to || COUNTRY_TO) : null;
    const min = q.min && Number.isFinite(Number(q.min)) ? Number(q.min) : null;
    const max = q.max && Number.isFinite(Number(q.max)) ? Number(q.max) : null;
    // Filtri validi decisi una volta, non per ogni movimento.
    const currency = q.currency && isCurrencyCode(q.currency) ? q.currency : null;
    const type = q.type && ['expense', 'income', 'transfer'].includes(q.type) ? q.type : null;
    const notAcc = q.notacc ? new Set(q.notacc.split(' ').filter(Boolean)) : null;
    // Una lettura senza filtri (l'elenco di Movimenti) ordina tutti i movimenti una volta sola e li lascia pronti:
    // da lì in poi anche le letture filtrate li scorrono senza riordinare niente, perché il filtro tiene l'ordine.
    // Con un filtro e l'elenco non ancora pronto si ordinano solo le righe trovate, come prima.
    const wide = !q.to && !q.status && !q.account && !notAcc && !q.category && !q.merchant && !currency
      && !inCountry && !type && !q.card && !q.label && min == null && max == null && !trip && !like;
    const ready = q.from ? null : this.txsNewest(wide);
    const rows = (ready ?? (q.from ? this.period(q.from, q.to || null) : this.rows('transactions'))).filter((t) => {
      if (t.deleted_at != null) return false;
      if (q.to && !(t.occurred_at < q.to)) return false;
      if (q.counted==='1' && (t.duplicate_of!=null || !(t.amount_eur<0 || (t.amount_eur===0 && t.fx_rate!=null && t.amount<0)))) return false;
      if (q.status && t.status !== q.status) return false;
      if (q.account && t.account_id !== q.account) return false;
      if (notAcc && t.account_id != null && notAcc.has(t.account_id)) return false;
      if (q.category === '-' && t.category_id != null) return false;
      if (cats && !cats.has(t.category_id)) return false;
      if (q.merchant && t.merchant !== q.merchant) return false;
      if (currency && t.currency !== currency) return false;
      if (inCountry && !inCountry(t)) return false;
      if (type && t.type !== type) return false;
      if (q.card) { if (q.card === '-' ? t.card != null : t.card !== q.card) return false; }
      if (q.label && !String(t.label_ids ?? '').split(',').includes(q.label)) return false;
      if ((min != null || max != null) && unknown(t)) return false;
      if (min != null && !(Math.abs(val(t)) >= min)) return false;
      if (max != null && !(Math.abs(val(t)) <= max)) return false;
      if (trip && !trip(t)) return false;
      // La ricerca nel testo per ultima: è il controllo più caro (cinque campi da piegare) e così tocca solo alle righe
      // che hanno già passato gli altri filtri. Sono tutte condizioni in «e»: l'ordine non cambia il risultato.
      if (like && ![t.merchant, t.merchant_raw, t.note, t.card, t.place].some((v) => v != null && fold(String(v)).includes(like))) return false;
      return true;
    });
    if (!ready) rows.sort(byNewest);
    const limit = intBetween(q.limit, 100, 1, 500);
    const offset = intBetween(q.offset, 0, 0, MAX_OFFSET);
    const page = rows.slice(offset, offset + limit);
    const names = this.labelNames();
    const items = page.map((t) => this.shape(t, names));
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
    return { ...this.shape(t), capture: null, rules: [], card_fx: fx ? { ...fx } : null, fx_fee: fxFeeEstimate(fx, t.currency, t.amount_eur, fxMissingRow(t)), split };
  }

  // ---- /stats (worker/stats.ts) ----
  stats(from: string, to: string, currency: string | undefined, today: string, country?: string, includeLinks=false) {
    const cur = isCurrencyCode(currency) ? currency! : null;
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
    // Gruppi come nel server (categoria, tipo, carta, segno); le somme le fa statsSums (shared/stats.ts).
    const groups = new Map<string, { category_id: string | null; nature: string | null; card: string | null; sign: number; total: number; count: number }>();
    for (const t of rows) {
      // Importi minuscoli con il cambio (60 IDR → 0 €): contano lo stesso (caso 283).
      const sign = t.amount_eur < 0 ? -1 : t.amount_eur > 0 ? 1 : t.fx_rate != null && t.amount < 0 ? -1 : t.fx_rate != null && t.amount > 0 ? 1 : 0;
      const k = JSON.stringify([t.category_id, t.nature, t.card, sign]);
      const g = groups.get(k) ?? { category_id: t.category_id, nature: t.nature, card: t.card, sign, total: 0, count: 0 };
      g.total += t.amount_eur; g.count += 1; groups.set(k, g);
    }
    const gl = [...groups.values()].sort((a, b) => cmpNull(a.category_id, b.category_id) || cmpNull(a.nature, b.nature) || cmpNull(a.card, b.card) || a.sign - b.sign);
    const { totals, by_category, by_subcategory, income_by_category, by_nature, by_card, links } = statsSums(gl, parentOf,includeLinks);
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
    const same = sameDaysBefore(from, to, today);
    const sums = (list: Row[]) => ({ spent: sumBy(list.filter((t) => t.amount_eur < 0), (t) => -t.amount_eur), income: sumBy(list.filter((t) => t.amount_eur > 0), (t) => t.amount_eur) });
    const dailyRows = [...daily.values()].sort((a, b) => cmp(a.day, b.day));
    const { totalDays, elapsed, spent_to_date, planned, forecast } = periodForecast(dailyRows, from, to, today);
    return {
      from, to, spent: totals.spent, income: totals.income, count: totals.count,
      previous: { from: prevFrom, to: prevTo, ...sums(prev) },
      previous_same: same && { from: same[0], to: same[1], ...sums(prev.filter((t) => t.occurred_at < same[1])) },
      forecast, spent_to_date, planned, missing_fx: rows.filter(fxMissingRow).length,
      missing_fx_by_type: { expense: rows.filter((t) => fxMissingRow(t) && t.amount < 0).length, income: rows.filter((t) => fxMissingRow(t) && t.amount > 0).length },
      days: { total: totalDays, elapsed },
      by_category, by_subcategory, income_by_category, by_nature,
      by_merchant: [...merch].map(([merchant, v]) => ({ merchant, ...v })).sort((a, b) => b.total - a.total || cmp(a.merchant, b.merchant)).slice(0, 10),
      by_card, links,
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
    // Un solo arrotondamento per coppia di valute, come sul server, anche con più conti.
    for (const [account, totals] of this.ledgerTotals().accounts) {
      if (active && (!account || !activeIds.has(account))) continue;
      const acur = account ? accCur.get(account) ?? null : null;
      for (const [cur, sum] of totals) {
        const key = `${cur}|${acur ?? ''}`;
        const g = groups.get(key) ?? { cur, acur, amount: 0, eur: 0 };
        g.amount += sum.amount;
        g.eur += sum.eur;
        groups.set(key, g);
      }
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
    const groups = new Map<string, { card: string; currency: string; fees: number; fees_n: number; cash: number; cash_n: number; paid: number; paid_missing: number }>();
    for (const t of this.period(from, to)) {
      if (!live(t)) continue;
      const card = t.card ?? '';
      const k = `${card}\u0000${t.currency}`;
      const g = groups.get(k) ?? { card, currency: t.currency, fees: 0, fees_n: 0, cash: 0, cash_n: 0, paid: 0, paid_missing: 0 };
      if (t.type === 'expense' && fees.has(t.category_id)) { g.fees += -t.amount_eur; g.fees_n += 1; }
      if (cash(t)) { g.cash += Math.abs(t.amount_eur); g.cash_n += 1; }
      if (t.type === 'expense' || (t.type === 'transfer' && t.transfer_group != null && t.source === 'capture' && t.amount < 0)) {
        g.paid += Math.abs(t.amount_eur);
        if (fxMissingRow(t)) g.paid_missing += 1;
      }
      groups.set(k, g);
    }
    return feesView([...groups.values()].sort((a, b) => cmp(a.card, b.card) || cmp(a.currency, b.currency)), this.rows('card_settings') as CardFx[]);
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
    const n = intBetween(q.months, 6, 2, 12);
    const months = lastMonths(today, n);
    const parentOf = this.parentOf();
    const grouped = new Map<string, { m: string; category_id: string | null; total: number }>();
    for (const t of this.period(`${months[0]}-01`, plusDay(today))) {
      if (!live(t) || t.type !== 'expense') continue;
      const k = JSON.stringify([t.occurred_at.slice(0, 7), t.category_id]);
      const g = grouped.get(k) ?? { m: t.occurred_at.slice(0, 7), category_id: t.category_id, total: 0 };
      g.total += -t.amount_eur; grouped.set(k, g);
    }
    // Righe nell'ordine del GROUP BY del server, poi la tabella da monthsView (shared/stats.ts).
    return monthsView([...grouped.values()].sort((a, b) => cmp(a.m, b.m) || cmpNull(a.category_id, b.category_id)), months, parentOf);
  }

  // ---- /budgets (worker/budgets.ts) ----
  budgetView(month: string, today: string) {
    const budgets = this.rows('budgets') as unknown as BudgetRow[];
    const r = budgetRanges(month, budgets);
    const sums = new Map<string | null, SpendSums>();
    for (const t of this.period(r.lo, r.to)) {
      if (!live(t) || t.type !== 'expense') continue;
      const key = (t.category_id ?? null) as string | null;
      const s = sums.get(key) ?? { category_id: key, m: 0, y: 0, b: 0, mm: 0, bm: 0, ym: 0 };
      const missing = fxMissingRow(t) ? 1 : 0;
      if (t.occurred_at >= r.from) { s.m += t.amount_eur; s.mm += missing; }
      if (t.occurred_at >= r.yearStart) { s.y += t.amount_eur; s.ym += missing; }
      if (t.occurred_at >= r.before && t.occurred_at < r.from) { s.b += t.amount_eur; s.bm += missing; }
      sums.set(key, s);
    }
    const inc = r.needsIncome ? this.period(`${r.base}-01`, r.from).filter((t) => live(t) && t.type === 'income') : null;
    return computeBudget(month, today, budgets, [...sums.values()], this.rows('categories') as unknown as Array<{ id: string; parent_id: string | null }>,
      inc ? { income: sumBy(inc, (t) => t.amount_eur), missing: inc.filter(fxMissingRow).length } : null);
  }

  // ---- /insights (worker/insights.ts) ----
  insights(today: string) {
    const features = this.features();
    const out: { alerts: Alert[]; forecast: unknown; week: unknown } = { alerts: [], forecast: null, week: null };
    const L = (t: Row) => live(t);
    if (features.alerts) {
      out.alerts.push(...silentDevices(this.extras.devices as Array<{ name: string; last_capture_at: string | null }>, today));
      // Spesa insolita: almeno il doppio della media dello stesso negozio (almeno 3 spese prima) e 10 € in più.
      // Solo fino a oggi, come il server (audit del 10 dic, D28).
      const recent = this.period(shiftDay(today, -7), plusDay(today)).filter((t) => L(t) && t.type === 'expense' && t.merchant != null)
        .sort((a, b) => cmp(b.occurred_at, a.occurred_at)).slice(0, 40).sort((a, b) => cmp(a.id, b.id));
      if (recent.length) {
        const yearAgo = shiftDay(today, -365);
        const pool = this.period(yearAgo, null).filter((x) => L(x) && x.type === 'expense' && x.merchant != null && !fxMissingRow(x));
        // Un gruppo per negozio, non un giro sull'anno intero per ognuna delle 40 spese (stesse righe e stesso
        // ordine: il gruppo si riempie scorrendo il pool). Come i pagamenti degli abbonamenti, audit del 10 dic, P02.
        const byMerchant = new Map<string, Row[]>();
        for (const x of pool) {
          const k = nocaseKey(x.merchant);
          const g = byMerchant.get(k);
          if (g) g.push(x); else byMerchant.set(k, [x]);
        }
        for (const r of recent) {
          const key = nocaseKey(r.merchant);
          const xs = (byMerchant.get(key) ?? []).filter((x) => x.id !== r.id && x.occurred_at < r.occurred_at);
          const n = xs.length;
          const avg = n ? sumBy(xs, (x) => -x.amount_eur) / n : null;
          const amount = -r.amount_eur;
          if (n >= 3 && avg && amount >= avg * 2 && amount - avg >= 10_000) {
            out.alerts.push({ id: `unusual:${r.id}`, kind: 'unusual', tx: r.id, amount, avg: Math.round(avg), merchant: r.merchant });
          }
        }
      }
      const dups = this.period(shiftDay(today, -15), null).filter((t) => L(t) && t.type !== 'transfer').slice(0, 2000)
        .map((t) => ({ id: t.id, merchant: t.merchant, amount: t.amount, currency: t.currency, type: t.type, amount_eur: t.amount_eur, occurred_utc: t.occurred_utc, split_group: t.split_group }));
      for (const d of findDuplicates(dups, shiftDay(today, -14))) out.alerts.push(d);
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
      out.alerts.push(...budgetAlerts(budget, today));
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
      // Movimenti dopo oggi nei conti attivi: la Home parte dal saldo di oggi (D29, come il server).
      const active = new Set(this.rows('accounts').filter((a) => !a.archived).map((a) => a.id));
      const later = this.period(plusDay(today), null).filter((t) => L(t) && active.has(t.account_id));
      out.forecast = { ...monthForecast(past, nowRows), after_today: sumBy(later, (t) => t.amount_eur) };
    }
    if (features.weekly_summary) {
      const week = this.period(shiftDay(today, -6), plusDay(today)).filter((t) => L(t) && t.type === 'expense');
      const prev = this.period(shiftDay(today, -13), shiftDay(today, -6)).filter((t) => L(t) && t.type === 'expense');
      const byCat = new Map<string | null, number>();
      for (const t of week) byCat.set(t.category_id, (byCat.get(t.category_id) ?? 0) - t.amount_eur);
      const top = [...byCat].map(([category_id, total]) => ({ category_id, total })).sort((a, b) => b.total - a.total || cmpNull(a.category_id, b.category_id)).slice(0, 3);
      out.week = { from: shiftDay(today, -6), to: today, spent: -sumBy(week, (t) => t.amount_eur) || 0, count: week.length, previous: -sumBy(prev, (t) => t.amount_eur) || 0, top,
        missing_fx: week.filter(fxMissingRow).length, previous_missing_fx: prev.filter(fxMissingRow).length };
    }
    return out;
  }

  // ---- /recurring (worker/recurring.ts) ----
  recurring(today: string) {
    const since = shiftDay(today, -800);
    const end = plusDay(today);
    const saved = this.rows('recurring').map((r) => ({
      id: r.id, merchant: r.merchant, category_id: r.category_id, amount_eur: r.amount_eur, period: r.period as Period, every: r.every, status: r.status,
      last_date: r.last_date, auto_add: r.auto_add, account_id: r.account_id, amount: r.amount, currency: r.currency, updated_at: r.updated_at, day: r.day ?? null,
      rejected_tx: r.rejected_tx ?? null, skipped_dates: r.skipped_dates ?? null,
    }));
    const occ = (t: Row) => ({
      id: t.id, source: t.source,
      merchant: t.merchant, day: t.occurred_at.slice(0, 10), amount_eur: t.amount_eur, category_id: t.category_id, amount: t.amount, currency: t.currency,
      account_id: t.account_id, group: t.split_group ?? t.id, fx_missing: fxMissingRow(t) ? 1 : 0,
    });
    // Le spese divise contano intere (worker/recurring.ts): nella prima lista entrano anche le quote spostate dopo
    // oggi, nella seconda le quote che il filtro per negozio e data lascia fuori (`withSplitParts` sul server).
    const rows = this.period(since, null).filter((t) => live(t) && t.type === 'expense' && t.merchant != null && (t.occurred_at < end || t.split_group != null)).map(occ);
    const confirmedNames = saved.filter((r) => r.status === 'confirmed').map((r) => r.merchant);
    const confirmedKeys = new Set(confirmedNames.filter((n) => n != null).map(nocaseKey));
    const paid = this.txs().filter((t) => live(t) && t.type === 'expense' && t.merchant != null && t.occurred_at < end && confirmedKeys.has(nocaseKey(t.merchant)));
    const groups = new Set(paid.filter((t) => t.split_group != null).map((t) => t.split_group as string));
    const have = groups.size ? new Set(paid.map((t) => t.id)) : null;
    const parts = have ? this.txs().filter((t) => t.split_group != null && groups.has(t.split_group) && !have.has(t.id) && live(t) && t.type === 'expense') : [];
    const mine = (parts.length ? [...paid, ...parts] : paid).map(occ);
    // Rate di Ledgy tolte perché è arrivata la spesa vera (worker/recurring.ts).
    const replaced = this.period(shiftDay(today, -REPLACED_DAYS), null)
      .filter((t) => t.source === 'recurring' && t.deleted_at != null && t.note === REPLACED_NOTE)
      .map((t) => ({ external_id: t.external_id ?? null, day: t.occurred_at.slice(0, 10) }));
    const main = this.rows('accounts').filter((a) => !a.archived).sort((a, b) => a.position - b.position || (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0))[0];
    return recurringView(saved, paymentsUntil(rows, today), paymentsUntil(mine, today), today, replaced, main?.id ?? null, this.rows('accounts').filter((a) => a.archived).map((a) => a.id));
  }

  // ---- /cards (worker/cards.ts) ----
  cards(now: Date, monthParam?: string) {
    const month = /^\d{4}-\d{2}$/.test(monthParam ?? '') ? monthParam! : zonedIso(now, this.extras.settings.timezone ?? DEFAULT_TIMEZONE).slice(0, 7);
    const used = new Map<string, { name: string; count: number; month_spent: number }>();
    for (const t of this.txs()) {
      if (!live(t) || t.card == null || t.card === '') continue;
      const x = used.get(t.card) ?? { name: t.card, count: 0, month_spent: 0 };
      used.set(t.card, x);
      if (t.type !== 'expense') continue;
      x.count += 1;
      if (t.amount_eur < 0 && t.occurred_at.slice(0, 7) === month) x.month_spent += -t.amount_eur;
    }
    return cardsView([...used.values()], (this.extras.card_sources ?? []).filter((s) => s.card), this.extras.parsers ?? [], this.rows('card_settings') as CardFx[]);
  }

  // ---- /trips/:id (worker/trips.ts) ----
  tripDetail(id: string) {
    const trip = this.tables.trips.get(id);
    if (!trip) return undefined;
    const fixed = this.fixed();
    const inTrip = this.inTrip(id, fixed);
    const choices = this.tripChoices(id).get(id);
    const end = plusDay(trip.end_date);
    const home: Row[] = [];
    const days = daysBetween(trip.start_date, trip.end_date) + 1;
    const before = shiftDay(trip.start_date, -90);
    let first: string | null = null;
    let normal = 0;
    let count = 0;
    let duplicates = 0;
    let income = 0;
    let spent = 0;
    const stageDays = new Map<string,{day:string; currency:string; amount:number; eur:number; missing:number}>();
    const byCat = new Map<string | null, { category_id: string | null; total: number; count: number }>();
    const byCur = new Map<string, { currency: string; amount: number; eur: number; missing: number; pending: number }>();

    // Un solo giro dello storico dà anche il primo giorno del bilancio e le spese normali dei 90 giorni prima.
    for (const t of this.tables.transactions.values()) {
      if (t.deleted_at != null) continue;
      if (t.duplicate_of != null) {
        if (inTrip(t)) duplicates++;
        continue;
      }
      if (first == null || t.occurred_at < first) first = t.occurred_at;
      if (!inTrip(t)) {
        if (t.type === 'expense' && t.occurred_at >= before && t.occurred_at < trip.start_date && !fixed.has(t.id)) normal -= t.amount_eur;
        if (fixed.has(t.id) && !choices?.has(t.id) && t.occurred_at >= trip.start_date && t.occurred_at < end) home.push(t);
        continue;
      }
      count++;
      if (t.type === 'income') income += t.amount_eur;
      if (t.type !== 'expense') continue;
      spent -= t.amount_eur;
      if (trip.stages) {
        const day = t.occurred_at.slice(0,10), key = day+t.currency;
        const row = stageDays.get(key) ?? {day,currency:t.currency,amount:0,eur:0,missing:0};
        row.amount -= t.amount;
        row.eur -= t.amount_eur;
        if (fxMissingRow(t)) row.missing++;
        stageDays.set(key,row);
      }
      const cat = byCat.get(t.category_id) ?? { category_id: t.category_id, total: 0, count: 0 };
      cat.total -= t.amount_eur;
      cat.count++;
      byCat.set(t.category_id, cat);
      const cur = byCur.get(t.currency) ?? { currency: t.currency, amount: 0, eur: 0, missing: 0, pending: 0 };
      cur.amount -= t.amount;
      cur.eur -= t.amount_eur;
      if (fxMissingRow(t)) {
        cur.missing++;
        cur.pending -= t.amount;
      }
      byCur.set(t.currency, cur);
    }
    const normalDays = historyDays(first, trip.start_date, 90);
    const by_currency = [...byCur.values()].sort((a, b) => b.eur - a.eur || cmp(a.currency, b.currency));
    return {
      ...tripInfo(trip), stage_days:trip.stages ? [...stageDays.values()].sort((a,b)=>cmp(a.day+a.currency,b.day+b.currency)) : undefined, days, count, spent: spent || 0, income: income || 0,
      per_day: Math.round((spent || 0) / days),
      fixed: home.sort((a, b) => cmp(a.occurred_at, b.occurred_at) || cmp(a.id, b.id))
        .map((t) => ({ id: t.id, merchant: t.merchant, day: t.occurred_at.slice(0, 10), spent: -t.amount_eur || 0, category_id: t.category_id })),
      normal_per_day: normal && normalDays ? Math.round(normal / normalDays) : null,
      by_category: [...byCat.values()].sort((a, b) => b.total - a.total || cmpNull(a.category_id, b.category_id)), by_currency,
      duplicates, missing: by_currency.reduce((a, r) => a + r.missing, 0),
    };
  }

  // ---- /trips (worker/trips.ts) ----
  private tripTotals(trip: Row, manual: TripChoices | undefined, indexed: boolean, fixed: Set<string>) {
    // Come sul server: le spese nelle date senza scelta esplicita, più quelle aggiunte a mano.
    // Un volo comprato prima conta una sola volta anche se poi si allargano le date del viaggio.
    const end = plusDay(trip.end_date);
    const within = indexed ? this.period(trip.start_date, end)
      : this.rows('transactions').filter((t) => t.occurred_at >= trip.start_date && t.occurred_at < end);
    const expense = (t: Row) => live(t) && t.type === 'expense';
    const expenses = within.filter((t) => expense(t) && !manual?.has(t.id) && !fixed.has(t.id));
    for (const [id, mode] of manual ?? []) {
      if (mode !== 'in') continue;
      const t = this.tables.transactions.get(id);
      if (t && expense(t)) expenses.push(t);
    }

    let spent = 0;
    let missing = 0;
    let magnitude = 0;
    let fractional = false;
    for (const t of expenses) {
      spent -= t.amount_eur;
      magnitude += Math.abs(t.amount_eur);
      if (!Number.isInteger(t.amount_eur)) fractional = true;
      if (fxMissingRow(t)) missing++;
    }
    // Anche un backup con millesimi frazionari può dare un totale intero. Come per le somme
    // oltre la precisione di JavaScript, conserva l'ordine del dettaglio.
    if (fractional || !Number.isSafeInteger(magnitude)) {
      const selected = new Set(expenses);
      spent = 0;
      for (const t of this.tables.transactions.values()) if (selected.has(t)) spent -= t.amount_eur;
    }
    return { spent: spent || 0, missing };
  }

  trips() {
    const trips = this.rows('trips').sort((a, b) => cmp(b.start_date, a.start_date) || cmp(a.id, b.id));
    const choices = this.tripChoices();
    const fixed = this.fixed();
    // Per un viaggio solo, se /bootstrap non ha già preparato l'indice, evitiamo di ordinare tutto lo storico.
    const indexed = this.byTime != null || trips.length > 1;
    return { items: trips.map((tr) => ({ ...tripInfo(tr), ...this.tripTotals(tr, choices.get(tr.id), indexed, fixed) })) };
  }
}

/** Ordine di SQLite: NULL prima di tutto. */
function cmpNull(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a == null) return -1;
  if (b == null) return 1;
  return cmp(a, b);
}
