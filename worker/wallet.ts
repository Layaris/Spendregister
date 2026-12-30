// Import da Wallet by BudgetBakers con l'API REST ufficiale (serve Wallet Premium).
// La chiave arriva dal browser a ogni richiesta e va solo a Wallet: non si salva e non si scrive nei log.
// Wallet non accetta chiamate dirette dal browser (niente CORS), per questo passa da qui.
// Tutto lavora a pagine guidate dal browser (limite di CPU): prepara → crea conti → pagine di movimenti → allinea saldi.
import { Hono } from 'hono';
import { isDay, isInstant, shiftDay, zonedIso } from '../shared/time';
import {
  skipWalletRecord, suggestAccount, walletAmounts, walletCategoryCandidates,
  type WalletAccount, type WalletCategory, type WalletLabel, type WalletRecord,
} from '../shared/wallet';
import { categoryFromKeywords } from '../shared/keywords';
import { getEurRate } from './fx';
import { bad, body, codesOf, getTimeZone, groupsOf, HttpError, newId, nowIso, placeholders, uid, utcToday, type AppContext, type AppEnv, type Env } from './lib';
import { seedId } from './seed';
import { convertToEur, FX_MISSING, orphanReason, reasonList } from './transactions';
import { WALLET_CHANGED } from '../shared/review';
import { accountBalances, incompleteBalance } from './catalog';
import { addWrites, checkWrites, ROWS_PER_ROW_CHANGE, ROWS_PER_TX, ROWS_PER_TX_DELETE, ROWS_PER_TX_UPDATE } from './quota';

export const walletApi = new Hono<AppEnv>();

const DEFAULT_API = 'https://rest.budgetbakers.com/wallet/v1/api';
/** Al posto del conto di una riga divisa le cui quote stanno su conti diversi: non è uguale a nessun conto di Wallet. */
const MIXED_ACCOUNTS = '\u0000conti diversi';
const PAGE = 100;
const OVERLAP = 10;
/** Inizio della storia: senza un limite Wallet restituisce solo gli ultimi 3 mesi. */
const SINCE = '1990-01-01';

class RetryLater extends Error {
  constructor(public seconds: number) { super('limite'); }
}

function checkToken(t: unknown): string {
  if (typeof t !== 'string' || t.trim().length < 8 || t.length > 4000) bad('Incolla la chiave di Wallet (REST API)');
  return t.trim();
}

