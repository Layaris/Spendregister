import { isTheme } from '../shared/themes';
import { checkPlan } from '../shared/income';
import { Hono } from 'hono';
import { drainInbound, pendingHints } from './capture';
import { isCurrencyCode, MAX_AMOUNT, roundMilli, toMilli } from '../shared/money';
import { evaluateRules, NATURES, usableDefinition, type Nature, type RuleActions, type RuleDefinition } from '../shared/rules';
import { isDay, isValidTimeZone, zonedIso } from '../shared/time';
import { accountInfo, FEATURE_DEFAULTS } from './auth';
import { addDismissed } from '../shared/insights';
import { getEurRate } from './fx';
import { upgradeCatalog } from './seed';
import { addWrites, checkWrites } from './quota';
import { bad, body, getTimeZone, groupsOf, HttpError, newId, notFound, nowIso, optText, parseJson, placeholders, runBatch, runBatchCount, text, uid, utcToday, type AppEnv } from './lib';
import { checkOwned, convertToEur, defaultNature, insertTransaction, loadRules, reasonList, RULE_REVIEW, ruleInputFromTx, SOLVED_BY_CATEGORY, usableCategory, type TxRow } from './transactions';
import { foldSearch, foldSql, foldsLikeSql, stringList } from '../shared/text';

/**
 * Crea una riga solo se la stessa (colonne di `same`) non è stata creata da meno di un minuto: un'unica istruzione, quindi
 * vale anche per due richieste in parallelo (doppio tocco, risposta persa e reinvio, due schede con lo stesso modulo).
 */
