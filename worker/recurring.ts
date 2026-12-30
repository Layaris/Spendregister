// Spese ricorrenti: proposte dallo storico (shared/recurring.ts), confermate o scartate dall'utente.
import { Hono } from 'hono';
import { afterSkips, chosenDay, skippedDates, domFor, firstDue, groupOccurrences, halfPeriodDays, lowerKey, matchWindowDays, nextDate, paymentsDay, paymentsUntil, paymentTolerance, recurringView, REPLACED_DAYS, REPLACED_NOTE, SAME_PAYMENT,
  similarAmount, type Occurrence, type Period, type ReplacedCopy, type SavedRecurring } from '../shared/recurring';
import { sameMerchant } from '../shared/merchants';
import { nocaseKey, stringList } from '../shared/text';
import { civilToday, daysBetween, DEFAULT_TIMEZONE, isDay, normalizePostedAt, shiftDay, zonedIso } from '../shared/time';
import { bad, body, fxMissingSql, getTimeZone, groupsOf, HttpError, newId, notFound, nowIso, optText, placeholders, text, uid, type AppEnv, type Env } from './lib';
import { canonicalMerchant, mergeMerchants } from './merchants';
import { activeAccount, checkKind, defaultAccountId, FX_MISSING, liveTx, prepareInsert, reasonList, SOLVED_BY_CATEGORY, splitStatements } from './transactions';
import { isCurrencyCode, MAX_MILLI, roundMilli } from '../shared/money';

/**
 * Importo in millesimi mandato dal browser: solo un numero vero, entro lo stesso tetto dei movimenti (1e13 unità). Prima
 * `true`, «5», `[5]` o 1e300 passavano da `Number()` e il cron li registrava come spese (audit Fable del 9 dic).
 */
const milli = (v: unknown) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > MAX_MILLI) bad('Importo non valido');
  return v;
};

/**
 * Giorno del mese mandato dall'app insieme alla data (`day`): la data proposta dopo un pagamento del 31 è l'ultimo giorno
 * di un mese più corto, e senza il giorno il server salvava 28 (B1, PR 19 ripresa il 20 dic 2026). Solo un intero da 1 a
 * 31: un altro valore è 400, mai salvato com'è. Se poi corrisponde alla data lo decide `chosenDay`.
 */
const wantedDay = (v: unknown): number | null => {
  if (v == null) return null;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 31) bad('Giorno non valido');
  return v;
};

export const recurringApi = new Hono<AppEnv>();

const PERIODS: Period[] = ['week', 'month', 'year'];

const OCC = `id, source, merchant, substr(occurred_at, 1, 10) AS day, amount_eur, category_id, amount, currency, account_id, split_group, COALESCE(split_group, id) AS "group",
  CASE WHEN ${fxMissingSql()} THEN 1 ELSE 0 END AS fx_missing`;

/**
 * Quote di una spesa divisa che i filtri della query lasciano fuori: una quota spostata di qualche giorno esce dalla
 * finestra delle date, una rinominata («Abbigliamento») esce dalla ricerca per negozio, e il pagamento risultava di 20 €
 * invece di 45, quindi il cron registrava di nuovo una rata gia' pagata (audit del 18 dic 2026: 90 € invece di 45).
 * Le quote sono un pagamento solo (caso 80), quindi si completa il gruppo: una query in piu', solo se fra i pagamenti
 * c'e' una spesa divisa, lungo l'indice `tx_split`.
 */
async function withSplitParts<T extends Occurrence & { group: string; split_group?: string | null }>(db: D1Database, userId: string, rows: T[]): Promise<Array<Occurrence & { group: string }>> {
  const groups = [...new Set(rows.filter((r) => r.split_group).map((r) => r.group))];
  if (!groups.length) return rows;
  const have = new Set(rows.map((r) => r.id));
  const out: Array<Occurrence & { group: string }> = [...rows];
  for (const part of groupsOf(groups)) {
    const { results } = await db.prepare(`SELECT ${OCC} FROM transactions INDEXED BY tx_split
        WHERE split_group IN (${placeholders(part)}) AND user_id = ? AND type = 'expense' AND deleted_at IS NULL AND duplicate_of IS NULL`)
      .bind(...part, userId).all<Occurrence & { group: string }>();
    out.push(...results.filter((r) => !have.has(r.id)));
  }
  return out;
}

/**
 * I pagamenti fino a oggi di più abbonamenti dello stesso account, letti insieme: il cron chiedeva a D1 le stesse cose
 * una volta per abbonamento, e il piano gratuito concede 50 chiamate per giro (con una quindicina di abbonamenti
 * automatici restavano fuori gli avvisi e la pulizia della notte, 22 dic 2026). Restituisce, per nome, le righe che
 * leggeva la ricerca di quel negozio, con le quote mancanti delle spese divise.
 */
export async function paymentsByMerchant(db: D1Database, userId: string, merchants: string[], today: string) {
  const rows: Array<Occurrence & { group: string; split_group?: string | null }> = [];
  for (const part of groupsOf([...new Set(merchants.map(nocaseKey))])) {
    rows.push(...(await db.prepare(`SELECT ${OCC} FROM transactions INDEXED BY tx_user_merchant
        WHERE user_id = ? AND merchant COLLATE NOCASE IN (${placeholders(part)}) AND type = 'expense' AND deleted_at IS NULL AND duplicate_of IS NULL AND occurred_at < date(?, '+1 day')`)
      .bind(userId, ...part, today).all<Occurrence & { group: string }>()).results);
  }
  const extra = (await withSplitParts(db, userId, rows)).slice(rows.length);
  return (merchant: string) => {
    const mine = rows.filter((r) => nocaseKey(r.merchant) === nocaseKey(merchant));
    const have = new Set(mine.map((r) => r.id));
    const groups = new Set(mine.filter((r) => r.split_group).map((r) => r.group));
    return groups.size ? [...mine, ...[...rows, ...extra].filter((r) => groups.has(r.group) && !have.has(r.id))] : mine;
  };
}

recurringApi.get('/', async (c) => {
  const db = c.env.DB;
  const u = uid(c);
  const today = civilToday(c.req.query('today'));
  const since = shiftDay(today, -800);
  const swapSince = shiftDay(today, -REPLACED_DAYS);
  const [saved, rows, mine, replaced] = await Promise.all([
    db.prepare('SELECT id, merchant, category_id, amount_eur, period, every, status, last_date, auto_add, account_id, amount, currency, updated_at, day, rejected_tx, skipped_dates FROM recurring WHERE user_id = ?').bind(u)
      .all<SavedRecurring>(),
    // Un solo passaggio sul periodo, fino a oggi: i pagamenti futuri non sono ancora storia (caso 72).
    db.prepare(`SELECT ${OCC} FROM transactions
      WHERE user_id = ?1 AND deleted_at IS NULL AND duplicate_of IS NULL AND type = 'expense' AND merchant IS NOT NULL AND occurred_at >= ?2
        AND (occurred_at < date(?3, '+1 day') OR split_group IS NOT NULL)
      ORDER BY occurred_at`).bind(u, since, today).all<Occurrence & { group: string }>(),
    // I pagamenti delle ricorrenti confermate (anche se segnate a mano da una spesa sola), senza i possibili doppioni (caso 78).
    db.prepare(`SELECT ${OCC} FROM transactions INDEXED BY tx_user_merchant
      WHERE user_id = ?1 AND deleted_at IS NULL AND duplicate_of IS NULL AND type = 'expense' AND occurred_at < date(?2, '+1 day')
        AND merchant COLLATE NOCASE IN (SELECT merchant FROM recurring WHERE user_id = ?1 AND status = 'confirmed')
      ORDER BY occurred_at`).bind(u, today).all<Occurrence & { group: string }>(),
    // Rate registrate da Ledgy e tolte perché è arrivata la spesa vera (replaceAutoTwin): la pagina lo dice.
    db.prepare(`SELECT external_id, substr(occurred_at, 1, 10) AS day FROM transactions INDEXED BY tx_user_occurred
      WHERE user_id = ? AND occurred_at >= ? AND source = 'recurring' AND deleted_at IS NOT NULL AND note = ?`).bind(u, swapSince, REPLACED_NOTE).all<ReplacedCopy>(),
  ]);
  const arch = await db.prepare('SELECT id FROM accounts WHERE user_id = ? AND archived = 1').bind(u).all<{ id: string }>();
  // Le spese divise contano intere, nel giorno della loro parte originale: una quota spostata dopo oggi (la prima
  // lettura la prende con `split_group IS NOT NULL`) o rinominata (la seconda cerca per negozio: `withSplitParts`)
  // lasciava il pagamento a 24 € su 45 e l'abbonamento «da pagare» (audit del 19 dic 2026). Uguale in shared/local.ts.
  return c.json(recurringView(saved.results, paymentsUntil(rows.results, today), paymentsUntil(await withSplitParts(db, u, mine.results), today), today, replaced.results,
    await defaultAccountId(db, u), arch.results.map((x) => x.id)));
});

