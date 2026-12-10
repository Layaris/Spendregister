import { sameMerchant } from './merchants';
import { stringList } from './text';
import { daysBetween } from './time';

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

const dayMs = (d: string) => Date.parse(`${d}T00:00:00Z`);
const between = daysBetween;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** Ultimo giorno del mese `m` (1-12) dell'anno `y`. */
const monthEnd = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const domOf = (d: string) => Number(d.slice(8, 10));

/** Prossima data attesa: N settimane dopo, oppure stesso giorno N mesi/anni dopo (l'ultimo giorno se il mese è più corto). */
export function nextDate(last: string, period: Period, every = 1, dayOfMonth?: number): string {
  if (period === 'week') return iso(dayMs(last) + 7 * every * 86400_000);
  const [y, m, d0] = last.split('-').map(Number);
  // Il giorno scelto (es. il 31) vale per ogni mese: febbraio lo accorcia solo per sé (caso 75).
  const d = dayOfMonth ?? d0;
  const add = period === 'month' ? every : 12 * every;
  const ny = y + Math.floor((m - 1 + add) / 12);
  const nm = ((m - 1 + add) % 12) + 1;
  return `${ny}-${String(nm).padStart(2, '0')}-${String(Math.min(d, monthEnd(ny, nm))).padStart(2, '0')}`;
}

/**
 * Giorno del mese da salvare con la data di un abbonamento. `wanted` è il giorno che la data rappresenta quando è stata
 * proposta e non scelta: pagato il 31 gennaio, la prossima è il 28 febbraio e il giorno resta il 31. Vale solo se la data
 * è proprio quel giorno accorciato dal mese (l'ultimo giorno di un mese che non ce l'ha); in ogni altro caso decide la
 * data. Prima si salvava sempre il giorno della data: 28, e l'abbonamento restava al 28 per sempre (debug del 10 dic, B1).
 */