async function wallet<T>(env: Env, token: string, path: string, params: Record<string, string | number> = {}): Promise<T> {
  const url = new URL(`${env.WALLET_API ?? DEFAULT_API}${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.append(k, String(v));
  // Wallet irraggiungibile, muto o con una risposta tagliata a metà: si dice, invece di «Errore interno» (30 dic 2026).
  // Mai un 5xx per colpa di Wallet: l'app lo legge come «Server non raggiungibile» e mostrava l'avviso sopra ogni pagina.
  const lost = () => { throw new HttpError(424, 'Wallet non risponde. Riprova più tardi.'); };
  const res: Response = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: AbortSignal.timeout(30_000) }).catch(lost);
  if (res.ok) return (await res.json().catch(lost)) as T;
  if (res.status === 429) throw new RetryLater(Math.min(Number(res.headers.get('Retry-After')) || 60, 3600));
  if (res.status === 401 || res.status === 404) throw new HttpError(400, 'La chiave di Wallet non è valida o è scaduta: creane una nuova su web.budgetbakers.com, Impostazioni › REST API.');
  if (res.status === 403) throw new HttpError(400, 'Wallet non dà accesso con questa chiave: l’API è solo per Wallet Premium.');
  if (res.status === 409) throw new HttpError(424, 'Wallet sta ancora preparando i tuoi dati (prima volta con la chiave): riprova tra qualche minuto.');
  throw new HttpError(424, `Wallet non risponde come previsto (codice ${res.status}). Riprova più tardi.`);
}

/** Tutte le pagine di una lista breve (conti, categorie, etichette). */
async function all<T>(env: Env, token: string, path: string, key: string): Promise<T[]> {
  const out: T[] = [];
  let offset = 0;
  for (let i = 0; i < 10; i++) {
    const r = await wallet<Record<string, unknown> & { nextOffset?: number }>(env, token, path, { limit: 200, offset });
    out.push(...((r[key] as T[]) ?? []));
    if (r.nextOffset == null) break;
    offset = r.nextOffset;
  }
  return out;
}

const nextDay = (d: string) => shiftDay(d, 1);
// Wallet confronta le date in UTC: si chiede fino al giorno dopo e la pagina scarta nel fuso del bilancio (caso 100).
const range = (before?: string | null) => (isDay(before) ? [`gte.${SINCE}`, `lt.${nextDay(before)}`] : [`gte.${SINCE}`]);

/** Chiave di un'etichetta: maiuscole e accenti di ogni lingua (caso 101 e 128). */
export const labelKey = (s: string) => s.trim().toLocaleLowerCase('it');

async function records(env: Env, token: string, extra: Record<string, string | number>, before?: string | null) {
  const url = new URL(`${env.WALLET_API ?? DEFAULT_API}/records`);
  for (const [k, v] of Object.entries(extra)) url.searchParams.append(k, String(v));
  for (const f of range(before)) url.searchParams.append('recordDate', f);
  return wallet<{ records?: WalletRecord[]; nextOffset?: number; total?: number }>(env, token, `/records${url.search}`);
}

const fail = (c: AppContext, e: unknown) => {
  if (e instanceof RetryLater) return c.json({ retry_after: e.seconds });
  throw e;
};

/** 1. Legge conti, categorie, etichette e quanti movimenti ci sono; propone dove mettere ognuno. */
walletApi.post('/prepare', async (c) => {
  const b = await body<{ token?: string }>(c);
  const token = checkToken(b.token);
  const db = c.env.DB;
  const u = uid(c);
  try {
    const [accounts, categories, labels, count, oldest] = await Promise.all([
      all<WalletAccount>(c.env, token, '/accounts', 'accounts'),
      all<WalletCategory>(c.env, token, '/categories', 'categories'),
      all<WalletLabel>(c.env, token, '/labels', 'labels'),
      records(c.env, token, { limit: 1, withTotal: 'true' }),
      records(c.env, token, { limit: 1, sortBy: '+recordDate' }),
    ]);
    const [ours, cats, ledgy] = await Promise.all([
      db.prepare('SELECT id, name, currency, external_id FROM accounts WHERE user_id = ? AND archived = 0').bind(u).all<{ id: string; name: string; currency: string; external_id: string | null }>(),
      db.prepare('SELECT id, name, kind, archived, external_id FROM categories WHERE user_id = ?').bind(u).all<{ id: string; name: string; kind: string; archived: number; external_id: string | null }>(),
      // `wallet`: quanti di quei movimenti vengono da un'importazione da Wallet. Se vengono tutti da lì, il filtro «fino
      // al primo movimento» non va proposto: sarebbe la ripresa di un'importazione interrotta e lascerebbe fuori le
      // pagine mancanti (S10, audit del 12 dic di Codex). Mai `LIKE` con un codice esterno: `instr` (regola del 7 dic).
      // Le quote di una riga di Wallet divisa a mano non hanno il codice di Wallet ma vengono da lì (`source`): contate
      // come movimenti propri, il filtro proposto si fermava al loro giorno e le spese dopo non entravano più, con la
      // differenza messa nell'apertura del conto (audit del 19 dic 2026, S17).
      db.prepare("SELECT COUNT(*) AS n, MIN(substr(occurred_at, 1, 10)) AS first, SUM(CASE WHEN instr(COALESCE(external_id, ''), 'wallet:') = 1 THEN 1 ELSE 0 END) AS wallet, MIN(CASE WHEN instr(COALESCE(external_id, ''), 'wallet:') = 1 OR (source = 'wallet' AND split_group IS NOT NULL) THEN NULL ELSE substr(occurred_at, 1, 10) END) AS first_own FROM transactions WHERE user_id = ? AND deleted_at IS NULL").bind(u).first<{ n: number; first: string | null; wallet: number | null; first_own: string | null }>(),
    ]);
    const lower = (s: string) => s.trim().toLowerCase();
    // Categoria iniziale attiva per nome di base: prima quella col suffisso dell'account, poi quella arrivata da un altro
    // profilo (backup, dati dell'ospite), che ha un altro suffisso.
    const activeIds = cats.results.filter((x) => !x.archived).map((x) => x.id).sort();
    const active = new Set(activeIds);
    const seedOf = (base: string) => (active.has(seedId(base, u)) ? seedId(base, u) : activeIds.find((id) => id.startsWith(`${base}~`)));
    return c.json({
      total: count.total ?? count.records?.length ?? 0,
      first: oldest.records?.[0]?.recordDate?.slice(0, 10) ?? null,
      // `first_own`: il primo movimento che NON viene da Wallet. È lui il confine del filtro «fino al»: i movimenti già
      // importati da Wallet non si sovrappongono (stesso `external_id`, il server li salta), quindi partire dal primo
      // movimento in assoluto tagliava fuori le pagine mancanti di un'importazione interrotta (audit del 13 dic, blocco 11).
      ledgy: { count: ledgy?.n ?? 0, first: ledgy?.first ?? null, wallet: ledgy?.wallet ?? 0, first_own: ledgy?.first_own ?? null },
      accounts: accounts.map((a) => ({
        id: a.id, name: a.name, currency: (a.currencyCode ?? a.balance?.currencyCode ?? 'EUR').toUpperCase(), type: a.accountType ?? 'General',
        archived: !!a.archived, balance: a.balance?.currentBalance ?? null,
        // Un conto con lo stesso nome si propone solo se ha anche la stessa valuta e non è già di un altro conto di Wallet.
        // Un conto può raccogliere più conti di Wallet: i codici stanno uno dopo l'altro, separati da spazi (caso 294).
        suggest: suggestAccount({ id: a.id, name: a.name, currency: (a.currencyCode ?? a.balance?.currencyCode ?? 'EUR').toUpperCase() }, ours.results),
      })),
      categories: categories.map((w) => ({
        id: w.id, name: w.name, parent: w.parentName ?? null, group: w.group?.name ?? null,
        suggest: cats.results.find((x) => x.external_id === `wallet:${w.id}` && !x.archived)?.id
          ?? (w.customCategory ? cats.results.find((x) => !x.archived && lower(x.name) === lower(w.name))?.id : undefined)
          ?? walletCategoryCandidates(w, categoryFromKeywords).map((base) => seedOf(base)).find((id): id is string => !!id) ?? null,
      })),
      labels: labels.filter((l) => !l.archived).map((l) => l.name),
    });
  } catch (e) {
    return fail(c, e);
  }
});

const TYPES: Record<string, string> = { Cash: 'cash', CreditCard: 'card', CurrentAccount: 'bank', SavingAccount: 'savings', Investment: 'investment', Loan: 'loan', Mortgage: 'loan' };

/** 2. Crea i conti nuovi (e le etichette) e restituisce la corrispondenza Wallet → Ledgy dei conti. */
walletApi.post('/start', async (c) => {
  const startedAt = nowIso();
  const b = await body<{ accounts?: Array<{ id: string; name: string; currency: string; type?: string; target: string }>; labels?: string[] }>(c);
  if ((b.accounts != null && !Array.isArray(b.accounts)) || (b.labels != null && !Array.isArray(b.labels))) bad('Conti o etichette non validi');
  const db = c.env.DB;
  const u = uid(c);
  const map: Record<string, string> = {};
  const stmts: D1PreparedStatement[] = [];
  // I conti si leggono in una volta sola, prima e dopo le scritture: con due letture per conto un archivio da 25 conti
  // superava le 50 chiamate a D1 che il piano gratuito concede a una richiesta (22 dic 2026).
  type Acc = { id: string; name: string; archived: number; position: number; external_id: string | null };
  const readAccounts = async () => (await db.prepare('SELECT id, name, archived, position, external_id FROM accounts WHERE user_id = ? ORDER BY archived, created_at').bind(u).all<Acc>()).results;
  /** Il conto legato a quel conto di Wallet: prima gli attivi, poi il più vecchio. */
  const holderOf = (list: Acc[], wid: string) => list.find((x) => codesOf(x.external_id).includes(`wallet:${wid}`));
  const before = await readAccounts();
  const pos = Math.max(0, ...before.map((x) => x.position));
  let i = 0;
  const created: string[] = [];
  const links: [string, string, string][] = [];
  // Tutti i conti scelti (caso 102: dal 201° le spese restavano senza conto).
  for (const a of (b.accounts ?? []).slice(0, 2000)) {
    if (!a?.id || a.target === 'skip') continue;
    if (a.target === 'new') {
      const existing = holderOf(before, a.id);
      if (existing && !existing.archived) { map[a.id] = existing.id; continue; }
      // «Conto nuovo» scelto esplicitamente e il conto di prima è archiviato: si crea davvero un conto attivo e il
      // collegamento con Wallet passa a lui (caso 228: le spese finivano nel conto archiviato).
      if (existing) stmts.push(db.prepare("UPDATE accounts SET external_id = NULLIF(TRIM(REPLACE(' ' || external_id || ' ', ?, ' ')), '') WHERE id = ? AND user_id = ?").bind(` wallet:${a.id} `, existing.id, u));
      const id = newId('acc');
      const cur = /^[A-Z]{3}$/.test(a.currency ?? '') ? a.currency : 'EUR';
      // Due schede che importano insieme: un conto solo per lo stesso conto Wallet, controllato nella scrittura (caso 246).
      stmts.push(db.prepare(`INSERT INTO accounts (id, user_id, name, type, currency, initial_balance, position, external_id, created_at) SELECT ?, ?, ?, ?, ?, 0, ?, ?, ?
          WHERE NOT EXISTS (SELECT 1 FROM accounts WHERE user_id = ? AND instr(' ' || COALESCE(external_id, '') || ' ', ?) > 0 AND archived = 0)`)
        .bind(id, u, String(a.name || 'Conto Wallet').slice(0, 80), TYPES[a.type ?? ''] ?? 'general', cur, pos + ++i, `wallet:${a.id}`, nowIso(), u, ` wallet:${a.id} `));
      map[a.id] = id;
      created.push(a.id);
    } else {
      const own = before.find((x) => x.id === a.target);
      if (!own) bad('Conto non trovato');
      map[a.id] = own.id;
      // Si ricorda l'abbinamento: la prossima importazione propone lo stesso conto invece di crearne uno nuovo (caso 200).
      // Anche se il conto ne ha già uno: due conti di Wallet nello stesso conto si ricordano entrambi (caso 294).
      const linked = holderOf(before, a.id);
      // Il conto di Wallet è già importato in un altro conto attivo: spostarlo qui lascerebbe là movimenti e saldo e
      // l'allineamento conterebbe i soldi due volte (caso 312). Si chiede prima una scelta, senza toccare niente.
      if (linked && linked.id !== own.id && !linked.archived) {
        throw new HttpError(409, `«${a.name || 'Un conto di Wallet'}» è già importato in «${linked.name}». Scegli «${linked.name}» per aggiornarlo, oppure archivia «${linked.name}» prima di importarlo in un altro conto.`);
      }
      if (linked?.archived) stmts.push(db.prepare("UPDATE accounts SET external_id = NULLIF(TRIM(REPLACE(' ' || external_id || ' ', ?, ' ')), '') WHERE id = ? AND user_id = ?").bind(` wallet:${a.id} `, linked.id, u));
      if (!linked || linked.archived) {
        // Il controllo qui sopra legge e questa riga scrive: due schede che importano insieme lo stesso conto di Wallet
        // in due conti diversi passavano tutte e due e i soldi finivano doppi (S5, audit del 12 dic di Codex). Il
        // collegamento si scrive solo se nessun altro conto attivo ce l'ha già, e dopo si controlla chi l'ha preso.
        stmts.push(db.prepare(`UPDATE accounts SET external_id = TRIM(COALESCE(external_id, '') || ' ' || ?1) WHERE id = ?2 AND user_id = ?3
            AND NOT EXISTS (SELECT 1 FROM accounts x WHERE x.user_id = ?3 AND x.id <> ?2 AND x.archived = 0 AND instr(' ' || COALESCE(x.external_id, '') || ' ', ?4) > 0)`)
          .bind(`wallet:${a.id}`, own.id, u, ` wallet:${a.id} `));
        links.push([a.id, own.id, a.name || 'Un conto di Wallet']);
      }
    }
  }
  // Nomi confrontati con le regole di JavaScript anche per le lettere accentate (caso 101: "CAFFÈ").
  const have = new Set((await db.prepare('SELECT name FROM labels WHERE user_id = ?').bind(u).all<{ name: string }>()).results.map((r) => labelKey(r.name)));
  for (const name of [...new Set((b.labels ?? []).map((l) => String(l).trim().slice(0, 60)).filter(Boolean))].slice(0, 500)) {
    if (have.has(labelKey(name))) continue;
    have.add(labelKey(name));
    stmts.push(db.prepare('INSERT INTO labels (id, user_id, name) VALUES (?, ?, ?)').bind(newId('lab'), u, name));
  }
  if (stmts.length) await db.batch(stmts);
  const after = links.length || created.length ? (await readAccounts()).filter((x) => !x.archived) : [];
  for (const [wid, accId, name] of links) {
    const holder = holderOf(after, wid);
    if (holder && holder.id !== accId) {
      throw new HttpError(409, `«${name}» è già importato in «${holder.name}». Scegli «${holder.name}» per aggiornarlo, oppure archivia «${holder.name}» prima di importarlo in un altro conto.`);
    }
  }
  for (const wid of created) {
    const row = holderOf(after, wid);
    if (row) map[wid] = row.id;
  }
  return c.json({ accounts: map, started_at: startedAt });
});

/** 3. Una pagina di movimenti (100): già importati (stesso id di Wallet) si saltano. */
walletApi.post('/page', async (c) => {
  const b = await body<{ token?: string; offset?: number; accounts?: Record<string, string>; categories?: Record<string, string>; before?: string | null; since?: string | null }>(c);
  const token = checkToken(b.token);
  const db = c.env.DB;
  const u = uid(c);
  const offset = Math.max(0, Math.floor(Number(b.offset) || 0));
  let page: { records?: WalletRecord[]; nextOffset?: number; total?: number };
  try {
    page = await records(c.env, token, { limit: PAGE, offset, sortBy: '+recordDate', convertTo: 'EUR', withTotal: 'true' }, b.before);
  } catch (e) {
    return fail(c, e);
  }
  const tz = await getTimeZone(db, u);
  const accounts = b.accounts ?? {};
  const categories = b.categories ?? {};
  // Solo id che appartengono all'account.
  const [ownAcc, ownCat, labs] = await Promise.all([
    db.prepare('SELECT id FROM accounts WHERE user_id = ?').bind(u).all<{ id: string }>(),
    db.prepare('SELECT id, kind FROM categories WHERE user_id = ?').bind(u).all<{ id: string; kind: string }>(),
    db.prepare('SELECT id, name FROM labels WHERE user_id = ?').bind(u).all<{ id: string; name: string }>(),
  ]);
  const accOk = new Set(ownAcc.results.map((r) => r.id));
  // Categoria dell'account e del tipo del movimento: in Wallet un rimborso può stare nella categoria della spesa, qui
  // un'entrata in una categoria di spesa no (resta senza categoria, e non la insegna alle entrate dopo).
  const catKind = new Map(ownCat.results.map((r) => [r.id, r.kind]));
  const labelId = new Map(labs.results.map((l) => [labelKey(l.name), l.id]));
  // Già importati (stesso id di Wallet): si riconoscono prima di stimare le scritture (caso 103).
  const ext = (page.records ?? []).map((r) => `wallet:${r.id}`);
  const seen = new Set<string>();
  // Importati in questa stessa importazione (tornando indietro di una pagina o rileggendo Wallet cambiato): non sono
  // movimenti «che c'erano già» (caso 313: su un profilo vuoto ne dichiarava 90).
  const thisRun = new Set<string>();
  const since = typeof b.since === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(b.since) ? b.since : null;
  // Righe già scritte da questa importazione: se Wallet le ha cambiate fra una pagina e l'altra si aggiornano (S11).
  type MineRow = { id: string; type: string; amount: number | null; currency: string; amount_eur: number | null; occurred_at: string; account_id: string | null; transfer_group: string | null; review_reason: string | null };
  const mineRows = new Map<string, MineRow>();
  /** Righe di questa importazione divise a mano: si confrontano con Wallet, ma non si riscrivono. */
  const splitRows = new Map<string, MineRow>();
  for (const part of groupsOf(ext)) {
    for (const r of (await db.prepare(`SELECT id, external_id, created_at, type, amount, currency, amount_eur, occurred_at, account_id, transfer_group, review_reason, split_group FROM transactions WHERE user_id = ? AND external_id IN (${placeholders(part)})`).bind(u, ...part)
      .all<{ id: string; external_id: string; created_at: string; type: string; amount: number; currency: string; amount_eur: number; occurred_at: string; account_id: string | null; transfer_group: string | null; review_reason: string | null; split_group: string | null }>()).results) {
      seen.add(r.external_id);
      if (since && r.created_at >= since) {
        thisRun.add(r.external_id);
        const row = { id: r.id, type: r.type, amount: r.amount, currency: r.currency, amount_eur: r.amount_eur, occurred_at: r.occurred_at, account_id: r.account_id, transfer_group: r.transfer_group, review_reason: r.review_reason };
        // Le righe divise a mano stanno a parte: la divisione e' lavoro dell'utente e non si riscrive, ma un cambiamento
        // in Wallet non puo' nemmeno sparire in silenzio (audit del 18 dic 2026).
        if (r.split_group) splitRows.set(r.external_id, row); else mineRows.set(r.external_id, row);
      }
    }
  }
  // Una riga divisa vale per il totale delle sue quote, non per la prima: divisa 50+50 e corretta in Wallet a 50, la
  // prima quota era uguale al nuovo importo e il conflitto non si vedeva (la differenza finiva nell'apertura del conto);
  // divisa 60+40 con Wallet invariato, la prima quota non era i 100 di Wallet e il conflitto era falso (audit del 19 dic
  // 2026). Con quote in valute diverse il totale in valuta non esiste: si confrontano tipo, data e conto.
  for (const part of groupsOf([...splitRows.values()].map((r) => r.id))) {
    // Una quota spostata su un altro conto: per Wallet la spesa è tutta su un conto, qui no. Vale come un conto diverso,
    // se no l'allineamento metteva la differenza nelle aperture dei due conti (audit del 19 dic 2026, S15: −30 e +30).
    for (const g of (await db.prepare(`SELECT split_group AS g, SUM(amount) AS amount, SUM(amount_eur) AS amount_eur, MIN(currency) = MAX(currency) AS one,
          MIN(COALESCE(account_id, '')) = MAX(COALESCE(account_id, '')) AS same_account
        FROM transactions INDEXED BY tx_split WHERE split_group IN (${placeholders(part)}) AND user_id = ? AND deleted_at IS NULL GROUP BY split_group`).bind(...part, u)
      .all<{ g: string; amount: number; amount_eur: number; one: number; same_account: number }>()).results) {
      for (const row of splitRows.values()) {
        if (row.id === g.g) Object.assign(row, { amount: g.one ? g.amount : null, amount_eur: g.one ? g.amount_eur : null, ...(g.same_account ? {} : { account_id: MIXED_ACCOUNTS }) });
      }
    }
  }
  const now = nowIso();
  // Righe di questa importazione che la lettura di adesso non considera più sue (conto non più importato): la pulizia
  // finale le toglie, ma contano fra le righe viste.
  const dropped = new Set<string>();
  const stmts: D1PreparedStatement[] = [];
  const isTx: boolean[] = [];
  const txWallet: Array<string | null> = [];
  let skipped = 0;
  let unmapped = 0;
  let alreadyKnown = 0;
  let firstNew = false;
  // Righe cambiate in Wallet e riscritte: costano come una modifica di movimento, non come una riga qualsiasi.
  let updCount = 0;
  // Righe cambiate in Wallet che qui sono state divise a mano: non si riscrivono, si segnalano. Le quote restano come
  // l'utente le ha fatte e il movimento va fra quelli da rivedere, con il motivo: senza, la modifica spariva e la
  // differenza finiva nel saldo iniziale del conto (audit del 18 dic).
  let conflicts = 0;
  // Conti di Ledgy dove Wallet dice che sta una riga in conflitto: nemmeno loro si allineano (S14: la spesa divisa
  // spostata in Wallet su un altro conto lasciava il primo fermo e dava al secondo un'apertura di −80 €).
  const conflictAccounts = new Set<string>();
  const conflict = (row: MineRow, walletAccount?: string | null) => {
    conflicts++;
    if (walletAccount) conflictAccounts.add(walletAccount);
    if (reasonList(row.review_reason).includes(WALLET_CHANGED)) return;
    stmts.push(db.prepare("UPDATE transactions SET status = 'review', review_reason = ?, updated_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL")
      .bind([...reasonList(row.review_reason), WALLET_CHANGED].join(' \u00b7 '), now, row.id, u));
    isTx.push(false);
    txWallet.push(null);
    updCount++;
  };
  for (const [i, r] of (page.records ?? []).entries()) {
    // I primi della pagina sono il ripasso di quella prima (OVERLAP): se già importati non si contano di nuovo.
    const reread = offset > 0 && i < OVERLAP;
    const acc = r.accountId ? accounts[r.accountId] : undefined;
    // Il conto su cui scrivere: solo uno di questo account.
    const ownAccount = acc && accOk.has(acc) ? acc : null;
    // Una data che non si legge salta la riga, non l'intera pagina (prima `toISOString` falliva: errore del server). Anche
    // un giorno che non esiste («31 febbraio»): `Date.parse` lo accettava e la spesa finiva al 3 marzo.
    if (skipWalletRecord(r) || acc === 'skip' || !r.amount || !isInstant(r.recordDate)) {
      // Spostata in Wallet su un conto che l'utente non importa: la riga che questa importazione aveva scritto nel conto
      // di prima non si tiene, altrimenti restava lì per sempre (audit del 13 dic, blocco 12).
      if (acc === 'skip' && mineRows.has(`wallet:${r.id}`)) dropped.add(r.id);
      // La stessa riga, ma divisa a mano: non si toglie (le quote sono dell'utente) e non resta lì in silenzio.
      else if (acc === 'skip' && splitRows.has(`wallet:${r.id}`)) conflict(splitRows.get(`wallet:${r.id}`)!);
      skipped++;
      continue;
    }
    // Un conto di Wallet senza corrispondenza: la spesa non diventa "senza conto" in silenzio, si salta e si dice.
    if (r.accountId && !acc) { unmapped++; continue; }
    const occurred = zonedIso(new Date(r.recordDate), tz);
    // "Fino al giorno X" nel fuso del bilancio: il giorno X è escluso per intero (caso 100).
    if (b.before && occurred.slice(0, 10) >= b.before) {
      // Spostata in Wallet oltre il limite scelto dopo che questa importazione l'aveva già presa: non si tiene (il
      // movimento che l'utente ha già per quei giorni è lo stesso), come per un conto non più importato. Prima restava,
      // e con la spesa scritta a mano erano due (audit del 19 dic 2026, S13).
      if (mineRows.has(`wallet:${r.id}`)) dropped.add(r.id);
      else if (splitRows.has(`wallet:${r.id}`)) conflict(splitRows.get(`wallet:${r.id}`)!);
      skipped++;
      continue;
    }
    if (seen.has(`wallet:${r.id}`)) {
      if (!reread && !thisRun.has(`wallet:${r.id}`)) alreadyKnown++;
      // Riga che questa importazione ha scritto e che in Wallet è cambiata nel frattempo (prezzo o data): si aggiorna,
      // altrimenti lo storico teneva il vecchio prezzo per sempre (S11, audit del 12 dic di Codex). Solo le righe di
      // questa importazione e non divise: le correzioni a mano e le importazioni di prima restano come sono.
      const old = mineRows.get(`wallet:${r.id}`);
      const divisa = old ? null : splitRows.get(`wallet:${r.id}`);
      const ref = old ?? divisa;
      const a = ref ? walletAmounts(r) : null;
      const when = ref ? zonedIso(new Date(r.recordDate), tz) : null;
      // Anche il solo controvalore in euro corretto in Wallet (stesso importo in valuta, cambio diverso) è un cambiamento:
      // prima la riga teneva per sempre il vecchio controvalore, e con lui euro, statistiche e budget (audit del 13 dic,
      // blocco 12). Si guarda solo il controvalore che Wallet dichiara: quello ricavato dai cambi di Ledgy è già il nostro.
      if (ref && a && when && (a.type !== ref.type || (ref.amount != null && (a.amount !== ref.amount || a.currency !== ref.currency)) || when !== ref.occurred_at
        || (a.amount_eur != null && ref.amount_eur != null && a.amount_eur !== ref.amount_eur) || ownAccount !== ref.account_id
        // Anche il codice del giroconto: in Wallet due accrediti possono scambiarsi la coppia senza che cambi nient'altro,
        // e la riga restava legata al lato sbagliato — eliminandone uno spariva l'accredito di un altro giroconto
        // (audit del 13 dic, blocco 13).
        || (r.transfer?.transferId ?? null) !== ref.transfer_group)) {
        if (divisa) { conflict(divisa, acc); continue; }
        const old = ref as MineRow & { amount: number; amount_eur: number };
        const nfx = a.amount_eur != null
          ? { amount_eur: a.amount_eur, fx_rate: a.currency === 'EUR' ? 1 : a.fx_rate ?? (a.amount ? a.amount_eur / a.amount : null), fx_date: when.slice(0, 10) as string | null }
          : await convertToEur(db, a.amount, a.currency, when);
        // Il tipo si riscrive come il resto: in Wallet una spesa può diventare un'entrata (un rimborso corretto a mano) e
        // la riga restava `expense` con l'importo positivo e la categoria di spesa, cioè lo stato che `checkKind` vieta
        // ovunque. Quando il tipo cambia la categoria non vale più (come nell'INSERT, che la scrive solo se è del tipo
        // giusto): si toglie, insieme alla natura che ne viene.
        const kindChanged = a.type !== old.type;
        // La categoria si rifà come nell'INSERT: l'abbinamento scelto dall'utente vale anche per il tipo nuovo, se è di
        // quel tipo. Azzerarla e basta toglieva in silenzio una categoria che una riga importata da zero avrebbe avuto.
        const upCat = a.type !== 'transfer' && r.category?.id ? categories[r.category.id] : undefined;
        const upChosen = upCat && catKind.get(upCat) === a.type ? upCat : null;
        const setCat = !kindChanged ? ''
          : upChosen ? `, category_id = ?, nature = (SELECT COALESCE(c.nature, p.nature) FROM categories c
              LEFT JOIN categories p ON p.id = c.parent_id AND p.user_id = c.user_id WHERE c.id = ? AND c.user_id = ?)`
            : ', category_id = NULL, nature = NULL';
        // Stato e motivi come nell'INSERT, ma toccando solo «Cambio non disponibile»: una riga che perde il cambio deve
        // comparire in Da rivedere, una che lo riacquista deve uscirne, e gli altri motivi restano.
        const reasons = reasonList(old.review_reason).filter((x) => !x.startsWith(FX_MISSING));
        if (!nfx) reasons.push(FX_MISSING);
        const reason = reasons.join(' · ') || null;
        // Anche il gruppo del giroconto viene dal record, come nell'INSERT: in Wallet un movimento si lega o si slega da
        // un giroconto senza cambiare importo, e la riga restava con tipo e gruppo in disaccordo — una spesa con un
        // `transfer_group`, che l'eliminazione segue per togliere «l'altro lato», o un giroconto senza nessun altro lato.
        // Anche il conto viene dal record: in Wallet un movimento si sposta da un conto all'altro e la riga restava nel
        // conto di prima, con i due saldi sbagliati (audit del 13 dic, blocco 12).
        stmts.push(db.prepare(`UPDATE transactions SET type = ?, amount = ?, currency = ?, amount_eur = ?, fx_rate = ?, fx_date = ?, occurred_at = ?, occurred_utc = ?,
            account_id = ?, transfer_group = ?, status = ?, review_reason = ?${setCat}, updated_at = ?
            WHERE id = ? AND user_id = ? AND source = 'wallet' AND deleted_at IS NULL AND split_group IS NULL`)
          .bind(a.type, a.amount, a.currency, nfx?.amount_eur ?? 0, nfx?.fx_rate ?? null, nfx?.fx_date ?? null, when, new Date(r.recordDate).toISOString(),
            ownAccount, r.transfer?.transferId ?? null, reason ? 'review' : 'confirmed', reason,
            ...(kindChanged && upChosen ? [upChosen, upChosen, u] : []), now, old.id, u));
        isTx.push(false);
        txWallet.push(null);
        updCount++;
      } else if (divisa && reasonList(divisa.review_reason).includes(WALLET_CHANGED)) {
        // Le quote sono state sistemate e adesso tornano con Wallet: il conflitto si chiude da sé alla rilettura.
        const rest = reasonList(divisa.review_reason).filter((x) => x !== WALLET_CHANGED);
        stmts.push(db.prepare('UPDATE transactions SET status = ?, review_reason = ?, updated_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL')
          .bind(rest.length ? 'review' : 'confirmed', rest.join(' \u00b7 ') || null, now, divisa.id, u));
        isTx.push(false);
        txWallet.push(null);
        updCount++;
      }
      continue;
    }
    // Il primo della pagina dovrebbe essere uno già letto (sovrapposizione): se è da importare, in Wallet sono spariti
    // più movimenti della sovrapposizione e qualcuno prima di lui può essere stato saltato (caso 293).
    if (i === 0 && offset > 0) firstNew = true;
    const amt = walletAmounts(r);
    // Il controvalore dato da Wallet porta il suo cambio (euro / importo): niente tasso vuoto (caso 175).
    const fx = amt.amount_eur != null
      ? { amount_eur: amt.amount_eur, fx_rate: amt.currency === 'EUR' ? 1 : amt.fx_rate ?? (amt.amount ? amt.amount_eur / amt.amount : null), fx_date: occurred.slice(0, 10) as string | null }
      : await convertToEur(db, amt.amount, amt.currency, occurred);
    const cat = amt.type !== 'transfer' && r.category?.id ? categories[r.category.id] : undefined;
    // Natura dalla categoria, come negli altri percorsi (audit dell'8 dic sera, A7: gli anni importati finivano in «Natura non assegnata»).
    const chosen = cat && catKind.get(cat) === amt.type ? cat : null;
    const id = newId('tx');
    const merchant = r.counterParty?.trim().slice(0, 200) || null;
    stmts.push(db.prepare(`INSERT OR IGNORE INTO transactions (id, user_id, type, account_id, amount, currency, amount_eur, fx_rate, fx_date, occurred_at, occurred_utc,
        merchant_raw, merchant, note, category_id, nature, source, status, review_reason, transfer_group, place, lat, lng, external_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(c.nature, p.nature) FROM categories c LEFT JOIN categories p ON p.id = c.parent_id AND p.user_id = c.user_id
          WHERE c.id = ? AND c.user_id = ?), 'wallet', ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, u, amt.type, ownAccount, amt.amount, amt.currency, fx?.amount_eur ?? 0, fx?.fx_rate ?? null, fx?.fx_date ?? null,
        occurred, new Date(r.recordDate).toISOString(), merchant, merchant, r.note?.trim().slice(0, 2000) || null, chosen, chosen, u,
        fx ? 'confirmed' : 'review', fx ? null : FX_MISSING, r.transfer?.transferId ?? null, r.place?.name ?? null,
        r.place?.latitude ?? null, r.place?.longitude ?? null, `wallet:${r.id}`, now, now));
    isTx.push(true);
    txWallet.push(String(r.id));
    for (const l of r.labels ?? []) {
      const lid = labelId.get(labelKey(String(l.name)));
      if (!lid) continue;
      stmts.push(db.prepare('INSERT OR IGNORE INTO transaction_labels (transaction_id, label_id) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM transactions WHERE id = ?)').bind(id, lid, id));
      isTx.push(false);
      txWallet.push(null);
    }
  }
  // Limite di scritture di oggi (worker/quota.ts): se manca spazio ci si ferma qui; rifacendo l'import domani riparte da
  // dove si era fermato (le spese già importate hanno il loro codice e si saltano).
  const txCount = isTx.filter(Boolean).length;
  await checkWrites(c.env, txCount * ROWS_PER_TX + updCount * ROWS_PER_TX_UPDATE, 'Import da Wallet');
  const results = stmts.length ? await db.batch(stmts) : [];
  let imported = 0;
  let already = 0;
  // Codici di Wallet scritti da questa chiamata: l'app li tiene e alla fine può togliere solo quelli (audit del 10 dic, D01).
  const created: string[] = [];
  results.forEach((res, i) => {
    if (!isTx[i]) return;
    if (res.meta.changes) { imported++; created.push(txWallet[i]!); } else already++;
  });
  await addWrites(c.env, imported * ROWS_PER_TX + updCount * ROWS_PER_TX_UPDATE + (stmts.length - txCount - updCount) * 3);
  // Le pagine si sovrappongono un po': se in Wallet sparisce un movimento già letto, quelli dopo scalano indietro e senza
  // sovrapposizione il primo della pagina dopo si saltava (caso 252). I già importati si riconoscono dal codice di Wallet.
  // Se la sovrapposizione non è bastata si torna indietro di una pagina: i già importati si saltano dal codice, e alla
  // seconda passata il primo di questa pagina è già importato, quindi si va avanti.
  const next = firstNew ? Math.max(0, offset - PAGE) : page.nextOffset == null ? null : Math.max(offset + 1, page.nextOffset - OVERLAP);
  // Totale di Wallet adesso e codici letti: se Wallet cambia durante l'importazione l'app rilegge da capo e toglie ciò che
  // questa importazione aveva preso e in Wallet non c'è più (caso 313).
  // `ids` = le righe di Wallet che questa lettura considera valide: una riga annullata (`skipWalletRecord`) non ci sta,
  // così la pulizia toglie la spesa che questa importazione aveva già scritto prima che Wallet la annullasse (S11).
  const keptIds = (page.records ?? []).filter((r) => !skipWalletRecord(r) && !dropped.has(r.id)).map((r) => r.id);
  // `voided`: le righe annullate, che `ids` non contiene. Servono alla pulizia per contare quante righe di Wallet la
  // rilettura ha davvero visto e confrontarle con il totale dichiarato (audit del 13 dic, blocco 12).
  const voided = (page.records ?? []).filter((r) => skipWalletRecord(r) || dropped.has(r.id)).map((r) => r.id);
  return c.json({ imported, already: already + alreadyKnown, skipped, unmapped, next, total: page.total ?? null, ids: keptIds, voided, created, conflicts, ...(conflictAccounts.size ? { conflict_accounts: [...conflictAccounts] } : {}) });
});