const everyOf = (v: unknown) => { const n = Math.round(Number(v ?? 1)); return n >= 1 && n <= 24 ? n : null; };

/**
 * Conferma (o scarta) una spesa ricorrente per un negozio, oppure la aggiunge a mano (next_date: prossimo addebito).
 * Una sola per negozio, senza distinguere maiuscole (caso 69).
 */
recurringApi.post('/', async (c) => {
  const b = await body<{ new?: boolean; merchant?: string; period?: Period; every?: number; amount_eur?: number; category_id?: string | null; status?: 'confirmed' | 'dismissed'; next_date?: string;
    day?: number | null; auto_add?: boolean; account_id?: string | null; amount?: number | null; currency?: string | null }>(c);
  const db = c.env.DB;
  const u = uid(c);
  // Dal browser arriva solo testo: un oggetto o un elenco diventavano «[object Object]» salvato (audit del 12 dic
  // 2026, terzo giro), invece di un 400 come dappertutto.
  // Il nome passa dai nomi uniti, come quello di una spesa: un abbonamento scritto col nome della ricevuta («Edera
  // Gestioni», già unito a «Palestra Cedro») non riconosceva i suoi pagamenti, salvati col nome scelto, e la rata si
  // registrava accanto alla spesa vera (G90-12, 19 dic 2026: −90 € invece di −45).
  let merchant = text(b.merchant, 200, 'Negozio mancante');
  merchant = (await canonicalMerchant(db, u, merchant)) ?? merchant;
  if (!b.period || !PERIODS.includes(b.period)) bad('Ogni quanto?');
  const every = everyOf(b.every);
  if (!every) bad('Ogni quanto?');
  const existing = (await db.prepare('SELECT merchant, status, period, every, amount_eur FROM recurring WHERE user_id = ?').bind(u)
    .all<{ merchant: string; status: string; period: string; every: number; amount_eur: number }>()).results
    .find((r) => r.merchant.trim().toLocaleLowerCase() === merchant.toLocaleLowerCase());
  if (existing) merchant = existing.merchant;
  const anchor = isDay(b.next_date) ? b.next_date : null;
  // Il giorno del mese che la data rappresenta (pagato il 31, proposto il 28 febbraio: resta il 31); senza, quello della data.
  const wanted = wantedDay(b.day);
  const day = anchor ? chosenDay(anchor, wanted) : null;
  const status = b.status === 'dismissed' ? 'dismissed' : 'confirmed';
  // Un contratto già confermato non si sovrascrive da qui, mai: si modifica con PUT (prezzo, frequenza, data, conto) e
  // si chiude con DELETE. «Aggiungi» lo rifiutava già (caso 251: due utenze dello stesso fornitore, restava solo la
  // seconda); le altre due strade no. Dal dettaglio di una spesa senza negozio, scrivendo il nome di un contratto che
  // c'è, la palestra da 45 € a settimana diventava 7 € al mese; e una proposta rimasta aperta mentre un'altra sessione
  // confermava il contratto lo spegneva con «No» o lo riscriveva con «Sì» (audit del 19 dic 2026). La stessa richiesta
  // mandata due volte (risposta persa) resta un successo e non scrive niente.
  if (existing?.status === 'confirmed') {
    const same = !b.new && status === 'confirmed' && existing.period === b.period && (existing.every || 1) === every
      && typeof b.amount_eur === 'number' && Math.abs(existing.amount_eur) === Math.abs(Math.round(b.amount_eur));
    if (same) return c.json({ ok: true, repeated: true });
    throw new HttpError(409, b.new
      ? `C'è già una spesa ricorrente «${existing.merchant}»: per un secondo contratto dai un nome diverso (es. «${existing.merchant} Studio»), oppure modifica quella che c'è`
      : `C'è già una spesa ricorrente «${existing.merchant}»: la trovi in Abbonamenti, dove puoi cambiarla o chiuderla. Per un secondo contratto dai un nome diverso`);
  }
  // Zero (o vuoto) non è un prezzo, come nella modifica (caso 77): il cron registrava spese da 0 € (U17). Un pagamento
  // senza cambio (0 €) vale con il suo importo originale.
  const amount = typeof b.amount_eur === 'number' ? Math.round(b.amount_eur) : NaN;
  const givenOriginal = typeof b.currency === 'string' && b.amount != null && Math.round(milli(b.amount)) !== 0;
  if (!Number.isFinite(amount) || Math.abs(amount) > MAX_MILLI || (amount === 0 && status === 'confirmed' && !givenOriginal)) bad('Importo non valido');
  let cat = optText(b.category_id, 120, 'Categoria') ?? null;
  if (cat && !(await db.prepare('SELECT 1 FROM categories WHERE id = ? AND user_id = ?').bind(cat, u).first())) cat = null;
  // Una ricorrente è una spesa: una categoria di entrata faceva registrare al cron spese confermate lì (U06).
  await checkKind(db, u, cat, 'expense');
  // Come si paga: con una carta che Ledgy legge (aspetta la notifica) o altrove (PayPal, bonifico…: la registra Ledgy).
  const auto = b.auto_add ? 1 : 0;
  const accountId = optText(b.account_id, 120, 'Conto'); // undefined = non indicato
  let account = accountId && (await db.prepare('SELECT 1 FROM accounts WHERE id = ? AND user_id = ?').bind(accountId, u).first()) ? accountId : null;
  let currency = isCurrencyCode(b.currency) ? b.currency : null;
  let original = currency && givenOriginal ? -Math.abs(Math.round(milli(b.amount))) : null;
  // Proposta accettata senza importo originale: se gli ultimi pagamenti concordano su valuta, importo e conto,
  // la rata li riprende (caso 79: 120 SGD sul conto di Singapore, non 78 EUR sul conto principale).
  if (!currency && status === 'confirmed') {
    const { results: last } = await db.prepare(`SELECT amount, currency, amount_eur, account_id FROM transactions INDEXED BY tx_user_merchant WHERE user_id = ? AND merchant = ? COLLATE NOCASE
        AND type = 'expense' AND deleted_at IS NULL AND duplicate_of IS NULL AND split_group IS NULL ORDER BY occurred_at DESC LIMIT 3`).bind(u, merchant).all<{ amount: number; currency: string; amount_eur: number; account_id: string | null }>();
    const matches = last.length && Math.abs(Math.abs(last[0].amount_eur) - Math.abs(amount)) <= Math.abs(amount) * 0.15;
    if (matches && last.every((x) => x.currency === last[0].currency && x.amount === last[0].amount)) {
      currency = last[0].currency;
      original = last[0].amount;
      if (accountId === undefined && last.every((x) => x.account_id === last[0].account_id)) account = last[0].account_id;
    }
  }
  // Registrata da Ledgy senza una data e senza pagamenti da cui ricavarla: non partirebbe mai (caso 68).
  if (auto && status === 'confirmed' && !anchor) {
    const any = await db.prepare(`SELECT 1 FROM transactions INDEXED BY tx_user_merchant WHERE user_id = ? AND merchant = ? COLLATE NOCASE AND type = 'expense' AND deleted_at IS NULL LIMIT 1`)
      .bind(u, merchant).first();
    if (!any) bad('Scegli la data del prossimo addebito');
  }
  const accountGiven = accountId !== undefined || account !== null;
  // Riaprendo un contratto chiuso valgono importo e valuta di adesso, anche quando sono in euro: con quelli di prima
  // Netflix chiuso a 12 USD e riaggiunto a 15 € restava da 12 USD, e il cron registrava quelli (audit del 22 dic 2026).
  const now = nowIso();
  const saved = await db.prepare(`INSERT INTO recurring (id, user_id, merchant, category_id, amount_eur, period, every, status, last_date, auto_add, account_id, amount, currency, created_at, updated_at, day)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (user_id, merchant) DO UPDATE SET category_id = excluded.category_id, amount_eur = excluded.amount_eur, period = excluded.period, every = excluded.every,
        status = excluded.status, last_date = COALESCE(excluded.last_date, recurring.last_date), day = COALESCE(excluded.day, recurring.day), auto_add = excluded.auto_add,
        account_id = CASE WHEN ? THEN excluded.account_id ELSE recurring.account_id END, amount = excluded.amount, currency = excluded.currency, updated_at = excluded.updated_at, skipped_dates = NULL
      WHERE recurring.status <> 'confirmed'
      RETURNING 1`)
    .bind(newId('rec'), u, merchant, cat, -Math.abs(amount), b.period, every, status, anchor, auto, account, original, original ? currency : null, now, now, day, accountGiven ? 1 : 0).all();
  // Due richieste simultanee con lo stesso nome: il controllo sopra non le vede, la scrittura sì. La seconda non
  // sovrascrive il primo contratto (caso 317), riceve lo stesso messaggio del caso 251.
  if (!saved.results.length) {
    throw new HttpError(409, `C'è già una spesa ricorrente «${merchant}»: per un secondo contratto dai un nome diverso (es. «${merchant} Studio»), oppure modifica quella che c'è`);
  }
  return c.json({ ok: true });
});

