// Spese ricorrenti: proposte dallo storico (shared/recurring.ts), confermate o scartate dall'utente.
import { Hono } from 'hono';
import { domFor, firstDue, groupOccurrences, halfPeriodDays, lowerKey, matchWindowDays, nextDate, paymentTolerance, recurringView, REPLACED_DAYS, REPLACED_NOTE, SAME_PAYMENT,
  similarAmount, type Occurrence, type Period, type ReplacedCopy, type SavedRecurring } from '../shared/recurring';
import { sameMerchant } from '../shared/merchants';
import { stringList } from '../shared/text';
import { mergeMerchants } from './merchants';
import { civilToday, daysBetween, DEFAULT_TIMEZONE, isDay, normalizePostedAt, shiftDay, zonedIso } from '../shared/time';
import { bad, body, fxMissingSql, groupsOf, HttpError, newId, notFound, nowIso, optText, placeholders, text, uid, type AppEnv, type Env } from './lib';
import { activeAccount, checkKind, defaultAccountId, defaultNature, FX_MISSING, insertTransaction, liveTx, reasonList, SOLVED_BY_CATEGORY, splitStatements } from './transactions';
import { isCurrencyCode, MAX_MILLI, roundMilli } from '../shared/money';

/**
 * Importo in millesimi mandato dal browser: solo un numero vero, entro lo stesso tetto dei movimenti (1e13 unità). Prima
 * `true`, «5», `[5]` o 1e300 passavano da `Number()` e il cron li registrava come spese (audit Fable del 9 dic).
 */
const milli = (v: unknown) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > MAX_MILLI) bad('Importo non valido');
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

