// Paese di ogni spesa = dove eri quel giorno (scelta del proprietario, 1 dic 2026). Prima il paese veniva solo dalla
// valuta: un Netflix in dollari pagato dalla Cina contava come «Stati Uniti». Ora si decide per giorno, in quest'ordine:
// 1. il paese scelto a mano su una spesa di quel giorno (vale per tutto il giorno);
// 2. un viaggio con il paese, che copre quel giorno;
// 3. le spese fatte quel giorno: la valuta più usata, senza gli abbonamenti e senza le spese che il fuso del telefono
//    dice fatte da lontano (solo notifiche col fuso del telefono: il comando iPhone lo manda, MacroDroid no);
//    un giorno con una o due spese in un'altra valuta, tra giorni vicini tutti in un altro paese, resta in quel paese;
// 4. un giorno senza indizi (solo abbonamenti o spese da lontano) prende il paese dei giorni vicini (fino a 7 giorni);
// 5. se non ce ne sono, il paese dove sei stato più giorni nei 6 mesi prima («casa»), infine quello della valuta.
// Gli acquisti online fatti sul posto (Tokopedia a Bali, Amazon a Dubai) restano del paese in cui eri.
// Stesso codice sul server (worker/stats.ts, worker/transactions.ts) e nella copia sul telefono (shared/local.ts).

import { isCurrencyCode } from './money';
import { fxMissing } from './review';
import { stripMarks } from './text';
import { dayNumber, shiftDay } from './time';
import { subscriptionMatcher } from './recurring';

export interface Country { name: string; flag: string }