/** Aggiorna l'importo (es. prezzo cambiato), la frequenza, la data, il conto o come si paga. */
recurringApi.put('/:id', async (c) => {
  const b = await body<{ amount_eur?: number; amount?: number | null; currency?: string | null; period?: Period; every?: number; auto_add?: boolean; account_id?: string | null; next_date?: string;
    day?: number | null }>(c);
  const sets: string[] = [];
  const args: unknown[] = [];
  const wanted = wantedDay(b.day);
  if (b.auto_add != null) { sets.push('auto_add = ?'); args.push(b.auto_add ? 1 : 0); }
  // "Conto principale" è una scelta: azzera il conto scelto prima (caso 70).
  const accountId = optText(b.account_id, 120, 'Conto');
  if (accountId !== undefined) {
    if (accountId && !(await c.env.DB.prepare('SELECT 1 FROM accounts WHERE id = ? AND user_id = ?').bind(accountId, uid(c)).first())) bad('Conto non valido');
    sets.push('account_id = ?'); args.push(accountId);
  }
  if (b.next_date != null) {
    if (!isDay(b.next_date)) bad('Data non valida');
    // Il giorno scelto resta quello anche nei mesi più corti (caso 192). Una data che il pannello mostrava e nessuno ha
    // toccato (il 28 febbraio di un abbonamento del 31) arriva con il suo giorno: salvare il pannello a febbraio lo
    // portava a 28 per sempre (B1).
    sets.push('last_date = ?', 'day = ?'); args.push(b.next_date, chosenDay(b.next_date, wanted));
    // Una data scritta adesso vale più di un «Salta» di prima per la stessa rata.
    sets.push("skipped_dates = (SELECT NULLIF(json_group_array(value), '[]') FROM json_each(recurring.skipped_dates) WHERE ABS(julianday(value) - julianday(?)) > 5)"); args.push(b.next_date);
  }
  // Prezzo cambiato: importo in euro e, se c'è, quello originale con la sua valuta (caso 67). Zero non è un prezzo (caso 77).
  if (b.amount_eur != null) {
    const eur = Math.round(milli(b.amount_eur));
    if (eur === 0) bad('Importo non valido');
    sets.push('amount_eur = ?'); args.push(-Math.abs(eur));
    const cur = isCurrencyCode(b.currency) ? b.currency : null;
    if (cur && b.amount != null && b.amount !== 0) { sets.push('amount = ?', 'currency = ?'); args.push(-Math.abs(Math.round(milli(b.amount))), cur); }
    else { sets.push("amount = CASE WHEN currency IS NULL OR currency = 'EUR' THEN NULL ELSE amount END", "currency = CASE WHEN currency = 'EUR' THEN NULL ELSE currency END"); }
  }
  if (b.period) { if (!PERIODS.includes(b.period)) bad('Ogni quanto?'); sets.push('period = ?'); args.push(b.period); }
  if (b.every != null) { const e = everyOf(b.every); if (!e) bad('Ogni quanto?'); sets.push('every = ?'); args.push(e); }
  if (!sets.length) bad('Niente da cambiare');
  const r = await c.env.DB.prepare(`UPDATE recurring SET ${sets.join(', ')}, updated_at = ? WHERE id = ? AND user_id = ? RETURNING 1`).bind(...args, nowIso(), c.req.param('id'), uid(c)).all();
  if (!r.results.length) notFound('Spesa ricorrente non trovata');
  return c.json({ ok: true });
});

/** "Non è più ricorrente": resta come scartata, così non si ripropone sulle stesse date (caso 82). */
recurringApi.delete('/:id', async (c) => {
  await c.env.DB.prepare("UPDATE recurring SET status = 'dismissed', auto_add = 0, updated_at = ? WHERE id = ? AND user_id = ?").bind(nowIso(), c.req.param('id'), uid(c)).run();
  return c.json({ ok: true });
});

export const SAVED_COLS = 'id, merchant, period, every, status, auto_add, account_id, last_date, amount_eur, amount, currency, category_id, day, rejected_tx, skipped_dates';

/**
 * Prossimo addebito di un abbonamento, con gli stessi pagamenti della pagina Abbonamenti (`recurringView`): stesso importo,
 * conto della rata, niente «No». Il promemoria «Domani: …» prendeva l'ultima spesa qualsiasi con quel nome (una gift card,
 * un altro conto) e arrivava il giorno sbagliato (audit dell'8 dic sera, A8).
 */
export async function nextChargeOf(db: D1Database, u: string, r: SavedRecurring, today: string) {
  return (await nextCharges(db, u, [r], today))[0];
}

/** Come `nextChargeOf` per più abbonamenti dello stesso account, nello stesso ordine: le letture si fanno una volta sola. */
export async function nextCharges(db: D1Database, u: string, list: SavedRecurring[], today: string) {
  if (!list.length) return [];
  const [paid, main, arch] = await Promise.all([
    paymentsByMerchant(db, u, list.map((r) => r.merchant), today),
    defaultAccountId(db, u),
    db.prepare('SELECT id FROM accounts WHERE user_id = ? AND archived = 1').bind(u).all<{ id: string }>(),
  ]);
  const archived = arch.results.map((x) => x.id);
  return list.map((r) => recurringView([{ ...r, status: 'confirmed' }], [], paymentsUntil(paid(r.merchant), today), today, [], main, archived).confirmed[0]);
}

// Eccezione solo per una rata futura. Non si elimina mai un pagamento già arrivato.
// Confronto sulla versione letta: una seconda richiesta non può cancellare un'altra eccezione.
recurringApi.put('/:id/skip', async (c) => {
  const { date, skip } = await body<{ date: string; skip: boolean }>(c);
  if (!isDay(date) || typeof skip !== 'boolean') bad('Scadenza non valida');
  const db = c.env.DB, u = uid(c);
  const r = await db.prepare(`SELECT ${SAVED_COLS}, updated_at FROM recurring
    WHERE user_id = ? AND id = ? AND auto_add = 1 AND status = 'confirmed'`)
    .bind(u, c.req.param('id')).first<SavedRecurring>();
  if (!r) return notFound();
  const zone = await getTimeZone(db, u);
  const today = zonedIso(new Date(), zone).slice(0, 10);
  if (date <= today) bad('Puoi modificare solo una scadenza futura');
  const dates = new Set(skippedDates(r.skipped_dates));
  if (dates.has(date) === skip) return c.json({ ok: true });
  if (skip) {
    if ((await nextChargeOf(db, u, r, today)).next_date !== date) throw new HttpError(409, 'La prossima scadenza è cambiata. Riapri gli abbonamenti.');
    dates.add(date);
  } else dates.delete(date);
  const result = await db.prepare(`UPDATE recurring SET skipped_dates = ?, updated_at = ?
    WHERE user_id = ? AND id = ? AND updated_at IS ? AND skipped_dates IS ? AND auto_add = 1 AND status = 'confirmed' RETURNING id`)
    .bind(dates.size ? JSON.stringify([...dates].sort()) : null, nowIso(), u, r.id, r.updated_at ?? null, r.skipped_dates ?? null).first();
  if (!result) throw new HttpError(409, 'Abbonamento modificato nel frattempo. Riaprilo prima di continuare.');
  return c.json({ ok: true });
});

