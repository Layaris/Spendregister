// Importi e valute. Tutti gli importi salvati sono interi in millesimi (x1000).
import { fxMissing } from './review';

// Senza decimali per ISO 4217, più quelle che nella pratica non li usano mai (rupia, kip, kyat, riel).
const ZERO_DECIMALS = new Set(['IDR', 'VND', 'JPY', 'KRW', 'CLP', 'ISK', 'PYG', 'UGX', 'XAF', 'XOF', 'XPF', 'LAK', 'MMK', 'KHR',
  'BIF', 'DJF', 'GNF', 'KMF', 'RWF', 'VUV']);
const THREE_DECIMALS = new Set(['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND']);

export function currencyDecimals(currency: string): number {
  const c = currency.toUpperCase();
  if (ZERO_DECIMALS.has(c)) return 0;
  if (THREE_DECIMALS.has(c)) return 3;
  return 2;
}

// Simboli, sigle locali e nomi delle valute riconosciuti nelle notifiche. Un codice ISO scritto subito dopo vale più del
// simbolo («Rs 500 LKR», «¥28.50 CNY»). Simboli usati da più valute: quella più probabile per chi viaggia in Asia
// (₨ e Rs rupia indiana, peso filippino), il codice ISO dopo lo corregge. Restano fuori le sigle che sono anche parole
// comuni («kr», «L», «K», «R», «lei», «sol», «won», «real», «peso», «franco»).
export const CURRENCY_TOKENS: Array<[string, string]> = [
  ['US$', 'USD'], ['S$', 'SGD'], ['SG$', 'SGD'], ['A$', 'AUD'], ['AU$', 'AUD'], ['HK$', 'HKD'], ['NZ$', 'NZD'], ['NT$', 'TWD'],
  ['CA$', 'CAD'], ['C$', 'CAD'], ['MX$', 'MXN'], ['R$', 'BRL'], ['B$', 'BND'], ['E£', 'EGP'], ['S/', 'PEN'],
  ['Rp.', 'IDR'], ['Rp', 'IDR'], ['RM', 'MYR'], ['RMB', 'CNY'], ['Rs.', 'INR'], ['Rs', 'INR'], ['Dhs', 'AED'], ['Dh', 'AED'],
  ['د.إ', 'AED'], ['ر.س', 'SAR'], ['TL', 'TRY'], ['zł', 'PLN'], ['Kč', 'CZK'], ['Ft', 'HUF'], ['Ks', 'MMK'],
  ['€', 'EUR'], ['£', 'GBP'], ['฿', 'THB'], ['₫', 'VND'], ['đ', 'VND'], ['₱', 'PHP'], ['¥', 'JPY'], ['￥', 'JPY'], ['円', 'JPY'], ['元', 'CNY'],
  ['₩', 'KRW'], ['원', 'KRW'], ['₹', 'INR'], ['₨', 'INR'], ['₺', 'TRY'], ['₽', 'RUB'], ['₴', 'UAH'], ['₪', 'ILS'], ['₦', 'NGN'],
  ['₸', 'KZT'], ['₾', 'GEL'], ['₼', 'AZN'], ['₡', 'CRC'], ['₲', 'PYG'], ['₭', 'LAK'], ['៛', 'KHR'], ['₮', 'MNT'], ['৳', 'BDT'],
  ['﷼', 'SAR'], ['$', 'USD'],
];
/** Nomi delle valute, in maiuscolo o minuscolo («12 euro», «5 dollari», «100 baht»). */
export const CURRENCY_WORDS: Array<[string, string]> = [
  ['euro', 'EUR'], ['euros', 'EUR'], ['dollar', 'USD'], ['dollars', 'USD'], ['dollaro', 'USD'], ['dollari', 'USD'],
  ['rupiah', 'IDR'], ['ringgit', 'MYR'], ['baht', 'THB'], ['dong', 'VND'], ['pesos', 'PHP'],
  ['kip', 'LAK'], ['riel', 'KHR'], ['riels', 'KHR'], ['kyat', 'MMK'], ['taka', 'BDT'], ['rupee', 'INR'], ['rupees', 'INR'],
  ['rupia', 'INR'], ['rupie', 'INR'], ['yen', 'JPY'], ['yuan', 'CNY'], ['renminbi', 'CNY'], ['pound', 'GBP'],
  ['pounds', 'GBP'], ['sterlina', 'GBP'], ['sterline', 'GBP'], ['franc', 'CHF'], ['francs', 'CHF'],
  ['franchi', 'CHF'], ['dirham', 'AED'], ['dirhams', 'AED'], ['riyal', 'SAR'], ['riyals', 'SAR'], ['shekel', 'ILS'],
  ['shekels', 'ILS'], ['zloty', 'PLN'], ['forint', 'HUF'], ['lira', 'TRY'], ['lire', 'TRY'], ['ruble', 'RUB'],
  ['rubles', 'RUB'], ['rublo', 'RUB'], ['rubli', 'RUB'], ['rand', 'ZAR'], ['reais', 'BRL'], ['kronor', 'SEK'],
];

