import { daysBetween, shiftDay } from '../shared/time';
import { formatMoney as formatMoneyRaw, formatMovementAmount, missingExchangeRate, type MovementAmount } from '../shared/money';
import type { Stats } from './api';

export { missingExchangeRate };

// «Nascondi gli importi»: le cifre spariscono da ogni testo, non solo dagli importi grandi sfocati (caso 138).
let hidden = false;
export function setHiddenAmounts(v: boolean) { hidden = v; }
export const maskAmount = (s: string) => (hidden ? s.replace(/[−+-]?\d[\d.,\u00a0\u202f ]*\d|[−+-]?\d/g, '••••') : s);
export const formatMoney: typeof formatMoneyRaw = (...args) => maskAmount(formatMoneyRaw(...args));

// Valuta di visualizzazione (Impostazioni): i totali sono in euro sul server e si convertono qui, al tasso di oggi.
let display = { currency: 'EUR', perEur: 1 };
export function setDisplayCurrency(currency: string, perEur: number) {
  display = { currency, perEur };
}
export const displayCurrency = () => display.currency;
/**
 * Unità di un modulo che si sta scrivendo: valuta e cambio di quando si è aperto. Se intanto arriva il cambio o si
 * cambia la valuta di visualizzazione, la cifra scritta resta nella sua valuta (caso 286: 1000 EUR diventavano 1000 SGD = €650).
 */
export const draftUnit = () => ({ ...display });
export const unitToEur = (milli: number, unit: { perEur: number }) => Math.round(milli / unit.perEur);
/** Dai millesimi di euro ai millesimi della valuta di visualizzazione. */
export const toDisplay = (milli: number) => Math.round(milli * display.perEur);
/** Un importo in millesimi di euro, mostrato nella valuta scelta nelle Impostazioni. */
export const eur = (milli: number, sign = false) => formatMoney(toDisplay(milli), display.currency, { sign });
/** Come eur(), ma senza centesimi da un'unità in su (colonne strette): arrotondato, non tagliato (12 dic, quinto giro). */
export const eurRound = (milli: number) => {
  const v = toDisplay(milli);
  if (Math.abs(v) < 1000) return formatMoney(v, display.currency);
  // Arrotondato e poi senza la virgola: tagliare la stringa scriveva «1 €» per 1,99 € (12 dic, quinto giro).
  return formatMoney(Math.round(v / 1000) * 1000, display.currency).replace(/,\d+(?=\D*$)/, '');
};
/** Come eurRound(), dove l'importo intero non ci sta (colonne dei mesi, in rupie si sovrapponevano): «850 mila», «62,4 mln». */
export const eurShort = (milli: number) => {
  const full = eurRound(milli);
  if (full.length <= 8) return full;
  const n = Math.abs(toDisplay(milli)) / 1000;
  const sign = milli < 0 ? '−' : '';
  if (n < 10_000) return full.replace(/\u00a0.*$/, '');
  const k = Math.round(n / 1000);
  if (k < 1000) return `${sign}${k}\u00a0mila`;
  const [m, unit] = n < 999_500_000 ? [n / 1e6, 'mln'] : [n / 1e9, 'mld'];
  return `${sign}${m.toFixed(m < 99.95 ? 1 : 0).replace('.', ',').replace(',0', '')}\u00a0${unit}`;
};
export const movementAmount = (t: MovementAmount) => maskAmount(formatMovementAmount(t, display.currency, display.perEur));
/** Carattere più piccolo per gli importi lunghi, così stanno su una riga: base fino a 9 caratteri, poi scende. */
export const fitSize = (text: string, base: number, min = Math.round(base * 0.6)) => Math.max(min, Math.min(base, Math.round(base * (10 / Math.max(text.length, 10)))));

export const MONTH_NAMES = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
const MONTHS = MONTH_NAMES;
const MONTHS_SHORT = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];
const DAYS = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'];

export const pad = (n: number) => String(n).padStart(2, '0');