/** Stato di un negozio (per il dettaglio di un movimento). */
recurringApi.get('/of/:merchant', async (c) => {
  const r = await c.env.DB.prepare(`SELECT ${SAVED_COLS} FROM recurring WHERE user_id = ? AND lower(merchant) = lower(?)`)
    .bind(uid(c), c.req.param('merchant')).first<SavedRecurring>();
  if (!r) return c.json({ item: null });
  const today = civilToday(c.req.query('today'));
  const view = await nextChargeOf(c.env.DB, uid(c), r, today);
  // `day`: il giorno del mese dell'abbonamento, che il pannello rimanda con la data se nessuno la tocca (B1).
  return c.json({ item: { id: r.id, period: r.period, every: r.every, status: r.status, auto_add: !!r.auto_add, account_id: r.account_id, last_date: r.last_date, next_date: view.next_date, day: view.day ?? null } });
});

/**
 * «È il rinnovo di Netflix?» per un pagamento con un nome simile (es. «NETFLIX.COM»). «No»: non si ripropone più.
 * «Sì»: la spesa prende il nome dell'abbonamento e, se l'aveva registrata Ledgy da sola, la sua copia si toglie.
 * Se tutte le spese con quel nome hanno l'importo dell'abbonamento il nome si unisce per sempre (anche le prossime
 * notifiche lo prendono da sole); se no («Apple» per tante cose diverse) cambia solo questa spesa.
 */
recurringApi.post('/:id/link', async (c) => {
  const db = c.env.DB;
  const u = uid(c);
  const b = await body<{ tx_id?: string; answer?: 'yes' | 'no' }>(c);
  if (b.answer !== 'yes' && b.answer !== 'no') bad('Rispondi sì o no');
  const rec = await db.prepare("SELECT id, merchant, amount_eur, amount, currency, auto_add, period, every, rejected_tx, account_id FROM recurring WHERE id = ? AND user_id = ? AND status = 'confirmed'")
    .bind(c.req.param('id'), u).first<{ id: string; merchant: string; amount_eur: number; amount: number | null; currency: string | null; auto_add: number; period: Period; every: number; rejected_tx: string | null; account_id: string | null }>();
  if (!rec) notFound('Spesa ricorrente non trovata');
  const tx = await db.prepare("SELECT id, merchant, split_group, occurred_at, account_id FROM transactions WHERE id = ? AND user_id = ? AND type = 'expense' AND deleted_at IS NULL")
    .bind(String(b.tx_id ?? ''), u).first<{ id: string; merchant: string | null; split_group: string | null; occurred_at: string; account_id: string | null }>();
  if (!tx) notFound('Movimento non trovato');
  // È il pagamento di questo giro: la rata che Ledgy aveva registrato da sola per lo stesso giro si toglie, anche se la
  // spesa vera è arrivata più di 5 giorni dopo (fino a metà del giro) o fino a 5 giorni prima.
  const day = tx.occurred_at.slice(0, 10);
  // «Sì» per un pagamento da un altro conto (la carta è cambiata): l'abbonamento passa a quel conto. La rata e l'ultimo
  // pagamento valgono solo per il conto della ricorrente (casi 319, 336): prima la conferma toglieva la copia di Ledgy ma
  // l'abbonamento restava «in arrivo», senza il collegamento alla ricevuta (audit del 10 dic, D05).
  const swap = async () => {
    const res = await replaceAutoTwin(db, u, tx.id, {
      only: { recId: rec.id, from: shiftDay(day, -halfPeriodDays(rec.period, rec.every || 1)), to: shiftDay(day, matchWindowDays(rec.period, rec.every || 1) + 1) },
    });
    const own = rec.account_id ?? (rec.auto_add ? await defaultAccountId(db, u) : null);
    if (own && tx.account_id && tx.account_id !== own && await activeAccount(db, u, tx.account_id)) {
      await db.prepare('UPDATE recurring SET account_id = ?, updated_at = ? WHERE id = ? AND user_id = ?').bind(tx.account_id, nowIso(), rec.id, u).run();
    }
    return res;
  };
  if (b.answer === 'no') {
    // Aggiunta nella stessa istruzione: due «No» toccati insieme su due telefoni restano entrambi.
    await db.prepare(`UPDATE recurring SET rejected_tx = json_insert(COALESCE(rejected_tx, '[]'), '$[#]', ?1), updated_at = ?2
        WHERE id = ?3 AND user_id = ?4 AND NOT EXISTS (SELECT 1 FROM json_each(COALESCE(recurring.rejected_tx, '[]')) WHERE value = ?1)`)
      .bind(tx.id, nowIso(), rec.id, u).run();
    return c.json({ ok: true });
  }
  if (!tx.merchant) bad('La spesa non ha un nome');
  // La domanda può essere rimasta aperta mentre la spesa cambiava da un'altra sessione: si ricontrolla adesso che sia
  // ancora il pagamento proposto (stesso criterio di `recurringView`: nome simile, importo simile, tutte le sue quote).
  // Prima il «Sì» valeva per qualunque spesa: una «Libreria Blu» da 5 € prendeva il nome dell'abbonamento e la rata da
  // 45 € si toglieva (saldo −5 € invece di −50: audit del 19 dic 2026).
  const whole = groupOccurrences((await db.prepare(`SELECT ${OCC} FROM transactions WHERE +user_id = ? AND (id = ? OR split_group = ?) AND type = 'expense' AND deleted_at IS NULL AND duplicate_of IS NULL`)
    .bind(u, tx.id, tx.split_group ?? tx.id).all<Occurrence & { group: string }>()).results)[0];
  if (!whole || !sameMerchant(tx.merchant, rec.merchant) || !similarAmount(whole, rec, paymentTolerance(rec))) {
    throw new HttpError(409, `Questa spesa è cambiata nel frattempo e non sembra più il pagamento di «${rec.merchant}»: non ho toccato niente`);
  }
  if (lowerKey(tx.merchant) !== lowerKey(rec.merchant)) {
    // Un'altra spesa ricorrente con quel nome non si unisce a questa (si perderebbe).
    const other = (await db.prepare("SELECT merchant FROM recurring WHERE user_id = ? AND id <> ? AND status = 'confirmed'").bind(u, rec.id).all<{ merchant: string }>()).results
      .some((r) => lowerKey(r.merchant) === lowerKey(tx.merchant!));
    if (other) throw new HttpError(409, `«${tx.merchant}» è un'altra spesa ricorrente`);
    const { results: same } = await db.prepare(`SELECT ${OCC} FROM transactions INDEXED BY tx_user_merchant
        WHERE user_id = ? AND merchant = ? COLLATE NOCASE AND type = 'expense' AND deleted_at IS NULL AND duplicate_of IS NULL`)
      .bind(u, tx.merchant).all<Occurrence & { group: string }>();
    // Un pagamento con quel nome per cui hai già detto «No»: il nome non si unisce per sempre, cambia solo questa spesa
    // (caso 343: confermare il secondo rinnovo rinominava anche il primo, rifiutato, e lo contava come abbonamento).
    const no = new Set(rejectedIds(rec.rejected_tx));
    const always = !same.some((o) => no.has(o.id!) || no.has(o.group)) && groupOccurrences(same).every((o) => similarAmount(o, rec, paymentTolerance(rec)));
    if (always) await mergeMerchants(db, u, rec.merchant, [tx.merchant]);
    else {
      await db.prepare('UPDATE transactions SET merchant = ?, updated_at = ? WHERE +user_id = ? AND deleted_at IS NULL AND (id = ? OR split_group = ?)')
        .bind(rec.merchant, nowIso(), u, tx.id, tx.split_group ?? tx.id).run();
    }
    return c.json({ ok: true, merged: always, replaced: (await swap()).replaced });
  }
  return c.json({ ok: true, merged: false, replaced: (await swap()).replaced });
});

