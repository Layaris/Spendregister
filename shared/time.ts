// Ore con il fuso: le spese si contano nel giorno e nell'ora locali di chi paga.

export const DEFAULT_TIMEZONE = 'Asia/Makassar';

export const TIMEZONES: Array<[string, string]> = [
  ['Asia/Makassar', 'Bali, Lombok (UTC+8)'],
  ['Asia/Jakarta', 'Giacarta, Sumatra (UTC+7)'],
  ['Asia/Jayapura', 'Papua (UTC+9)'],
  ['Asia/Singapore', 'Singapore, Malesia (UTC+8)'],
  ['Asia/Bangkok', 'Thailandia, Vietnam (UTC+7)'],
  ['Asia/Manila', 'Filippine (UTC+8)'],
  ['Asia/Tokyo', 'Giappone (UTC+9)'],
  ['Australia/Sydney', 'Sydney'],
  ['Europe/Rome', 'Italia'],
  ['Europe/London', 'Regno Unito'],
  ['UTC', 'UTC'],
];

const pad = (n: number) => String(n).padStart(2, '0');

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Un giorno che esiste davvero, scritto YYYY-MM-DD: «2026-02-31», «2026-13-01» o un testo qualunque no. */
export function isDay(day: unknown): day is string {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const t = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === day;
}

/**
 * Un istante ISO con data e ora che esistono davvero («2026-02-28T10:00:00Z», anche con millisecondi o fuso). `Date.parse`
 * da solo non basta: accetta «2026-02-31T10:00:00Z» e lo fa diventare il 3 marzo, un giorno valido ma sbagliato.
 */
export function isInstant(s: unknown): s is string {
  if (typeof s !== 'string') return false;
  const m = s.trim().match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/i);
  if (!m || !isDay(m[1]) || +(m[2] ?? 0) > 23 || +(m[3] ?? 0) > 59 || +(m[4] ?? 0) > 59) return false;
  // Un fuso che non esiste («+15:00»): chi normalizza la data lo scartava e metteva l'ora di adesso al posto di un errore (R9).
  const z = (m[5] ?? '').replace(':', '');
  if (z.length === 5 && (+z.slice(1, 3) > 14 || +z.slice(3) > 59)) return false;
  return Number.isFinite(Date.parse(s.trim()));
}

/** Il giorno `n` giorni dopo (o prima, con `n` negativo). I giorni sono date UTC: nessun fuso può spostarli. */
export const shiftDay = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

/** Numero del giorno (giorni dal 1970): per contare e scorrere i giorni senza passare dalle date. */
export const dayNumber = (day: string): number => Math.round(Date.parse(`${day}T00:00:00Z`) / 86400_000);

/** Giorni da `from` a `to` (negativo se `to` viene prima). */
export const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400_000);

/** Il primo giorno del mese di `day`, spostato di `add` mesi. */
export function monthStart(day: string, add = 0): string {
  const [y, m] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + add, 1)).toISOString().slice(0, 10);
}

/** Un giorno civile indicato dal telefono, con fallback UTC per i chiamanti precedenti. */
export function civilToday(day?: string, now = new Date()): string {
  return isDay(day) ? day : now.toISOString().slice(0, 10);
}

const ZONE_FORMATS = new Map<string, Intl.DateTimeFormat>();

/** Scostamento in minuti del fuso rispetto a UTC in un dato istante. */
export function zoneOffsetMinutes(at: Date, timeZone: string): number {
  // Un formattatore per fuso, tenuto da parte: costruirlo costa molto più che usarlo, e ogni ora normalizzata ne chiede
  // fino a tre (cron delle rate, import, cattura). Un fuso che non esiste lancia l'errore come prima e non si conserva.
  let format = ZONE_FORMATS.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    // Pochi fusi per volta: oltre i 50 si riparte da capo, così la memoria non cresce (i nomi valgono anche con altre maiuscole).
    if (ZONE_FORMATS.size >= 50) ZONE_FORMATS.clear();
    ZONE_FORMATS.set(timeZone, format);
  }
  const parts = format.formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60000);
}

