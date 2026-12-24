import { sameMerchant } from './merchants';
import { stringList } from './text';
import { daysBetween, isDay, shiftDay } from './time';

// Spese ricorrenti: l'app propone, l'utente conferma o scarta. Per evitare errori una proposta nasce solo se:
// stesso negozio (nome pulito), importo simile (entro il 15%), intervallo regolare (settimana, mese o anno,
// con qualche giorno di margine), almeno 3 volte, e l'ultima volta non è troppo lontana (è ancora attiva).

export type Period = 'week' | 'month' | 'year';
/**
 * Un pagamento: le parti di una spesa divisa sono già sommate (caso 80). `amount`/`currency` originali; `fx_missing` se
 * manca il cambio. `id`: il movimento da aprire (per una divisa, la parte originale); `source` 'recurring' = registrato da Ledgy.
 */
export interface Occurrence { merchant: string; day: string; amount_eur: number; category_id: string | null; amount?: number; currency?: string; fx_missing?: number; account_id?: string | null; id?: string; source?: string }
export interface Candidate {
  merchant: string; period: Period; every: number; amount_eur: number; last_date: string; next_date: string; count: number; category_id: string | null;
  /** Giorno del mese della serie, solo quando la data proposta non è il suo: il 31, proposto il 28 febbraio (vedi `chosenDay`). */
  day?: number;
}

/** Intervalli riconosciuti, con qualche giorno di margine. */
const PERIODS: Array<{ period: Period; every: number; min: number; max: number; grace: number }> = [
  { period: 'week', every: 1, min: 6, max: 8, grace: 4 },
  { period: 'week', every: 2, min: 13, max: 16, grace: 6 },
  { period: 'month', every: 1, min: 26, max: 35, grace: 10 },
  { period: 'month', every: 2, min: 55, max: 66, grace: 14 },
  { period: 'month', every: 3, min: 84, max: 99, grace: 20 },
  // Ogni 4 mesi: si sceglie nei menu, quindi si riconosce anche nello storico (caso 83).
  { period: 'month', every: 4, min: 113, max: 131, grace: 22 },
  { period: 'month', every: 6, min: 172, max: 192, grace: 25 },
  { period: 'year', every: 1, min: 350, max: 380, grace: 30 },
];