interface AutoRec { id: string; user_id: string; merchant: string; category_id: string | null; amount_eur: number; period: Period; every: number; last_date: string | null; account_id: string | null; amount: number | null; currency: string | null; timezone: string | null; day: number | null; rejected_tx: string | null; skipped_dates: string | null }

/** Movimenti per cui hai risposto «No» a «È il rinnovo di…?». */
export const rejectedIds = stringList;

/**
 * Pagamenti (parti di una divisa sommate) di un negozio nei giorni indicati, tolti i doppioni e le rate di altri abbonamenti.
 * Niente LIKE con l'id della ricorrente: dopo due passaggi tra profili («rec_…~usr_…~usr_…») il modello supera i 50 byte
 * che D1 accetta e la rata non si registrava più, in silenzio.
 */
const nearStmt = (db: D1Database, userId: string, from: string, to: string, recId: string) =>
  db.prepare(`SELECT ${OCC}, external_id FROM transactions INDEXED BY tx_user_occurred
      WHERE user_id = ? AND type = 'expense' AND deleted_at IS NULL AND duplicate_of IS NULL AND occurred_at >= ? AND occurred_at < ?
        AND (external_id IS NULL OR instr(external_id, 'rec:') <> 1 OR instr(external_id, ?) = 1
          OR NOT EXISTS (SELECT 1 FROM recurring o WHERE o.user_id = ?1 AND o.id <> ?5 AND instr(external_id, 'rec:' || o.id || ':') = 1))`)
    .bind(userId, from, to, `rec:${recId}:`, recId);
type Near = Occurrence & { group: string; split_group?: string | null; external_id?: string | null };
// Il gruppo si completa, ma il pagamento vale nel giorno della sua parte originale: una quota da 21 € spostata a oggi
// portava con se' tutti i 45 € della settimana prima, e la rata di oggi risultava gia' pagata (audit del 19 dic 2026,
// regressione della correzione del 18: −45 € invece di −90).
const inDays = (rows: Array<Occurrence & { group: string }>, from: string, to: string) => groupOccurrences(rows).filter((o) => o.day >= from && o.day < to);

/** Quanti giorni indietro e avanti si leggono in una volta: bastano per le rate di oggi e per un mese di arretrati. */
const NEAR_DAYS = [-40, 8] as const;
/**
 * Gli stessi pagamenti di `nearStmt` per tutte le rate di un account, letti una volta sola: ogni rata in scadenza costava
 * cinque chiamate a D1, e il primo del mese (o a Capodanno) con una decina di rate si superavano le 50 che il piano gratuito
 * concede a un giro del cron: le ultime rate slittavano al giorno dopo, con gli avvisi e la pulizia della notte (30 dic 2026).
 */
async function nearbyOf(db: D1Database, userId: string, today: string, recIds: Set<string>) {
  const start = shiftDay(today, NEAR_DAYS[0]), end = shiftDay(today, NEAR_DAYS[1]);
  const rows = (await db.prepare(`SELECT ${OCC}, external_id FROM transactions INDEXED BY tx_user_occurred
      WHERE user_id = ? AND type = 'expense' AND deleted_at IS NULL AND duplicate_of IS NULL AND occurred_at >= ? AND occurred_at < ?`)
    .bind(userId, start, end).all<Near>()).results;
  const all = await withSplitParts(db, userId, rows);
  return async (from: string, to: string, recId: string) => {
    if (from < start || to > end) return inDays(await withSplitParts(db, userId, (await nearStmt(db, userId, from, to, recId).all<Near>()).results), from, to);
    const mine = rows.filter((r) => {
      if (r.day < from || r.day >= to) return false;
      const owner = r.external_id?.startsWith('rec:') ? r.external_id.slice(4, r.external_id.lastIndexOf(':')) : null;
      return owner == null || owner === recId || !recIds.has(owner);
    });
    const have = new Set(mine.map((r) => r.id));
    const groups = new Set(mine.filter((r) => r.split_group).map((r) => r.group));
    return inDays(groups.size ? [...mine, ...all.filter((r) => groups.has(r.group) && !have.has(r.id))] : mine, from, to);
  };
}

/**
 * Cron del mattino: registra le spese ricorrenti pagate fuori dalle carte lette da Ledgy, alla loro data.
 * Niente doppioni: se nei giorni vicini (2 per le settimanali, 5 per le altre) c'è già un pagamento dello stesso negozio,
 * anche scritto diverso, e di importo simile, quello vale come addebito di questo giro. `external_id = rec:<id>:<data>`
 * evita di ripeterla. Si guardano tutti i pagamenti dei giorni vicini, senza tetto (caso 85).
 */