/** Paese: nome, fuso più basso e più alto in ore (ora legale compresa), valuta. */
const DEFS: Record<string, [string, number, number, string]> = {
  // Sud-Est asiatico
  ID: ['Indonesia', 7, 9, 'IDR'], SG: ['Singapore', 8, 8, 'SGD'], MY: ['Malesia', 8, 8, 'MYR'], TH: ['Thailandia', 7, 7, 'THB'],
  PH: ['Filippine', 8, 8, 'PHP'], VN: ['Vietnam', 7, 7, 'VND'], KH: ['Cambogia', 7, 7, 'KHR'], LA: ['Laos', 7, 7, 'LAK'],
  MM: ['Myanmar', 6.5, 6.5, 'MMK'], BN: ['Brunei', 8, 8, 'BND'], TL: ['Timor Est', 9, 9, 'USD'],
  // Resto dell'Asia
  CN: ['Cina', 8, 8, 'CNY'], HK: ['Hong Kong', 8, 8, 'HKD'], MO: ['Macao', 8, 8, 'MOP'], TW: ['Taiwan', 8, 8, 'TWD'],
  JP: ['Giappone', 9, 9, 'JPY'], KR: ['Corea del Sud', 9, 9, 'KRW'], IN: ['India', 5.5, 5.5, 'INR'], LK: ['Sri Lanka', 5.5, 5.5, 'LKR'],
  NP: ['Nepal', 5.75, 5.75, 'NPR'], MV: ['Maldive', 5, 5, 'MVR'], BD: ['Bangladesh', 6, 6, 'BDT'], PK: ['Pakistan', 5, 5, 'PKR'],
  // Medio Oriente
  AE: ['Emirati Arabi', 4, 4, 'AED'], QA: ['Qatar', 3, 3, 'QAR'], SA: ['Arabia Saudita', 3, 3, 'SAR'], OM: ['Oman', 4, 4, 'OMR'],
  BH: ['Bahrein', 3, 3, 'BHD'], KW: ['Kuwait', 3, 3, 'KWD'], JO: ['Giordania', 3, 3, 'JOD'], TR: ['Turchia', 3, 3, 'TRY'],
  IL: ['Israele', 2, 3, 'ILS'], EG: ['Egitto', 2, 3, 'EGP'],
  // Oceania
  AU: ['Australia', 8, 11, 'AUD'], NZ: ['Nuova Zelanda', 12, 13, 'NZD'], FJ: ['Figi', 12, 13, 'FJD'], PF: ['Polinesia francese', -10, -9, 'XPF'],
  NC: ['Nuova Caledonia', 11, 11, 'XPF'],
  // Europa con l'euro: «Zona euro» quando si sa solo la valuta, il paese preciso se lo scegli tu
  EU: ['Zona euro', 0, 3, 'EUR'], IT: ['Italia', 1, 2, 'EUR'], FR: ['Francia', 1, 2, 'EUR'], DE: ['Germania', 1, 2, 'EUR'],
  ES: ['Spagna', 0, 2, 'EUR'], PT: ['Portogallo', -1, 1, 'EUR'], NL: ['Paesi Bassi', 1, 2, 'EUR'], BE: ['Belgio', 1, 2, 'EUR'],
  AT: ['Austria', 1, 2, 'EUR'], IE: ['Irlanda', 0, 1, 'EUR'], GR: ['Grecia', 2, 3, 'EUR'], FI: ['Finlandia', 2, 3, 'EUR'],
  HR: ['Croazia', 1, 2, 'EUR'], SI: ['Slovenia', 1, 2, 'EUR'], SK: ['Slovacchia', 1, 2, 'EUR'], EE: ['Estonia', 2, 3, 'EUR'],
  LV: ['Lettonia', 2, 3, 'EUR'], LT: ['Lituania', 2, 3, 'EUR'], LU: ['Lussemburgo', 1, 2, 'EUR'], MT: ['Malta', 1, 2, 'EUR'],
  CY: ['Cipro', 2, 3, 'EUR'], BG: ['Bulgaria', 2, 3, 'EUR'], ME: ['Montenegro', 1, 2, 'EUR'], SM: ['San Marino', 1, 2, 'EUR'],
  MC: ['Monaco', 1, 2, 'EUR'], AD: ['Andorra', 1, 2, 'EUR'],
  // Resto d'Europa
  GB: ['Regno Unito', 0, 1, 'GBP'], CH: ['Svizzera', 1, 2, 'CHF'], SE: ['Svezia', 1, 2, 'SEK'], NO: ['Norvegia', 1, 2, 'NOK'],
  DK: ['Danimarca', 1, 2, 'DKK'], PL: ['Polonia', 1, 2, 'PLN'], CZ: ['Repubblica Ceca', 1, 2, 'CZK'], HU: ['Ungheria', 1, 2, 'HUF'],
  RO: ['Romania', 2, 3, 'RON'], IS: ['Islanda', 0, 0, 'ISK'], AL: ['Albania', 1, 2, 'ALL'], RS: ['Serbia', 1, 2, 'RSD'],
  BA: ['Bosnia', 1, 2, 'BAM'], MK: ['Macedonia del Nord', 1, 2, 'MKD'], GE: ['Georgia', 4, 4, 'GEL'],
  // Americhe
  US: ['Stati Uniti', -10, -4, 'USD'], CA: ['Canada', -8, -2.5, 'CAD'], MX: ['Messico', -8, -5, 'MXN'], BR: ['Brasile', -5, -2, 'BRL'],
  AR: ['Argentina', -3, -3, 'ARS'], CL: ['Cile', -6, -3, 'CLP'], CO: ['Colombia', -5, -5, 'COP'], PE: ['Perù', -5, -5, 'PEN'],
  CR: ['Costa Rica', -6, -6, 'CRC'], EC: ['Ecuador', -6, -5, 'USD'], PA: ['Panama', -5, -5, 'USD'], SV: ['El Salvador', -6, -6, 'USD'],
  // Africa
  ZA: ['Sudafrica', 2, 2, 'ZAR'], MA: ['Marocco', 0, 1, 'MAD'], TN: ['Tunisia', 1, 1, 'TND'], KE: ['Kenya', 3, 3, 'KES'],
  TZ: ['Tanzania', 3, 3, 'TZS'], MU: ['Mauritius', 4, 4, 'MUR'], SC: ['Seychelles', 4, 4, 'SCR'], ZW: ['Zimbabwe', 2, 2, 'USD'],
};

/**
 * Paesi di ogni valuta: il primo è quello di base. Gli altri valgono solo se il fuso del telefono è esattamente il loro
 * (dollari pagati in Cambogia col telefono a +7 → Cambogia; con il telefono a +8 non è nessuno di questi paesi).
 */