export async function createOnce(db: D1Database, table: 'accounts' | 'rules' | 'trips' | 'favorites', id: string, userId: string,
  same: Record<string, unknown>, more: Record<string, unknown>): Promise<{ id: string; repeated: boolean }> {
  const now = nowIso();
  const since = new Date(Date.now() - 60_000).toISOString();
  const cols = ['id', 'user_id', ...Object.keys(same), ...Object.keys(more), 'created_at'];
  const vals = [id, userId, ...Object.values(same), ...Object.values(more), now];
  const match = Object.keys(same).map((k) => `x.${k} IS ?`).join(' AND ');
  const done = await db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) SELECT ${cols.map(() => '?').join(', ')}
      WHERE NOT EXISTS (SELECT 1 FROM ${table} x WHERE x.user_id = ? AND ${match} AND x.created_at >= ?) RETURNING id`)
    .bind(...vals, userId, ...Object.values(same), since).all<{ id: string }>();
  if (done.results.length) return { id, repeated: false };
  const prev = await db.prepare(`SELECT id FROM ${table} x WHERE x.user_id = ? AND ${match} AND x.created_at >= ? ORDER BY created_at LIMIT 1`)
    .bind(userId, ...Object.values(same), since).first<{ id: string }>();
  return { id: prev?.id ?? id, repeated: true };
}

export const catalogApi = new Hono<AppEnv>();

/** Tutto ciò che serve all'app all'avvio, solo per l'account della sessione. */
catalogApi.get('/bootstrap', async (c) => {
  const db = c.env.DB;
  const u = uid(c);
  // Notifiche rimaste in coda mentre il database non rispondeva: si registrano ora, dopo la risposta.
  c.executionCtx.waitUntil(drainInbound(c.env, c.executionCtx).catch(() => 0));
  c.executionCtx.waitUntil(pendingHints(c.env, c.executionCtx, u).catch(() => {}));
  await upgradeCatalog(db, u); // una volta sola, per gli account con le categorie della versione 1
  const [accounts, categories, labels, review, balances, account, offCats, offAccs] = await Promise.all([
    db.prepare('SELECT * FROM accounts WHERE user_id = ? AND archived = 0 ORDER BY position, name').bind(u).all(),
    db.prepare('SELECT * FROM categories WHERE user_id = ? AND archived = 0 ORDER BY position, name').bind(u).all(),
    db.prepare('SELECT * FROM labels WHERE user_id = ? ORDER BY name').bind(u).all(),
    db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE user_id = ? AND status = 'review' AND deleted_at IS NULL").bind(u).first<{ n: number }>(),
    db.prepare(`SELECT a.id, a.currency, a.initial_balance,
                  COALESCE(SUM(CASE WHEN t.currency = a.currency THEN t.amount ELSE NULL END), 0) AS same_cur,
                  COALESCE(SUM(CASE WHEN t.currency <> a.currency THEN t.amount_eur ELSE NULL END), 0) AS other_eur
                FROM accounts a LEFT JOIN account_totals t ON t.user_id = a.user_id AND t.account_id = a.id
                WHERE a.user_id = ?
                GROUP BY a.id`).bind(u).all<{ id: string; currency: string; initial_balance: number; same_cur: number; other_eur: number }>(),
    accountInfo(db, u),
    // Nomi di categorie e conti spenti o archiviati: lo storico li mostra ancora col loro nome (caso 124).
    db.prepare('SELECT id, name, parent_id, kind, color, icon FROM categories WHERE user_id = ? AND archived = 1 ORDER BY position, name').bind(u).all(),
    db.prepare('SELECT id, name, currency FROM accounts WHERE user_id = ? AND archived = 1 ORDER BY position, name').bind(u).all(),
  ]);
  const bal = new Map(balances.results.map((b) => [b.id, b]));
  // Movimenti in un'altra valuta: il loro controvalore in euro, riportato nella valuta del conto al cambio di oggi.
  const today = utcToday();
  // I cambi di valute diverse non dipendono l'uno dall'altro: si chiedono insieme, non in fila (è la richiesta di ogni apertura).
  const curs = [...new Set(balances.results.filter((b) => b.currency !== 'EUR').map((b) => b.currency))];
  const found = await Promise.all(curs.map((cur) => getEurRate(db, cur, today, true)));
  const rates = new Map<string, number | null>(curs.map((cur, i) => [cur, found[i]?.eurPerUnit ?? null]));
  return c.json({
    accounts: accounts.results.map((a) => {
      const b = bal.get(a.id as string);
      const rate = b && b.currency !== 'EUR' ? rates.get(b.currency) : 1;
      const extra = b?.other_eur && rate ? Math.round(b.other_eur / rate) : 0;
      // Nella precisione della valuta del conto (caso 60: niente frazioni di rupia).
      const balance = roundMilli((b?.initial_balance ?? 0) + (b?.same_cur ?? 0) + extra, a.currency as string);
      // Controvalore in euro al cambio di oggi: la Home somma questi per il saldo totale. Senza cambio la Home lo dice
      // e mostra a parte gli euro dei movimenti che non si possono riportare nella valuta del conto (caso 47).
      return { ...a, balance, balance_eur: rate ? Math.round(balance * rate) : null, unconverted_eur: b?.other_eur && !rate ? b.other_eur : 0 };
    }),
    categories: categories.results,
    archived_categories: offCats.results,
    archived_accounts: offAccs.results,
    labels: labels.results,
    review_count: review?.n ?? 0,
    settings: { timezone: account.timezone, recovery_created_at: account.recovery_created_at, display_currency: account.display_currency, theme: account.theme, home_layout: account.home_layout, home_layout_v: account.home_layout_v, features: account.features, dismissed_alerts: account.dismissed_alerts, income_plan: account.income_plan },
    account: { email: account.email },
  });
});

catalogApi.post('/accounts', async (c) => {
  const b = await body<{ name?: string; type?: string; currency?: string; initial_balance?: number; color?: string; client_id?: string }>(c);
  const name = text(b.name, 80, 'Nome del conto mancante');
  const currency = String(b.currency ?? 'EUR').toUpperCase();
  if (!isCurrencyCode(currency)) bad('Valuta non valida');
  const initial = Number(b.initial_balance ?? 0);
  if (!Number.isFinite(initial) || Math.abs(initial) > MAX_AMOUNT) bad('Saldo iniziale non valido');
  const color = optText(b.color, 30, 'Colore') ?? null;
  const db = c.env.DB;
  const u = uid(c);
  const pos = (await db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM accounts WHERE user_id = ?').bind(u).first<{ p: number }>())?.p ?? 1;
  const fields = { name, currency, initial_balance: roundMilli(toMilli(initial), currency), type: optText(b.type, 30, 'Tipo di conto') ?? 'general' };
  // Codice del modulo (`client_id`): lo stesso modulo rimandato, anche dopo minuti, è lo stesso conto (caso 290: risposta
  // persa e nuovo tocco dopo 65 secondi, due conti da 1.000 €). Una sola istruzione, vale anche per due invii insieme.
  if (typeof b.client_id === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(b.client_id)) {
    const ext = `app:${b.client_id}`;
    const id = newId('acc');
    const done = await db.prepare(`INSERT INTO accounts (id, user_id, name, currency, initial_balance, type, color, position, external_id, created_at)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM accounts WHERE user_id = ? AND instr(' ' || COALESCE(external_id, '') || ' ', ?) > 0) RETURNING id`)
      .bind(id, u, fields.name, fields.currency, fields.initial_balance, fields.type, color, pos, ext, nowIso(), u, ` ${ext} `).all<{ id: string }>();
    if (done.results.length) return c.json({ id }, 201);
    const prev = await db.prepare("SELECT id FROM accounts WHERE user_id = ? AND instr(' ' || COALESCE(external_id, '') || ' ', ?) > 0").bind(u, ` ${ext} `).first<{ id: string }>();
    return c.json({ id: prev?.id ?? id, repeated: true }, 200);
  }
  // Senza codice (app vecchie): lo stesso conto creato da meno di un minuto è quello (caso 233). Mai uno archiviato:
  // archiviato e ricreato subito deve dare un conto attivo (caso 290).
  const r = await createOnce(db, 'accounts', newId('acc'), u, { ...fields, archived: 0 }, { color, position: pos });
  return c.json({ id: r.id, ...(r.repeated ? { repeated: true } : {}) }, r.repeated ? 200 : 201);
});

interface Balance { currency: string; balance: number; initial: number; same: number; other: number; /** Ha movimenti in altre valute. */ mixed: boolean }

/**
 * Saldo dei conti nella loro valuta: iniziale + movimenti nella stessa valuta + gli altri (in euro) al cambio di oggi,
 * arrotondato alla precisione della valuta (caso 60). Con `asOf` esclude i movimenti datati dopo quell'istante (caso 58).
 * Tutti i conti insieme (o solo `only`): un giro per conto superava le 50 chiamate a D1 che il piano gratuito concede a una
 * richiesta, con 25 conti da allineare a Wallet (24 dic 2026).
 */
export async function accountBalances(db: D1Database, userId: string, { asOf, only }: { asOf?: string; only?: string } = {}): Promise<Map<string, Balance>> {
  const one = only ? [only] : [];
  const [totals, future] = await Promise.all([
    db.prepare(`SELECT a.id, a.currency, a.initial_balance AS initial, COALESCE(SUM(CASE WHEN t.currency = a.currency THEN t.amount END), 0) AS same,
        COALESCE(SUM(CASE WHEN t.currency <> a.currency THEN t.amount_eur END), 0) AS other, COUNT(CASE WHEN t.currency <> a.currency AND t.n > 0 THEN 1 END) AS mixed
      FROM accounts a LEFT JOIN account_totals t ON t.user_id = a.user_id AND t.account_id = a.id
      WHERE a.user_id = ?${only ? ' AND a.id = ?' : ''} GROUP BY a.id`).bind(userId, ...one).all<{ id: string; currency: string; initial: number; same: number; other: number; mixed: number }>(),
    // Per data (utente, istante): si leggono solo i movimenti futuri, non tutti quelli del conto.
    asOf ? db.prepare(`SELECT t.account_id AS id, COALESCE(SUM(CASE WHEN t.currency = a.currency THEN t.amount END), 0) AS same,
        COALESCE(SUM(CASE WHEN t.currency <> a.currency THEN t.amount_eur END), 0) AS other
      FROM transactions t INDEXED BY tx_user_time CROSS JOIN accounts a ON a.id = t.account_id
      WHERE t.user_id = ? AND t.occurred_utc > ? AND t.deleted_at IS NULL AND t.duplicate_of IS NULL${only ? ' AND t.account_id = ?' : ''} GROUP BY t.account_id`)
      .bind(userId, asOf, ...one).all<{ id: string; same: number; other: number }>() : null,
  ]);
  const later = new Map(future?.results.map((f) => [f.id, f]));
  const rows = totals.results.map((a) => ({ ...a, same: a.same - (later.get(a.id)?.same ?? 0), otherEur: a.other - (later.get(a.id)?.other ?? 0) }));
  const today = utcToday();
  const rates = new Map(await Promise.all([...new Set(rows.filter((a) => a.otherEur).map((a) => a.currency))]
    .map(async (cur) => [cur, (await getEurRate(db, cur, today))?.eurPerUnit] as const)));
  return new Map(rows.map(({ id, currency, initial, same, otherEur, mixed }) => {
    const rate = rates.get(currency);
    const other = otherEur && rate ? Math.round(otherEur / rate) : 0;
    return [id, { currency, initial, same, other, mixed: !!mixed, balance: roundMilli(initial + same + other, currency) }];
  }));
}

/**
 * Il saldo di adesso è completo? Ogni movimento fino a ora deve avere il suo valore: senza il cambio di un movimento in
 * un'altra valuta (casi 179, 198) o senza il cambio della valuta del conto, che serve a riportarci gli altri movimenti
 * (caso 224), una correzione conterebbe di nuovo la spesa quando il cambio arriva. Le spese future non contano (caso 209).
 * Restituisce il messaggio da mostrare, o null.
 */
export async function incompleteBalance(db: D1Database, accountId: string, userId: string, { currency, mixed }: Pick<Balance, 'currency' | 'mixed'>, asOfUtc: string): Promise<string | null> {
  // Conto con movimenti in una sola valuta (il caso normale): niente da cercare, e non si scorre tutto il suo storico.
  if (!mixed) return null;
  const r = await db.prepare(`SELECT COUNT(CASE WHEN fx_rate IS NULL AND amount <> 0 AND amount_eur = 0 THEN 1 END) AS missing, COUNT(*) AS other
      FROM transactions INDEXED BY tx_account WHERE account_id = ? AND user_id = ? AND deleted_at IS NULL AND duplicate_of IS NULL AND currency <> ? AND occurred_utc <= ?`)
    .bind(accountId, userId, currency, asOfUtc).first<{ missing: number; other: number }>();
  if (r?.missing) return `${r.missing === 1 ? 'Un movimento' : `${r.missing} movimenti`} di questo conto non ${r.missing === 1 ? 'ha' : 'hanno'} il cambio: il saldo non è completo. Risolvi in Da rivedere, poi riprova.`;
  if (r?.other && currency !== 'EUR' && !(await getEurRate(db, currency, asOfUtc.slice(0, 10)))) {
    return `Manca il cambio di oggi per ${currency}: il saldo con i movimenti in altre valute non è completo. Riprova più tardi.`;
  }
  return null;
}

/**
 * Correggi il saldo: "oggi ho davvero X". La differenza diventa un aggiustamento (non è una spesa né un'entrata:
 * non entra in statistiche, budget, avvisi), visibile tra i movimenti del conto. Si confronta con il saldo di adesso:
 * una spesa datata domani resta per domani (caso 58). Due correzioni simultanee verso lo stesso saldo ne scrivono una
 * sola (caso 44): l'aggiustamento si inserisce solo se i totali del conto sono ancora quelli letti.
 */
catalogApi.post('/accounts/:id/adjust', async (c) => {
  const b = await body<{ balance?: number; currency?: string; in_flight?: unknown }>(c);
  const db = c.env.DB;
  const u = uid(c);
  const accountId = c.req.param('id');
  const nowUtc = new Date().toISOString();
  // Spese partite dall'app senza risposta (codici `client_id`): già registrate, il saldo letto sotto le conta e si
  // corregge; non ancora arrivate, conterebbero due volte quando arrivano (audit del 10 dic, D26). Si guarda prima dei
  // totali: una spesa scritta in mezzo li cambia e l'inserimento sotto risponde 409.
  const inFlight = b.in_flight ?? [];
  if (!Array.isArray(inFlight) || inFlight.length > 50 || !inFlight.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 100)) bad('Spese in viaggio non valide');
  if (inFlight.length) {
    const codes = [...new Set(inFlight as string[])].map((x) => `app:${x}`);
    const found = await db.prepare('SELECT COUNT(*) AS n FROM transactions WHERE user_id = ? AND external_id IS NOT NULL AND external_id IN (SELECT value FROM json_each(?))')
      .bind(u, JSON.stringify(codes)).first<{ n: number }>();
    if ((found?.n ?? 0) < codes.length) throw new HttpError(409, 'C’è un movimento di questo conto ancora sul telefono (partito, ma il server non l’ha ancora ricevuto): correggi il saldo quando è arrivato');
  }
  const totals = await db.prepare('SELECT COALESCE(SUM(amount), 0) AS a, COALESCE(SUM(amount_eur), 0) AS e, COALESCE(SUM(n), 0) AS n FROM account_totals WHERE user_id = ? AND account_id = ?')
    .bind(u, accountId).first<{ a: number; e: number; n: number }>();
  // I movimenti futuri non contano nel saldo di adesso e non cambiano i totali del conto: una spesa spostata nel futuro da
  // un altro dispositivo fra la lettura e la scrittura sfuggiva al controllo sotto e la correzione valeva doppio (O1).
  const futureSql = `SELECT COALESCE(SUM(amount), 0) || '|' || COALESCE(SUM(amount_eur), 0) || '|' || COUNT(*) FROM transactions INDEXED BY tx_user_time
      WHERE user_id = ? AND occurred_utc > ? AND account_id = ? AND deleted_at IS NULL AND duplicate_of IS NULL`;
  const future = await db.prepare(`${futureSql.replace('SELECT', 'SELECT (').replace(' FROM', ') AS f FROM')}`).bind(u, nowUtc, accountId).first<{ f: string }>();
  const now = (await accountBalances(db, u, { asOf: nowUtc, only: accountId })).get(accountId);
  if (!now) notFound('Conto non trovato');
  // Il saldo scritto è nella valuta che l'app mostrava: se un altro dispositivo l'ha cambiata nel frattempo, 90 € non
  // diventano 90 Rp (caso 225). Le app vecchie non la mandano.
  const shown = optText(b.currency, 3, 'Valuta');
  if (shown && shown.toUpperCase() !== now.currency) throw new HttpError(409, `Il conto ora è in ${now.currency}: ricontrolla il saldo e riprova`);
  const gap = await incompleteBalance(db, accountId, u, now, nowUtc);
  if (gap) bad(gap);
  // Solo un numero vero: `null`, «», `false` e `[]` valevano zero e azzeravano il saldo (U40).
  const target = b.balance;
  if (typeof target !== 'number' || !Number.isFinite(target) || Math.abs(target) > MAX_AMOUNT) bad('Saldo non valido');
  const diff = roundMilli(roundMilli(toMilli(target), now.currency) - now.balance, now.currency);
  if (!diff) return c.json({ diff: 0 });
  const fx = await convertToEur(db, diff, now.currency, nowUtc);
  try {
    await insertTransaction(db, u, {
      type: 'transfer', account_id: accountId, amount: diff, currency: now.currency, occurred_at: zonedIso(new Date(), await getTimeZone(db, u)),
      merchant: 'Correzione saldo', merchant_raw: 'Correzione saldo', source: 'adjustment', status: 'confirmed',
      ...(fx ? { amount_eur: fx.amount_eur, fx_rate: fx.fx_rate, fx_date: fx.fx_date } : { amount_eur: 0 }),
    }, {
      sql: `(SELECT currency || '|' || initial_balance FROM accounts WHERE id = ? AND user_id = ?) = ?
        AND (SELECT COALESCE(SUM(amount), 0) FROM account_totals WHERE user_id = ? AND account_id = ?) = ?
        AND (SELECT COALESCE(SUM(amount_eur), 0) FROM account_totals WHERE user_id = ? AND account_id = ?) = ?
        AND (SELECT COALESCE(SUM(n), 0) FROM account_totals WHERE user_id = ? AND account_id = ?) = ?
        AND (${futureSql}) = ?`,
      binds: [accountId, u, `${now.currency}|${now.initial}`, u, accountId, totals?.a ?? 0, u, accountId, totals?.e ?? 0, u, accountId, totals?.n ?? 0,
        u, nowUtc, accountId, future?.f ?? '0|0|0'],
    });
  } catch (e) {
    if (e instanceof HttpError && e.status === 409) throw new HttpError(409, 'Il saldo è cambiato nel frattempo (un altro dispositivo): ricontrolla e riprova');
    throw e;
  }
  return c.json({ diff });
});

catalogApi.put('/accounts/:id', async (c) => {
  const b = await body<{ name?: string; type?: string; initial_balance?: number; color?: string; archived?: boolean; currency?: string }>(c);
  const db = c.env.DB;
  const id = c.req.param('id');
  const u = uid(c);
  const a = await db.prepare('SELECT * FROM accounts WHERE id = ? AND user_id = ?').bind(id, u).first<Record<string, unknown>>();
  if (!a) notFound();
  const name = b.name !== undefined ? text(b.name, 80, 'Nome del conto mancante') : undefined;
  const kind = optText(b.type, 30, 'Tipo di conto');
  const color = optText(b.color, 30, 'Colore');
  if (b.initial_balance != null && !(Number.isFinite(Number(b.initial_balance)) && Math.abs(Number(b.initial_balance)) <= MAX_AMOUNT)) bad('Saldo iniziale non valido');
  if (b.currency != null && typeof b.currency !== 'string') bad('Valuta non valida');
  // Valuta cambiata senza chiudere il conto: il saldo iniziale si converte al cambio di oggi.
  // I movimenti restano nella loro valuta originale.
  let currency = a.currency as string;
  let initial = b.initial_balance != null ? toMilli(Number(b.initial_balance)) : (a.initial_balance as number);
  if (b.currency && b.currency.toUpperCase() !== currency) {
    const next = b.currency.toUpperCase();
    if (!isCurrencyCode(next)) bad('Valuta non valida');
    const today = utcToday();
    const [from, to] = await Promise.all([getEurRate(db, currency, today), getEurRate(db, next, today)]);
    // Senza cambio della valuta nuova i movimenti nelle altre valute sparirebbero dal saldo (caso 47): si rifiuta.
    const others = await db.prepare('SELECT 1 FROM account_totals WHERE user_id = ? AND account_id = ? AND currency <> ? AND n > 0 LIMIT 1').bind(u, id, next).first();
    if (others && !to) bad('Cambio non disponibile per questa valuta: riprova più tardi');
    // Movimenti che diventerebbero «in un'altra valuta» senza il loro controvalore in euro: sparirebbero dal saldo
    // (caso 178: 500.000 VND diventavano 0 €). Prima serve il cambio.
    const blind = await db.prepare(`SELECT COUNT(*) AS n FROM transactions INDEXED BY tx_account WHERE account_id = ? AND user_id = ? AND deleted_at IS NULL
        AND currency <> ? AND fx_rate IS NULL AND amount_eur = 0 AND amount <> 0`).bind(id, u, next).first<{ n: number }>();
    if (blind?.n) bad(`Cambio non disponibile per ${blind.n === 1 ? 'un movimento' : `${blind.n} movimenti`} di questo conto: il saldo in ${next} non sarebbe completo. Riprova più tardi.`);
    if (initial && b.initial_balance == null) {
      if (!from || !to) bad('Cambio non disponibile per questa valuta: riprova più tardi');
      initial = roundMilli((initial * from.eurPerUnit) / to.eurPerUnit, next);
    }
    currency = next;
  }
  // Ai decimali della valuta (del conto dopo la modifica), come alla creazione (U35).
  if (b.initial_balance != null) initial = roundMilli(initial, currency);
  // Si scrivono solo i campi cambiati (caso 62: rinomina e cambio di valuta da due dispositivi non si annullano);
  // valuta e saldo iniziale, che dipendono l'uno dall'altro, solo se nessuno li ha cambiati nel frattempo.
  const sets: string[] = [];
  const vals: unknown[] = [];
  const set = (col: string, v: unknown) => { sets.push(`${col} = ?`); vals.push(v); };
  if (name !== undefined) set('name', name);
  if (kind) set('type', kind);
  if (color !== undefined) set('color', color);
  if (b.archived != null) set('archived', b.archived ? 1 : 0);
  const money = currency !== a.currency || initial !== a.initial_balance;
  if (money) { set('currency', currency); set('initial_balance', initial); }
  if (!sets.length) return c.json({ ok: true, currency, initial_balance: initial });
  // Cambio di valuta: il controllo dei movimenti senza cambio si ripete dentro la scrittura, per la spesa arrivata fra la
  // lettura sopra e questa riga (R8).
  const swap = currency !== a.currency;
  const done = await db.prepare(`UPDATE accounts SET ${sets.join(', ')} WHERE id = ? AND user_id = ?${money ? ' AND currency = ? AND initial_balance = ?' : ''}${swap
      ? ` AND NOT EXISTS (SELECT 1 FROM transactions INDEXED BY tx_account WHERE account_id = ? AND user_id = ? AND deleted_at IS NULL AND currency <> ? AND fx_rate IS NULL AND amount_eur = 0 AND amount <> 0)` : ''} RETURNING 1`)
    .bind(...vals, id, u, ...(money ? [a.currency, a.initial_balance] : []), ...(swap ? [id, u, currency] : [])).all();
  if (!done.results.length) throw new HttpError(409, 'Il conto è cambiato nel frattempo: riaprilo e riprova');
  return c.json({ ok: true, currency, initial_balance: initial });
});

async function parentOff(db: D1Database, u: string, parent: string | null | undefined) {
  if (!parent) return false;
  const p = await db.prepare('SELECT archived FROM categories WHERE id = ? AND user_id = ?').bind(parent, u).first<{ archived: number }>();
  return !!p?.archived;
}

async function checkActiveParent(db: D1Database, u: string, parent: string | null | undefined) {
  if (await parentOff(db, u, parent)) bad('Questo gruppo è spento: riaccendilo prima di metterci una categoria');
}

/** Il gruppo scelto per una categoria: dell'account, un gruppo principale (due livelli soli) e dello stesso tipo. */
async function checkParent(db: D1Database, u: string, parent: string | null | undefined, kind: string) {
  if (!parent) return;
  const p = await db.prepare('SELECT parent_id, kind FROM categories WHERE id = ? AND user_id = ?').bind(parent, u).first<{ parent_id: string | null; kind: string }>();
  if (!p) bad('Categoria non valida');
  if (p.parent_id) bad('Scegli un gruppo principale: una sottocategoria non può contenerne altre');
  if (p.kind !== kind) bad('Il gruppo è di un altro tipo (spese o entrate)');
}

function checkNature(v: unknown): Nature | null | undefined {
  if (v === undefined || v === null || v === '') return v === undefined ? undefined : null;
  if (!NATURES.includes(v as Nature)) bad('Tipo di spesa non valido');
  return v as Nature;
}

catalogApi.post('/categories', async (c) => {
  const b = await body<{ name?: string; parent_id?: string | null; kind?: string; nature?: string | null; color?: string; icon?: string }>(c);
  const name = text(b.name, 80, 'Nome della categoria mancante');
  const parent = optText(b.parent_id, 120, 'Gruppo') ?? null;
  const kind = b.kind === 'income' ? 'income' : 'expense';
  const nature = checkNature(b.nature) ?? null;
  const color = optText(b.color, 30, 'Colore') ?? null;
  const icon = optText(b.icon, 40, 'Icona') ?? null;
  await checkParent(c.env.DB, uid(c), parent, kind);
  await checkActiveParent(c.env.DB, uid(c), parent);
  // Una categoria spenta con lo stesso nome si riaccende invece di crearne una seconda identica: altrimenti
  // nello storico restavano due voci indistinguibili (audit del 12 dic 2026, quarto giro). Prima però vale una
  // accesa con lo stesso nome, altrimenti rinominandone una si finiva con due accese uguali (quinto giro).
  const twins = await c.env.DB
    .prepare('SELECT id, archived FROM categories WHERE user_id = ? AND name = ? AND parent_id IS ? AND kind = ? ORDER BY archived LIMIT 1')
    .bind(uid(c), name, parent, kind).first<{ id: string; archived: number }>();
  if (twins && !twins.archived) return c.json({ id: twins.id, repeated: true });
  if (twins) {
    // La natura non si azzera (l'app non la manda mai nel POST) e le sottocategorie si riaccendono con il gruppo,
    // come fa l'interruttore: una figlia spenta sotto una madre accesa non si riaccende più (quinto giro).
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE categories SET archived = 0, nature = COALESCE(?, nature), color = COALESCE(?, color), icon = COALESCE(?, icon) WHERE id = ? AND user_id = ?')
        .bind(nature, color, icon, twins.id, uid(c)),
      c.env.DB.prepare('UPDATE categories SET archived = 0 WHERE parent_id = ? AND user_id = ?').bind(twins.id, uid(c)),
    ]);
    return c.json({ id: twins.id, reused: true });
  }
  const id = newId('cat');
  // Un doppio tocco su «Crea» manda due richieste uguali: la seconda trova la prima e non ne crea un'altra (caso 127).
  const made = await c.env.DB
    .prepare(`INSERT INTO categories (id, user_id, name, parent_id, kind, nature, color, icon, position)
      SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, (SELECT COALESCE(MAX(position), 0) + 1 FROM categories WHERE user_id = ?2)
      WHERE NOT EXISTS (SELECT 1 FROM categories WHERE user_id = ?2 AND name = ?3 AND parent_id IS ?4 AND kind = ?5 AND archived = 0) RETURNING 1`)
    .bind(id, uid(c), name, parent, kind, nature, color, icon)
    .all();
  if (!made.results.length) {
    const same = await c.env.DB.prepare('SELECT id FROM categories WHERE user_id = ? AND name = ? AND parent_id IS ? AND kind = ? AND archived = 0').bind(uid(c), name, parent, kind).first<{ id: string }>();
    return c.json({ id: same?.id ?? id, repeated: true });
  }
  return c.json({ id }, 201);
});

catalogApi.put('/categories/:id', async (c) => {
  const b = await body<{ name?: string; parent_id?: string | null; nature?: string | null; color?: string; icon?: string; archived?: boolean }>(c);
  const cat = await c.env.DB.prepare('SELECT * FROM categories WHERE id = ? AND user_id = ?').bind(c.req.param('id'), uid(c)).first<Record<string, unknown>>();
  if (!cat) notFound();
  const name = b.name !== undefined ? text(b.name, 80, 'Nome della categoria mancante') : undefined;
  const parent = optText(b.parent_id, 120, 'Gruppo');
  const nature = checkNature(b.nature);
  const color = optText(b.color, 30, 'Colore');
  const icon = optText(b.icon, 40, 'Icona');
  let wake = false;
  if (parent && parent !== cat.parent_id) {
    // Un gruppo sotto sé stesso o sotto un altro gruppo spariva dalle scelte con tutte le sue sottocategorie.
    if (parent === cat.id) bad('Una categoria non può stare sotto sé stessa');
    await checkParent(c.env.DB, uid(c), parent, cat.kind as string);
    if (await c.env.DB.prepare('SELECT 1 FROM categories WHERE parent_id = ? AND user_id = ? LIMIT 1').bind(cat.id, uid(c)).first()) {
      bad('Questo gruppo ha delle sottocategorie: spostale prima di metterlo sotto un altro gruppo');
    }
    // Una sottocategoria attiva non va sotto un gruppo spento: sparirebbe dalla scelta (caso 129).
    const off = await parentOff(c.env.DB, uid(c), parent);
    if (!(b.archived ?? cat.archived)) {
      if (off) bad('Questo gruppo è spento: riaccendilo prima di metterci una categoria');
    } else if (!off && b.archived == null) {
      // Una sottocategoria spenta spostata sotto un gruppo acceso si riaccende: l'interruttore sta solo sui
      // gruppi, quindi restava spenta sotto una madre accesa e non c'era più modo di riaccenderla
      // da sola (audit del 12 dic 2026, quarto giro).
      wake = true;
    }
  }
  // Solo i campi mandati: rinominare in una finestra e spostare nell'altra tiene entrambe le scelte (caso 266).
  const sets: string[] = [];
  const vals: unknown[] = [];
  if (wake) sets.push('archived = 0');
  if (name !== undefined) { sets.push('name = ?'); vals.push(name); }
  if (parent !== undefined) { sets.push('parent_id = ?'); vals.push(parent); }
  if (nature !== undefined) { sets.push('nature = ?'); vals.push(nature); }
  if (color !== undefined) { sets.push('color = ?'); vals.push(color); }
  if (icon !== undefined) { sets.push('icon = ?'); vals.push(icon); }
  if (b.archived != null) {
    // Riaccendere una figlia lasciando la madre spenta la rendeva orfana nei menu, come in /enabled (quinto giro).
    // `parent` è `null` anche quando si sposta a «Gruppo a sé»: lì non c'è madre da controllare.
    if (!b.archived) await checkActiveParent(c.env.DB, uid(c), parent !== undefined ? parent : (cat.parent_id as string | null));
    sets.push('archived = ?');
    vals.push(b.archived ? 1 : 0);
  }
  if (sets.length) await c.env.DB.prepare(`UPDATE categories SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`).bind(...vals, c.req.param('id'), uid(c)).run();
  return c.json({ ok: true });
});

/** Tutte le categorie, anche quelle spente (pagina Categorie), con quanti movimenti hanno. */
// La stessa risposta è in shared/local.ts (`categories`): sul telefono la pagina non aspetta il server.
catalogApi.get('/categories', async (c) => {
  const { results } = await c.env.DB
    // Il conteggio filtra anche per account: senza, l'indice (utente, categoria) non si usa e ogni categoria scorre
    // tutti i movimenti di tutti gli account (541.000 righe lette a ogni apertura con 5.000 movimenti: 8 dic 2026).
    .prepare(`SELECT c.id, c.name, c.parent_id, c.kind, c.nature, c.color, c.icon, c.position, c.archived, c.external_id,
                (SELECT COUNT(*) FROM transactions t WHERE t.user_id = c.user_id AND t.category_id = c.id AND t.deleted_at IS NULL) AS count
              FROM categories c WHERE c.user_id = ? ORDER BY c.position, c.name`)
    .bind(uid(c)).all();
  return c.json({ items: results });
});

/** Accende o spegne una categoria; per un gruppo vale anche per tutte le sue sottocategorie. */
catalogApi.post('/categories/:id/enabled', async (c) => {
  const b = await body<{ enabled?: boolean }>(c);
  const id = c.req.param('id');
  await checkOwned(c.env.DB, 'categories', id, uid(c));
  // Accendere una figlia lasciando la madre spenta la rendeva orfana nei menu raggruppati (audit del 12 dic, quarto giro).
  if (b.enabled) {
    const row = await c.env.DB.prepare('SELECT parent_id FROM categories WHERE id = ? AND user_id = ?').bind(id, uid(c)).first<{ parent_id: string | null }>();
    await checkActiveParent(c.env.DB, uid(c), row?.parent_id);
  }
  const off = b.enabled ? 0 : 1;
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE categories SET archived = ? WHERE id = ? AND user_id = ?').bind(off, id, uid(c)),
    c.env.DB.prepare('UPDATE categories SET archived = ? WHERE parent_id = ? AND user_id = ?').bind(off, id, uid(c)),
  ]);
  return c.json({ ok: true });
});

/**
 * Elimina una categoria (e le sue sottocategorie). I movimenti e le regole passano a `into`,
 * oppure restano senza categoria. Una sottocategoria non può finire dentro sé stessa.
 */
catalogApi.delete('/categories/:id', async (c) => {
  const id = c.req.param('id');
  const into = c.req.query('into') || null;
  const db = c.env.DB;
  const u = uid(c);
  await checkOwned(db, 'categories', id, u);
  const children = (await db.prepare('SELECT id FROM categories WHERE parent_id = ? AND user_id = ?').bind(id, u).all<{ id: string }>()).results.map((r) => r.id);
  const gone = [id, ...children];
  if (into) {
    if (gone.includes(into)) bad('Scegli una categoria diversa da quella che elimini');
    await checkOwned(db, 'categories', into, u);
    // Spese in una categoria di entrata (o il contrario) e budget su un'entrata: l'app lo impedisce, il server pure.
    const kinds = await db.prepare('SELECT id, kind FROM categories WHERE id IN (?, ?) AND user_id = ?').bind(id, into, u).all<{ id: string; kind: string }>();
    if (new Set(kinds.results.map((k) => k.kind)).size > 1) bad('Scegli una categoria dello stesso tipo (spese o entrate)');
  }
  // Le righe da spostare si cercano con una sottoquery, non con l'elenco degli id: D1 accetta al massimo 100 valori per
  // istruzione e un gruppo con 97 sottocategorie non si poteva più eliminare (audit del 12 dic 2026, secondo giro).
  const inGone = 'category_id IN (SELECT id FROM categories WHERE user_id = ? AND (id = ? OR parent_id = ?))';
  const rules = (await db.prepare('SELECT id, definition FROM rules WHERE user_id = ?').bind(u).all<{ id: string; definition: string }>()).results;
  // I movimenti spostati prendono la natura della categoria nuova, come «Applica al passato» e le rate (audit dell'8 dic sera, B4).
  const intoNature = await defaultNature(db, u, into);
  const stmts: D1PreparedStatement[] = [
    db.prepare(`UPDATE transactions SET category_id = ?, nature = COALESCE(?, nature), updated_at = ? WHERE user_id = ? AND ${inGone}`)
      .bind(into, intoNature, nowIso(), u, u, id, id),
  ];
  const now = nowIso();
  // Regole e scelte «Chiedimi» possono essere molte e finire in un altro blocco di D1: vanno dopo le istruzioni che non si
  // possono ripetere (budget), così un errore fra due blocchi o due richieste insieme non le eseguono due volte (G90-1).
  const ruleStmts: D1PreparedStatement[] = [];
  const goneSet = new Set(gone);
  // Un elenco di categorie (scelte di «Chiedimi») dopo l'eliminazione: quelle tolte diventano la destinazione, senza doppioni.
  const moved = (list: string[]) => [...new Set(list.map((x) => (goneSet.has(x) ? into : x)).filter((x): x is string => !!x))];
  const fix = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(fix);
    if (!v || typeof v !== 'object') return v;
    const o: Record<string, unknown> = { ...(v as Record<string, unknown>) };
    if (typeof o.category_id === 'string' && goneSet.has(o.category_id)) {
      if (into) o.category_id = into;
      else delete o.category_id;
    }
    if (Array.isArray(o.ask)) {
      const ask = moved(o.ask as string[]);
      if (ask.length > 1) o.ask = ask;
      else {
        delete o.ask;
        // Una sola scelta rimasta: è la categoria della regola, non «nessuna» (audit dell'8 dic sera, B2).
        if (ask.length === 1 && typeof o.category_id !== 'string') o.category_id = ask[0];
      }
    }
    for (const k of ['actions', 'bands']) if (o[k]) o[k] = fix(o[k]);
    return o;
  };
  for (const r of rules) {
    if (!gone.some((g) => r.definition.includes(`"${g}"`))) continue;
    // Una regola con la definizione rovinata (arrivata così da un backup) resta com'è: è già spenta, e il suo errore non
    // deve bloccare l'eliminazione della categoria.
    let def: unknown;
    try { def = JSON.parse(r.definition); } catch { continue; }
    // La regola cambia anche di versione: un «Applica al passato» confermato sull'anteprima di prima risponde 409 invece di
    // riscrivere lo storico con una categoria mai vista (G90-2).
    ruleStmts.push(db.prepare('UPDATE rules SET definition = ?, updated_at = ? WHERE id = ? AND user_id = ?').bind(JSON.stringify(fix(def)), now, r.id, u));
  }
  // Ogni altro riferimento segue la categoria sostitutiva (o resta senza categoria): preferiti, ricorrenti, budget e
  // scelte delle spese da rivedere non puntano più a un id cancellato (caso 123).
  stmts.push(db.prepare(`UPDATE favorites SET category_id = ? WHERE user_id = ? AND ${inGone}`).bind(into, u, u, id, id));
  stmts.push(db.prepare(`UPDATE recurring SET category_id = ?, updated_at = ? WHERE user_id = ? AND ${inGone}`).bind(into, now, u, u, id, id));
  // Gli stanziamenti delle categorie eliminate si sommano a quello della destinazione: nessuno si perde (caso 254:
  // gruppo €150, figlia €250 e destinazione €100 diventavano €100 invece di €500). Solo dello stesso periodo (U05: 1.200 €
  // l'anno diventavano 1.200 € al mese): la destinazione senza budget prende il periodo di quelli tolti (il mese, se ce ne
  // sono dei due tipi); con un budget di un altro periodo tiene il suo e quello della categoria tolta si lascia cadere.
  if (into) {
    const moved = (await db.prepare(`SELECT DISTINCT COALESCE(period, 'month') AS p FROM budgets WHERE user_id = ? AND ${inGone}`)
      .bind(u, u, id, id).all<{ p: string }>()).results;
    const target = await db.prepare('SELECT COALESCE(period, \'month\') AS p FROM budgets WHERE user_id = ? AND category_id = ?').bind(u, into).first<{ p: string }>();
    const p = target?.p ?? (moved.some((m) => m.p === 'month') ? 'month' : moved[0]?.p);
    // La somma si legge dentro la scrittura, dalle righe che ci sono in quel momento, e sta nello stesso blocco della loro
    // cancellazione: ripetuta (errore di D1 a metà, due richieste insieme) non trova più niente da aggiungere. Prima la
    // somma si leggeva in anticipo e 60 € + 35 € diventavano 155 € (G90-1).
    if (p) stmts.push(db.prepare(`INSERT INTO budgets (user_id, category_id, amount, period, updated_at)
        SELECT ?, ?, SUM(amount), ?, ? FROM budgets WHERE user_id = ? AND ${inGone} AND COALESCE(period, 'month') = ? GROUP BY user_id
        ON CONFLICT (user_id, category_id) DO UPDATE SET amount = budgets.amount + excluded.amount, updated_at = excluded.updated_at
        WHERE COALESCE(budgets.period, 'month') = COALESCE(excluded.period, 'month')`).bind(u, into, p === 'year' ? 'year' : null, now, u, u, id, id, p));
  }
  stmts.push(db.prepare(`DELETE FROM budgets WHERE user_id = ? AND ${inGone}`).bind(u, u, id, id));
  const choices = (await db.prepare(`SELECT id, type, review_choices, review_reason, duplicate_of, category_id FROM transactions WHERE user_id = ? AND review_choices IS NOT NULL AND deleted_at IS NULL`)
    .bind(u).all<{ id: string; type: string; review_choices: string; review_reason: string | null; duplicate_of: string | null; category_id: string | null }>()).results;
  stmts.push(...ruleStmts);
  for (const t of choices) {
    const list = parseJson<string[]>(t.review_choices, []);
    if (!list.some((x) => goneSet.has(x))) continue;
    const next = moved(list);
    // Solo una categoria accesa e del tipo del movimento: una spenta non si assegna, la spesa resta da rivedere (G90-16).
    if (next.length === 1 && !t.category_id && (await usableCategory(db, u, next[0], t.type === 'income' ? 'income' : 'expense'))) {
      // Una sola scelta rimasta: la spesa la prende, come toccando quel pulsante (audit dell'8 dic sera, B2). Restano solo
      // i motivi che la categoria non risolve (cambio, doppione, conto…).
      const left = reasonList(t.review_reason).filter((r) => !SOLVED_BY_CATEGORY(r));
      stmts.push(db.prepare(`UPDATE transactions SET category_id = ?, nature = COALESCE(nature, ?), review_choices = NULL, review_reason = ?, status = ?, updated_at = ?
          WHERE id = ? AND user_id = ?`).bind(next[0], await defaultNature(db, u, next[0]), left.join(' · ') || null, left.length || t.duplicate_of ? 'review' : 'confirmed', now, t.id, u));
      continue;
    }
    stmts.push(db.prepare('UPDATE transactions SET review_choices = ?, updated_at = ? WHERE id = ? AND user_id = ?').bind(next.length > 1 ? JSON.stringify(next) : null, now, t.id, u));
  }
  stmts.push(db.prepare(`DELETE FROM categories WHERE user_id = ? AND parent_id = ?`).bind(u, id));
  stmts.push(db.prepare('DELETE FROM categories WHERE user_id = ? AND id = ?').bind(u, id));
  await runBatch(db, stmts);
  return c.json({ ok: true, moved_to: into });
});

// ---- Preferiti: movimenti che si ripetono, da riusare con un tap ----

catalogApi.get('/favorites', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM favorites WHERE user_id = ? ORDER BY position, created_at').bind(uid(c)).all();
  return c.json({ items: results });
});

catalogApi.post('/favorites', async (c) => {
  const b = await body<{ name?: string; type?: string; amount?: number | null; currency?: string; merchant?: string | null; category_id?: string | null; account_id?: string | null; note?: string | null }>(c);
  const currency = String(b.currency ?? 'EUR').toUpperCase();
  if (!isCurrencyCode(currency)) bad('Valuta non valida');
  const merchant = optText(b.merchant, 120, 'Negozio') ?? null;
  const note = optText(b.note, 500, 'Nota') ?? null;
  const name = text(b.name ?? merchant, 60, 'Dai un nome al preferito');
  // Stesso tetto dei movimenti: un preferito da 1e300 avrebbe fatto fallire ogni spesa creata da lì (12 dic, quinto giro).
  const n = Number(b.amount);
  const amount = b.amount != null && Number.isFinite(n) && n > 0 && n <= MAX_AMOUNT ? n : null;
  const categoryId = optText(b.category_id, 120, 'Categoria') ?? null;
  const accountId = optText(b.account_id, 120, 'Conto') ?? null;
  await checkOwned(c.env.DB, 'categories', categoryId, uid(c));
  await checkOwned(c.env.DB, 'accounts', accountId, uid(c));
  // Un doppio tocco sulla stella dava due preferiti uguali, come prima per conti, regole e viaggi (caso 127).
  const pos = (await c.env.DB.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM favorites WHERE user_id = ?').bind(uid(c)).first<{ p: number }>())?.p ?? 1;
  const made = await createOnce(c.env.DB, 'favorites', newId('fav'), uid(c),
    { name, type: b.type === 'income' ? 'income' : 'expense', amount, currency, merchant, category_id: categoryId, account_id: accountId },
    { note, position: pos });
  return c.json(made.repeated ? { id: made.id, repeated: true } : { id: made.id }, made.repeated ? 200 : 201);
});

catalogApi.delete('/favorites/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM favorites WHERE id = ? AND user_id = ?').bind(c.req.param('id'), uid(c)).run();
  return c.json({ ok: true });
});

/** Tasso per la conversione dal vivo nella schermata Aggiungi (i cambi sono pubblici e condivisi). */
catalogApi.get('/fx', async (c) => {
  const currency = (c.req.query('currency') ?? 'EUR').toUpperCase();
  if (!isCurrencyCode(currency)) bad('Valuta non valida');
  const date = c.req.query('date') ?? utcToday();
  if (!isDay(date)) bad('Data non valida');
  const rate = await getEurRate(c.env.DB, currency, date);
  return c.json(rate ? { currency, ...rate } : { currency, eurPerUnit: null });
});

// ---- Regole ----

catalogApi.get('/rules', async (c) => c.json({ items: await loadRules(c.env.DB, uid(c)) }));

/** Controlla la regola e che categorie e conti indicati siano dell'account. */
async function validateDefinition(db: D1Database, userId: string, raw: RuleDefinition | undefined): Promise<RuleDefinition> {
  const d = usableDefinition(raw);
  if (!d) bad('Regola non valida');
  // Senza condizioni una regola vale per ogni movimento, entrate comprese: creata da una spesa senza negozio riscriveva
  // tutto lo storico (caso 267). Serve almeno una condizione.
  if (!d.conditions.length) bad('Aggiungi almeno una condizione (per esempio il negozio): senza, la regola varrebbe per tutti i movimenti');
  for (const cond of d.conditions) {
    if (cond.op === 'regex') {
      try { new RegExp(String(cond.value)); } catch { bad(`Espressione non valida: ${cond.value}`); }
    }
    // Una soglia deve essere un numero: null o testo valevano zero (caso 117).
    const numeric = ['lt', 'lte', 'gt', 'gte', 'between'].includes(cond.op);
    const isNum = (v: unknown) => typeof v === 'number' ? Number.isFinite(v) : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v));
    if (numeric && (!isNum(cond.value) || (cond.op === 'between' && !isNum(cond.value2)))) bad(`Soglia non valida: ${String(cond.value)}`);
  }
  const all: RuleActions[] = [d.actions, ...(d.bands ?? []).map((b) => b.actions ?? {})];
  const isText = (v: unknown) => v == null || typeof v === 'string';
  for (const a of all) {
    // Valori che il database rifiuterebbe a ogni spesa che la regola prende (natura sconosciuta, etichette non di testo).
    if (a.nature != null && !NATURES.includes(a.nature)) bad('Tipo di spesa non valido nella regola');
    if (![a.category_id, a.account_id, a.merchant].every(isText)) bad('Regola non valida');
    for (const list of [a.labels, a.ask]) if (list != null && !(Array.isArray(list) && list.every((x) => typeof x === 'string'))) bad('Regola non valida');
    await checkOwned(db, 'categories', a.category_id, userId);
    await checkOwned(db, 'accounts', a.account_id, userId);
    for (const id of a.ask ?? []) await checkOwned(db, 'categories', id, userId);
  }
  return d;
}

function checkPriority(v: unknown): number | undefined {
  if (v == null) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) bad('Priorità non valida');
  return Math.round(v);
}

catalogApi.post('/rules', async (c) => {
  const b = await body<{ name?: string; priority?: number; enabled?: boolean; definition?: RuleDefinition }>(c);
  const name = text(b.name, 80, 'Dai un nome alla regola');
  const priority = checkPriority(b.priority) ?? 100;
  const def = await validateDefinition(c.env.DB, uid(c), b.definition);
  // Doppio tocco o risposta persa: la stessa regola salvata da meno di un minuto è quella (caso 278).
  const r = await createOnce(c.env.DB, 'rules', newId('rule'), uid(c), { name, definition: JSON.stringify(def) },
    { enabled: b.enabled === false ? 0 : 1, priority, updated_at: nowIso() });
  const updatedAt = (await c.env.DB.prepare('SELECT updated_at FROM rules WHERE id = ? AND user_id = ?').bind(r.id, uid(c)).first<{ updated_at: string }>())?.updated_at;
  return c.json({ id: r.id, updated_at: updatedAt, ...(r.repeated ? { repeated: true } : {}) }, r.repeated ? 200 : 201);
});

catalogApi.put('/rules/:id', async (c) => {
  const b = await body<{ name?: string; priority?: number; enabled?: boolean; definition?: RuleDefinition }>(c);
  const r = await c.env.DB.prepare('SELECT * FROM rules WHERE id = ? AND user_id = ?').bind(c.req.param('id'), uid(c)).first<Record<string, unknown>>();
  if (!r) notFound();
  // Solo i campi mandati: rinominare in una scheda non riaccende la regola spenta nell'altra (caso 285).
  const sets: string[] = [];
  const vals: unknown[] = [];
  if (b.name !== undefined) { sets.push('name = ?'); vals.push(text(b.name, 80, 'Dai un nome alla regola')); }
  if (b.priority !== undefined) { sets.push('priority = ?'); vals.push(checkPriority(b.priority) ?? 100); }
  if (b.enabled !== undefined) { sets.push('enabled = ?'); vals.push(b.enabled ? 1 : 0); }
  if (b.definition !== undefined) { sets.push('definition = ?'); vals.push(JSON.stringify(await validateDefinition(c.env.DB, uid(c), b.definition))); }
  const now = nowIso();
  await c.env.DB.prepare(`UPDATE rules SET ${[...sets, 'updated_at = ?'].join(', ')} WHERE id = ? AND user_id = ?`).bind(...vals, now, c.req.param('id'), uid(c)).run();
  return c.json({ ok: true, updated_at: now });
});

catalogApi.delete('/rules/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM rules WHERE id = ? AND user_id = ?').bind(c.req.param('id'), uid(c)).run();
  return c.json({ ok: true });
});

// Anteprima e applicazione allo storico lavorano a pagine (vedi il limite di CPU in backup.ts):
// il browser richiama finché `next` non è null. La fascia "chiedimi" non tocca il passato.
const PAGE = 800;

/** Traduce in SQL le condizioni che si possono filtrare nel database, per leggere meno righe. */
function sqlPrefilter(def: RuleDefinition): { where: string[]; args: unknown[] } {
  const where: string[] = [];
  const args: unknown[] = [];
  for (const c of def.conditions) {
    // Stesso confronto senza maiuscole del motore delle regole, anche per le lettere accentate (caso 270: «CAFFÈ LARGO»).
    const v = foldSearch(String(c.value));
    // Il prefiltro deve trovare almeno ciò che trova il motore: con lettere che la piegatura SQL non conosce («PHỞ») si
    // leggono tutte le righe e decide il motore (U08).
    if (c.field === 'merchant' && ['contains', 'equals', 'starts'].includes(c.op) && foldsLikeSql(v)) {
      // Mai LIKE col testo scritto dall'utente: D1 rifiuta i modelli oltre 50 byte (una regola su un negozio dal nome
      // lungo dava un errore interno in anteprima e in «Applica al passato») e «%» e «_» farebbero da jolly.
      const test = (col: string) => (c.op === 'contains' ? `instr(${col}, ?) > 0` : c.op === 'starts' ? `instr(${col}, ?) = 1` : `${col} = ?`);
      where.push(`(${test(foldSql("COALESCE(t.merchant, '')"))} OR ${test(foldSql("COALESCE(t.merchant_raw, '')"))})`);
      args.push(v, v);
    } else if (c.field === 'currency' && c.op === 'equals') {
      where.push('t.currency = ?');
      args.push(String(c.value).toUpperCase());
    }
  }
  return { where, args };
}

async function historyPage(db: D1Database, userId: string, def: RuleDefinition, ruleId: string, after: number) {
  const pre = sqlPrefilter(def);
  const { results } = await db
    // Testo e app della notifica come nella cattura dal vivo: la stessa regola dà lo stesso esito sullo storico (caso 114).
    // Le quote di una spesa divisa restano come le ha divise l'utente (U39), come per lo storico del negozio.
    .prepare(`SELECT t.rowid AS _rowid, t.id, t.type, t.merchant, t.merchant_raw, t.card, t.currency, t.account_id, t.amount, t.amount_eur, t.fx_rate,
                     t.occurred_at, t.source, t.category_id, t.nature, cp.text AS cap_text, cp.app AS cap_app
              FROM transactions t LEFT JOIN captures cp ON cp.id = t.capture_id AND cp.user_id = t.user_id
              WHERE t.user_id = ? AND t.rowid > ? AND t.deleted_at IS NULL AND t.type <> 'transfer' AND t.split_group IS NULL ${pre.where.map((w) => `AND ${w}`).join(' ')}
              ORDER BY t.rowid LIMIT ?`)
    .bind(userId, after, ...pre.args, PAGE)
    .all<TxRow & { _rowid: number; cap_text: string | null; cap_app: string | null }>();
  const rule = { id: ruleId, name: 'anteprima', enabled: true, priority: 0, definition: def };
  const changes: Array<{ id: string; from: string | null; to: string | null; nature?: string | null; review?: boolean }> = [];
  let matched = 0;
  const usable = new Map<string, boolean>();
  const natures = new Map<string, string | null>();
  for (const t of results) {
    const r = evaluateRules([rule], ruleInputFromTx(t, t.cap_text, t.cap_app));
    if (!r.matched.length) continue;
    matched++;
    // Regola che sceglie solo la natura («Voglio»): cambia la natura e lascia la categoria (caso 331).
    if (!r.category_id) {
      if (r.nature && r.nature !== t.nature) changes.push({ id: t.id, from: t.category_id, to: null, nature: r.nature });
      continue;
    }
    // Solo categorie del tipo del movimento e accese (casi 276, 277).
    const kind = t.type === 'income' ? 'income' : 'expense';
    const k = `${r.category_id}|${kind}`;
    if (!usable.has(k)) usable.set(k, await usableCategory(db, userId, r.category_id, kind));
    if (!usable.get(k)) continue;
    // Anche la natura conta come cambiamento, non solo la categoria (caso 282). Categoria nuova e regola senza natura: la
    // natura della categoria nuova, come nella modifica di un movimento (U33: restava quella della categoria di prima).
    if (r.category_id !== t.category_id || (r.nature && r.nature !== t.nature)) {
      if (!r.nature && r.category_id !== t.category_id && !natures.has(r.category_id)) natures.set(r.category_id, await defaultNature(db, userId, r.category_id));
      changes.push({ id: t.id, from: t.category_id, to: r.category_id, nature: r.nature ?? (r.category_id !== t.category_id ? natures.get(r.category_id) ?? null : undefined), review: r.review });
    }
  }
  const next = results.length === PAGE ? results[results.length - 1]._rowid : null;
  return { matched, changes, next };
}

catalogApi.post('/rules/preview', async (c) => {
  const b = await body<{ definition?: RuleDefinition; after?: number }>(c);
  const def = await validateDefinition(c.env.DB, uid(c), b.definition);
  const { matched, changes, next } = await historyPage(c.env.DB, uid(c), def, 'preview', Number(b.after) || 0);
  return c.json({ matched, changed: changes.length, sample: changes.slice(0, 20), next });
});

catalogApi.post('/rules/:id/apply', async (c) => {
  const b = await body<{ after?: number; version?: string }>(c).catch(() => ({} as { after?: number; version?: string }));
  const r = await c.env.DB.prepare('SELECT * FROM rules WHERE id = ? AND user_id = ?').bind(c.req.param('id'), uid(c)).first<{ id: string; definition: string; updated_at: string }>();
  if (!r) notFound();
  // La regola salvata è cambiata (un'altra scheda) dopo la conferma: lo storico non si riscrive con una regola mai vista (caso 272).
  if (b.version && b.version !== r.updated_at) throw new HttpError(409, 'La regola è stata cambiata da un altro dispositivo: ricontrolla l’anteprima e riprova');
  const def = usableDefinition(parseJson<unknown>(r.definition, null));
  if (!def) bad('Regola non valida');
  const { changes, next } = await historyPage(c.env.DB, uid(c), def, r.id, Number(b.after) || 0);
  const now = nowIso();
  await checkWrites(c.env, changes.length * 6, 'Regola sullo storico');
  // Ogni riga si riscrive solo se è ancora quella letta: non divisa nel frattempo (le quote restano come le ha scelte
  // l'utente) e con la categoria di prima (G90-3); si contano le righe cambiate davvero. Una categoria assegnata a una
  // spesa da rivedere vale come sceglierla a mano: chiude la scelta di «Chiedimi» (G90-10) e toglie solo i motivi che la
  // categoria risolve; restano cambio, doppione, separatore, conto e la richiesta «da controllare» della regola. Prima
  // lo faceva solo con «Chiedimi», e una spesa con «Categoria da scegliere» restava da rivedere già categorizzata (C3,
  // PR 19 ripresa il 20 dic 2026). Le spese già confermate restano confermate anche con una regola «da controllare».
  const assigned = changes.filter((ch) => ch.to).map((ch) => ch.id);
  const pending = (await Promise.all(groupsOf(assigned).map(async (ids) =>
    (await c.env.DB.prepare(`SELECT id, review_reason, duplicate_of FROM transactions WHERE +user_id = ? AND id IN (${placeholders(ids)}) AND status = 'review'`)
      .bind(uid(c), ...ids).all<{ id: string; review_reason: string | null; duplicate_of: string | null }>()).results))).flat();
  const open = new Map(pending.map((t) => [t.id, t]));
  const changed = await runBatchCount(c.env.DB, changes.map((ch) => {
    const t = ch.to ? open.get(ch.id) : undefined;
    const left = t ? reasonList(t.review_reason).filter((r) => !SOLVED_BY_CATEGORY(r)) : [];
    if (t && ch.review && !left.includes(RULE_REVIEW)) left.push(RULE_REVIEW);
    // Stato e motivi si cambiano solo se sono ancora quelli letti: una conferma arrivata nel frattempo resta.
    const still = "status = 'review' AND review_reason IS ?";
    // `nature: null` (categoria nuova senza natura) toglie quella di prima; non indicata la lascia.
    return c.env.DB.prepare(`UPDATE transactions SET category_id = COALESCE(?, category_id), nature = CASE WHEN ? THEN ? ELSE nature END,
          review_choices = CASE WHEN ? THEN NULL ELSE review_choices END, review_reason = CASE WHEN ? AND ${still} THEN ? ELSE review_reason END,
          status = CASE WHEN ? AND ${still} THEN ? ELSE status END, updated_at = ?
        WHERE id = ? AND user_id = ? AND split_group IS NULL AND deleted_at IS NULL AND category_id IS ? RETURNING 1`)
      .bind(ch.to, ch.nature !== undefined ? 1 : 0, ch.nature ?? null, ch.to ? 1 : 0, t ? 1 : 0, t?.review_reason ?? null, left.join(' · ') || null,
        t ? 1 : 0, t?.review_reason ?? null, left.length || t?.duplicate_of ? 'review' : 'confirmed', now, ch.id, uid(c), ch.from);
  }));
  await addWrites(c.env, changed * 6);
  return c.json({ changed, next });
});

// ---- Impostazioni dell'account ----

catalogApi.get('/settings', async (c) => {
  const a = await accountInfo(c.env.DB, uid(c));
  return c.json({ timezone: a.timezone, recovery_created_at: a.recovery_created_at, display_currency: a.display_currency, theme: a.theme, home_layout: a.home_layout, home_layout_v: a.home_layout_v, features: a.features, income_plan: a.income_plan });
});

/** Valute in cui si possono vedere totali e saldi (Impostazioni). */
export const DISPLAY_CURRENCIES = ['EUR', 'USD', 'AED', 'PHP', 'IDR', 'SGD', 'CNY', 'THB'];
/** Schede possibili della Home (src/pages/Home.tsx). */
export const HOME_WIDGETS = ['hero', 'alerts', 'week', 'budget', 'review', 'recurring', 'forecast', 'accounts', 'cashflow', 'balance', 'top', 'cards', 'recent'];

catalogApi.put('/settings', async (c) => {
  const b = await body<{ timezone?: string; display_currency?: string; theme?: string; home_layout?: string[] | null; features?: Record<string, boolean>; dismiss_alerts?: string[]; income_plan?: unknown }>(c);
  const db = c.env.DB;
  if (b.timezone !== undefined) {
    if (!isValidTimeZone(b.timezone)) bad('Fuso orario non valido');
    await db.prepare('UPDATE users SET timezone = ? WHERE id = ?').bind(b.timezone, uid(c)).run();
  }
  if (b.display_currency !== undefined) {
    if (!DISPLAY_CURRENCIES.includes(b.display_currency)) bad('Valuta non disponibile');
    await db.prepare('UPDATE users SET display_currency = ? WHERE id = ?').bind(b.display_currency, uid(c)).run();
  }
  if (b.theme !== undefined) {
    if (!isTheme(b.theme)) bad('Tema non valido');
    await db.prepare('UPDATE users SET theme = ? WHERE id = ?').bind(b.theme, uid(c)).run();
  }
  if (b.home_layout !== undefined) {
    const ok = b.home_layout === null || (Array.isArray(b.home_layout) && b.home_layout.length <= 20 && b.home_layout.every((k) => typeof k === 'string'));
    if (!ok) bad('Disposizione della Home non valida');
    // Schede tolte nel frattempo (es. "capture", passata nelle impostazioni) si scartano senza errore.
    const keep = b.home_layout ? [...new Set(b.home_layout)].filter((k) => HOME_WIDGETS.includes(k)) : null;
    // Una disposizione scritta da un'app aggiornata è già della versione 3: gli altri telefoni non la rimigrano (caso 145).
    await db.prepare('UPDATE users SET home_layout = ?, home_layout_v = 3 WHERE id = ?').bind(keep ? JSON.stringify(keep) : null, uid(c)).run();
  }
  if (b.features !== undefined) {
    if (!b.features || typeof b.features !== 'object') bad('Funzioni non valide');
    // Ogni funzione si scrive da sola nel JSON salvato, nella stessa istruzione: due modifiche insieme a funzioni
    // diverse non si sovrascrivono (caso 139: prima si rileggeva tutto, si cambiava e si riscriveva).
    const set = Object.entries(b.features).filter(([k, v]) => k in FEATURE_DEFAULTS && typeof v === 'boolean');
    if (set.length) {
      const expr = set.reduce((e) => `json_set(${e}, ?, json(?))`, "COALESCE(CASE WHEN json_valid(features) THEN features END, '{}')");
      await db.prepare(`UPDATE users SET features = ${expr} WHERE id = ?`).bind(...set.flatMap(([k, v]) => [`$.${k}`, v ? 'true' : 'false']), uid(c)).run();
    }
  }
  if (b.income_plan !== undefined) {
    // Piano della Ripartizione del reddito: null torna al piano consigliato; i movimenti non si toccano.
    if (b.income_plan === null) await db.prepare('UPDATE users SET income_plan = NULL WHERE id = ? AND income_plan IS NOT NULL').bind(uid(c)).run();
    else {
      const plan = checkPlan(b.income_plan);
      if (typeof plan === 'string') bad(plan);
      await db.prepare('UPDATE users SET income_plan = ? WHERE id = ?').bind(JSON.stringify({ ...plan, updated_at: nowIso() }), uid(c)).run();
    }
  }
  if (b.dismiss_alerts !== undefined) {
    // Avvisi chiusi con la X nella Home: si aggiungono a quelli già chiusi (anche da altri telefoni), mai sostituiti.
    const ids = b.dismiss_alerts;
    if (!Array.isArray(ids) || !ids.length || ids.length > 50 || !ids.every((k) => typeof k === 'string' && k.length > 0 && k.length <= 200)) bad('Avvisi non validi');
    // Due X toccate di seguito arrivano insieme: si scrive solo se l'elenco letto è ancora quello, altrimenti si rilegge.
    for (let i = 0; i < 5; i++) {
      const row = await db.prepare('SELECT dismissed_alerts FROM users WHERE id = ?').bind(uid(c)).first<{ dismissed_alerts: string | null }>();
      const before = row?.dismissed_alerts ?? null;
      const next = JSON.stringify(addDismissed(stringList(before), ids));
      if (next === before) break;
      const done = await db.prepare('UPDATE users SET dismissed_alerts = ?1 WHERE id = ?2 AND dismissed_alerts IS ?3 RETURNING 1').bind(next, uid(c), before).all();
      if (done.results.length) break;
    }
  }
  return c.json({ ok: true });
});