export async function runRecurring(env: Env): Promise<number> {
  const db = env.DB;
  const { results } = await db.prepare(`SELECT r.id, r.user_id, r.merchant, r.category_id, r.amount_eur, r.period, r.every, r.last_date, r.account_id, r.amount, r.currency, r.day, r.rejected_tx, r.skipped_dates, u.timezone
      FROM recurring r JOIN users u ON u.id = r.user_id WHERE r.auto_add = 1 AND r.status = 'confirmed'`).all<AutoRec>();
  let created = 0;
  // Letto una volta per account (il piano gratuito concede 50 chiamate a D1 per giro del cron): i nomi delle ricorrenti
  // confermate (un pagamento col nome esatto di un altro contratto è di quello, caso 335), i conti attivi nell'ordine di
  // `defaultAccountId` e i pagamenti di ogni abbonamento automatico.
  const load = async (userId: string, today: string) => {
    const [[recs, active, cats], paid] = await Promise.all([
      db.batch<never>([
        db.prepare('SELECT id, merchant, status FROM recurring WHERE user_id = ?').bind(userId),
        db.prepare('SELECT id FROM accounts WHERE user_id = ? AND archived = 0 ORDER BY position, created_at').bind(userId),
        db.prepare('SELECT id, nature, parent_id FROM categories WHERE user_id = ?').bind(userId),
      ]),
      paymentsByMerchant(db, userId, results.filter((x) => x.user_id === userId).map((x) => x.merchant), today),
    ]);
    const all = recs.results as Array<{ id: string; merchant: string; status: string }>;
    const open = (active.results as Array<{ id: string }>).map((x) => x.id);
    const byId = new Map((cats.results as Array<{ id: string; nature: string | null; parent_id: string | null }>).map((x) => [x.id, x]));
    // Come `defaultNature`: quella della categoria o del suo gruppo (due livelli).
    const nature = (id: string | null) => { const cat = byId.get(id ?? ''); return cat?.nature || byId.get(cat?.parent_id ?? '')?.nature || null; };
    // Serve solo se una rata scade: gli altri giorni non si legge.
    let near: ReturnType<typeof nearbyOf> | null = null;
    return { names: new Set(all.filter((x) => x.status === 'confirmed').map((x) => lowerKey(x.merchant))), open: new Set(open), main: open[0] ?? null, paid, nature,
      near: async (from: string, to: string, recId: string) => (await (near ??= nearbyOf(db, userId, today, new Set(all.map((x) => x.id)))))(from, to, recId) };
  };
  const loaded = new Map<string, Awaited<ReturnType<typeof load>>>();
  for (const r of results) {
    try {
      const tz = r.timezone ?? DEFAULT_TIMEZONE;
      const today = zonedIso(new Date(), tz).slice(0, 10);
      const acct = loaded.get(r.user_id) ?? await load(r.user_id, today);
      loaded.set(r.user_id, acct);
      const otherName = (m: string) => lowerKey(m) !== lowerKey(r.merchant) && acct.names.has(lowerKey(m));
      // «Conto principale» è il conto principale di adesso: un pagamento da un altro conto non è la rata (caso 336).
      // Conto archiviato: la rata finisce sul conto principale (sotto), quindi i pagamenti si cercano lì (S2).
      // Valgono tutti e due: il conto dove la rata finisce e quello della ricorrente, dove il pagamento può essere
      // arrivato prima che venisse archiviato (audit del 13 dic: 90 € di spese invece di 45).
      const archivedAccount = !!r.account_id && !acct.open.has(r.account_id);
      const target = r.account_id && !archivedAccount ? r.account_id : acct.main;
      const accs = new Set([target, r.account_id].filter((x): x is string => !!x));
      const sameAccount = (o: { account_id?: string | null }) => !accs.size || !o.account_id || accs.has(o.account_id);
      // Pagamenti per cui hai detto «No, non è il rinnovo»: non saltano la rata (caso 316).
      const no = new Set(rejectedIds(r.rejected_tx));
      const notRejected = (o: { id?: string; group?: string }) => !no.has(o.id ?? '') && !no.has((o as { group?: string }).group ?? '');
      const every = r.every || 1;
      const w = matchWindowDays(r.period, every);
      // Ultimo pagamento di questo abbonamento fino a oggi: un pagamento futuro non salta le rate di adesso (caso 72).
      const own = paymentsUntil(acct.paid(r.merchant), today).filter((o) => similarAmount(o, r, SAME_PAYMENT) && sameAccount(o) && notRejected(o));
      const lastDay = own.length ? own[own.length - 1].day : null;
      // Confermato senza data e senza giorno: il giorno del mese è quello dei pagamenti veri (`paymentsDay`, come nella
      // pagina), non della rata che Ledgy sta per scrivere. Si salva una volta, così resta anche quando le rate sono
      // l'unico riferimento (B1, PR 19 ripresa il 20 dic 2026).
      if (r.day == null && !r.last_date && r.period !== 'week') {
        const day = paymentsDay(own);
        if (day != null) {
          await db.prepare('UPDATE recurring SET day = ?, updated_at = ? WHERE id = ? AND user_id = ? AND day IS NULL').bind(day, nowIso(), r.id, r.user_id).run();
          r.day = day;
        }
      }
      let due = afterSkips(firstDue(r.period, every, lastDay, r.last_date, r.day), r);
      // Al massimo 3 giri arretrati (es. server fermo): non si riempie lo storico di colpo.
      for (let i = 0; i < 3 && due && due <= today; i++) {
        const from = shiftDay(due, -w), to = shiftDay(due, w + 1);
        const near = await acct.near(from, to, r.id);
        // La data salvata è la scadenza dopo, com'è nel calendario: le rate saltate si tolgono leggendo (`afterSkips`).
        // Salvata già oltre le saltate, ripristinare una rata non la faceva più tornare (audit del 19 dic 2026, C3).
        const plain = nextDate(due, r.period, every, domFor(r.last_date, due, r.period, r.day));
        const following = afterSkips(plain, r)!;
        // Un pagamento dallo stesso negozio ma da un altro conto è un altro pagamento: la rata del suo conto resta (caso 288).
        const code = `rec:${r.id}:${due}`;
        const paid = (t: (typeof near)[number]) => sameMerchant(t.merchant, r.merchant) && !otherName(t.merchant) && similarAmount(t, r, SAME_PAYMENT) && sameAccount(t) && notRejected(t);
        if (near.some(paid)) {
          // Già pagata (con un nome un po' diverso): questo giro è fatto, la prossima si conta da qui.
          await db.prepare('UPDATE recurring SET last_date = ?, updated_at = ? WHERE id = ?').bind(plain, nowIso(), r.id).run();
        } else {
          const original = r.amount != null && r.currency;
          const advance = r.last_date && r.last_date <= due ? [db.prepare('UPDATE recurring SET last_date = ?, updated_at = ? WHERE id = ?').bind(plain, nowIso(), r.id)] : [];
          try {
            // Solo test: database «giù» per la sola scrittura della rata, finché non le si sceglie un conto (caso 191).
            if (env.TEST_DB_DOWN && r.merchant.includes(env.TEST_DB_DOWN) && !r.account_id) throw new Error('D1_ERROR: scrittura finta fallita');
            // Senza cambio la rata resta da rivedere (insertTransaction, caso 76). Una rata è sempre una spesa: un importo
            // positivo (backup scritto a mano) non diventa un accredito (audit del 10 dic, D14).
            const rata = await prepareInsert(db, r.user_id, {
              // Conto della rata archiviato: va sul conto principale, da rivedere (caso 236).
              type: 'expense', account_id: target, amount: -Math.abs(original ? r.amount! : r.amount_eur), currency: original ? r.currency! : 'EUR',
              // Con la natura della sua categoria, come le spese scritte a mano o catturate (U31).
              occurred_at: normalizePostedAt(`${due} 09:00`, tz), merchant: r.merchant, merchant_raw: r.merchant, category_id: r.category_id, nature: acct.nature(r.category_id),
              note: 'Registrata da sola (spesa ricorrente)', source: 'recurring', external_id: code, status: 'confirmed',
              ...(archivedAccount ? { status: 'review' as const, review_reason: 'Il conto della spesa ricorrente è archiviato: controlla il conto' } : {}),
            });
            // Rata, data e nuovo controllo in un colpo solo, tutti o nessuno.
            const [wrote, ...rest] = await db.batch<Near>([rata.stmt, ...advance, nearStmt(db, r.user_id, from, to, r.id)]);
            if (!wrote.results.length) throw new Error('Il profilo non c’è più');
            created++;
            // La notifica della banca può arrivare fra il controllo qui sopra e la scrittura: lei non ha trovato la rata
            // da sostituire e la rata non ha trovato lei. Chi scrive per secondo ricontrolla: qui si toglie la rata,
            // dall'altra parte `replaceAutoTwin` (audit del 19 dic 2026, C2: due uscite da 45 € per la stessa rata).
            const after = inDays(await withSplitParts(db, r.user_id, rest[rest.length - 1].results), from, to);
            if (after.some((t) => t.id !== rata.id && paid(t))) {
              const now = nowIso();
              await db.prepare('UPDATE transactions SET deleted_at = ?, updated_at = ?, note = ? WHERE user_id = ? AND external_id = ? AND deleted_at IS NULL')
                .bind(now, now, REPLACED_NOTE, r.user_id, code).run();
              created--;
            }
          } catch (e) {
            // Già registrata (stesso external_id): il giro è fatto. Qualunque altro errore (database non disponibile):
            // la data non avanza, la rata si riprova al prossimo giro invece di saltare il mese (caso 191).
            if (!/UNIQUE constraint failed/i.test(String((e as Error)?.message ?? e))) throw e;
            if (advance.length) await advance[0].run();
          }
        }
        due = following;
      }
    } catch { /* una ricorrente con un problema non ferma le altre */ }
  }
  return created;
}

export interface TwinOptions {
  /** Categoria scelta dall'utente (inserimento a mano): vince sulla rata. Una categoria automatica no (caso 214). */
  chosenCategory?: boolean;
  /** Solo test: la scrittura della sostituzione fallisce (caso 213). */
  failWrite?: boolean;
  /** Chi chiama ha già letto se l'account ha abbonamenti automatici (insieme ad altre letture: un giro verso D1 in meno). */
  hasAuto?: boolean;
  /**
   * Hai detto che questa spesa è il rinnovo di un abbonamento («È il rinnovo di…?»): si toglie la rata più recente di
   * quell'abbonamento nei giorni indicati, anche oltre i giorni vicini e senza riguardare nome, importo e conto.
   */
  only?: { recId: string; from: string; to: string };
}

/**
 * Spesa vera arrivata (notifica o a mano) per una rata che Ledgy aveva registrato da sola pochi giorni prima o dopo: la
 * rata si toglie e la spesa vera ne prende categoria e divisione. Solo se è lo stesso abbonamento: stesso negozio e
 * importo simile a quello della sua rata (casi 65, 86); una rata divisa si toglie tutta (caso 81). Tutto in un'unica scrittura: un errore a metà non lascia rata e spesa insieme
 * né una divisione persa (casi 213, 214). Una copia (doppione) non sostituisce niente (caso 211); un pagamento su un altro
 * conto scelto, o con un'altra categoria scelta a mano, non è la rata (caso 219); senza cambio la spesa resta da rivedere (caso 215).
 */