const CURRENCIES: Record<string, string[]> = {
  IDR: ['ID'], EUR: ['EU'], USD: ['US', 'KH', 'TL', 'EC', 'SV', 'PA', 'ZW'], SGD: ['SG'], THB: ['TH'], MYR: ['MY'], PHP: ['PH'], VND: ['VN'],
  KHR: ['KH'], LAK: ['LA'], MMK: ['MM'], BND: ['BN'], AED: ['AE'], QAR: ['QA'], SAR: ['SA'], OMR: ['OM'], BHD: ['BH'], KWD: ['KW'],
  JOD: ['JO'], TRY: ['TR'], AUD: ['AU'], NZD: ['NZ'], JPY: ['JP'], KRW: ['KR'], CNY: ['CN'], HKD: ['HK'], TWD: ['TW'], MOP: ['MO'],
  INR: ['IN'], LKR: ['LK'], NPR: ['NP'], MVR: ['MV'], BDT: ['BD'], PKR: ['PK'], GBP: ['GB'], CHF: ['CH'], SEK: ['SE'], NOK: ['NO'],
  DKK: ['DK'], PLN: ['PL'], CZK: ['CZ'], HUF: ['HU'], RON: ['RO'], BGN: ['BG'], ISK: ['IS'], ALL: ['AL'], RSD: ['RS'], BAM: ['BA'],
  MKD: ['MK'], GEL: ['GE'], CAD: ['CA'], MXN: ['MX'], BRL: ['BR'], ARS: ['AR'], CLP: ['CL'], COP: ['CO'], PEN: ['PE'], CRC: ['CR'],
  ZAR: ['ZA'], MAD: ['MA'], EGP: ['EG'], TND: ['TN'], KES: ['KE'], TZS: ['TZ'], MUR: ['MU'], SCR: ['SC'], ILS: ['IL'], FJD: ['FJ'],
  XPF: ['PF', 'NC'],
};

/** Bandiera di un codice ISO di due lettere (EU compreso); 🌐 per una valuta senza paese conosciuto. */
const flagOf = (code: string) => (/^[A-Z]{2}$/.test(code) ? String.fromCodePoint(...[...code].map((ch) => 0x1f1e6 + ch.charCodeAt(0) - 65)) : '🌐');

/** Codice di un paese che Ledgy conosce (per le scelte a mano e i viaggi). */
export function isCountryCode(code: unknown): code is string {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(DEFS, code);
}

/**
 * Paese come lo scrive la pagina Paesi, per filtrare le spese: anche il codice di una valuta senza paese conosciuto
 * («KZT»). Prima lì «Vedi le spese» ignorava il filtro e mostrava tutto (22 dic 2026).
 */
export const isPlaceCode = (code: unknown): code is string => isCountryCode(code) || (isCurrencyCode(code) && !CURRENCIES[code]);

/** Nome e bandiera di un paese; una valuta senza paese (es. «XYZ») resta col suo codice. */
export function countryInfo(code: string): Country & { code: string; currency: string } {
  const d = isCountryCode(code) ? DEFS[code] : null;
  return d ? { code, name: d[0], flag: flagOf(code), currency: d[3] } : { code, name: code, flag: '🌐', currency: code };
}

let choices: Array<Country & { code: string }> | null = null;
/**
 * Paesi da scegliere a mano, in ordine di nome. L'elenco si ordina la prima volta che serve: fatto all'avvio, il primo
 * confronto fra nomi costava 7 ms a ogni partenza del Worker e dell'app, che di solito non lo usano (24 dic 2026).
 */
export const countryChoices = () => choices ??= Object.keys(DEFS)
  .map((code) => ({ code, name: DEFS[code][0], flag: flagOf(code) }))
  .sort((a, b) => a.name.localeCompare(b.name, 'it'));