// Tutte le valute in corso (ISO 4217).
const ISO_CODES = (
  'AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CLP ' +
  'CNY COP CRC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HTG HUF IDR ILS ' +
  'INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU ' +
  'MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK ' +
  'SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH UGX USD UYU UZS VES VND VUV WST XAF XCD ' +
  'XOF XPF YER ZAR ZMW ZWL'
).split(' ');
export const KNOWN_CURRENCIES = new Set(ISO_CODES);
/** Codici che in minuscolo sono parole comuni («all», «top», «try», «pen»…): valgono solo scritti in maiuscolo. */
export const WORDLIKE_CODES = new Set(['ALL', 'BAM', 'BOB', 'COP', 'CUP', 'GEL', 'MAD', 'MOP', 'PEN', 'RUB', 'SOS', 'TOP', 'TRY', 'NAD', 'MUR',
  'ANG', 'DOP', 'ERN']);
/** Codici che nelle notifiche indonesiane sono altro (Bank BTN, BSD City): mai valute, neanche in maiuscolo. */
export const NOT_CURRENCY = new Set(['BTN', 'BSD']);

/** Un codice di valuta scritto bene: tre lettere maiuscole (non dice se la valuta esiste). */
export const isCurrencyCode = (v: unknown): v is string => typeof v === 'string' && /^[A-Z]{3}$/.test(v);

export function currencyFromToken(token: string): string | null {
  const t = token.trim();
  const upper = t.toUpperCase();
  if (/^[A-Z]{3}$/.test(upper) && KNOWN_CURRENCIES.has(upper) && !NOT_CURRENCY.has(upper) && (t === upper || !WORDLIKE_CODES.has(upper))) return upper;
  for (const [sym, code] of CURRENCY_TOKENS) if (t === sym) return code;
  for (const [sym, code] of CURRENCY_TOKENS) if (upper === sym.toUpperCase()) return code;
  const lower = t.toLowerCase();
  for (const [word, code] of CURRENCY_WORDS) if (lower === word) return code;
  return null;
}

export interface ParsedAmount {
  value: number;
  ambiguous: boolean;
}