const between = daysBetween;
/** Ultimo giorno del mese (mese 1-12, come nelle date scritte): il giorno 0 del mese dopo. */
const lastDayOf = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** Prossima data attesa: N settimane dopo, oppure stesso giorno N mesi/anni dopo (l'ultimo giorno se il mese è più corto). */
export function nextDate(last: string, period: Period, every = 1, dayOfMonth?: number): string {
  if (period === 'week') return shiftDay(last, 7 * every);
  const [y, m, d0] = last.split('-').map(Number);
  // Il giorno scelto (es. il 31) vale per ogni mese: febbraio lo accorcia solo per sé (caso 75).
  const d = dayOfMonth ?? d0;
  const add = period === 'month' ? every : 12 * every;
  const ny = y + Math.floor((m - 1 + add) / 12);
  const nm = ((m - 1 + add) % 12) + 1;
  const lastDay = lastDayOf(ny, nm);
  return `${ny}-${String(nm).padStart(2, '0')}-${String(Math.min(d, lastDay)).padStart(2, '0')}`;
}

const domOf = (d: string) => Number(d.slice(8, 10));

/**
 * Giorno del mese da salvare con la data di un abbonamento. `wanted` è il giorno che la data rappresenta quando è stata
 * proposta e non scelta: pagato il 31 gennaio, la prossima è il 28 febbraio e il giorno resta il 31. Vale solo se la data
 * è proprio quel giorno accorciato dal mese (l'ultimo giorno di un mese che non ce l'ha); in ogni altro caso decide la
 * data. Prima si salvava sempre il giorno della data: 28, e l'abbonamento restava al 28 per sempre (B1, PR 19 ripresa
 * il 20 dic 2026).
 */
export function chosenDay(date: string, wanted?: number | null): number {
  const [y, m, d] = date.split('-').map(Number);
  return wanted != null && wanted > d && d === lastDayOf(y, m) ? wanted : d;
}

/**
 * Giorno del mese di una serie di pagamenti (dal più vecchio), guardando gli ultimi tre: il più alto, se ognuno è caduto
 * quel giorno o l'ultimo giorno di un mese che non ce l'ha (31 dicembre, 31 gennaio, 28 febbraio: è il 31); altrimenti
 * quello dell'ultimo pagamento, come prima (un addebito arrivato il 10 riparte dal 10).
 */
export function seriesDay(days: string[]): number {
  const recent = days.slice(-3);
  const top = Math.max(...recent.map(domOf));
  return recent.every((d) => chosenDay(d, top) === top) ? top : domOf(recent[recent.length - 1]);
}

/**
 * Giorno del mese di un abbonamento confermato senza una data e senza un giorno salvato: quello dei suoi pagamenti veri
 * (`own`, in ordine di data), non di una rata scritta da Ledgy. Dopo la prima rata di fine febbraio (pagato il 31 gennaio →
 * 28 febbraio) il conto ripartiva dalla rata, cioè dal 28, per sempre (B1). Se le rate scritte dopo l'ultimo pagamento
 * vero non sono di quel giorno (una serie già al 28 da mesi) non si indovina niente: resta com'è.
 */
export function paymentsDay(own: Occurrence[]): number | null {
  const real = own.filter((o) => o.source !== 'recurring');
  if (!real.length) return null;
  const day = seriesDay(real.map((o) => o.day));
  return own.slice(own.lastIndexOf(real[real.length - 1]) + 1).every((o) => chosenDay(o.day, day) === day) ? day : null;
}

/** Giorni di tolleranza prima di dire "non è arrivata". */
export const graceDays = (period: Period, every = 1) => (period === 'week' ? 3 + every : period === 'month' ? 8 + 3 * every : 30 * every);

/** Quanto pesa al mese una spesa ricorrente (negativa = uscita). */
export const perMonth = (amount: number, period: Period, every = 1) =>
  Math.round(period === 'week' ? (amount * 52) / 12 / every : period === 'year' ? amount / 12 / every : amount / every);

/** Quanto pesa in un anno (52 settimane, 12 mesi). */
export const perYear = (amount: number, period: Period, every = 1) =>
  Math.round(period === 'week' ? (amount * 52) / every : period === 'year' ? amount / every : (amount * 12) / every);

/** "ogni mese", "ogni 3 mesi", "ogni 2 settimane", "ogni anno". */
export function everyLabel(period: Period, every = 1): string {
  if (every <= 1) return period === 'week' ? 'ogni settimana' : period === 'month' ? 'ogni mese' : 'ogni anno';
  return `ogni ${every} ${period === 'week' ? 'settimane' : period === 'month' ? 'mesi' : 'anni'}`;
}

/** Scelte di frequenza per i menu (valore "periodo:N"). */
export const FREQUENCIES: Array<[string, string]> = [
  ['week:1', 'Ogni settimana'], ['week:2', 'Ogni 2 settimane'], ['month:1', 'Ogni mese'], ['month:2', 'Ogni 2 mesi'],
  ['month:3', 'Ogni 3 mesi'], ['month:4', 'Ogni 4 mesi'], ['month:6', 'Ogni 6 mesi'], ['year:1', 'Ogni anno'],
];

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

/** Una serie regolare per un negozio, guardando le volte più recenti. */
function seriesOf(list: Occurrence[], today: string): Candidate | null {
  if (list.length < 3) return null;
  // Le spese dello stesso giorno contano una volta (es. due addebiti uguali): si tiene la somma.
  const byDay = new Map<string, Occurrence>();
  for (const o of list) {
    const prev = byDay.get(o.day);
    byDay.set(o.day, prev ? { ...prev, amount_eur: prev.amount_eur + o.amount_eur } : o);
  }
  const occ = [...byDay.values()].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  if (occ.length < 3) return null;
  // Quasi nessun negozio ha un ritmo: se i due pagamenti più recenti non distano come uno degli intervalli, il conto delle
  // date si fa una volta sola invece di otto (la Home legge gli abbonamenti a ogni apertura).
  const latest = between(occ[occ.length - 2].day, occ[occ.length - 1].day);
  for (const p of PERIODS) {
    if (latest < p.min || latest > p.max) continue;
    // Dalla più recente all'indietro, finché intervallo e importo restano regolari.
    const run = [occ[occ.length - 1]];
    for (let i = occ.length - 2; i >= 0; i--) {
      const gap = between(occ[i].day, run[0].day);
      if (gap < p.min || gap > p.max) break;
      run.unshift(occ[i]);
    }
    if (run.length < 3) continue;
    const typical = median(run.map((o) => o.amount_eur));
    const similar = run.filter((o) => Math.abs(o.amount_eur - typical) <= Math.abs(typical) * 0.15);
    if (similar.length < run.length || similar.length < 3) continue;
    const last = run[run.length - 1];
    // Il giorno del mese è quello della serie, non quello dell'ultimo pagamento se è caduto a fine mese solo perché il mese
    // è corto: dopo 31 dicembre, 31 gennaio e 28 febbraio la prossima è il 31 marzo, e dopo il 31 gennaio la data proposta
    // (28 febbraio) porta con sé il 31 (B1).
    const day = p.period === 'week' ? undefined : seriesDay(run.map((o) => o.day));
    const next = nextDate(last.day, p.period, p.every, day);
    if (between(next, today) > p.grace) continue; // non si ripete più
    return {
      merchant: last.merchant, period: p.period, every: p.every, amount_eur: typical, last_date: last.day, next_date: next, count: run.length, category_id: last.category_id,
      ...(day && day !== domOf(next) ? { day } : {}),
    };
  }
  return null;
}

/** Proposte di spese ricorrenti dallo storico (spese con negozio), dalla più costosa al mese. */
export function detectRecurring(rows: Occurrence[], today: string, skip: Set<string> = new Set()): Candidate[] {
  const byMerchant = new Map<string, Occurrence[]>();
  for (const r of rows) {
    if (!r.merchant || r.amount_eur >= 0) continue;
    const key = r.merchant.trim().toLowerCase();
    if (skip.has(key)) continue;
    (byMerchant.get(key) ?? byMerchant.set(key, []).get(key)!).push(r);
  }
  const out: Candidate[] = [];
  for (const list of byMerchant.values()) {
    const c = seriesOf(list, today);
    if (c) out.push(c);
  }
  return out.sort((a, b) => perMonth(a.amount_eur, a.period, a.every) - perMonth(b.amount_eur, b.period, b.every));
}

/**
 * Giorno del mese da tenere: quello della data scelta se il pagamento è caduto a fine mese solo perché il mese è corto
 * (il 31 → 28 febbraio, caso 75); altrimenti quello del pagamento (un addebito arrivato il 10 riparte dal 10).
 */
export function domFor(anchor: string | null, ref: string | null, period: Period, day?: number | null): number | undefined {
  if ((!anchor && !day) || !ref || period === 'week') return undefined;
  const want = day || Number(anchor!.slice(8, 10));
  const [y, m, d] = ref.split('-').map(Number);
  const monthEnd = lastDayOf(y, m);
  return d === monthEnd && want > d ? want : undefined;
}

/**
 * Prossimo addebito di una spesa ricorrente confermata: la data scelta a mano (`anchor`) se è dopo l'ultima spesa del
 * negozio (`lastDay`), altrimenti dall'ultima spesa; senza spese, dalla data scelta a mano, la prima da oggi in poi.
 */
export function nextDue(period: Period, every: number, lastDay: string | null, anchor: string | null, today: string, day?: number | null): { next: string | null; fromTx: boolean } {
  const dom = domFor(anchor, lastDay, period, day);
  const anchorDom = anchor && period !== 'week' ? day || Number(anchor.slice(8, 10)) : undefined;
  const fromTx = lastDay ? nextDate(lastDay, period, every, dom) : null;
  if (anchor && lastDay && anchor > lastDay) {
    // Pagata qualche giorno prima della data prevista: quel giro è fatto (caso 74).
    if (between(lastDay, anchor) <= matchWindowDays(period, every)) return { next: nextDate(anchor, period, every, anchorDom), fromTx: true };
    return { next: anchor, fromTx: false };
  }
  if (fromTx) return { next: fromTx, fromTx: true };
  if (!anchor) return { next: null, fromTx: false };
  let next = anchor;
  for (let i = 0; i < 600 && next < today; i++) next = nextDate(next, period, every, anchorDom);
  return { next, fromTx: false };
}

/** Primo addebito ancora da registrare per il cron: senza pagamenti, la data scelta anche se è già passata (caso 73). */
export function firstDue(period: Period, every: number, lastDay: string | null, anchor: string | null, day?: number | null): string | null {
  const anchorDom = anchor && period !== 'week' ? day || Number(anchor.slice(8, 10)) : undefined;
  if (anchor && (!lastDay || anchor > lastDay)) {
    if (lastDay && between(lastDay, anchor) <= matchWindowDays(period, every)) return nextDate(anchor, period, every, anchorDom);
    return anchor;
  }
  return lastDay ? nextDate(lastDay, period, every, domFor(anchor, lastDay, period, day)) : null;
}

/**
 * Quanto può cambiare l'importo restando lo stesso pagamento. Per quelle che registra Ledgy da sola è lo stesso criterio
 * con cui si salta una rata o la si sostituisce con la spesa vera (25%): un acquisto diverso nello stesso negozio non
 * prende il posto della rata (caso 186). Per le altre si tollera di più, per accorgersi dei cambi di prezzo.
 */
export const SAME_PAYMENT = 0.25;
export const paymentTolerance = (r: { auto_add?: number | boolean | null }) => (r.auto_add ? SAME_PAYMENT : 0.5);

/** Giorni di tolleranza tra la data prevista di una ricorrente e quella vera (le banche addebitano anche 2-3 giorni dopo). */
export const matchWindowDays = (period: Period, every = 1) => (period === 'week' && every === 1 ? 2 : 5);
/** Metà di un giro (3 giorni per le settimanali, 15 per le mensili): fin qui un pagamento in ritardo è ancora quello del giro. */
export const halfPeriodDays = (period: Period, every = 1) => Math.floor(((period === 'week' ? 7 : period === 'month' ? 30 : 365) * every) / 2);

/** Stesso abbonamento? Importo simile entro `tol` (nella valuta originale se è la stessa, altrimenti in euro). */
export function similarAmount(o: { amount_eur: number; amount?: number; currency?: string; fx_missing?: number }, r: { amount_eur: number; amount: number | null; currency: string | null }, tol: number): boolean {
  if (r.currency && r.amount != null && o.currency === r.currency && o.amount != null) return Math.abs(Math.abs(o.amount) - Math.abs(r.amount)) <= Math.abs(r.amount) * tol;
  if (o.fx_missing) return false;
  return Math.abs(Math.abs(o.amount_eur) - Math.abs(r.amount_eur)) <= Math.abs(r.amount_eur) * tol;
}

export interface SavedRecurring {
  id: string; merchant: string; category_id: string | null; amount_eur: number; period: Period; every: number; status: string; last_date: string | null;
  auto_add: number; account_id: string | null; amount: number | null; currency: string | null; updated_at?: string | null;
  /** Giorno del mese scelto (31 resta 31 dopo febbraio); null = quello di last_date. */
  day?: number | null;
  /** Movimenti per cui hai risposto «No» a «È il rinnovo di…?» (JSON, migrazione 0025). */
  rejected_tx?: string | null;
  skipped_dates?: string | null;
}

/** `null`: una quota senza negozio di una spesa divisa (le quote arrivano anche senza il filtro per negozio). */
export const lowerKey = (m: string | null | undefined) => {
  if (!m) return '';
  // Lo stesso negozio torna centinaia di volte: la chiave si calcola una volta (la Home legge gli abbonamenti all'apertura).
  let k = lowerKeys.get(m);
  if (k === undefined) {
    if (lowerKeys.size > 20_000) lowerKeys.clear();
    lowerKeys.set(m, k = m.trim().toLocaleLowerCase());
  }
  return k;
};
const lowerKeys = new Map<string, string>();

/**
 * Riconosce i pagamenti degli abbonamenti confermati: stesso nome e importo simile, come nella pagina Abbonamenti (un
 * acquisto diverso nello stesso negozio no). Usato per la pagina Paesi (shared/countries.ts) e per l'icona nell'elenco.
 */
export function subscriptionMatcher(subs: Array<{ merchant: string; amount_eur: number; amount: number | null; currency: string | null; auto_add?: number | boolean | null }>) {
  const byName = new Map<string, typeof subs>();
  for (const r of subs) { const k = lowerKey(r.merchant); const l = byName.get(k); if (l) l.push(r); else byName.set(k, [r]); }
  return (merchant: string | null | undefined, pay: { amount_eur: number; amount?: number; currency?: string; fx_missing?: number }) =>
    !!merchant && byName.size > 0 && !!byName.get(lowerKey(merchant))?.some((r) => similarAmount(pay, r, paymentTolerance(r)));
}

/**
 * Addebiti confermati che devono ancora arrivare nel mese di `today` (F4), compresi quelli del mese già scaduti e senza
 * riscontro. Un settimanale conta ogni volta; le rate saltate no. `next_date` è già al netto dei pagamenti riconosciuti.
 */
export function leftThisMonth(subs: Array<{ next_date: string | null; period: Period; every: number; day?: number | null; skipped?: string[]; amount_eur: number }>, today: string): { total: number; count: number } {
  const month = today.slice(0, 7);
  let total = 0;
  let count = 0;
  for (const c of subs) {
    let day = c.next_date;
    for (let i = 0; day && day.slice(0, 7) <= month && i < 600; i++) {
      if (day.slice(0, 7) === month && !c.skipped?.includes(day)) { total += Math.abs(c.amount_eur); count++; }
      day = nextDate(day, c.period, c.every, domFor(null, day, c.period, c.day));
    }
  }
  return { total, count };
}

/** Stato dell'addebito attuale: pagata, in attesa (data passata da poco), mancante (in ritardo), in arrivo, senza data. */
export type SubscriptionState = 'paid' | 'due' | 'late' | 'upcoming' | 'unknown';

/** Rata registrata da Ledgy poi tolta perché è arrivata la spesa vera (worker/recurring.ts, replaceAutoTwin). */
export const REPLACED_NOTE = 'Sostituita dalla spesa vera';
/** Giorni in cui la pagina dice ancora che una rata è stata sostituita, e in cui si cercano i rinnovi col nome diverso. */
export const REPLACED_DAYS = 60;
export const CHECK_DAYS = 45;

/** Copia di Ledgy sostituita: `external_id` = rec:<ricorrente>:<data> della rata tolta, `day` = suo giorno. */
export interface ReplacedCopy { external_id: string | null; day: string }

/** Le eccezioni restano tali anche se il cron è in ritardo. Non si sposta il giorno pattuito. */
export function skippedDates(value: string | null | undefined): string[] {
  return [...new Set(stringList(value).filter(isDay))].sort();
}

/**
 * Conti da cui un pagamento può essere quello di questo abbonamento: il suo; per uno che registra Ledgy anche il conto
 * principale, dove la rata finisce quando il suo conto manca o è archiviato. Nessun conto = qualunque. Una regola sola
 * per la pagina Abbonamenti e per il residuo del Budget (audit del 19 dic 2026, E7).
 */
export function paymentAccounts(r: { auto_add?: number | boolean | null; account_id?: string | null }, defaultAccount: string | null, archived: Set<string>): Set<string> {
  return new Set((r.auto_add ? [r.account_id && !archived.has(r.account_id) ? r.account_id : defaultAccount, r.account_id] : [r.account_id]).filter((x): x is string => !!x));
}

export function afterSkips(due: string | null, plan: Pick<SavedRecurring, 'period' | 'every' | 'day' | 'last_date' | 'skipped_dates'>) {
  if (!due || !plan.skipped_dates) return due;
  const skips = skippedDates(plan.skipped_dates), every = plan.every || 1, near = matchWindowDays(plan.period, every);
  // Un pagamento arrivato dopo il «Salta» può spostare il calendario di qualche giorno: la rata saltata resta quella.
  for (;;) {
    const day: string = due, i = skips.includes(day) ? skips.indexOf(day) : skips.findIndex((x) => Math.abs(daysBetween(x, day)) <= near);
    if (i < 0) return due;
    skips.splice(i, 1);
    due = nextDate(day, plan.period, every, domFor(plan.last_date, day, plan.period, plan.day));
  }
}

/**
 * La pagina Spese ricorrenti, uguale sul server e sul telefono: proposte dallo storico fino a oggi (caso 72) e le
 * confermate con l'ultimo pagamento simile (un acquisto diverso nello stesso negozio non conta, casi 65-66), la prossima
 * data, il ritardo e il prezzo cambiato confrontato nella valuta originale (casi 67, 77). Un abbonamento dichiarato
 * finito non si ripropone sulle stesse date (caso 82).
 */
export function recurringView(saved: SavedRecurring[], rows: Occurrence[], mine: Occurrence[], today: string, replaced: ReplacedCopy[] = [], defaultAccount: string | null = null, archivedAccounts: string[] = []) {
  const archived = new Set(archivedAccounts);
  // Chiavi dei nomi calcolate una volta per pagamento e pagamenti raggruppati per nome: prima ogni abbonamento rileggeva
  // tutti i pagamenti (con 20.000 movimenti e 50 abbonamenti mezzo secondo sul telefono, audit del 10 dic, P02).
  const keyOf = new Map<Occurrence, string>();
  for (const r of rows) keyOf.set(r, lowerKey(r.merchant));
  const lastOcc = new Map<string, string>();
  for (const r of rows) if (r.merchant) { const k = keyOf.get(r)!; const d = lastOcc.get(k); if (d === undefined || r.day > d) lastOcc.set(k, r.day); }
  const known = new Set(saved.filter((r) => r.status === 'confirmed' || !r.updated_at || (lastOcc.get(lowerKey(r.merchant)) ?? '') <= shiftDay(r.updated_at.slice(0, 10), 1))
    .map((r) => lowerKey(r.merchant)));
  const seen = new Map<string, number>();
  for (const r of rows) { const k = keyOf.get(r)!; seen.set(k, (seen.get(k) ?? 0) + 1); }
  const suggestions = detectRecurring(rows.filter((r) => (seen.get(keyOf.get(r)!) ?? 0) >= 2), today, known);
  const mineByName = new Map<string, Occurrence[]>();
  for (const o of mine) { const k = lowerKey(o.merchant); const list = mineByName.get(k); if (list) list.push(o); else mineByName.set(k, [o]); }
  const confirmed = saved.filter((r) => r.status === 'confirmed').map((r) => {
    const every = r.every || 1;
    // Il conto della rata (anche «Conto principale», per quelle che registra Ledgy): un pagamento omonimo da un altro conto
    // non la paga, come nel cron (casi 319, 336). I pagamenti per cui hai detto «No» non contano.
    // Con il conto archiviato la rata che registra Ledgy va sul conto principale (worker/recurring.ts): i pagamenti si
    // cercano lì, altrimenti la spesa vera non la paga e si conta due volte (S2, audit del 12 dic di Codex).
    // Col conto archiviato valgono tutti e due: il principale, dove la rata finisce, e quello di prima, dove il
    // pagamento può essere arrivato prima dell'archiviazione (audit del 13 dic: 90 € invece di 45).
    const accs = paymentAccounts(r, defaultAccount, archived);
    const no = new Set(stringList(r.rejected_tx));
    const own = (mineByName.get(lowerKey(r.merchant)) ?? []).filter((o) => similarAmount(o, r, paymentTolerance(r))
      && (!accs.size || !o.account_id || accs.has(o.account_id)) && !no.has(o.id ?? ''));
    const l = own.length ? own.reduce((a, b) => (b.day >= a.day ? b : a)) : undefined;
    // Giorno del mese dell'abbonamento: quello salvato, o quello della data scelta; senza né l'uno né l'altra quello dei
    // pagamenti veri, come nel cron (che lo salva). Il pannello «Ricorrente» lo rimanda con la data che non tocchi (B1).
    const day = r.period === 'week' ? r.day : r.day ?? (r.last_date ? domOf(r.last_date) : paymentsDay(own));
    // Registrata da Ledgy e mai pagata: la prima data, anche se è già passata, è quella che il cron registrerà (caso 320).
    const due = r.auto_add && !l && r.last_date ? { next: firstDue(r.period, every, null, r.last_date, day), fromTx: false } : nextDue(r.period, every, l?.day ?? null, r.last_date, today, day);
    const next = r.auto_add ? afterSkips(due.next, { ...r, day }) : due.next;
    const skipped = r.auto_add ? skippedDates(r.skipped_dates) : [];
    // In ritardo: c'è già stata una spesa del negozio e la successiva non è arrivata entro qualche giorno
    // (non per quelle che registra Ledgy da sola).
    const late = !!l && !!next && !r.auto_add && between(next, today) > graceDays(r.period, every);
    let changed: number | null = null;
    let changedOriginal: number | null = null;
    if (l && !l.fx_missing) {
      const sameCur = r.currency && r.amount != null && l.currency === r.currency && l.amount != null;
      const moved = sameCur ? Math.abs(Math.abs(l.amount!) - Math.abs(r.amount!)) > Math.abs(r.amount!) * 0.05 : Math.abs(l.amount_eur - r.amount_eur) > Math.abs(r.amount_eur) * 0.05;
      if (moved) { changed = l.amount_eur; changedOriginal = l.amount ?? null; }
    }
    const state: SubscriptionState = !next ? 'unknown' : next > today ? (l ? 'paid' : 'upcoming') : late ? 'late' : 'due';
    // Rata di Ledgy tolta nei giorni scorsi perché è arrivata la spesa vera: la pagina lo dice (niente doppioni).
    const swapped = replaced.filter((x) => x.external_id?.startsWith(`rec:${r.id}:`) && x.day >= shiftDay(today, -REPLACED_DAYS))
      .reduce<string | null>((a, x) => (a == null || x.day > a ? x.day : a), null);
    const { rejected_tx: _rejected, skipped_dates: _skips, ...rest } = r;
    void _rejected; void _skips;
    return {
      ...rest, day: day ?? null, every, skipped, paid_on_skip: !!l && l.source !== 'recurring' && skipped.some(d => Math.abs(daysBetween(d, l.day)) <= matchWindowDays(r.period, every)),
      last_date: l?.day ?? null, next_date: next, late, new_amount: changed, new_amount_original: changedOriginal, new_currency: changed != null ? l?.currency ?? null : null,
      per_month: perMonth(r.amount_eur, r.period, every), per_year: perYear(r.amount_eur, r.period, every),
      last_id: l?.id ?? null, last_auto: l?.source === 'recurring', state, replaced: swapped,
    };
  }).sort((a, b) => (a.next_date ?? '9').localeCompare(b.next_date ?? '9') || lowerKey(a.merchant).localeCompare(lowerKey(b.merchant)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  // «È il rinnovo di Netflix?»: un pagamento recente con un nome simile ma non uguale (es. «NETFLIX.COM») e un importo
  // simile, dopo l'ultimo pagamento riconosciuto. Solo se l'addebito di adesso non è già pagato con una spesa vera.
  const names = new Set(saved.filter((r) => r.status === 'confirmed').map((r) => lowerKey(r.merchant)));
  const from = shiftDay(today, -CHECK_DAYS);
  // Pagamenti degli ultimi 45 giorni con un nome che non è già di un abbonamento: gli stessi per tutti gli abbonamenti.
  const recent = rows.filter((o) => o.id && o.source !== 'recurring' && o.day >= from && o.day <= today && !names.has(keyOf.get(o)!));
  const checks: Array<{ id: string; merchant: string; tx_id: string; tx_merchant: string; day: string; amount_eur: number; amount: number | null; currency: string | null }> = [];
  for (const c of confirmed) {
    if (c.state === 'paid' && !c.last_auto) continue;
    const no = new Set(stringList(saved.find((r) => r.id === c.id)?.rejected_tx));
    const cands = recent.filter((o) => !no.has(o.id!) && (!c.last_date || o.day > c.last_date)
      && sameMerchant(o.merchant, c.merchant) && similarAmount(o, c, paymentTolerance(c)));
    const o = cands.reduce<Occurrence | null>((a, x) => (!a || x.day > a.day || (x.day === a.day && x.id! < a.id!) ? x : a), null);
    if (o) checks.push({ id: c.id, merchant: c.merchant, tx_id: o.id!, tx_merchant: o.merchant, day: o.day, amount_eur: o.amount_eur, amount: o.amount ?? null, currency: o.currency ?? null });
  }
  return {
    confirmed, suggestions, per_month: confirmed.reduce((s, r) => s + r.per_month, 0), per_year: confirmed.reduce((s, r) => s + r.per_year, 0),
    dismissed: saved.filter((r) => r.status === 'dismissed').length, checks,
  };
}

/** Pagamenti per l'elenco: le parti di una stessa spesa divisa diventano un pagamento solo (caso 80). */
export function groupOccurrences(list: Array<Occurrence & { group: string }>): Occurrence[] {
  const by = new Map<string, Occurrence>();
  // Negozio, giorno, categoria e conto del pagamento sono quelli della parte originale (quella con l'id del gruppo),
  // non della prima riga che arriva dalla query: una quota rinominata e spostata un'ora prima faceva sembrare il
  // pagamento di un altro negozio, e il cron registrava la rata una seconda volta (audit del 13 dic: 90 € invece di 45).
  // Se la parte originale non c'e' piu' (eliminata) vale la quota con l'id piu' piccolo, la stessa che da' l'id al
  // pagamento: server e telefono non leggono le righe nello stesso ordine, e con «la prima che arriva» lo stesso
  // pagamento poteva avere giorno e negozio diversi nei due posti (audit del 19 dic 2026).
  const head = (o: Occurrence & { group: string }) => ({ merchant: o.merchant, day: o.day, category_id: o.category_id, currency: o.currency, account_id: o.account_id, source: o.source, id: o.id });
  // L'importo nella valuta originale esiste solo se tutte le quote sono nella stessa valuta: una quota pagata in rupie
  // (24 € + 420.000 Rp) si sommava comunque, e il pagamento risultava di 420.024 «EUR», quindi non somigliava piu'
  // all'abbonamento e il cron ne registrava la rata una seconda volta (audit del 18 dic 2026: 90 € invece di 45).
  // Senza importo originale il confronto cade sugli euro, che sono giusti.
  const mixed = new Set<string>();
  for (const o of list) {
    const prev = by.get(o.group);
    if (!prev) by.set(o.group, { ...head(o), amount_eur: o.amount_eur, amount: o.amount, fx_missing: o.fx_missing }); else {
      // Finche' le quote hanno tutte la stessa valuta, quella del pagamento e' la loro: basta confrontare con lei.
      if (prev.currency !== o.currency) mixed.add(o.group);
      const better = prev.id !== o.group && (o.id === o.group || prev.id == null || (o.id != null && o.id < prev.id));
      by.set(o.group, { ...prev, ...(better ? head(o) : {}), amount_eur: prev.amount_eur + o.amount_eur, amount: (prev.amount ?? 0) + (o.amount ?? 0), fx_missing: Math.max(prev.fx_missing ?? 0, o.fx_missing ?? 0) });
    }
  }
  // Un giro solo sulla mappa invece di `[...by.entries()].map(...)`, che costruiva due liste intere in piu'; quando
  // nessun pagamento ha quote in valute diverse (il caso normale) si prendono i valori com'erano. Stessi oggetti e
  // stesso ordine di prima: con 23.000 pagamenti da 4,0 a 1,0 ms (18 dic 2026).
  const out: Occurrence[] = mixed.size ? [] : [...by.values()];
  if (mixed.size) for (const [g, o] of by) out.push(mixed.has(g) ? { ...o, amount: undefined } : o);
  return out.sort((a, b) => a.day.localeCompare(b.day) || ((a.id ?? '') < (b.id ?? '') ? -1 : (a.id ?? '') > (b.id ?? '') ? 1 : 0));
}

/**
 * I pagamenti fino a `today` compreso, con le spese divise intere. Il giorno di un pagamento diviso e' quello della sua
 * parte originale: una quota spostata avanti o indietro non lo sposta, e una quota rinominata non lo spezza. Chi chiama
 * passa anche le quote che i suoi filtri (data, negozio) lascerebbero fuori (audit del 19 dic 2026: un pagamento di oggi
 * diviso 24+21 con la seconda quota rinominata o spostata di sei giorni restava «da pagare»).
 */
export const paymentsUntil = (list: Array<Occurrence & { group: string }>, today: string): Occurrence[] => groupOccurrences(list).filter((o) => o.day <= today);