/** Città, isole e regioni → paese: per proporre il paese di un viaggio dal suo nome («Bangkok» → Thailandia). */
const PLACES: Record<string, string> = {
  bali: 'ID', ubud: 'ID', canggu: 'ID', seminyak: 'ID', uluwatu: 'ID', lombok: 'ID', gili: 'ID', jakarta: 'ID', giacarta: 'ID', yogyakarta: 'ID',
  bandung: 'ID', surabaya: 'ID', 'labuan bajo': 'ID', komodo: 'ID', flores: 'ID', sumatra: 'ID', giava: 'ID', java: 'ID', sulawesi: 'ID', papua: 'ID',
  bangkok: 'TH', phuket: 'TH', 'chiang mai': 'TH', 'chiang rai': 'TH', pattaya: 'TH', krabi: 'TH', 'koh samui': 'TH', 'koh phangan': 'TH', 'koh tao': 'TH',
  'kuala lumpur': 'MY', penang: 'MY', langkawi: 'MY', malacca: 'MY', melaka: 'MY', 'kota kinabalu': 'MY',
  'ho chi minh': 'VN', saigon: 'VN', hanoi: 'VN', 'da nang': 'VN', 'hoi an': 'VN', 'nha trang': 'VN', 'phu quoc': 'VN',
  manila: 'PH', cebu: 'PH', palawan: 'PH', 'el nido': 'PH', boracay: 'PH', siargao: 'PH', bohol: 'PH',
  'phnom penh': 'KH', 'siem reap': 'KH', vientiane: 'LA', 'luang prabang': 'LA', yangon: 'MM',
  tokyo: 'JP', kyoto: 'JP', osaka: 'JP', okinawa: 'JP', seoul: 'KR', busan: 'KR', pechino: 'CN', beijing: 'CN', shanghai: 'CN', shenzhen: 'CN',
  guangzhou: 'CN', canton: 'CN', macau: 'MO', taipei: 'TW', delhi: 'IN', mumbai: 'IN', goa: 'IN', colombo: 'LK', kathmandu: 'NP',
  dubai: 'AE', 'abu dhabi': 'AE', doha: 'QA', riad: 'SA', riyadh: 'SA', muscat: 'OM', istanbul: 'TR',
  sydney: 'AU', melbourne: 'AU', perth: 'AU', brisbane: 'AU', auckland: 'NZ',
  roma: 'IT', rome: 'IT', milano: 'IT', milan: 'IT', napoli: 'IT', firenze: 'IT', venezia: 'IT', torino: 'IT', bologna: 'IT', sicilia: 'IT', sardegna: 'IT',
  parigi: 'FR', paris: 'FR', nizza: 'FR', londra: 'GB', london: 'GB', berlino: 'DE', berlin: 'DE', madrid: 'ES', barcellona: 'ES', barcelona: 'ES',
  ibiza: 'ES', lisbona: 'PT', lisbon: 'PT', amsterdam: 'NL', vienna: 'AT', atene: 'GR', zurigo: 'CH', ginevra: 'CH',
  'new york': 'US', 'los angeles': 'US', 'san francisco': 'US', miami: 'US', 'las vegas': 'US', hawaii: 'US',
};
const placeWords = (s: string) => ` ${stripMarks(s.toLowerCase()).replace(/[^a-z0-9]+/g, ' ').trim()} `;
let placeKeys: Array<readonly [string, string]> | null = null;

/** Paese da proporre per un viaggio dal nome o dal luogo scritti («Bangkok», «Tokyo e Kyoto», «Giappone»), o null. */
export function guessCountry(text: string): string | null {
  const t = placeWords(text);
  if (!t.trim()) return null;
  // Prima i paesi, poi città e isole.
  placeKeys ??= [...Object.entries(DEFS).filter(([code]) => code !== 'EU').map(([code, d]) => [d[0], code]), ...Object.entries(PLACES)]
    .map(([name, code]) => [placeWords(name), code] as const);
  for (const [k, code] of placeKeys) if (t.includes(k)) return code;
  return null;
}

/** Scostamento dall'ora UTC in minuti scritto in fondo all'ora («…+08:00» → 480), o null. */
export function offsetOf(occurredAt: string): number | null {
  const m = /([+-])(\d{2}):?(\d{2})$/.exec(occurredAt);
  if (!m) return null;
  const v = Number(m[2]) * 60 + Number(m[3]);
  return m[1] === '-' ? -v : v;
}

/** Il fuso `offset` (minuti) è possibile in quel paese? Un'ora di margine (telefono con il fuso di un paese vicino). */
export function fitsOffset(code: string, offset: number, margin = 60): boolean {
  const d = isCountryCode(code) ? DEFS[code] : null;
  if (!d) return true;
  return offset >= d[1] * 60 - margin && offset <= d[2] * 60 + margin;
}

/**
 * Paese indicato da una valuta. Con il fuso del telefono (`offset`) si controlla che quel paese sia possibile:
 * `fits: false` vuol dire «pagato da lontano» (un abbonamento in dollari mentre sei in Cina).
 */
export function currencyCountry(currency: string, offset: number | null): { code: string; fits: boolean } {
  const cur = currency.toUpperCase();
  const list = CURRENCIES[cur];
  if (!list) return { code: cur, fits: true };
  if (offset == null || fitsOffset(list[0], offset)) return { code: list[0], fits: true };
  const other = list.slice(1).find((c) => fitsOffset(c, offset, 0));
  return other ? { code: other, fits: true } : { code: list[0], fits: false };
}

export interface Stay { from: string; to: string; days: number; spent: number; count: number }

const dayNum = dayNumber;
const numDay = (n: number) => new Date(n * 86400_000).toISOString().slice(0, 10);

/**
 * Soggiorni in un paese: giorni con spese nel paese, uniti se tra uno e l'altro passano al massimo `gap` giorni.
 * Un giorno solo con una o due spese non è un soggiorno.
 */