/**
 * Dopo una rilettura completa di Wallet cambiato durante l'importazione: toglie i movimenti scritti da questa importazione
 * (`created`, i codici che le sue pagine hanno inserito) che in Wallet non ci sono più, così storico e saldo iniziale
 * tornano come in Wallet (caso 313). Solo quelli: prima valeva tutto ciò che era nato dall'inizio dell'importazione, e
 * un'importazione fatta intanto da un'altra scheda, o un periodo fuori dal filtro «fino al giorno», perdeva le sue spese
 * (audit del 10 dic, D01). Si tolgono del tutto, non si segnano eliminati: se Wallet li rimette, un'altra importazione li
 * riprende (con l'eliminazione logica il codice restava «già importato» per sempre).
 */
walletApi.post('/prune', async (c) => {
  const b = await body<{ keep?: unknown; created?: unknown; voided?: unknown; total?: unknown }>(c);
  if (!Array.isArray(b.keep)) bad('Dati mancanti');
  // Un'app di prima manda solo l'ora d'inizio: non sa quali movimenti ha scritto lei, quindi non si toglie niente.
  if (!Array.isArray(b.created)) return c.json({ removed: 0 });
  // Le pagine si leggono per posizione: se una riga di Wallet cambia data mentre la rilettura è a metà, la lista si
  // riordina sotto i piedi e quella riga non compare in nessuna pagina, pur esistendo ancora. Senza questo controllo la
  // pulizia la cancellava come «tolta da Wallet» (audit del 13 dic, blocco 12: una spesa da 80 € e l'apertura del conto
  // sbagliata). Si toglie qualcosa solo se la rilettura ha visto tante righe quante Wallet ne dichiara.
  const seen = new Set([...(b.keep as unknown[]), ...(Array.isArray(b.voided) ? b.voided : [])].slice(0, 400_000).map((id) => String(id)));
  if (typeof b.total === 'number' && Number.isFinite(b.total) && seen.size !== b.total) return c.json({ removed: 0, unstable: true });
  const keep = new Set((b.keep as unknown[]).slice(0, 200_000).map((id) => `wallet:${String(id)}`));
  const mine = [...new Set((b.created as unknown[]).slice(0, 200_000).map((id) => `wallet:${String(id)}`))].filter((e) => !keep.has(e));
  const db = c.env.DB;
  const u = uid(c);
  let removed = 0;
  const ids: string[] = [];
  const groups = new Set<string>();
  for (const part of groupsOf(mine)) {
    for (const r of (await db.prepare(`SELECT id, split_group FROM transactions WHERE user_id = ? AND source = 'wallet' AND external_id IN (${placeholders(part)})`)
      .bind(u, ...part).all<{ id: string; split_group: string | null }>()).results) {
      ids.push(r.id);
      if (r.split_group) groups.add(r.split_group);
    }
  }
  // Una spesa divisa da un'altra schermata mentre l'importazione andava avanti: si tolgono tutte le sue quote. Prima
  // spariva solo la riga di Wallet e la quota restava da sola, contata in più (S4, audit del 12 dic di Codex).
  for (const part of groupsOf([...groups])) {
    for (const r of (await db.prepare(`SELECT id FROM transactions WHERE user_id = ? AND split_group IN (${placeholders(part)})`)
      .bind(u, ...part).all<{ id: string }>()).results) ids.push(r.id);
  }
  const gone = [...new Set(ids)];
  // Come le altre operazioni grandi: con le righe del giorno finite si ferma prima di togliere qualcosa (E2, PR 19
  // ripresa il 20 dic 2026: la pulizia cancellava senza contare, anche migliaia di movimenti).
  if (gone.length) await checkWrites(c.env, gone.length * ROWS_PER_TX_DELETE, "Pulizia dell'import da Wallet");
  const now = nowIso();
  let changed = 0;
  for (const part of groupsOf(gone)) {
    const res = await db.batch([
      db.prepare(`DELETE FROM transaction_labels WHERE transaction_id IN (${placeholders(part)}) RETURNING 1`).bind(...part),
      db.prepare(`DELETE FROM trip_items WHERE transaction_id IN (${placeholders(part)}) RETURNING 1`).bind(...part),
      db.prepare(`DELETE FROM transactions WHERE +user_id = ? AND id IN (${placeholders(part)}) RETURNING 1`).bind(u, ...part),
      // Il movimento tolto era l'originale di un possibile doppione: la copia resta da rivedere come spesa a sé, come
      // quando si elimina l'originale a mano (caso 105). Prima puntava a un movimento che non c'era più.
      db.prepare(`UPDATE transactions SET duplicate_of = NULL, review_reason = ${orphanReason()}, updated_at = ?
                  WHERE user_id = ? AND deleted_at IS NULL AND duplicate_of IN (${placeholders(part)}) RETURNING 1`).bind(now, u, ...part),
      db.prepare(`UPDATE card_settings SET sample_tx_id = NULL WHERE user_id = ? AND sample_tx_id IN (${placeholders(part)}) RETURNING 1`).bind(u, ...part),
    ]);
    removed += res[2]?.results?.length ?? 0;
    changed += [0, 1, 3, 4].reduce((n, i) => n + (res[i]?.results?.length ?? 0), 0);
  }
  await addWrites(c.env, removed * ROWS_PER_TX_DELETE + changed * ROWS_PER_ROW_CHANGE);
  return c.json({ removed });
});