function offsetString(min: number): string {
  const sign = min >= 0 ? '+' : '-';
  const abs = Math.abs(min);
  return `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** "2026-11-15T07:00:00+08:00": l'istante scritto nell'ora locale del fuso. */
export function zonedIso(at: Date, timeZone: string): string {
  const off = zoneOffsetMinutes(at, timeZone);
  const local = new Date(at.getTime() + off * 60000);
  const d = `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}`;
  const t = `${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}:${pad(local.getUTCSeconds())}`;
  return `${d}T${t}${offsetString(off)}`;
}

/**
 * L'ora mandata dal telefono porta il suo fuso («…+08:00», come fa il comando iPhone)? Solo allora il fuso dice dove
 * eri (shared/countries.ts). «Z», un numero o un'ora senza fuso (MacroDroid, spese a mano) usano il fuso del bilancio.
 */
export function hasZoneOffset(input: string | number | null | undefined): boolean {
  const m = String(input ?? '').trim().match(/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?\s*([+-]\d{2}:?\d{2})$/);
  return !!m;
}

/**
 * Normalizza l'ora inviata dal telefono:
 * - con fuso esplicito (+08:00) resta com'è;
 * - in UTC (Z) o come numero (epoch) viene riscritta nel fuso scelto;
 * - senza fuso ("2026-11-15 14:32:08", tipico di MacroDroid) è già ora locale del fuso scelto;
 * - mancante, illeggibile o impossibile («2026-02-31», le 25:70, fuso +99:00): adesso, nel fuso scelto.
 */
export function normalizePostedAt(input: string | number | null | undefined, timeZone: string, now = new Date()): string {
  // Anche un numero (epoch) mandato da un'automazione senza virgolette: prima faceva fallire la notifica.
  const s = String(input ?? '').trim();
  if (!s) return zonedIso(now, timeZone);
  if (/^\d{10}(\d{3})?$/.test(s)) return zonedIso(new Date(s.length === 10 ? Number(s) * 1000 : Number(s)), timeZone);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(Z|[+-]\d{2}:?\d{2})?$/i);
  if (!m) return zonedIso(now, timeZone);
  const [, y, mo, d, h, mi, sec = '00', zone] = m;
  // Una data scritta bene ma impossibile finiva salvata com'era (un giorno che non esiste nello storico) o faceva
  // fallire la notifica, che restava in coda a riprovare.
  if (!isDay(`${y}-${mo}-${d}`) || +h > 23 || +mi > 59 || +sec > 59) return zonedIso(now, timeZone);
  if (zone && zone.toUpperCase() !== 'Z') {
    const z = zone.includes(':') ? zone : `${zone.slice(0, 3)}:${zone.slice(3)}`;
    if (+z.slice(1, 3) > 14 || +z.slice(4) > 59) return zonedIso(now, timeZone);
    return `${y}-${mo}-${d}T${h}:${mi}:${sec}${z}`;
  }
  if (zone) return zonedIso(new Date(`${y}-${mo}-${d}T${h}:${mi}:${sec}Z`), timeZone);
  // Ora locale senza fuso: si calcola lo scostamento del fuso in quel momento.
  const guess = new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +sec));
  const off = zoneOffsetMinutes(new Date(guess.getTime() - zoneOffsetMinutes(guess, timeZone) * 60000), timeZone);
  return `${y}-${mo}-${d}T${h}:${mi}:${sec}${offsetString(off)}`;
}

/**
 * Periodo da confrontare: per mesi interi (dal 1° al 1°) gli stessi mesi civili prima, con la loro durata (caso 22:
 * novembre si confrontava dal 2 ottobre); per gli altri intervalli la stessa durata appena prima. `to` escluso.
 */
export function previousPeriod(from: string, to: string): [string, string] {
  if (/-01$/.test(from) && /-01$/.test(to)) {
    const [fy, fm] = from.split('-').map(Number);
    const [ty, tm] = to.split('-').map(Number);
    const months = (ty - fy) * 12 + (tm - fm);
    if (months > 0) {
      const start = fy * 12 + (fm - 1) - months;
      return [`${Math.floor(start / 12)}-${String((start % 12) + 1).padStart(2, '0')}-01`, from];
    }
  }
  const f = Date.parse(`${from}T00:00:00Z`);
  const len = Date.parse(`${to}T00:00:00Z`) - f;
  return [new Date(f - len).toISOString().slice(0, 10), from];
}

/**
 * Gli stessi giorni del periodo prima: con il mese a metà, 22 giorni si confrontano con 22 giorni e non con un mese
 * intero. `null` se il periodo non è in corso (vale tutto il periodo prima). Fine esclusa.
 */
export function sameDaysBefore(from: string, to: string, today: string): [string, string] | null {
  if (today < from || shiftDay(today, 1) >= to) return null;
  const [start, end] = previousPeriod(from, to);
  const until = shiftDay(start, daysBetween(from, today) + 1);
  return [start, until < end ? until : end];
}

/**
 * Giorni di storico negli ultimi `max` prima di `end` (escluso): un bilancio cominciato 10 giorni prima ne ha 10, non
 * `max`. `first` = giorno o istante del primo movimento; senza storico prima di `end` sono zero.
 */
export function historyDays(first: string | null | undefined, end: string, max: number): number {
  if (!first || first.slice(0, 10) >= end) return 0;
  return Math.min(max, daysBetween(first.slice(0, 10), end));
}

/**
 * Spesa maturata fino a oggi, spese con data futura del periodo e previsione a fine periodo (caso 28: una spesa
 * futura contava come già fatta e gonfiava la media). La previsione non scende sotto quanto già fissato.
 */
export function periodForecast(daily: Array<{ day: string; spent: number }>, from: string, to: string, today: string) {
  const totalDays = daysBetween(from, to);
  const elapsed = today < from ? 0 : today >= to ? totalDays : daysBetween(from, today) + 1;
  let toDate = 0;
  let planned = 0;
  for (const d of daily) { if (d.day <= today) toDate += d.spent; else planned += d.spent; }
  const forecast = elapsed > 0 ? Math.max(Math.round((toDate / elapsed) * totalDays), toDate + planned) : toDate + planned;
  return { totalDays, elapsed, spent_to_date: toDate, planned, forecast };
}

/**
 * Nuova data e ora scelte nel dettaglio di un movimento (`local` = "YYYY-MM-DDTHH:MM"). Se il movimento era nel fuso
 * dell'account, il nuovo istante usa lo scostamento valido in quella data (ora legale o solare, caso 15); se era in un
 * altro fuso (es. registrato in viaggio), si tiene il suo scostamento.
 */
export function movedOccurredAt(oldIso: string, local: string, timeZone: string): string {
  const oldOffset = oldIso.slice(19) || '+00:00';
  const oldInstant = new Date(oldIso);
  const wasAccountZone = !Number.isNaN(oldInstant.getTime()) && offsetString(zoneOffsetMinutes(oldInstant, timeZone)) === oldOffset;
  return wasAccountZone ? normalizePostedAt(`${local}:00`, timeZone) : `${local}:00${oldOffset}`;
}

/** Gli ultimi `n` mesi (YYYY-MM) fino a quello del giorno `today`, dal più vecchio. */
export function lastMonths(today: string, n: number): string[] {
  const [y, m] = today.split('-').map(Number);
  return Array.from({ length: n }, (_, i) => new Date(Date.UTC(y, m - 1 - (n - 1 - i), 1)).toISOString().slice(0, 7));
}