export function staysOf(days: Array<{ day: string; spent: number; count: number }>, gap = 4): Stay[] {
  const sorted = [...days].sort((a, b) => a.day.localeCompare(b.day));
  const out: Stay[] = [];
  for (const d of sorted) {
    const last = out[out.length - 1];
    if (last && dayNum(d.day) - dayNum(last.to) <= gap) {
      last.to = d.day;
      last.days += 1;
      last.spent += d.spent;
      last.count += d.count;
    } else out.push({ from: d.day, to: d.day, days: 1, spent: d.spent, count: d.count });
  }
  return out.filter((s) => s.days >= 2 || s.count >= 3);
}

// ---- Dove eri ogni giorno ----

/** Un movimento che dice qualcosa sul posto: le spese e i prelievi arrivati dalle notifiche. */
export interface PlaceInput {
  id: string;
  occurred_at: string;
  currency: string;
  /** Spesa divisa: le parti contano come un pagamento solo. */
  group: string;
  /** L'ora ha il fuso del telefono (notifica dal comando iPhone): il fuso si può usare come indizio. */
  phone_tz: boolean;
  /** Abbonamento o spesa ricorrente: non dice dove eri. */
  recurring: boolean;
  /** Paese scelto a mano per questa spesa. */
  country: string | null;
}
export interface PlaceTrip { id: string; name: string; country: string; start_date: string; end_date: string }
/** Da dove viene il paese del giorno (lo mostra il dettaglio del movimento). */
export type PlaceHow = 'manual' | 'trip' | 'spending' | 'neighbors' | 'home' | 'currency';
export interface DayPlace { country: string; how: PlaceHow; trip?: string }

/** Filtro per paese senza periodo: tutto lo storico (date estreme che restano confrontabili come testo). */
export const COUNTRY_FROM = '1900-01-01';
export const COUNTRY_TO = '9000-01-01';

/** Giorni di margine da leggere prima e dopo il periodo: 6 mesi per «casa», più i vicini. */
export const PLACE_BEFORE = 190;
export const PLACE_AFTER = 14;
/** Movimenti da leggere per sapere dove eri nei giorni da `from` a `to` (escluso). */
export function placeWindow(from: string, to: string): { from: string; to: string } {
  return { from: shiftDay(from, -PLACE_BEFORE), to: shiftDay(to, PLACE_AFTER) };
}
/** Una o due spese di un altro paese, tra giorni vicini tutti altrove: restano dei giorni vicini. */
const BLIP_MAX = 2;
const BLIP_NEAR = 3;
const FILL_NEAR = 7;
const HOME_DAYS = 183;

const byCountThenCode = (a: [string, number], b: [string, number]) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
const top = (m: Map<string, number>) => [...m].sort(byCountThenCode)[0]?.[0] ?? null;

/** Ricerca in un elenco ordinato di numeri: il più vicino prima di `n` (escluso) entro `max`, e il più vicino dopo. */
function around(sorted: number[], n: number, max: number): [number | null, number | null] {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < n) lo = mid + 1; else hi = mid; }
  const before = lo > 0 && n - sorted[lo - 1] <= max ? sorted[lo - 1] : null;
  let after_i = lo;
  if (after_i < sorted.length && sorted[after_i] === n) after_i++;
  const after = after_i < sorted.length && sorted[after_i] - n <= max ? sorted[after_i] : null;
  return [before, after];
}

/**
 * Dove eri ogni giorno con movimenti (vedi in cima al file). `window` = intervallo letto (placeWindow): i viaggi si
 * guardano solo lì dentro. Il risultato non dipende dall'ordine dei movimenti.
 */