/** 4. Saldi come in Wallet: il saldo iniziale dei conti scelti si corregge perché il totale torni uguale. */
walletApi.post('/finish', async (c) => {
  const b = await body<{ token?: string; align?: Record<string, string>; blocked?: unknown }>(c);
  const token = checkToken(b.token);
  const db = c.env.DB;
  const u = uid(c);
  let accounts: WalletAccount[];
  try {
    accounts = await all<WalletAccount>(c.env, token, '/accounts', 'accounts');
  } catch (e) {
    return fail(c, e);
  }
  const today = utcToday();
  // Più conti di Wallet nello stesso conto di Ledgy: si sommano. Valute diverse: si converte al cambio di oggi
  // (un conto Wallet in rupie dentro un conto Ledgy in dollari non deve diventare 693.454 $).
  const targets = new Map<string, number>();
  // Un conto con un contributo senza cambio non si tocca: si dice quale valuta manca (caso 98).
  const blocked = new Map<string, string[]>();
  // Un conto di Wallet senza saldo: la somma sarebbe incompleta, il conto resta com'era e si dice quale manca (caso 165).
  const missing = new Map<string, string[]>();
  // Valuta dei conti di Ledgy, letta una volta per tutti.
  const currencyOf = new Map((await db.prepare('SELECT id, currency FROM accounts WHERE user_id = ?').bind(u).all<{ id: string; currency: string }>()).results.map((x) => [x.id, x.currency]));
  for (const [wid, ourId] of Object.entries(b.align ?? {}).slice(0, 2000)) {
    const w = accounts.find((a) => a.id === wid);
    const value = w?.balance?.currentBalance;
    if (!ourId) continue;
    if (typeof value !== 'number') { missing.set(ourId, [...(missing.get(ourId) ?? []), w?.name ?? wid]); continue; }
    const ourCurrency = currencyOf.get(ourId);
    if (!ourCurrency) continue;
    const from = (w?.currencyCode ?? w?.balance?.currencyCode ?? ourCurrency).toUpperCase();
    let milli = Math.round(value * 1000);
    if (from !== ourCurrency) {
      const [a, z] = await Promise.all([from === 'EUR' ? 1 : getEurRate(db, from, today).then((r) => r?.eurPerUnit), ourCurrency === 'EUR' ? 1 : getEurRate(db, ourCurrency, today).then((r) => r?.eurPerUnit)]);
      if (!a || !z) { blocked.set(ourId, [...(blocked.get(ourId) ?? []), !a ? from : ourCurrency]); continue; }
      milli = Math.round((milli * a) / z);
    }
    targets.set(ourId, (targets.get(ourId) ?? 0) + milli);
  }
  let aligned = 0;
  // Il saldo di Wallet è quello di adesso: le spese già segnate per i giorni prossimi restano fuori dal confronto, se no
  // il saldo iniziale le anticiperebbe a oggi (caso 166).
  const now = new Date().toISOString();
  // Un movimento del conto di Ledgy senza cambio: il saldo non è completo e allinearlo lo conterebbe due volte quando il
  // cambio arriva (caso 198, come la correzione del saldo).
  const incomplete = new Map<string, string>();
  // Righe divise a mano che in Wallet sono cambiate: la differenza e' vera e va guardata, non nascosta nell'apertura del
  // conto (audit del 18 dic 2026: un movimento da -80 € diventato +80 lasciava l'apertura a 1.160 € invece di 1.000).
  // Una sola lettura per tutti i conti, lungo l'indice parziale dei movimenti da rivedere: il motivo si scrive solo
  // insieme a `status = 'review'`, quindi l'indice li ha tutti e non si scorre lo storico di ogni conto.
  const conflicts = new Map<string, number>();
  {
    const { results } = await db.prepare(`SELECT id, account_id FROM transactions INDEXED BY tx_review
        WHERE user_id = ? AND status = 'review' AND source = 'wallet' AND deleted_at IS NULL
          AND instr(COALESCE(review_reason, ''), ?) > 0`).bind(u, WALLET_CHANGED).all<{ id: string; account_id: string | null }>();
    const hold = (acc: string | null | undefined) => { if (acc && targets.has(acc)) conflicts.set(acc, (conflicts.get(acc) ?? 0) + 1); };
    for (const r of results) hold(r.account_id);
    // Con il conto della riga restano fermi i conti delle sue altre quote e quello dove Wallet dice che la spesa sta
    // adesso (lo manda l'app, dalle pagine lette): la differenza riguarda tutti loro (audit del 19 dic 2026, S14/S15).
    for (const part of groupsOf(results.map((r) => r.id))) {
      for (const q of (await db.prepare(`SELECT DISTINCT split_group AS g, account_id FROM transactions INDEXED BY tx_split
          WHERE split_group IN (${placeholders(part)}) AND user_id = ? AND deleted_at IS NULL`).bind(...part, u).all<{ g: string; account_id: string | null }>()).results) {
        if (q.account_id !== results.find((r) => r.id === q.g)?.account_id) hold(q.account_id);
      }
    }
    if (results.length) for (const acc of (Array.isArray(b.blocked) ? b.blocked : []).slice(0, 200)) if (typeof acc === 'string' && !conflicts.has(acc)) hold(acc);
  }
  const balances = await accountBalances(db, u, { asOf: now });
  const updates: D1PreparedStatement[] = [];
  for (const [ourId, target] of targets) {
    if (blocked.has(ourId) || missing.has(ourId)) continue;
    if (conflicts.has(ourId)) continue;
    const ours = balances.get(ourId);
    if (!ours) continue;
    const gap = await incompleteBalance(db, ourId, u, ours, now);
    if (gap) { incomplete.set(ourId, gap); continue; }
    // Un saldo già uguale non si riscrive: ogni UPDATE lascia una voce nel registro di sincronizzazione e fa dire al
    // controllo del backup che l'account è cambiato, anche se l'apertura è la stessa.
    if (target !== ours.balance) updates.push(db.prepare('UPDATE accounts SET initial_balance = ? WHERE id = ? AND user_id = ?').bind(ours.initial + target - ours.balance, ourId, u));
    aligned++;
  }
  if (updates.length) await db.batch(updates);
  const pendingIds = [...new Set([...blocked.keys(), ...missing.keys(), ...incomplete.keys(), ...conflicts.keys()])];
  return c.json({ aligned, pending: pendingIds.map((account_id) => ({ account_id, currencies: [...new Set(blocked.get(account_id) ?? [])], missing: missing.get(account_id) ?? [],
    ...(incomplete.has(account_id) ? { incomplete: incomplete.get(account_id) } : {}),
    ...(conflicts.has(account_id) ? { conflicts: conflicts.get(account_id) } : {}) })) });
});