recurringApi.get('/', async (c) => {
  const db = c.env.DB;
  const u = uid(c);
  const today = civilToday(c.req.query('today'));
  const since = shiftDay(today, -800);
  const swapSince = shiftDay(today, -REPLACED_DAYS);
  const [saved, rows, mine, replaced] = await Promise.all([
    db.prepare('SELECT id, merchant, category_id, amount_eur, period, every, status, last_date, auto_add, account_id, amount, currency, updated_at, day, rejected_tx FROM recurring WHERE user_id = ?').bind(u)
      .all<SavedRecurring>(),
    // Un solo passaggio sul periodo, fino a oggi: i pagamenti futuri non sono ancora storia (caso 72).
    db.prepare(`SELECT ${OCC} FROM transactions
      WHERE user_id = ?1 AND deleted_at IS NULL AND duplicate_of IS NULL AND type = 'expense' AND merchant IS NOT NULL AND occurred_at >= ?2 AND occurred_at < date(?3, '+1 day')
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
  return c.json(recurringView(saved.results, groupOccurrences(rows.results), groupOccurrences(mine.results), today, replaced.results, await defaultAccountId(db, u), arch.results.map((x) => x.id)));
});

const everyOf = (v: unknown) => { const n = Math.round(Number(v ?? 1)); return n >= 1 && n <= 24 ? n : null; };

/**
 * Conferma (o scarta) una spesa ricorrente per un negozio, oppure la aggiunge a mano (next_date: prossimo addebito).
 * Una sola per negozio, senza distinguere maiuscole (caso 69).
 */
recurringApi.post('/', async (c) => {
  const b = await body<{ new?: boolean; merchant?: string; period?: Period; every?: number; amount_eur?: number; category_id?: string | null; status?: 'confirmed' | 'dismissed'; next_date?: string;
    auto_add?: boolean; account_id?: string | null; amount?: number | null; currency?: string | null }>(c);
  const db = c.env.DB;
  const u = uid(c);
  // Dal browser arriva solo testo: un oggetto o un elenco diventavano «[object Object]» salvato (audit del 12 dic
  // 2026, terzo giro), invece di un 400 come dappertutto.
  let merchant = text(b.merchant, 200, 'Negozio mancante');
  if (!b.period || !PERIODS.includes(b.period)) bad('Ogni quanto?');
  const every = everyOf(b.every);
  if (!every) bad('Ogni quanto?');
  const existing = (await db.prepare('SELECT merchant FROM recurring WHERE user_id = ?').bind(u).all<{ merchant: string }>()).results
    .find((r) => r.merchant.trim().toLocaleLowerCase() === merchant.toLocaleLowerCase());
  if (existing) merchant = existing.merchant;
  // «Aggiungi» di una ricorrente nuova con il nome di una già confermata: non si sovrascrive il primo contratto
  // (caso 251: due utenze dello stesso fornitore, restava solo la seconda).
  if (b.new && existing && (await db.prepare("SELECT 1 FROM recurring WHERE user_id = ? AND merchant = ? AND status = 'confirmed'").bind(u, existing.merchant).first())) {
    throw new HttpError(409, `C'è già una spesa ricorrente «${existing.merchant}»: per un secondo contratto dai un nome diverso (es. «${existing.merchant} Studio»), oppure modifica quella che c'è`);
  }
  const anchor = isDay(b.next_date) ? b.next_date : null;
  const status = b.status === 'dismissed' ? 'dismissed' : 'confirmed';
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
  const now = nowIso();
  const saved = await db.prepare(`INSERT INTO recurring (id, user_id, merchant, category_id, amount_eur, period, every, status, last_date, auto_add, account_id, amount, currency, created_at, updated_at, day)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CAST(substr(?9, 9, 2) AS INTEGER))
      ON CONFLICT (user_id, merchant) DO UPDATE SET category_id = excluded.category_id, amount_eur = excluded.amount_eur, period = excluded.period, every = excluded.every,
        status = excluded.status, last_date = COALESCE(excluded.last_date, recurring.last_date), day = COALESCE(excluded.day, recurring.day), auto_add = excluded.auto_add,
        account_id = CASE WHEN ? THEN excluded.account_id ELSE recurring.account_id END, amount = COALESCE(excluded.amount, recurring.amount),
        currency = COALESCE(excluded.currency, recurring.currency), updated_at = excluded.updated_at
      WHERE ? = 0 OR recurring.status <> 'confirmed'
      RETURNING 1`)
    .bind(newId('rec'), u, merchant, cat, -Math.abs(amount), b.period, every, status, anchor, auto, account, original, original ? currency : null, now, now, accountGiven ? 1 : 0, b.new ? 1 : 0).all();
  // Due «Aggiungi» simultanei con lo stesso nome: il controllo sopra non li vede, la scrittura sì. Il secondo non
  // sovrascrive il primo contratto (caso 317), riceve lo stesso messaggio del caso 251.
  if (b.new && !saved.results.length) {
    throw new HttpError(409, `C'è già una spesa ricorrente «${merchant}»: per un secondo contratto dai un nome diverso (es. «${merchant} Studio»), oppure modifica quella che c'è`);
  }
  return c.json({ ok: true });
});

/** Aggiorna l'importo (es. prezzo cambiato), la frequenza, la data, il conto o come si paga. */
recurringApi.put('/:id', async (c) => {
  const b = await body<{ amount_eur?: number; amount?: number | null; currency?: string | null; period?: Period; every?: number; auto_add?: boolean; account_id?: string | null; next_date?: string }>(c);
  const sets: string[] = [];
  const args: unknown[] = [];
  if (b.auto_add != null) { sets.push('auto_add = ?'); args.push(b.auto_add ? 1 : 0); }
  // "Conto principale" è una scelta: azzera il conto scelto prima (caso 70).
  const accountId = optText(b.account_id, 120, 'Conto');
  if (accountId !== undefined) {
    if (accountId && !(await c.env.DB.prepare('SELECT 1 FROM accounts WHERE id = ? AND user_id = ?').bind(accountId, uid(c)).first())) bad('Conto non valido');
    sets.push('account_id = ?'); args.push(accountId);
  }
  if (b.next_date != null) {
    if (!isDay(b.next_date)) bad('Data non valida');
    // Il giorno scelto resta quello anche nei mesi più corti (caso 192).
    sets.push('last_date = ?', 'day = ?'); args.push(b.next_date, Number(b.next_date.slice(8, 10)));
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

export const SAVED_COLS = 'id, merchant, period, every, status, auto_add, account_id, last_date, amount_eur, amount, currency, category_id, day, rejected_tx';

/**
 * Prossimo addebito di un abbonamento, con gli stessi pagamenti della pagina Abbonamenti (`recurringView`): stesso importo,
 * conto della rata, niente «No». Il promemoria «Domani: …» prendeva l'ultima spesa qualsiasi con quel nome (una gift card,
 * un altro conto) e arrivava il giorno sbagliato (audit dell'8 dic sera, A8).
 */
export async function nextChargeOf(db: D1Database, u: string, r: SavedRecurring, today: string, defaultAccount?: string | null, archived?: string[]) {
  const occ = groupOccurrences((await db.prepare(`SELECT ${OCC} FROM transactions INDEXED BY tx_user_merchant
      WHERE user_id = ? AND merchant = ? COLLATE NOCASE AND type = 'expense' AND deleted_at IS NULL AND duplicate_of IS NULL AND occurred_at < date(?, '+1 day')`)
    .bind(u, r.merchant, today).all<Occurrence & { group: string }>()).results);
  const main = defaultAccount === undefined ? await defaultAccountId(db, u) : defaultAccount;
  // I conti archiviati li può passare il chiamante: il cron del mattino chiama questa per ogni abbonamento e ripeteva
  // la stessa lettura una volta per riga.
  const arch = archived ?? (await db.prepare('SELECT id FROM accounts WHERE user_id = ? AND archived = 1').bind(u).all<{ id: string }>()).results.map((x) => x.id);
  return recurringView([{ ...r, status: 'confirmed' }], [], occ, today, [], main, arch).confirmed[0];
}

/** Stato di un negozio (per il dettaglio di un movimento). */
recurringApi.get('/of/:merchant', async (c) => {
  const r = await c.env.DB.prepare(`SELECT ${SAVED_COLS} FROM recurring WHERE user_id = ? AND lower(merchant) = lower(?)`)
    .bind(uid(c), c.req.param('merchant')).first<SavedRecurring>();
  if (!r) return c.json({ item: null });
  const today = civilToday(c.req.query('today'));
  const view = await nextChargeOf(c.env.DB, uid(c), r, today);
  return c.json({ item: { id: r.id, period: r.period, every: r.every, status: r.status, auto_add: !!r.auto_add, account_id: r.account_id, last_date: r.last_date, next_date: view.next_date } });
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
      await db.prepare('UPDATE transactions SET merchant = ?, updated_at = ? WHERE user_id = ? AND deleted_at IS NULL AND (id = ? OR split_group = ?)')
        .bind(rec.merchant, nowIso(), u, tx.id, tx.split_group ?? tx.id).run();
    }
    return c.json({ ok: true, merged: always, replaced: (await swap()).replaced });
  }
  return c.json({ ok: true, merged: false, replaced: (await swap()).replaced });
});

interface AutoRec { id: string; user_id: string; merchant: string; category_id: string | null; amount_eur: number; period: Period; every: number; last_date: string | null; account_id: string | null; amount: number | null; currency: string | null; timezone: string | null; day: number | null; rejected_tx: string | null }

/** Movimenti per cui hai risposto «No» a «È il rinnovo di…?». */
export const rejectedIds = stringList;

/**
 * Pagamenti (parti di una divisa sommate) di un negozio nei giorni indicati, tolti i doppioni e le rate di altri abbonamenti.
 * Niente LIKE con l'id della ricorrente: dopo due passaggi tra profili («rec_…~usr_…~usr_…») il modello supera i 50 byte
 * che D1 accetta e la rata non si registrava più, in silenzio.
 */
async function paymentsNear(db: D1Database, userId: string, from: string, to: string, recId: string) {
  const { results } = await db.prepare(`SELECT ${OCC}, external_id FROM transactions INDEXED BY tx_user_occurred
      WHERE user_id = ? AND type = 'expense' AND deleted_at IS NULL AND duplicate_of IS NULL AND occurred_at >= ? AND occurred_at < ?
        AND (external_id IS NULL OR instr(external_id, 'rec:') <> 1 OR instr(external_id, ?) = 1
          OR NOT EXISTS (SELECT 1 FROM recurring o WHERE o.user_id = ?1 AND o.id <> ?5 AND instr(external_id, 'rec:' || o.id || ':') = 1))`)
    .bind(userId, from, to, `rec:${recId}:`, recId).all<Occurrence & { group: string; external_id: string | null }>();
  return groupOccurrences(await withSplitParts(db, userId, results));
}

/**
 * Cron del mattino: registra le spese ricorrenti pagate fuori dalle carte lette da Ledgy, alla loro data.
 * Niente doppioni: se nei giorni vicini (2 per le settimanali, 5 per le altre) c'è già un pagamento dello stesso negozio,
 * anche scritto diverso, e di importo simile, quello vale come addebito di questo giro. `external_id = rec:<id>:<data>`
 * evita di ripeterla. Si guardano tutti i pagamenti dei giorni vicini, senza tetto (caso 85).
 */
export async function runRecurring(env: Env): Promise<number> {
  const db = env.DB;
  const { results } = await db.prepare(`SELECT r.id, r.user_id, r.merchant, r.category_id, r.amount_eur, r.period, r.every, r.last_date, r.account_id, r.amount, r.currency, r.day, r.rejected_tx, u.timezone
      FROM recurring r JOIN users u ON u.id = r.user_id WHERE r.auto_add = 1 AND r.status = 'confirmed'`).all<AutoRec>();
  let created = 0;
  // Nomi delle ricorrenti confermate di ogni account: un pagamento col nome esatto di un altro contratto è di quello (caso 335).
  const names = new Map<string, Set<string>>();
  for (const r of results) {
    try {
      if (!names.has(r.user_id)) {
        names.set(r.user_id, new Set((await db.prepare("SELECT merchant FROM recurring WHERE user_id = ? AND status = 'confirmed'").bind(r.user_id).all<{ merchant: string }>()).results.map((x) => lowerKey(x.merchant))));
      }
      const otherName = (m: string) => lowerKey(m) !== lowerKey(r.merchant) && !!names.get(r.user_id)?.has(lowerKey(m));
      // «Conto principale» è il conto principale di adesso: un pagamento da un altro conto non è la rata (caso 336).
      // Conto archiviato: la rata finisce sul conto principale (sotto), quindi i pagamenti si cercano lì (S2).
      // Valgono tutti e due: il conto dove la rata finisce e quello della ricorrente, dove il pagamento può essere
      // arrivato prima che venisse archiviato (audit del 13 dic: 90 € di spese invece di 45).
      const accs = new Set([(await activeAccount(db, r.user_id, r.account_id)) ?? await defaultAccountId(db, r.user_id), r.account_id].filter((x): x is string => !!x));
      const sameAccount = (o: { account_id?: string | null }) => !accs.size || !o.account_id || accs.has(o.account_id);
      // Pagamenti per cui hai detto «No, non è il rinnovo»: non saltano la rata (caso 316).
      const no = new Set(rejectedIds(r.rejected_tx));
      const notRejected = (o: { id?: string; group?: string }) => !no.has(o.id ?? '') && !no.has((o as { group?: string }).group ?? '');
      const tz = r.timezone ?? DEFAULT_TIMEZONE;
      const today = zonedIso(new Date(), tz).slice(0, 10);
      const every = r.every || 1;
      const w = matchWindowDays(r.period, every);
      // Ultimo pagamento di questo abbonamento fino a oggi: un pagamento futuro non salta le rate di adesso (caso 72).
      const { results: mine } = await db.prepare(`SELECT ${OCC} FROM transactions INDEXED BY tx_user_merchant
          WHERE user_id = ? AND merchant = ? COLLATE NOCASE AND type = 'expense' AND deleted_at IS NULL AND duplicate_of IS NULL AND occurred_at < date(?, '+1 day')`)
        .bind(r.user_id, r.merchant, today).all<Occurrence & { group: string }>();
      const own = groupOccurrences(await withSplitParts(db, r.user_id, mine)).filter((o) => similarAmount(o, r, SAME_PAYMENT) && sameAccount(o) && notRejected(o));
      const lastDay = own.length ? own[own.length - 1].day : null;
      let due = firstDue(r.period, every, lastDay, r.last_date, r.day);
      // Al massimo 3 giri arretrati (es. server fermo): non si riempie lo storico di colpo.
      for (let i = 0; i < 3 && due && due <= today; i++) {
        const near = await paymentsNear(db, r.user_id, shiftDay(due, -w), shiftDay(due, w + 1), r.id);
        const following = nextDate(due, r.period, every, domFor(r.last_date, due, r.period, r.day));
        // Un pagamento dallo stesso negozio ma da un altro conto è un altro pagamento: la rata del suo conto resta (caso 288).
        if (near.some((t) => sameMerchant(t.merchant, r.merchant) && !otherName(t.merchant) && similarAmount(t, r, SAME_PAYMENT) && sameAccount(t) && notRejected(t))) {
          // Già pagata (con un nome un po' diverso): questo giro è fatto, la prossima si conta da qui.
          await db.prepare('UPDATE recurring SET last_date = ?, updated_at = ? WHERE id = ?').bind(following, nowIso(), r.id).run();
        } else {
          const original = r.amount != null && r.currency;
          try {
            // Solo test: database «giù» per la sola scrittura della rata, finché non le si sceglie un conto (caso 191).
            if (env.TEST_DB_DOWN && r.merchant.includes(env.TEST_DB_DOWN) && !r.account_id) throw new Error('D1_ERROR: scrittura finta fallita');
            // Senza cambio la rata resta da rivedere (insertTransaction, caso 76). Una rata è sempre una spesa: un importo
            // positivo (backup scritto a mano) non diventa un accredito (audit del 10 dic, D14).
            await insertTransaction(db, r.user_id, {
              // Conto della rata archiviato: va sul conto principale, da rivedere (caso 236).
              type: 'expense', account_id: (await activeAccount(db, r.user_id, r.account_id)) ?? (await defaultAccountId(db, r.user_id)), amount: -Math.abs(original ? r.amount! : r.amount_eur), currency: original ? r.currency! : 'EUR',
              // Con la natura della sua categoria, come le spese scritte a mano o catturate (U31).
              occurred_at: normalizePostedAt(`${due} 09:00`, tz), merchant: r.merchant, merchant_raw: r.merchant, category_id: r.category_id, nature: await defaultNature(db, r.user_id, r.category_id),
              note: 'Registrata da sola (spesa ricorrente)', source: 'recurring', external_id: `rec:${r.id}:${due}`, status: 'confirmed',
              ...(r.account_id && !(await activeAccount(db, r.user_id, r.account_id)) ? { status: 'review' as const, review_reason: 'Il conto della spesa ricorrente è archiviato: controlla il conto' } : {}),
            });
            created++;
          } catch (e) {
            // Già registrata (stesso external_id): il giro è fatto. Qualunque altro errore (database non disponibile):
            // la data non avanza, la rata si riprova al prossimo giro invece di saltare il mese (caso 191).
            if (!/UNIQUE constraint failed/i.test(String((e as Error)?.message ?? e))) throw e;
          }
          if (r.last_date && r.last_date <= due) await db.prepare('UPDATE recurring SET last_date = ?, updated_at = ? WHERE id = ?').bind(following, nowIso(), r.id).run();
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
  const has = opts.only || (opts.hasAuto ?? await db.prepare('SELECT 1 FROM recurring WHERE user_id = ? AND auto_add = 1 LIMIT 1').bind(userId).first());
  if (!has) return none;
  const t = await db.prepare(`SELECT ${OCC}, occurred_at, duplicate_of, review_reason FROM transactions WHERE id = ? AND user_id = ? AND type = 'expense' AND deleted_at IS NULL`)
    .bind(txId, userId).first<Occurrence & { group: string; id: string; occurred_at: string; source: string; account_id: string | null; duplicate_of: string | null; review_reason: string | null }>();
  if (!t || t.source === 'recurring' || !t.merchant || t.duplicate_of) return none;
  const day = t.occurred_at.slice(0, 10);
  const { results } = await db.prepare(`SELECT ${OCC}, external_id, split_group FROM transactions INDEXED BY tx_user_occurred
      WHERE user_id = ? AND source = 'recurring' AND deleted_at IS NULL AND occurred_at >= ? AND occurred_at < ? ORDER BY occurred_at`)
    .bind(userId, opts.only?.from ?? shiftDay(day, -5), opts.only?.to ?? shiftDay(day, 6))
    .all<Occurrence & { group: string; id: string; external_id: string | null; split_group: string | null; account_id: string | null }>();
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
    if (opts.only) {
      // In ordine di data: resta la più recente di quell'abbonamento.
      const mine = first.external_id?.startsWith(`rec:${opts.only.recId}:`) ? recs.get(opts.only.recId) : undefined;
      if (mine) { twin = first; twinRec = mine; }
      continue;
    }
    // Rate vecchie portate da un backup prima del caso 287 hanno l'id della ricorrente dell'altro profilo: si riconosce
    // dal negozio, se una sola ricorrente automatica corrisponde.
    const byName = [...recs.values()].filter((r) => r.auto_add && sameMerchant(r.merchant, first.merchant ?? ''));
    const rec = first.external_id?.startsWith('rec:') ? recs.get(first.external_id.split(':')[1]) ?? (byName.length === 1 ? byName[0] : undefined) : undefined;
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
  const split = twin.split_group && t.group === t.id
    ? (await db.prepare('SELECT amount, category_id FROM transactions WHERE user_id = ? AND split_group = ? AND deleted_at IS NULL ORDER BY created_at, id')
      .bind(userId, twin.split_group).all<{ amount: number; category_id: string | null }>()).results
      .filter((_, __, all) => !opts.chosenCategory || !t.category_id || all.some((p) => p.category_id === t.category_id))
      // Una divisione senza categorie non dice niente da conservare: la spesa vera resta intera (caso 81).
      .filter((_, __, all) => all.some((p) => p.category_id))
    : [];
  // Nota ed etichette scritte sulla rata passano alla spesa vera, prima che la rata si tolga (caso 301: «Pratica rimborso
  // n. 25» ed «Rimborsabile» sparivano). La nota della spesa vera, se c'è, resta.
  const twinRows = twin.split_group ? `SELECT id FROM transactions WHERE user_id = ?1 AND split_group = ?2 AND deleted_at IS NULL` : `SELECT ?2`;
  // Prima ciò che non cambia la spesa vera (etichette, viaggio, paese scelto a mano: caso 342), poi la divisione (che
  // controlla che la spesa non sia cambiata e copia tutto nelle parti), poi nome e nota: cambiare prima nome o nota
  // faceva fallire il controllo della divisione e restavano rata e spesa insieme (caso 334).
  const stmts: D1PreparedStatement[] = [
    db.prepare(`INSERT OR IGNORE INTO transaction_labels (transaction_id, label_id) SELECT ?3, label_id FROM transaction_labels WHERE transaction_id IN (${twinRows})`)
      .bind(userId, twin.split_group ?? twin.id, t.id),
    db.prepare(`INSERT OR IGNORE INTO trip_items (user_id, trip_id, transaction_id, mode) SELECT user_id, trip_id, ?3, mode FROM trip_items
        WHERE user_id = ?1 AND transaction_id = (SELECT id FROM transactions WHERE id IN (${twinRows}) ORDER BY created_at, id LIMIT 1)`)
      .bind(userId, twin.split_group ?? twin.id, t.id),
    db.prepare(`UPDATE transactions SET country = (SELECT r.country FROM transactions r WHERE r.id IN (${twinRows}) AND r.country IS NOT NULL ORDER BY r.created_at LIMIT 1)
        WHERE id = ?3 AND user_id = ?1 AND country IS NULL AND EXISTS (SELECT 1 FROM transactions r WHERE r.id IN (${twinRows}) AND r.country IS NOT NULL)`)
      .bind(userId, twin.split_group ?? twin.id, t.id),
  ];
  const tail: D1PreparedStatement[] = [
    // La spesa vera prende il nome dell'abbonamento («NETFLIX.COM» → «Netflix»): è il suo pagamento, così la pagina
    // Abbonamenti la mostra come pagata (con il collegamento) e non chiede «È il rinnovo di…?». Il testo della banca
    // resta in merchant_raw. Dopo la divisione: vale anche per le parti nuove (stesso gruppo).
    ...(lowerKey(t.merchant) !== lowerKey(twinRec.merchant)
      ? [db.prepare('UPDATE transactions SET merchant = ?, updated_at = ? WHERE user_id = ? AND deleted_at IS NULL AND (id = ? OR split_group = ?)')
        .bind(twinRec.merchant, now, userId, t.id, t.group)]
      : []),
    // Nota scritta sulla rata (caso 301), anche sulle parti della spesa vera divisa.
    db.prepare(`UPDATE transactions SET note = (SELECT r.note FROM transactions r WHERE r.id IN (${twinRows}) AND r.note IS NOT NULL AND r.note <> '' AND r.note <> 'Registrata da sola (spesa ricorrente)' ORDER BY r.created_at LIMIT 1), updated_at = ?4
        WHERE (id = ?3 OR split_group = ?3) AND user_id = ?1 AND deleted_at IS NULL AND (note IS NULL OR note = '')
          AND EXISTS (SELECT 1 FROM transactions r WHERE r.id IN (${twinRows}) AND r.note IS NOT NULL AND r.note <> '' AND r.note <> 'Registrata da sola (spesa ricorrente)')`)
      .bind(userId, twin.split_group ?? twin.id, t.id, now),
    db.prepare(`UPDATE transactions SET deleted_at = ?, updated_at = ?, note = ? WHERE user_id = ? AND deleted_at IS NULL AND ${twin.split_group ? 'split_group = ?' : 'id = ?'}`)
      .bind(now, now, REPLACED_NOTE, userId, twin.split_group ?? twin.id),
  ];
  let splitDone = false;
  // Oltre dieci quote la divisione non si può replicare (limite di `splitStatements`): la spesa vera resta intera invece
  // di essere rifiutata con un 400 e persa (S7, audit del 12 dic di Codex).
  if (split.length >= 2 && split.length <= 10) {
    const row = await liveTx(db, userId, t.id);
    const total = split.reduce((a, p) => a + Math.abs(p.amount), 0);
    if (row && total > 0) {
      const abs = Math.abs(row.amount);
      const amounts = split.map((p) => roundMilli((abs * Math.abs(p.amount)) / total, row.currency));
      amounts[amounts.length - 1] = abs - amounts.slice(0, -1).reduce((a, x) => a + x, 0);
      if (amounts.every((a) => a > 0)) {
        stmts.push(...(await splitStatements(db, userId, row, split.map((p, i) => ({ amount: amounts[i], category_id: p.category_id })))).stmts);
        splitDone = true;
      }
    }
  }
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
  stmts.push(...tail);
  if (opts.failWrite) throw new Error('D1_ERROR: scrittura finta fallita');
  try {
    await db.batch(stmts);
  } catch (e) {
    if (/overflow/i.test(String(e))) return none; // la spesa è cambiata nel frattempo: niente sostituzione a metà
    throw e;
  }
  return { replaced: true, category_id: splitDone ? split[0].category_id : t.category_id ?? twin.category_id };
}