export function placeDays(txs: PlaceInput[], trips: PlaceTrip[], window: { from: string; to: string }): Map<string, DayPlace> {
  interface Day { explicit: Map<string, number>; normal: Map<string, Set<string>>; all: Map<string, Set<string>>; offsets: number[] }
  const days = new Map<number, Day>();
  const addTo = (m: Map<string, Set<string>>, k: string, g: string) => { const s = m.get(k); if (s) s.add(g); else m.set(k, new Set([g])); };
  // Pochi giorni e poche valute per tante spese: si calcolano una volta (10 ms di CPU sul piano gratuito).
  const dayCache = new Map<string, Day>();
  const curCache = new Map<string, { code: string; fits: boolean }>();
  // Il fuso dipende solo dagli ultimi 6 caratteri dell'ora («+08:00»).
  const offCache = new Map<string, number | null>();
  for (const t of txs) {
    const key = t.occurred_at.slice(0, 10);
    let d = dayCache.get(key);
    if (!d) {
      const n = dayNum(key);
      d = days.get(n);
      if (!d) { d = { explicit: new Map(), normal: new Map(), all: new Map(), offsets: [] }; days.set(n, d); }
      dayCache.set(key, d);
    }
    if (t.country) d.explicit.set(t.country, (d.explicit.get(t.country) ?? 0) + 1);
    let off: number | null = null;
    if (t.phone_tz) {
      const tail = t.occurred_at.slice(-6);
      const known = offCache.get(tail);
      if (known === undefined) { off = offsetOf(t.occurred_at); offCache.set(tail, off); } else off = known;
    }
    if (off != null) d.offsets.push(off);
    const ck = off == null ? t.currency : `${t.currency}|${off}`;
    let g = curCache.get(ck);
    if (!g) { g = currencyCountry(t.currency, off); curCache.set(ck, g); }
    addTo(d.all, g.code, t.group);
    if (!t.recurring && g.fits) addTo(d.normal, g.code, t.group);
  }
  const sizes = (m: Map<string, Set<string>>) => new Map([...m].map(([k, s]) => [k, s.size] as [string, number]));

  // Viaggi con il paese: vince quello iniziato più tardi (a parità, l'id più piccolo).
  const lo = dayNum(window.from);
  const hi = dayNum(window.to);
  const tripAt = new Map<number, PlaceTrip>();
  const sortedTrips = trips.filter((tr) => tr.country && /^\d{4}-\d{2}-\d{2}$/.test(tr.start_date) && /^\d{4}-\d{2}-\d{2}$/.test(tr.end_date))
    .sort((a, b) => (a.start_date < b.start_date ? -1 : a.start_date > b.start_date ? 1 : a.id > b.id ? -1 : a.id < b.id ? 1 : 0));
  for (const tr of sortedTrips) {
    for (let n = Math.max(lo, dayNum(tr.start_date)); n <= Math.min(hi - 1, dayNum(tr.end_date)); n++) tripAt.set(n, tr);
  }

  // 1-3: indizi del giorno.
  interface Ev extends DayPlace { n: number; tied: string[] }
  const raw = new Map<number, Ev>();
  for (const n of new Set([...days.keys(), ...tripAt.keys()])) {
    const d = days.get(n);
    const manual = d ? top(d.explicit) : null;
    const tr = tripAt.get(n);
    if (manual) raw.set(n, { country: manual, how: 'manual', n: 0, tied: [] });
    else if (tr) raw.set(n, { country: tr.country, how: 'trip', trip: tr.name, n: 0, tied: [] });
    else if (d && d.normal.size) {
      const counts = [...sizes(d.normal)].sort(byCountThenCode);
      raw.set(n, { country: counts[0][0], how: 'spending', n: counts.reduce((a, [, k]) => a + k, 0), tied: counts.filter(([, k]) => k === counts[0][1]).map(([c]) => c) });
    }
  }
  const rawKeys = [...raw.keys()].sort((a, b) => a - b);
  const ev = new Map<number, DayPlace>();
  for (const [n, e] of raw) {
    let place: DayPlace = e.trip ? { country: e.country, how: e.how, trip: e.trip } : { country: e.country, how: e.how };
    if (e.how === 'spending') {
      const [p, q] = around(rawKeys, n, BLIP_NEAR);
      const pc = p != null ? raw.get(p)!.country : null;
      const qc = q != null ? raw.get(q)!.country : null;
      // Pari tra due paesi (una spesa a Bali e una a Singapore): vale quello del giorno vicino più vicino (prima, a pari distanza).
      if (e.tied.length > 1) {
        const near = (q != null && pc == null) || (q != null && p != null && q - n < n - p) ? [qc, pc] : [pc, qc];
        const pick = near.find((c) => c != null && e.tied.includes(c));
        if (pick) place = { country: pick, how: 'spending' };
      }
      // Una o due spese in un altro paese tra giorni vicini tutti nello stesso posto: si resta in quel posto.
      if (e.n <= BLIP_MAX && pc && qc === pc && pc !== place.country) place = { country: pc, how: 'neighbors' };
    }
    ev.set(n, place);
  }
  const evKeys = [...ev.keys()].sort((a, b) => a - b);

  // 4-5: giorni senza indizi.
  const out = new Map<string, DayPlace>();
  for (const [n, d] of days) {
    const known = ev.get(n);
    if (known) { out.set(numDay(n), known); continue; }
    const [p, q] = around(evKeys, n, FILL_NEAR);
    const pc = p != null ? ev.get(p)!.country : null;
    const qc = q != null ? ev.get(q)!.country : null;
    let country: string | null = null;
    if (pc && qc && pc !== qc) {
      // Giorno di passaggio tra due paesi: decide il fuso del telefono, se ne esclude uno; altrimenti il più vicino.
      const fp = d.offsets.length > 0 && d.offsets.every((o) => fitsOffset(pc, o));
      const fq = d.offsets.length > 0 && d.offsets.every((o) => fitsOffset(qc, o));
      country = fp && !fq ? pc : fq && !fp ? qc : n - p! <= q! - n ? pc : qc;
    } else country = pc ?? qc;
    if (country) { out.set(numDay(n), { country, how: 'neighbors' }); continue; }
    // Nessun vicino: il paese dei giorni passati negli ultimi 6 mesi, poi quello della valuta.
    const counts = new Map<string, number>();
    let i = evKeys.length - 1;
    while (i >= 0 && evKeys[i] >= n) i--;
    for (; i >= 0 && evKeys[i] >= n - HOME_DAYS; i--) { const c = ev.get(evKeys[i])!.country; counts.set(c, (counts.get(c) ?? 0) + 1); }
    const home = top(counts);
    if (home) out.set(numDay(n), { country: home, how: 'home' });
    else out.set(numDay(n), { country: top(sizes(d.all)) ?? 'EU', how: 'currency' });
  }
  return out;
}