/** Data locale YYYY-MM-DD. */
export function localDay(d = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Ora locale con fuso, come la manda il telefono: 2026-11-15T14:32:00+08:00. */
export function localIso(d = new Date()): string {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  return `${localDay(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/**
 * Ora da dare a un movimento di cui si sa solo il giorno: mezzogiorno, ma oggi mai più tardi di adesso. Al mattino le
 * 12:00 erano nel futuro e la spesa restava fuori dal saldo «fino a ora» usato per correggere un conto (22 dic 2026).
 */
export function defaultTime(day: string, now = new Date()): string {
  const at = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  return day === localDay(now) && at < '12:00' ? at : '12:00';
}

/**
 * Giorno e ora scritti a mano, col fuso del telefono come in Aggiungi. Senza fuso il server usava quello del bilancio: in
 * viaggio in Italia le 10:00 dettate all'Assistente valevano le 3 di notte e finivano prima di una notifica delle 9:30.
 */
export const typedAt = (day: string, time: string | null | undefined) => localIso(new Date(`${day}T${time ?? defaultTime(day)}`));

export interface Period { from: string; to: string; label: string }

export function monthPeriod(offset = 0, base = new Date()): Period {
  const d = new Date(base.getFullYear(), base.getMonth() + offset, 1);
  const next = new Date(d.getFullYear(), d.getMonth() + 1, 1);
  const label = `${MONTHS[d.getMonth()][0].toUpperCase()}${MONTHS[d.getMonth()].slice(1)} ${d.getFullYear()}`;
  return { from: localDay(d), to: localDay(next), label };
}

/** L'anno da scrivere accanto a una data: niente se è quello in corso. Da gennaio «mer 23 dic» non dice più quale. */
export const yearOf = (day: string, today = localDay()) => (day.slice(0, 4) === today.slice(0, 4) ? '' : ` ${day.slice(0, 4)}`);

/**
 * "dom 15 nov, 14:32" dalla stringa con fuso, senza convertirla nel fuso del browser. `year`: anche l'anno, quando non è
 * quello in corso (no sotto un'intestazione che lo dice già).
 */
export function formatWhen(iso: string, withTime = true, year = true): string {
  const [date, time = ''] = iso.split('T');
  const [y, m, d] = date.split('-').map(Number);
  const wd = DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  const base = `${wd} ${d} ${MONTHS_SHORT[m - 1]}${year ? yearOf(date) : ''}`;
  return withTime && time ? `${base}, ${time.slice(0, 5)}` : base;
}

export function formatDayShort(day: string): string {
  const [, m, d] = day.split('-').map(Number);
  return `${d} ${MONTHS_SHORT[m - 1]}`;
}

/**
 * Una parola davanti a un numero scritto in cifre, con l'elisione: «l’88%», «all’80%», «dall’8 dic», «dell’11/12/2026»
 * (24 dic 2026: «Hai messo da parte il 88%»). `text` comincia con il numero.
 */
export function withArticle(word: 'il' | 'al' | 'dal' | 'del', text: string): string {
  const vowel = /^(?:8\d?|11|1(?!°))(?!\d)/.test(text);
  return vowel ? `${word === 'il' ? 'l' : `${word}l`}’${text}` : `${word} ${text}`;
}

/** Un giorno dopo «il», «al», «dal», «del»: «il 5 nov», «l’8 dic», «dal 1° dic». */
export const dayWith = (word: 'il' | 'al' | 'dal' | 'del', day: string) => withArticle(word, formatDayShort(day).replace(/^1 /, '1° '));
export const onDay = (day: string) => dayWith('il', day);

export function relativeTime(iso: string | null): string {
  if (!iso) return 'mai';
  const diff = Date.now() - Date.parse(iso);
  const min = Math.round(diff / 60000);
  if (min < 1) return 'adesso';
  if (min < 60) return `${min} min fa`;
  const h = Math.round(min / 60);
  if (h < 48) return h === 1 ? '1 ora fa' : `${h} ore fa`;
  return `${Math.round(h / 24)} giorni fa`;
}

/**
 * Un valore JSON tenuto nel browser (`local` = localStorage, `session` = sessionStorage). Mai scritto, illeggibile o
 * memoria non disponibile: `empty`.
 */
export function readStored<T>(where: 'local' | 'session', key: string, empty: T): T {
  try {
    const raw = (where === 'local' ? localStorage : sessionStorage).getItem(key);
    return raw == null ? empty : (JSON.parse(raw) as T);
  } catch {
    return empty;
  }
}

export const NATURE_LABEL: Record<string, string> = { must: 'Devo', need: 'Ho bisogno', want: 'Voglio' };

// Tutte quelle scelte per i totali ci sono anche per spese e conti (caso 147: lo yuan mancava).
export const CURRENCIES = ['EUR', 'IDR', 'USD', 'SGD', 'MYR', 'THB', 'VND', 'PHP', 'CNY', 'AED', 'HKD', 'KRW', 'INR', 'AUD', 'NZD', 'GBP', 'JPY', 'CHF', 'CAD', 'KHR', 'LAK', 'MMK', 'TWD', 'KWD'];

/** Percentuale scritta all'italiana, al massimo due decimali («1,75»): ricarico sul cambio delle carte. */
export const formatPercent = (value: number): string => value.toLocaleString('it-IT', { maximumFractionDigits: 2 });

export function pct(part: number, total: number): number {
  return total > 0 ? Math.round((part / total) * 100) : 0;
}

// ---- Periodi (Statistiche) ----

/** `since`: dal primo giorno del mese `from` (YYYY-MM-01) fino a oggi compreso; la fine si sposta da sola ogni giorno. */
export type PeriodKind = 'day' | 'week' | 'month' | 'year' | 'ytd' | 'since' | 'custom';
export interface PeriodSpec { kind: PeriodKind; offset: number; from?: string; to?: string }

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
/** Il giorno `n` giorni dopo, nel calendario del telefono (mezzogiorno: il cambio dell'ora non sposta il giorno). */
export const addDays = (day: string, n: number) => localDay(new Date(new Date(`${day}T12:00:00`).getTime() + n * 86400_000));

/** Da una scelta (mese, anno, date libere…) alle date `from` incluso e `to` escluso, con un nome leggibile. */
export function periodOf(spec: PeriodSpec, base = new Date()): Period {
  const today = localDay(base);
  const o = spec.offset;
  if (spec.kind === 'day') {
    const d = addDays(today, o);
    return { from: d, to: addDays(d, 1), label: o === 0 ? 'Oggi' : o === -1 ? 'Ieri' : cap(formatWhen(d, false)) };
  }
  if (spec.kind === 'week') {
    const dow = (new Date(`${today}T12:00:00`).getDay() + 6) % 7;
    const from = addDays(today, -dow + o * 7);
    const to = addDays(from, 7);
    return { from, to, label: o === 0 ? 'Questa settimana' : `${formatDayShort(from)} – ${formatDayShort(addDays(to, -1))}` };
  }
  if (spec.kind === 'month') {
    const p = monthPeriod(o, base);
    return o === 0 ? { ...p, label: 'Questo mese' } : p;
  }
  if (spec.kind === 'year') {
    const y = base.getFullYear() + o;
    return { from: `${y}-01-01`, to: `${y + 1}-01-01`, label: o === 0 ? 'Quest’anno' : String(y) };
  }
  if (spec.kind === 'ytd') return { from: `${base.getFullYear()}-01-01`, to: addDays(today, 1), label: 'Da inizio anno' };
  if (spec.kind === 'since' && spec.from && /^\d{4}-\d{2}-01$/.test(spec.from) && spec.from <= today) {
    return { from: spec.from, to: addDays(today, 1), label: `Da ${MONTHS[Number(spec.from.slice(5, 7)) - 1]} ${spec.from.slice(0, 4)} a oggi` };
  }
  const from = spec.from ?? today;
  const last = spec.to ?? today;
  return { from, to: addDays(last, 1), label: dayRange(from, last) };
}

/** «24 dic 2026» per un giorno solo, «3 dic – 9 dic 2026», «28 dic 2025 – 3 gen 2026». */
export function dayRange(from: string, last: string): string {
  const year = (d: string) => ` ${d.slice(0, 4)}`;
  if (from === last) return `${formatDayShort(from)}${year(from)}`;
  return `${formatDayShort(from)}${from.slice(0, 4) === last.slice(0, 4) ? '' : year(from)} – ${formatDayShort(last)}${year(last)}`;
}

export const PERIOD_KINDS: Array<[PeriodKind, string]> = [
  ['day', 'Oggi'], ['week', 'Questa settimana'], ['month', 'Questo mese'], ['year', 'Quest’anno'], ['ytd', 'Da inizio anno'], ['custom', 'Scegli le date'],
];

/**
 * Giorni → gruppi per il grafico: giorni fino a un mese, settimane fino a tre mesi, mesi fino a tre anni, poi anni.
 * Al massimo una quarantina di barre, così sul telefono restano visibili (caso 33), e tutto il periodo è coperto, fine
 * compresa (caso 34: prima si tenevano solo i primi 400 gruppi e la pagina usciva dallo schermo).
 */
export function bucketize<T extends { day: string }, K extends keyof T & string>(from: string, to: string, rows: T[], keys: K[]) {
  const days = daysBetween(from, to);
  const unit: 'day' | 'week' | 'month' | 'year' = days <= 31 ? 'day' : days <= 92 ? 'week' : days <= 1096 ? 'month' : 'year';
  const keyOf = (day: string) => {
    if (unit === 'day') return day;
    if (unit === 'month') return day.slice(0, 7);
    if (unit === 'year') return day.slice(0, 4);
    const dow = (new Date(`${day}T12:00:00`).getDay() + 6) % 7;
    return addDays(day, -dow);
  };
  const labelOf = (k: string) => (unit === 'year' ? k : unit === 'month' ? MONTHS_SHORT[Number(k.slice(5, 7)) - 1] : formatDayShort(k));
  const out = new Map<string, Record<string, number>>();
  const add = (d: string) => { if (!out.has(keyOf(d))) out.set(keyOf(d), Object.fromEntries(keys.map((k) => [k, 0]))); };
  // Per mesi e anni si salta al gruppo dopo invece di scorrere ogni giorno.
  for (let d = from; d < to;) {
    add(d);
    d = unit === 'year' ? `${Number(d.slice(0, 4)) + 1}-01-01` : unit === 'month' ? addDays(`${d.slice(0, 7)}-01`, 32).slice(0, 7) + '-01' : addDays(d, 1);
  }
  for (const r of rows) {
    const b = out.get(keyOf(r.day));
    if (b) for (const k of keys) b[k] += Number(r[k]) || 0;
  }
  return { unit, buckets: [...out.entries()].map(([k, v]) => ({ key: k, label: labelOf(k), ...(v as Record<K, number>) })) };
}

/** Linea SVG (`d` di un `<path>`) che passa per i punti dati. */
export const svgPath = (pts: number[][]): string => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');

/**
 * Variazione rispetto al periodo prima, o `null` quando non dice niente: il periodo prima quasi vuoto (sotto 10 €) o
 * una differenza assurda. Stessa regola in Home e in Statistiche, che mostrava «+59900%» (audit del 12 dic 2026).
 */
export function periodChange(now: number, before: number): number | null {
  if (Math.abs(before) < 10_000) return null;
  const pct = Math.round(((now - before) / Math.abs(before)) * 100);
  return Number.isFinite(pct) && Math.abs(pct) <= 300 ? pct : null;
}

/** Una variazione: «+12%», «−8%», con il meno degli importi. */
export const signedPercent = (pct: number): string => `${pct > 0 ? '+' : pct < 0 ? '−' : ''}${Math.abs(pct)}%`;

/** «dal 1° al 22 nov», «dal 28 ott al 3 nov», «il 5 nov», con l'anno se non è quello di oggi; fine esclusa. */
export function spanText(from: string, to: string, today = localDay()): string {
  const last = addDays(to, -1);
  // Confrontando gli anni «dal 1° gen al 22 dic» sembrava l'anno in corso.
  const year = yearOf(last, today);
  if (from === last) return `${onDay(from)}${year}`;
  const start = dayWith('dal', from);
  return `${from.slice(0, 7) === last.slice(0, 7) ? start.replace(/ [^ ]+$/, '') : start} ${dayWith('al', last)}${year}`;
}

/**
 * Confronto col periodo prima. Con un periodo in corso valgono gli stessi giorni (22 giorni contro 22, non contro un mese
 * intero) e solo ciò che è già successo: a metà mese la spesa sembrava sempre in calo.
 */
export function comparison(s: Pick<Stats, 'spent' | 'income' | 'daily' | 'previous' | 'previous_same'>, today = localDay()) {
  const same = s.previous_same;
  if (!same) return { now: { spent: s.spent, income: s.income }, before: s.previous, span: spanText(s.previous.from, s.previous.to, today) };
  const past = s.daily.filter((d) => d.day <= today);
  const sum = (k: 'spent' | 'income') => past.reduce((a, d) => a + d[k], 0);
  return { now: { spent: sum('spent'), income: sum('income') }, before: same, span: spanText(same.from, same.to, today) };
}

/** «1 movimento», «3 movimenti»: il numero con la parola al singolare o al plurale. */
export { countOf } from '../shared/text';

/**
 * Conti rimasti fuori dal saldo totale perché oggi la loro valuta non ha un cambio: il totale è parziale e va detto
 * (audit del 19 dic 2026, C47: 100 € e 500 CHF senza cambio davano «100,00 €» senza avviso). `null` se ci sono tutti.
 */
export function partialTotalNote(accounts: Array<{ currency: string; balance: number; balance_eur: number | null }>): string | null {
  const cur = [...new Set(accounts.filter((a) => a.balance_eur == null && a.balance !== 0).map((a) => a.currency))];
  return cur.length ? `Totale parziale: senza i conti in ${cur.join(', ')} (cambio non disponibile)` : null;
}

/**
 * Spesa al giorno di un viaggio: a viaggio in corso conta i giorni passati fin qui, non tutti quelli previsti (al
 * secondo giorno di dieci la media sembrava un quinto del vero).
 */
export function tripPerDay(t: { spent: number; days: number; start_date: string; end_date: string; per_day: number }, today = localDay()): number {
  if (today < t.start_date || today >= t.end_date) return t.per_day;
  const elapsed = daysBetween(t.start_date, today) + 1;
  return Math.round(t.spent / Math.max(1, Math.min(elapsed, t.days)));
}

/**
 * Collegamento ai movimenti di una riga per categoria, nello stesso periodo di chi lo mostra (caso 26; `to` è escluso):
 * tipo della vista (caso 257), `exact` per i soli movimenti messi sul gruppo (caso 256), «-» = senza categoria.
 * Sta qui e non in Statistiche perché lo usa anche la Home, che non deve portarsi dietro quella pagina.
 */
export const catLink = (id: string | null, from: string, to: string, type?: 'expense' | 'income', exact = false) =>
  `/movimenti/${id ? encodeURIComponent(id) : '-'}?from=${from}&to=${shiftDay(to, -1)}${type ? `&type=${type}` : ''}${exact ? '&exact=1' : ''}`;

/**
 * Quanto si può ancora spendere oggi restando nel budget del mese: quello che restava stamattina diviso per i giorni
 * rimasti, oggi compreso, meno lo speso di oggi. `left` negativo = oggi si è già oltre.
 */
export function todayBudget(monthLeft: number, spentToday: number, elapsed: number, total: number): { quota: number; left: number } {
  const quota = Math.round((monthLeft + spentToday) / Math.max(1, total - elapsed + 1));
  return { quota, left: quota - spentToday };
}

/** Ore senza segnale dopo le quali un telefono è «fermo»; per lo stesso tempo uno appena collegato aspetta il primo. */
const SIGNAL_HOURS = 26;
/**
 * Stato del segnale di un telefono, uguale in Altro e in Cattura (audit del 19 dic 2026: appena collegato, Altro lo
 * dava già «senza segnale da oltre un giorno» mentre Cattura aspettava il primo segnale).
 */
export function deviceSignal(d: { created_at?: string | null; last_seen_at: string | null }, now = Date.now()): 'waiting' | 'stale' | 'ok' {
  const recent = (iso: string | null | undefined) => !!iso && now - Date.parse(iso) <= SIGNAL_HOURS * 3600_000;
  if (d.last_seen_at) return recent(d.last_seen_at) ? 'ok' : 'stale';
  return recent(d.created_at) ? 'waiting' : 'stale';
}

/** `ref` di un campo di testo a più righe: alto quanto il testo (fino a sei righe), così una nota lunga si legge intera. */
export function growText(el: HTMLTextAreaElement | null): void {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight, 148)}px`;
}