const SPACES = /[\s  '’]/g;

/**
 * Legge un importo scritto in qualsiasi formato: "55.600", "55,600", "1.234,56",
 * "1,234.56", "12 345,50", "45k", "1,2jt". Restituisce null se non è un numero.
 * `ambiguous` è vero per casi come "1.234" su valute con decimali: potrebbe essere
 * milleduecento o uno virgola due.
 */
export function parseAmount(input: string, currency?: string): ParsedAmount | null {
  // Anche il segno meno tipografico «−» che l'app mostra (caso 46).
  let s = input.trim().replace(/^[+\-\u2212]\s*/, '');
  let multiplier = 1;
  const suffix = s.match(/^(.*?)\s*(k|rb|ribu|jt|juta|m)$/i);
  if (suffix && /\d/.test(suffix[1])) {
    s = suffix[1];
    const u = suffix[2].toLowerCase();
    multiplier = u === 'k' || u === 'rb' || u === 'ribu' ? 1_000 : 1_000_000;
  }
  s = s.replace(SPACES, '');
  if (!/^\d[\d.,]*$/.test(s) && !/^\d$/.test(s)) return null;

  const decimals = currency ? currencyDecimals(currency) : 2;
  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  let ambiguous = false;
  let normalized: string;

  if (lastDot >= 0 && lastComma >= 0) {
    // Entrambi i separatori: l'ultimo è il decimale.
    const decSep = lastDot > lastComma ? '.' : ',';
    const groupSep = decSep === '.' ? ',' : '.';
    normalized = s.split(groupSep).join('').replace(decSep, '.');
  } else if (lastDot >= 0 || lastComma >= 0) {
    const sep = lastDot >= 0 ? '.' : ',';
    const parts = s.split(sep);
    const tail = parts[parts.length - 1];
    if (parts.length > 2) {
      // "1.234.567": più occorrenze, quindi separatore delle migliaia.
      if (!parts.slice(1).every((p) => p.length === 3)) return null;
      normalized = parts.join('');
    } else if (tail.length === 3) {
      if (decimals === 3) normalized = parts.join('.');
      else {
        normalized = parts.join('');
        if (decimals > 0 && multiplier === 1) ambiguous = true;
      }
    } else if (tail.length === 1 || tail.length === 2) {
      normalized = parts.join('.');
    } else {
      return null;
    }
  } else {
    normalized = s;
  }

  const value = Number(normalized) * multiplier;
  if (!Number.isFinite(value)) return null;
  return { value, ambiguous };
}

/** Importo massimo di un movimento, come il saldo dei conti: oltre, i millesimi non stanno più in un intero di SQLite. */
export const MAX_AMOUNT = 1e13;
/** Lo stesso tetto in millesimi, per chi salva già moltiplicato (abbonamenti, backup). */
export const MAX_MILLI = MAX_AMOUNT * 1000;

/**
 * Numero intero di una richiesta, fra un minimo e un massimo (`limit`, `offset`, `months`). Sta qui e non in
 * `worker/lib.ts` perché `shared/` non può importare dal Worker: la copia sul telefono se la riscriveva a mano e
 * nessuno si accorgeva se i due limiti divergevano (audit del 12 dic 2026).
 */
/** Pagina più lontana che si può chiedere in una lista: oltre non c'è niente da mostrare. */
export const MAX_OFFSET = 1_000_000;
export const intBetween = (v: unknown, fallback: number, min: number, max: number): number => Math.min(Math.max(Math.floor(Number(v)) || fallback, min), max);

export const toMilli = (value: number): number => Math.round(value * 1000);
export const fromMilli = (milli: number): number => milli / 1000;

/** Arrotonda un importo in millesimi ai decimali della valuta. */
export function roundMilli(milli: number, currency: string): number {
  const step = 10 ** (3 - currencyDecimals(currency));
  // Arrotondamento simmetrico: una spesa e un rimborso uguali danno controvalori opposti (caso 13).
  const r = Math.round(Math.abs(milli) / step) * step;
  return milli < 0 && r ? -r : r;
}

/** Controllo ripreso dal comando iPhone: l'importo letto deve comparire davvero nel testo. */
export function amountAppearsInText(text: string, value: number, currency?: string): boolean {
  const re = /\d[\d.,\s  '’]*\d|\d/g;
  for (const m of text.matchAll(re)) {
    const parsed = parseAmount(m[0], currency);
    if (parsed && Math.abs(parsed.value - value) < 0.0005) return true;
    const loose = parseAmount(m[0].replace(SPACES, ''), currency);
    if (loose && Math.abs(loose.value - value) < 0.0005) return true;
  }
  return false;
}

/** Simboli brevi delle valute più usate (più corti del codice: occupano meno spazio). Le altre restano col codice. */
export const CURRENCY_SYMBOLS: Record<string, string> = {
  EUR: '€', USD: '$', IDR: 'Rp', THB: '฿', PHP: '₱', SGD: 'S$', CNY: '¥', JPY: '¥', GBP: '£', VND: '₫', MYR: 'RM', AUD: 'A$', NZD: 'NZ$',
  KRW: '₩', INR: '₹', HKD: 'HK$', TWD: 'NT$', CAD: 'C$', CHF: 'CHF', AED: 'AED', LKR: 'Rs', KHR: '៛', LAK: '₭', TRY: '₺', BRL: 'R$', MXN: 'MX$',
};
export const currencySymbol = (currency: string) => CURRENCY_SYMBOLS[currency.toUpperCase()] ?? currency.toUpperCase();

/** "1.234,50 €", "208.500 Rp", "12,00 $": migliaia sempre separate, simbolo dopo il numero (all'italiana). */
export function formatMoney(milli: number, currency: string, opts: { sign?: boolean } = {}): string {
  const decimals = currencyDecimals(currency);
  const fixed = (Math.abs(milli) / 1000).toFixed(decimals);
  const [int, dec] = fixed.split('.');
  const body = `${int.replace(/\B(?=(\d{3})+(?!\d))/g, '.')}${dec ? `,${dec}` : ''}`;
  // Il segno solo se resta qualcosa dopo l'arrotondamento: mai «−0,00 €».
  const zero = !/[1-9]/.test(fixed);
  const sign = zero ? '' : milli < 0 ? '−' : opts.sign && milli > 0 ? '+' : '';
  return `${sign}${body}\u00a0${currencySymbol(currency)}`;
}

/** Un movimento può avere un importo originale anche se quel giorno mancava il cambio. */
export interface MovementAmount { currency: string; amount: number; amount_eur: number; fx_rate?: number | null }

export function missingExchangeRate(t: MovementAmount): boolean {
  // Una definizione sola (shared/review.ts): erano due, e questa dava «con cambio» a una riga senza il campo.
  return fxMissing(t);
}

export function formatMovementAmount(t: MovementAmount, display: string, perEur: number): string {
  if (t.currency === display || missingExchangeRate(t)) return formatMoney(t.amount, t.currency, { sign: t.amount > 0 });
  return formatMoney(Math.round(t.amount_eur * perEur), display, { sign: t.amount_eur > 0 });
}

/**
 * Valore di un movimento nella valuta di visualizzazione, come lo mostra la riga dei Movimenti: l'importo originale se
 * è già in quella valuta, altrimenti gli euro al cambio di oggi (`perEur` unità per euro). Riga, netto del giorno, totali
 * e filtro per importo usano tutti questa base (caso 35). Arrotondamento lontano dallo zero, come ROUND di SQLite.
 */
export function displayValue(t: { currency: string; amount: number; amount_eur: number }, cur: string | null, perEur: number | null): number {
  if (!cur || !perEur || cur === 'EUR') return t.amount_eur;
  if (t.currency === cur) return t.amount;
  const x = t.amount_eur * perEur;
  return Math.sign(x) * Math.round(Math.abs(x));
}

/** Importo con segno scritto dall'utente («-10», «−10,00», «1.234,56»), o null se non è un importo (caso 46). */
export function parseSignedAmount(input: string, currency?: string): number | null {
  const v = parseTypedAmount(input, currency);
  if (v == null) return null;
  return /^\s*[-\u2212]/.test(input) ? -v : v;
}

/**
 * Importo scritto a mano in un campo dell'app, che è in italiano: la virgola è il decimale e il punto separa le migliaia
 * (come l'app stessa scrive i numeri). «1,234» in euro non è 1.234 € ma un importo con un decimale di troppo: non vale
 * (caso 180). «12.000» proposto dall'app per 12.000 KWD resta dodicimila (caso 181). Per le valute senza decimali
 * «50,000» sono cinquantamila (abitudine inglese). Restituisce il valore senza segno, o null.
 */
export function parseTypedAmount(input: string, currency?: string): number | null {
  const raw = input.trim().replace(/^[+\-\u2212]\s*/, '').replace(SPACES, '');
  if (/[a-z]/i.test(raw)) return parseAmount(input, currency)?.value ?? null; // «45k», «1,2jt»
  if (!/^\d[\d.,]*$/.test(raw)) return null;
  const dec = currency ? currencyDecimals(currency) : 2;
  const groups = (parts: string[]) => parts.slice(1).every((p) => p.length === 3);
  const dots = raw.split('.').length - 1;
  const commas = raw.split(',').length - 1;
  let norm: string | null;
  if (dots && commas) {
    const decSep = raw.lastIndexOf('.') > raw.lastIndexOf(',') ? '.' : ',';
    const [int, frac] = [raw.slice(0, raw.lastIndexOf(decSep)), raw.slice(raw.lastIndexOf(decSep) + 1)];
    const gs = int.split(decSep === '.' ? ',' : '.');
    norm = int.includes(decSep) || !groups(gs) ? null : `${gs.join('')}.${frac}`;
  } else if (commas === 1) {
    const [int, frac] = raw.split(',');
    norm = dec === 0 && frac.length === 3 ? int + frac : `${int}.${frac}`;
  } else if (commas > 1) {
    norm = groups(raw.split(',')) ? raw.replace(/,/g, '') : null;
  } else if (dots === 1) {
    const [int, frac] = raw.split('.');
    norm = frac.length === 3 ? int + frac : `${int}.${frac}`;
  } else if (dots > 1) {
    norm = groups(raw.split('.')) ? raw.replace(/\./g, '') : null;
  } else norm = raw;
  if (norm == null || norm.endsWith('.')) return null;
  if ((norm.split('.')[1] ?? '').length > dec) return null;
  const v = Number(norm);
  return Number.isFinite(v) ? v : null;
}

/**
 * Importo di un budget scritto a mano: positivo, nella lettura italiana di `parseTypedAmount`. Restituisce il valore o il
 * messaggio d'errore (caso 222: «1,234» diventava 1.234 € e «-100» diventava +100 €).
 */
export function parseBudgetInput(text: string, currency: string): number | string {
  if (/^\s*[-\u2212]/.test(text)) return 'Il budget è un importo positivo';
  const v = parseTypedAmount(text, currency);
  if (v == null || !(v > 0)) return text.trim() ? `«${text.trim()}» non è un importo in ${currency}` : 'Scrivi un importo';
  return v;
}