/** Movimento letto per la pagina dei paesi: in più l'importo (spese) e se è una spesa. */
export interface PlaceRow extends PlaceInput {
  day?: string;
  /** Spesa (`true`) o prelievo che dice solo dove eri. */
  expense: boolean;
  /** Euro in millesimi, positivo per una spesa. */
  spent: number;
  /** Importo originale in millesimi, positivo per una spesa. */
  amount: number;
  /** Senza cambio: i suoi euro non sono noti. */
  missing: boolean;
}

/** Movimento come lo leggono server e copia sul telefono (stesse colonne, stesso filtro: vedi `isPlaceSource`). */
export interface PlaceSource {
  id: string; occurred_at: string; currency: string; type: string; source: string; amount: number; amount_eur: number; fx_rate: number | null;
  merchant: string | null; split_group: string | null; country: string | null; phone_tz: number | null;
}
/** Abbonamento confermato (per riconoscerne i pagamenti). */
export interface SubscriptionRef { merchant: string; amount_eur: number; amount: number | null; currency: string | null; auto_add: number }

/**
 * Movimenti che dicono dove eri: le spese e il lato in uscita dei prelievi arrivati dalle notifiche (i contanti si
 * prendono dove sei). Né entrate né giroconti. Uguale alla condizione SQL di worker/places.ts.
 */
export const isPlaceSource = (t: { type: string; source: string; transfer_group?: string | null; amount: number; deleted_at?: string | null; duplicate_of?: string | null }) =>
  t.deleted_at == null && t.duplicate_of == null && (t.type === 'expense' || (t.type === 'transfer' && t.source === 'capture' && t.transfer_group != null && t.amount < 0));

/**
 * Righe per placeDays e countriesView. Un pagamento è di un abbonamento se l'ha registrato Ledgy da solo o se è di un
 * negozio con un abbonamento confermato e ha un importo simile (come nella pagina Abbonamenti): un acquisto diverso
 * nello stesso negozio no. Le parti di una spesa divisa contano insieme.
 */
export function placeRows(txs: PlaceSource[], subs: SubscriptionRef[]): PlaceRow[] {
  const isSubscription = subscriptionMatcher(subs);
  const missingFx = (t: PlaceSource) => fxMissing(t);
  const groups = new Map<string, { amount_eur: number; amount?: number; currency: string; fx_missing: number }>();
  for (const t of txs) {
    const g = t.split_group ?? t.id;
    const x = groups.get(g);
    // Quote in valute diverse: l'importo originale non c'è e il confronto cade sugli euro (come `groupOccurrences`).
    if (x) { x.amount_eur += t.amount_eur; x.amount = x.currency === t.currency && x.amount != null ? x.amount + t.amount : undefined; x.fx_missing = Math.max(x.fx_missing, missingFx(t) ? 1 : 0); }
    else groups.set(g, { amount_eur: t.amount_eur, amount: t.amount, currency: t.currency, fx_missing: missingFx(t) ? 1 : 0 });
  }
  return txs.map((t) => {
    const group = t.split_group ?? t.id;
    const recurring = t.source === 'recurring' || (t.type === 'expense' && isSubscription(t.merchant, groups.get(group)!));
    const expense = t.type === 'expense';
    return {
      id: t.id, occurred_at: t.occurred_at, currency: t.currency, group, phone_tz: !!t.phone_tz, recurring,
      country: isCountryCode(t.country) ? t.country : null, expense,
      spent: expense ? -t.amount_eur : 0, amount: expense ? -t.amount : 0, missing: missingFx(t),
    };
  });
}