export async function replaceAutoTwin(db: D1Database, userId: string, txId: string, opts: TwinOptions = {}): Promise<{ replaced: boolean; category_id: string | null }> {
  const none = { replaced: false, category_id: null };
  // Basta che l'account abbia una ricorrente, anche spenta o passata a «Dalla carta»: la rata gia' registrata resta
  // la copia di quel pagamento. Prima si guardava solo `auto_add = 1`, quindi disattivato l'unico abbonamento
  // automatico la spesa vera non toglieva piu' la rata (−90 € invece di −45), mentre con un altro abbonamento
  // automatico qualsiasi la toglieva (audit del 19 dic 2026). Decidono le rate dei giorni vicini, lette sotto.
  const has = opts.only || (opts.hasAuto ?? await db.prepare('SELECT 1 FROM recurring WHERE user_id = ? LIMIT 1').bind(userId).first());
  if (!has) return none;
  const t = await db.prepare(`SELECT ${OCC}, occurred_at, duplicate_of, review_reason FROM transactions WHERE id = ? AND user_id = ? AND type = 'expense' AND deleted_at IS NULL`)
    .bind(txId, userId).first<Occurrence & { group: string; id: string; occurred_at: string; source: string; account_id: string | null; duplicate_of: string | null; review_reason: string | null; split_group: string | null }>();
  if (!t || t.source === 'recurring' || !t.merchant || t.duplicate_of) return none;
  const day = t.occurred_at.slice(0, 10);
  // `head_code`: il codice `rec:` della parte originale di una rata divisa, anche se quella parte e' stata eliminata.
  // Tolta la prima quota (12 di 12+21+12) nessuna riga viva portava piu' il codice, la rata non si riconosceva e la
  // spesa vera le si sommava (−78 € invece di −45; togliendo l'ultima quota tornava giusto: audit del 19 dic 2026).
  const { results } = await db.prepare(`SELECT ${OCC}, external_id,
        CASE WHEN split_group IS NOT NULL AND split_group <> id THEN (SELECT h.external_id FROM transactions h WHERE h.id = transactions.split_group AND h.user_id = transactions.user_id) END AS head_code
      FROM transactions INDEXED BY tx_user_occurred
      WHERE user_id = ? AND source = 'recurring' AND deleted_at IS NULL AND occurred_at >= ? AND occurred_at < ? ORDER BY occurred_at`)
    .bind(userId, opts.only?.from ?? shiftDay(day, -5), opts.only?.to ?? shiftDay(day, 6))
    .all<Occurrence & { group: string; id: string; external_id: string | null; head_code: string | null; split_group: string | null; account_id: string | null }>();
  if (!results.length) return none;
  const recs = new Map((await db.prepare('SELECT id, merchant, amount_eur, amount, currency, period, every, category_id, account_id, auto_add, status, rejected_tx FROM recurring WHERE user_id = ?').bind(userId)
    .all<{ id: string; merchant: string; amount_eur: number; amount: number | null; currency: string | null; period: Period; every: number; category_id: string | null; account_id: string | null; auto_add: number; status: string; rejected_tx: string | null }>()).results.map((r) => [r.id, r]));
  // La ricevuta col nome esatto di un contratto è di quel contratto: non sostituisce la rata di uno dal nome simile (caso 335).
  const exactOwner = [...recs.values()].find((r) => r.status === 'confirmed' && lowerKey(r.merchant) === lowerKey(t.merchant!));
  let twin: (typeof results)[number] | undefined;
  let twinRec: { merchant: string } | undefined;
  for (const key of new Set(results.map((x) => x.group))) {
    const parts = results.filter((x) => x.group === key);
    const whole = groupOccurrences(parts)[0];
    // La testa della rata è la riga che porta il suo codice (`rec:<id>:<data>`), non la prima in ordine di ora: dopo una
    // divisione basta spostare una quota un'ora indietro perché la prima sia una quota senza codice, e la spesa vera non
    // sostituiva più la rata (S6, audit del 12 dic di Codex: 45 € contati due volte).
    const first = parts.find((x) => x.external_id?.startsWith('rec:')) ?? parts[0];
    const code = first.external_id?.startsWith('rec:') ? first.external_id : parts.map((x) => x.head_code).find((x) => x?.startsWith('rec:')) ?? null;
    if (opts.only) {
      // In ordine di data: resta la più recente di quell'abbonamento.
      const mine = code?.startsWith(`rec:${opts.only.recId}:`) ? recs.get(opts.only.recId) : undefined;
      if (mine) { twin = first; twinRec = mine; }
      continue;
    }
    // Rate vecchie portate da un backup prima del caso 287 hanno l'id della ricorrente dell'altro profilo: si riconosce
    // dal negozio, se una sola ricorrente automatica corrisponde.
    const byName = [...recs.values()].filter((r) => r.auto_add && sameMerchant(r.merchant, first.merchant ?? ''));
    const rec = code ? recs.get(code.split(':')[1]) ?? (byName.length === 1 ? byName[0] : undefined) : undefined;
    if (!rec) continue;
    if (exactOwner && exactOwner.id !== rec.id) continue;
    // Hai detto che questo pagamento non è il rinnovo: la rata resta (caso 316).
    if (rejectedIds(rec.rejected_tx).includes(t.id)) continue;
    // Il conto è quello della rata registrata (anche «Conto principale»): un pagamento da un altro conto non la sostituisce (casi 219, 336).
    if ((rec.account_id || first.account_id) && t.account_id && (first.account_id ?? rec.account_id) !== t.account_id) continue;
    if (opts.chosenCategory && t.category_id && rec.category_id && t.category_id !== rec.category_id) continue;
    const near = Math.abs(daysBetween(day, whole.day)) <= matchWindowDays(rec.period, rec.every || 1);
    if (near && sameMerchant(rec.merchant, t.merchant) && similarAmount(t, rec, SAME_PAYMENT)) { twin = first; twinRec = rec; break; }
  }
  if (!twin || !twinRec) return none;
  const now = nowIso();
  // Rata divisa a mano (es. Danza 60, Musica 40): la spesa vera prende la stessa divisione, in proporzione se l'importo
  // è un po' diverso (caso 187), anche se la cattura le aveva dato una categoria automatica (caso 214).
  // Una spesa vera già divisa tiene la sua divisione: prima il controllo era `t.group === t.id`, vero anche per la parte
  // originale di una spesa divisa, e la sua prima quota veniva divisa di nuovo come la rata (24+21 con la rata 15+30
  // diventava 8+16+21: audit del 19 dic 2026).
  // La categoria di una quota vale solo se è di spesa: una quota cambiata in entrata («Stipendio») dava alla spesa vera
  // una quota di spesa in una categoria di entrata, lo stato che `checkKind` vieta dappertutto (stesso audit).
  type Part = { id: string; amount: number; amount_eur: number; currency: string; fx_missing: number; category_id: string | null };
  const split = twin.split_group && !t.split_group
    ? (await db.prepare(`SELECT t.id, t.amount, t.amount_eur, t.currency, CASE WHEN ${fxMissingSql('t')} THEN 1 ELSE 0 END AS fx_missing,
          CASE WHEN c.kind = 'expense' AND t.type = 'expense' THEN t.category_id END AS category_id
        FROM transactions t LEFT JOIN categories c ON c.id = t.category_id AND c.user_id = t.user_id
        WHERE t.user_id = ? AND t.split_group = ? AND t.deleted_at IS NULL ORDER BY t.created_at, t.id`)
      .bind(userId, twin.split_group).all<Part>()).results
      .filter((_, __, all) => !opts.chosenCategory || !t.category_id || all.some((p) => p.category_id === t.category_id))
      // Una divisione senza categorie non dice niente da conservare: la spesa vera resta intera (caso 81).
      .filter((_, __, all) => all.some((p) => p.category_id))
    : [];
  // Nota ed etichette scritte sulla rata passano alla spesa vera, prima che la rata si tolga (caso 301: «Pratica rimborso
  // n. 25» ed «Rimborsabile» sparivano). La nota della spesa vera, se c'è, resta.
  const twinRows = twin.split_group ? `SELECT id FROM transactions WHERE user_id = ?1 AND split_group = ?2 AND deleted_at IS NULL` : `SELECT ?2`;
  const AUTO_NOTE = 'Registrata da sola (spesa ricorrente)';
  // Senza divisione da replicare, ciò che era scritto sulla rata va tutto sulla spesa vera: prima ciò che non la cambia
  // (etichette, viaggio, paese scelto a mano: caso 342), poi nome e nota. Con la divisione ogni quota nuova prende
  // etichette, viaggio, paese e nota della quota corrispondente (sotto): prima tutto finiva su tutte le quote, e «Nota A»
  // e «Thailandia» della prima quota comparivano anche sulla seconda (audit del 19 dic 2026).
  const carryAll: D1PreparedStatement[] = [
    db.prepare(`INSERT OR IGNORE INTO transaction_labels (transaction_id, label_id) SELECT ?3, label_id FROM transaction_labels WHERE transaction_id IN (${twinRows})`)
      .bind(userId, twin.split_group ?? twin.id, t.id),
    db.prepare(`INSERT OR IGNORE INTO trip_items (user_id, trip_id, transaction_id, mode) SELECT user_id, trip_id, ?3, mode FROM trip_items
        WHERE user_id = ?1 AND transaction_id = (SELECT id FROM transactions WHERE id IN (${twinRows}) ORDER BY created_at, id LIMIT 1)`)
      .bind(userId, twin.split_group ?? twin.id, t.id),
    db.prepare(`UPDATE transactions SET country = (SELECT r.country FROM transactions r WHERE r.id IN (${twinRows}) AND r.country IS NOT NULL ORDER BY r.created_at LIMIT 1)
        WHERE id = ?3 AND user_id = ?1 AND country IS NULL AND EXISTS (SELECT 1 FROM transactions r WHERE r.id IN (${twinRows}) AND r.country IS NOT NULL)`)
      .bind(userId, twin.split_group ?? twin.id, t.id),
  ];
  const noteAll = db.prepare(`UPDATE transactions SET note = (SELECT r.note FROM transactions r WHERE r.id IN (${twinRows}) AND r.note IS NOT NULL AND r.note <> '' AND r.note <> '${AUTO_NOTE}' ORDER BY r.created_at LIMIT 1), updated_at = ?4
        WHERE (id = ?3 OR split_group = ?3) AND +user_id = ?1 AND deleted_at IS NULL AND (note IS NULL OR note = '')
          AND EXISTS (SELECT 1 FROM transactions r WHERE r.id IN (${twinRows}) AND r.note IS NOT NULL AND r.note <> '' AND r.note <> '${AUTO_NOTE}')`)
    .bind(userId, twin.split_group ?? twin.id, t.id, now);
  // La spesa vera prende il nome dell'abbonamento («NETFLIX.COM» → «Netflix»): è il suo pagamento, così la pagina
  // Abbonamenti la mostra come pagata (con il collegamento) e non chiede «È il rinnovo di…?». Il testo della banca
  // resta in merchant_raw. Dopo la divisione: vale anche per le parti nuove (stesso gruppo).
  const rename = lowerKey(t.merchant) !== lowerKey(twinRec.merchant)
    ? [db.prepare('UPDATE transactions SET merchant = ?, updated_at = ? WHERE +user_id = ? AND deleted_at IS NULL AND (id = ? OR split_group = ?)')
      .bind(twinRec.merchant, now, userId, t.id, t.group)]
    : [];
  const remove = db.prepare(`UPDATE transactions SET deleted_at = ?, updated_at = ?, note = ? WHERE user_id = ? AND deleted_at IS NULL AND ${twin.split_group ? 'split_group = ?' : 'id = ?'}`)
    .bind(now, now, REPLACED_NOTE, userId, twin.split_group ?? twin.id);
  const stmts: D1PreparedStatement[] = [];
  let splitDone = false;
  // Oltre dieci quote la divisione non si può replicare (limite di `splitStatements`): la spesa vera resta intera invece
  // di essere rifiutata con un 400 e persa (S7, audit del 12 dic di Codex).
  if (split.length >= 2 && split.length <= 10) {
    const row = await liveTx(db, userId, t.id);
    // Le proporzioni si prendono nella valuta delle quote solo se è una sola; con quote in valute diverse (24 € +
    // 420.000 Rp, o 24 € + 23,33 $) contano i controvalori in euro: i due importi sommati com'erano davano alla prima
    // quota lo 0,006% (divisione persa) o 24 su 47,33 invece che su 45 (audit del 19 dic 2026). Senza cambio su una
    // quota le proporzioni non si conoscono: la spesa vera resta intera.
    const oneCurrency = split.every((p) => p.currency === split[0].currency);
    const known = oneCurrency || split.every((p) => !p.fx_missing);
    const weights = split.map((p) => Math.abs(oneCurrency ? p.amount : p.amount_eur));
    const total = weights.reduce((a, w) => a + w, 0);
    if (row && known && total > 0) {
      const abs = Math.abs(row.amount);
      const amounts = weights.map((w) => roundMilli((abs * w) / total, row.currency));
      amounts[amounts.length - 1] = abs - amounts.slice(0, -1).reduce((a, x) => a + x, 0);
      if (amounts.every((a) => a > 0)) {
        const made = await splitStatements(db, userId, row, split.map((p, i) => ({ amount: amounts[i], category_id: p.category_id })));
        stmts.push(...made.stmts);
        // Dopo la divisione (che copia sulle quote nuove ciò che la spesa vera aveva già): a ogni quota il suo.
        split.forEach((p, i) => stmts.push(
          db.prepare('INSERT OR IGNORE INTO transaction_labels (transaction_id, label_id) SELECT ?, label_id FROM transaction_labels WHERE transaction_id = ?').bind(made.ids[i], p.id),
          db.prepare('INSERT OR IGNORE INTO trip_items (user_id, trip_id, transaction_id, mode) SELECT user_id, trip_id, ?, mode FROM trip_items WHERE user_id = ? AND transaction_id = ?').bind(made.ids[i], userId, p.id),
          db.prepare(`UPDATE transactions SET country = COALESCE(country, (SELECT r.country FROM transactions r WHERE r.id = ?1 AND r.user_id = ?3)),
              note = CASE WHEN note IS NULL OR note = '' THEN COALESCE((SELECT r.note FROM transactions r WHERE r.id = ?1 AND r.user_id = ?3 AND r.note <> '' AND r.note <> '${AUTO_NOTE}'), note) ELSE note END
            WHERE id = ?2 AND user_id = ?3 AND deleted_at IS NULL`).bind(p.id, made.ids[i], userId),
        ));
        splitDone = true;
      }
    }
  }
  if (!splitDone) stmts.push(...carryAll);
  if (!splitDone && twin.category_id && !t.category_id) {
    // La categoria risolve solo i suoi motivi: il conto archiviato o il separatore ambiguo restano da rivedere (U32).
    // Senza cambio resta da rivedere: la categoria non dà il controvalore in euro (caso 215).
    const reasons = reasonList(t.review_reason).filter((r) => !SOLVED_BY_CATEGORY(r));
    if (t.fx_missing && !reasons.some((r) => r.startsWith(FX_MISSING))) reasons.push(FX_MISSING);
    // Natura della categoria della rata, se la spesa vera non ne ha una (U31).
    stmts.push(db.prepare(`UPDATE transactions SET category_id = ?1, updated_at = ?2, status = ?3, review_reason = ?4,
        nature = COALESCE(nature, (SELECT COALESCE(c.nature, p.nature) FROM categories c LEFT JOIN categories p ON p.id = c.parent_id AND p.user_id = c.user_id WHERE c.id = ?1 AND c.user_id = ?6))
        WHERE id = ?5 AND user_id = ?6 AND duplicate_of IS NULL`).bind(twin.category_id, now, reasons.length ? 'review' : 'confirmed', reasons.join(' · ') || null, t.id, userId));
  }
  stmts.push(...rename, ...(splitDone ? [] : [noteAll]), remove);
  if (opts.failWrite) throw new Error('D1_ERROR: scrittura finta fallita');
  try {
    await db.batch(stmts);
  } catch (e) {
    if (/overflow/i.test(String(e))) return none; // la spesa è cambiata nel frattempo: niente sostituzione a metà
    throw e;
  }
  return { replaced: true, category_id: splitDone ? split[0].category_id : t.category_id ?? twin.category_id };
}