export function chosenDay(date: string, wanted?: number | null): number {
  const [y, m, d] = date.split('-').map(Number);
  return wanted != null && wanted > d && d === monthEnd(y, m) ? wanted : d;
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
 * 28 febbraio) il conto ripartiva dalla rata, cioè dal 28, per sempre (debug del 10 dic, B1). Se le rate scritte dopo
 * l'ultimo pagamento vero non sono di quel giorno (una serie già al 28 da mesi) non si indovina niente: resta com'è.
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
  // Le spese dello stesso giorno contano una volta (es. due addebiti uguali): si tiene la somma.
  const byDay = new Map<string, Occurrence>();
  for (const o of list) {
    const prev = byDay.get(o.day);
    byDay.set(o.day, prev ? { ...prev, amount_eur: prev.amount_eur + o.amount_eur } : o);
  }
  const occ = [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
  if (occ.length < 3) return null;
  for (const p of PERIODS) {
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
    // (28 febbraio) porta con sé il 31 (debug del 10 dic, B1).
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
 * Prossimo addebito di una spesa ricorrente confermata: la data scelta a mano (`anchor`) se è dopo l'ultima spesa del
 * negozio (`lastDay`), altrimenti dall'ultima spesa; senza spese, dalla data scelta a mano, la prima da oggi in poi.
 */
/**
 * Giorno del mese da tenere: quello della data scelta se il pagamento è caduto a fine mese solo perché il mese è corto
 * (il 31 → 28 febbraio, caso 75); altrimenti quello del pagamento (un addebito arrivato il 10 riparte dal 10).
 */
export function domFor(anchor: string | null, ref: string | null, period: Period, day?: number | null): number | undefined {
  if ((!anchor && !day) || !ref || period === 'week') return undefined;
  const want = day || domOf(anchor!);
  const [y, m, d] = ref.split('-').map(Number);
  return d === monthEnd(y, m) && want > d ? want : undefined;
}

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
}

export const lowerKey = (m: string) => m.trim().toLocaleLowerCase();

/**
 * Riconosce i pagamenti degli abbonamenti confermati: stesso nome e importo simile, come nella pagina Abbonamenti (un
 * acquisto diverso nello stesso negozio no). Usato per la pagina Paesi (shared/countries.ts) e per l'icona nell'elenco.
 */
export function subscriptionMatcher(subs: Array<{ merchant: string; amount_eur: number; amount: number | null; currency: string | null; auto_add?: number | boolean | null }>) {
  const byName = new Map<string, typeof subs>();
  for (const r of subs) { const k = lowerKey(r.merchant); const l = byName.get(k); if (l) l.push(r); else byName.set(k, [r]); }
  // Lo stesso negozio torna spesso: il nome in minuscolo si calcola una volta (CPU della pagina Paesi).
  const keys = new Map<string, string>();
  const keyOf = (m: string) => { let k = keys.get(m); if (k === undefined) { k = lowerKey(m); keys.set(m, k); } return k; };
  return (merchant: string | null | undefined, pay: { amount_eur: number; amount?: number; currency?: string; fx_missing?: number }) =>
    !!merchant && byName.size > 0 && !!byName.get(keyOf(merchant))?.some((r) => similarAmount(pay, r, paymentTolerance(r)));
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

const parseIds = stringList;

/**
 * La pagina Spese ricorrenti, uguale sul server e sul telefono: proposte dallo storico fino a oggi (caso 72) e le
 * confermate con l'ultimo pagamento simile (un acquisto diverso nello stesso negozio non conta, casi 65-66), la prossima
 * data, il ritardo e il prezzo cambiato confrontato nella valuta originale (casi 67, 77). Un abbonamento dichiarato
 * finito non si ripropone sulle stesse date (caso 82).
 */
export function recurringView(saved: SavedRecurring[], rows: Occurrence[], mine: Occurrence[], today: string, replaced: ReplacedCopy[] = [], defaultAccount: string | null = null) {
  // Chiavi dei nomi calcolate una volta per pagamento e pagamenti raggruppati per nome: prima ogni abbonamento rileggeva
  // tutti i pagamenti (con 20.000 movimenti e 50 abbonamenti mezzo secondo sul telefono, audit del 10 dic, P02).
  const keyOf = new Map<Occurrence, string>();
  for (const r of rows) keyOf.set(r, lowerKey(r.merchant));
  const lastOcc = new Map<string, string>();
  for (const r of rows) if (r.merchant) { const k = keyOf.get(r)!; const d = lastOcc.get(k); if (d === undefined || r.day > d) lastOcc.set(k, r.day); }
  const known = new Set(saved.filter((r) => r.status === 'confirmed' || !r.updated_at || (lastOcc.get(lowerKey(r.merchant)) ?? '') <= iso(dayMs(r.updated_at.slice(0, 10)) + 86400_000))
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
    const acc = r.account_id ?? (r.auto_add ? defaultAccount : null);
    const no = new Set(parseIds(r.rejected_tx));
    const own = (mineByName.get(lowerKey(r.merchant)) ?? []).filter((o) => similarAmount(o, r, paymentTolerance(r))
      && (!acc || !o.account_id || o.account_id === acc) && !no.has(o.id ?? ''));
    const l = own.length ? own.reduce((a, b) => (b.day >= a.day ? b : a)) : undefined;
    // Giorno del mese dell'abbonamento: quello salvato, o quello della data scelta; senza né l'uno né l'altra quello dei
    // pagamenti veri, come nel cron (che lo salva). Il pannello «Ricorrente» lo rimanda con la data che non tocchi.
    const day = r.period === 'week' ? r.day : r.day ?? (r.last_date ? domOf(r.last_date) : paymentsDay(own));
    // Registrata da Ledgy e mai pagata: la prima data, anche se è già passata, è quella che il cron registrerà (caso 320).
    const due = r.auto_add && !l && r.last_date ? { next: firstDue(r.period, every, null, r.last_date, r.day), fromTx: false } : nextDue(r.period, every, l?.day ?? null, r.last_date, today, day);
    const next = due.next;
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
    const swapped = replaced.filter((x) => x.external_id?.startsWith(`rec:${r.id}:`) && x.day >= iso(dayMs(today) - REPLACED_DAYS * 86400_000))
      .reduce<string | null>((a, x) => (a == null || x.day > a ? x.day : a), null);
    const { rejected_tx: _rejected, ...rest } = r;
    void _rejected;
    return {
      ...rest, day, every, last_date: l?.day ?? null, next_date: next, late, new_amount: changed, new_amount_original: changedOriginal, new_currency: changed != null ? l?.currency ?? null : null,
      per_month: perMonth(r.amount_eur, r.period, every), per_year: perYear(r.amount_eur, r.period, every),
      last_id: l?.id ?? null, last_auto: l?.source === 'recurring', state, replaced: swapped,
    };
  }).sort((a, b) => (a.next_date ?? '9').localeCompare(b.next_date ?? '9') || lowerKey(a.merchant).localeCompare(lowerKey(b.merchant)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  // «È il rinnovo di Netflix?»: un pagamento recente con un nome simile ma non uguale (es. «NETFLIX.COM») e un importo
  // simile, dopo l'ultimo pagamento riconosciuto. Solo se l'addebito di adesso non è già pagato con una spesa vera.
  const names = new Set(saved.filter((r) => r.status === 'confirmed').map((r) => lowerKey(r.merchant)));
  const from = iso(dayMs(today) - CHECK_DAYS * 86400_000);
  // Pagamenti degli ultimi 45 giorni con un nome che non è già di un abbonamento: gli stessi per tutti gli abbonamenti.
  const recent = rows.filter((o) => o.id && o.source !== 'recurring' && o.day >= from && o.day <= today && !names.has(keyOf.get(o)!));
  const checks: Array<{ id: string; merchant: string; tx_id: string; tx_merchant: string; day: string; amount_eur: number; amount: number | null; currency: string | null }> = [];
  for (const c of confirmed) {
    if (c.state === 'paid' && !c.last_auto) continue;
    const no = new Set(parseIds(saved.find((r) => r.id === c.id)?.rejected_tx));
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
  // Id del pagamento: la parte originale di una divisa (ha l'id del gruppo), altrimenti il più piccolo: uguale sul server
  // e sul telefono, che non leggono le righe nello stesso ordine.
  const pick = (a: string | undefined, b: string | undefined, group: string) => (a === group || b === group ? group : a == null ? b : b == null ? a : a < b ? a : b);
  for (const o of list) {
    const prev = by.get(o.group);
    if (!prev) by.set(o.group, { merchant: o.merchant, day: o.day, amount_eur: o.amount_eur, category_id: o.category_id, amount: o.amount, currency: o.currency, fx_missing: o.fx_missing, account_id: o.account_id, id: o.id, source: o.source });
    else by.set(o.group, { ...prev, amount_eur: prev.amount_eur + o.amount_eur, amount: (prev.amount ?? 0) + (o.amount ?? 0), fx_missing: Math.max(prev.fx_missing ?? 0, o.fx_missing ?? 0), id: pick(prev.id, o.id, o.group) });
  }
  return [...by.values()].sort((a, b) => a.day.localeCompare(b.day) || ((a.id ?? '') < (b.id ?? '') ? -1 : (a.id ?? '') > (b.id ?? '') ? 1 : 0));
}
