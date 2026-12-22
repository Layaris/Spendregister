// Cambi verso l'euro: Frankfurter (banche centrali), riserva fawazahmed0, cache in D1.

import { utcToday } from './lib';
import { isCurrencyCode } from '../shared/money';
import { isDay } from '../shared/time';

export interface FxRate {
  eurPerUnit: number;
  date: string;
  source: string;
}

/**
 * Tempo massimo per ogni fornitore. Senza limite un fornitore bloccato teneva ferma la richiesta: una spesa mandata
 * dal telefono (che ha bisogno del cambio) restava appesa finché il comando non rinunciava, e la spesa non arrivava.
 */
export const FX_TIMEOUT_MS = 4000;

async function fetchFrankfurter(currency: string, date: string): Promise<FxRate | null> {
  const res = await fetch(`https://api.frankfurter.dev/v2/rate/${currency}/EUR?date=${date}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(FX_TIMEOUT_MS),
  });
  if (!res.ok) return null;
  const j = (await res.json()) as { rate?: number; date?: string };
  if (!j.rate || !(j.rate > 0)) return null;
  return { eurPerUnit: j.rate, date: j.date ?? date, source: 'frankfurter' };
}

async function fetchFawaz(currency: string, date: string): Promise<FxRate | null> {
  const c = currency.toLowerCase();
  for (const url of [
    `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${date}/v1/currencies/${c}.json`,
    `https://${date}.currency-api.pages.dev/v1/currencies/${c}.json`,
  ]) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(FX_TIMEOUT_MS) });
      if (!res.ok) continue;
      const j = (await res.json()) as Record<string, Record<string, number>>;
      const rate = j[c]?.eur;
      if (rate && rate > 0) return { eurPerUnit: rate, date, source: 'fawazahmed0' };
    } catch {
      /* prova la prossima fonte */
    }
  }
  return null;
}

let fixed: Record<string, number> | null = null;

/** Solo per i test: tassi fissi letti dalla variabile FX_FIXED ("IDR:0.00005,SGD:0.7"). */
export function configureFixedRates(spec: string | undefined) {
  if (!spec) { fixed = null; return; }
  fixed = Object.fromEntries(spec.split(',').map((p) => p.split(':')).filter((p) => p.length === 2).map(([c, r]) => [c.trim().toUpperCase(), Number(r)]));
}

/** Fornitori che non hanno risposto da poco (`<giorno>|<valuta>` → quando), in questa copia del Worker. */
const failedAt = new Map<string, number>();
const FX_RETRY_MS = 60_000;

/**
 * Euro per una unità di `currency` alla data indicata (YYYY-MM-DD). `soft` = lettura che si ripete da sola (apertura e
 * sincronizzazione, una al minuto): coi fornitori fermi non li aspetta di nuovo a ogni giro, fino a 12 secondi per
 * valuta, ma usa subito l'ultimo cambio salvato. Chi registra una spesa invece li prova sempre.
 */
export async function getEurRate(db: D1Database, currency: string, date: string, soft = false): Promise<FxRate | null> {
  const cur = String(currency).toUpperCase();
  // Valuta e data finiscono negli indirizzi dei fornitori (anche nel nome del server della riserva) e nella tabella dei
  // cambi condivisa: valgono solo un codice di tre lettere e un giorno vero, altrimenti il cambio non c'è.
  if (!isCurrencyCode(cur)) return null;
  if (cur === 'EUR') return { eurPerUnit: 1, date, source: 'base' };
  if (!isDay(date)) return null;
  if (fixed) return fixed[cur] ? { eurPerUnit: fixed[cur], date, source: 'fisso (test)' } : null;
  const today = utcToday();
  const day = date > today ? today : date;
  // La data restituita è quella effettiva della quotazione (es. il venerdì per un sabato, caso 40), anche dalla cache.
  const cached = await db
    .prepare('SELECT eur_per_unit, source, rate_date FROM fx_rates WHERE date = ? AND currency = ?')
    .bind(day, cur)
    .first<{ eur_per_unit: number; source: string; rate_date: string | null }>();
  if (cached) return { eurPerUnit: cached.eur_per_unit, date: cached.rate_date ?? day, source: cached.source };

  let rate: FxRate | null = null;
  const key = `${day}|${cur}`;
  if (!soft || Date.now() - (failedAt.get(key) ?? 0) > FX_RETRY_MS) {
    try {
      rate = await fetchFrankfurter(cur, day);
    } catch {
      rate = null;
    }
    if (!rate) rate = await fetchFawaz(cur, day);
    if (rate) failedAt.delete(key);
    else {
      if (failedAt.size > 200) failedAt.clear();
      failedAt.set(key, Date.now());
    }
  }
  if (!rate) {
    // Ultima risorsa: il tasso più recente già salvato ma non successivo al giorno del movimento (caso 41): una
    // quotazione di novembre non vale per una spesa di settembre. Senza quotazioni precedenti il cambio manca.
    const last = await db
      .prepare('SELECT eur_per_unit, date, source, rate_date FROM fx_rates WHERE currency = ? AND date <= ? ORDER BY date DESC LIMIT 1')
      .bind(cur, day)
      .first<{ eur_per_unit: number; date: string; source: string; rate_date: string | null }>();
    return last ? { eurPerUnit: last.eur_per_unit, date: last.rate_date ?? last.date, source: `${last.source} (ultimo disponibile)` } : null;
  }
  const effective = rate.date && rate.date <= day ? rate.date : day;
  await db
    .prepare('INSERT OR REPLACE INTO fx_rates (date, currency, eur_per_unit, source, rate_date) VALUES (?, ?, ?, ?, ?)')
    .bind(day, cur, rate.eurPerUnit, rate.source, effective)
    .run();
  return { ...rate, date: effective };
}