/** Paese di ogni movimento: quello scelto a mano, altrimenti quello del giorno. */
export const countryOfTx = (t: { country: string | null; occurred_at: string }, places: Map<string, DayPlace>): string | null =>
  t.country ?? places.get(t.occurred_at.slice(0, 10))?.country ?? null;

/**
 * Giorni del periodo il cui paese è `code`: per il filtro «paese» di movimenti e statistiche. Un movimento è del paese
 * se l'ha scelto a mano oppure se non ha una scelta e il suo giorno è lì.
 */
export function daysIn(places: Map<string, DayPlace>, code: string): string[] {
  return [...places].filter(([, p]) => p.country === code).map(([d]) => d).sort();
}

/** Risposta di GET /stats/countries (uguale sul server e sul telefono). `rows`: movimenti di placeWindow(from, to). */
export function countriesView(rows: PlaceRow[], trips: PlaceTrip[], from: string, to: string) {
  const places = placeDays(rows, trips, placeWindow(from, to));
  const homeFrom = shiftDay(to, -HOME_DAYS);
  // «Casa»: il paese con più giorni di spesa nei 6 mesi prima della fine del periodo.
  const homeDays = new Map<string, Set<string>>();
  interface Acc { currency: string; spent: number; count: number; days: Map<string, { spent: number; count: number }>; amount: number; missing: number;
    missingBy: Map<string, number>; subscriptions: number; estimated: Set<string>; seen: Set<string> }
  const by = new Map<string, Acc>();
  for (const t of rows) {
    if (!t.expense) continue;
    const day = t.occurred_at.slice(0, 10);
    const code = countryOfTx(t, places);
    if (!code) continue;
    if (day >= homeFrom && day < to) { const s = homeDays.get(code); if (s) s.add(day); else homeDays.set(code, new Set([day])); }
    if (day < from || day >= to) continue;
    let a = by.get(code);
    if (!a) { a = { currency: countryInfo(code).currency, spent: 0, count: 0, days: new Map(), amount: 0, missing: 0, missingBy: new Map(), subscriptions: 0, estimated: new Set(), seen: new Set() }; by.set(code, a); }
    a.spent += t.spent;
    // Una spesa divisa in più categorie è un pagamento solo: conta una volta, anche per i soggiorni (caso 345).
    const first = !a.seen.has(t.group);
    a.seen.add(t.group);
    if (first) a.count += 1;
    const dd = a.days.get(day) ?? { spent: 0, count: 0 };
    dd.spent += t.spent; if (first) dd.count += 1; a.days.set(day, dd);
    if (t.currency === a.currency) a.amount += t.amount;
    if (t.missing) { a.missing += 1; a.missingBy.set(t.currency, (a.missingBy.get(t.currency) ?? 0) + t.amount); }
    if (t.recurring) a.subscriptions += t.spent;
    const how = t.country ? 'manual' : places.get(day)?.how;
    if (how === 'home' || how === 'currency') a.estimated.add(day);
  }
  const home = top(new Map([...homeDays].map(([k, s]) => [k, s.size] as [string, number])));
  const countries = [...by].map(([code, a]) => {
    const info = countryInfo(code);
    const dayRows = [...a.days].map(([day, v]) => ({ day, ...v }));
    return {
      country: code, name: info.name, flag: info.flag, currency: info.currency, home: code === home,
      spent: a.spent, count: a.count, days: a.days.size, per_day: Math.round(a.spent / Math.max(1, a.days.size)),
      amount: a.amount, missing: a.missing,
      missing_amounts: [...a.missingBy].map(([currency, amount]) => ({ currency, amount })).sort((x, y) => (x.currency < y.currency ? -1 : x.currency > y.currency ? 1 : 0)),
      subscriptions: a.subscriptions, estimated_days: a.estimated.size,
      stays: code === home ? [] : staysOf(dayRows),
    };
  }).sort((x, y) => y.spent - x.spent || (x.country < y.country ? -1 : x.country > y.country ? 1 : 0));
  return { home, countries };
}

/** Risposta di GET /stats/place?day=: dove eri quel giorno e perché. */
export function placeView(rows: PlaceInput[], trips: PlaceTrip[], day: string) {
  const p = placeDays(rows, trips, placeWindow(day, shiftDay(day, 1))).get(day);
  if (!p) return { day, country: null, name: null, flag: null, how: null, trip: null };
  const info = countryInfo(p.country);
  return { day, country: p.country, name: info.name, flag: info.flag, how: p.how, trip: p.trip ?? null };
}
