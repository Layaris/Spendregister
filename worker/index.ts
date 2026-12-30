import { Hono } from 'hono';
import {
  ChoiceNeeded, changePassword, createRecoveryCode, deleteAccount, login, logout, me, recoverWithCode, register, requireSession, startGuest,
} from './auth';
import { guestHasDataSql, type LoginChoice, type RegisterChoice } from './guest';
import { backupApi } from './backup';
import { captureAdminApi, drainInbound, inboundApi, pendingHints } from './capture';
import { aiApi } from './ai';
import { cardsApi } from './cards';
import { merchantsApi } from './merchants';
import { dailyPush, pushApi, pushPublicApi } from './push';
import { pruneSyncLog, requireAligned, syncApi } from './sync';
import { catalogApi } from './catalog';
import { configureFixedRates } from './fx';
import { body, HttpError, isoInDays, placeholders, nowIso, type AppEnv, type Env } from './lib';
import { statsApi } from './stats';
import { forgetApps, transactionsApi, WIPED_CLIENT } from './transactions';
import { walletApi } from './wallet';
import { budgetsApi } from './budgets';
import { tripsApi } from './trips';
import { recurringApi, runRecurring } from './recurring';
import { insightsApi } from './insights';
import { assistantApi } from './assistant';
import { countingDb } from './rows';
import { addWrites, checkWrites, QuotaError, ROWS_PER_TX_DELETE } from './quota';

const app = new Hono<AppEnv>();

app.use('*', async (c, next) => {
  configureFixedRates(c.env.FX_FIXED);
  if (!c.env.D1_ROWS) return next();
  const n = { rows: 0, queries: 0, verbose: c.env.D1_ROWS === 'verbose' };
  c.env = { ...c.env, DB: countingDb(c.env.DB, n) };
  await next();
  c.res.headers.set('x-d1-rows', String(n.rows));
  c.res.headers.set('x-d1-queries', String(n.queries));
});

/**
 * La richiesta arriva dalla pagina di un altro sito. I browser di oggi lo dicono con `Sec-Fetch-Site`: valgono solo le
 * pagine di questo indirizzo (`same-origin`) e ciò che non parte da una pagina (`none`). Anche `same-site` è un altro sito:
 * su workers.dev lo sono le altre app dello stesso account, che non devono poter scrivere qui. Ai browser che non la
 * mandano si chiede l'`Origin`, che deve essere l'indirizzo di questo server (`null`: pagina senza origine, per esempio
 * un riquadro isolato). Senza nessuna delle due intestazioni non è un browser (telefoni, prove, curl) e passa.
 */
function fromAnotherSite(req: Request): boolean {
  const site = req.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (site) return site !== 'same-origin' && site !== 'none';
  const origin = req.headers.get('origin');
  if (!origin) return false;
  let host: string;
  try { host = new URL(origin).host; } catch { return true; }
  return host !== new URL(req.url).host && host !== req.headers.get('host');
}

// Le richieste che scrivono valgono solo dalle pagine dell'app (E1, PR 19 ripresa il 20 dic 2026). Il cookie di sessione
// è `SameSite=Lax`, ma /login, /logout e /guest non ne hanno bisogno: un modulo su un altro sito (testo semplice, che
// `body()` legge come JSON) faceva entrare il browser nell'account di qualcun altro (le spese finivano lì), lo faceva
// uscire (un ospite perde il profilo) o creava ospiti. Fuori restano i telefoni (/api/in, protetto dal token
// nell'indirizzo) e il service worker delle notifiche (/api/push-public). Le app native, quando ci saranno, avranno
// un'altra origine (Capacitor): andrà aggiunta qui.
app.use('/api/*', async (c, next) => {
  const method = c.req.method;
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next();
  const path = c.req.path;
  if (path.startsWith('/api/in/') || path.startsWith('/api/push-public/')) return next();
  if (fromAnotherSite(c.req.raw)) return c.json({ error: 'Richiesta rifiutata: arriva da un altro sito' }, 403);
  return next();
});

app.onError((err, c) => {
  if (err instanceof ChoiceNeeded) return c.json({ error: err.message, choice: err.choice, local: err.local }, 409);
  if (err instanceof QuotaError) return c.json({ error: err.message, quota: true }, 429);
  if (err instanceof HttpError) return c.json({ error: err.message }, err.status as 400);
  // Una categoria, un conto o un movimento eliminato da un altro dispositivo fra il controllo e la scrittura: non è stato
  // scritto niente, ma con un 500 l'app direbbe che il server non risponde.
  if (err instanceof Error && /FOREIGN KEY constraint failed/i.test(err.message)) return c.json({ error: 'Qualcosa è stato eliminato nel frattempo: riapri e riprova' }, 409);
  console.error(err);
  // Un oggetto o un elenco dove il database vuole un testo o un numero: è la richiesta a essere sbagliata. Con un 500
  // l'app la crederebbe un guasto del server e la rimanderebbe uguale.
  if (err instanceof Error && err.message.includes('D1_TYPE_ERROR')) return c.json({ error: 'Valore non valido' }, 400);
  return c.json({ error: 'Errore interno del server' }, 500);
});

app.get('/api/health', (c) => c.json({ ok: true }));

// ---- Account (pubblico) ----
// `choice`: cosa fare dei dati usati senza account su questo dispositivo (vedi worker/guest.ts).
interface AuthBody { email?: string; password?: string; code?: string; choice?: string }
const loginChoice = (v: unknown): LoginChoice | undefined => (v === 'account' || v === 'merge' || v === 'replace' ? v : undefined);
const registerChoice = (v: unknown): RegisterChoice | undefined => (v === 'keep' || v === 'fresh' ? v : undefined);

/** Chi apre l'app senza sessione la usa subito, come ospite. */
app.post('/api/guest', async (c) => c.json({ ok: true }, (await startGuest(c)) ? 201 : 200));

app.post('/api/register', async (c) => {
  const b = await body<AuthBody>(c);
  await register(c, b.email, b.password ?? '', registerChoice(b.choice));
  return c.json({ ok: true }, 201);
});
app.post('/api/login', async (c) => {
  const b = await body<AuthBody>(c);
  await login(c, b.email, b.password ?? '', loginChoice(b.choice));
  return c.json({ ok: true });
});
app.post('/api/logout', async (c) => {
  await logout(c);
  return c.json({ ok: true });
});
// Password dimenticata: email + codice di recupero + nuova password (entra subito).
app.post('/api/password/recover', async (c) => {
  const b = await body<AuthBody>(c);
  await recoverWithCode(c, b.email, b.code ?? '', b.password ?? '', loginChoice(b.choice));
  return c.json({ ok: true });
});

// Ingresso dei telefoni: protetto dal token nell'indirizzo, non dalla sessione.
app.route('/api/in', inboundApi);
app.route('/api/push-public', pushPublicApi);

// ---- Tutto il resto: solo con un account e solo sui suoi dati ----
const priv = new Hono<AppEnv>();
priv.use('*', requireSession);
priv.use('*', requireAligned);
priv.get('/me', async (c) => c.json(await me(c)));
priv.post('/recovery-code', async (c) => {
  const b = await body<{ password?: string }>(c);
  return c.json({ code: await createRecoveryCode(c, b.password ?? '') });
});
priv.put('/password', async (c) => {
  const b = await body<{ current?: string; next?: string }>(c);
  await changePassword(c, b.current ?? '', b.next ?? '');
  return c.json({ ok: true });
});
/**
 * Svuota il bilancio: cancella solo movimenti, loro etichette e notifiche ricevute. Restano categorie, regole,
 * conti, carte imparate, lettori, telefoni collegati, preferiti, impostazioni e chiavi AI (per reimportare da Wallet).
 */
/** Spese in coda scartabili in uno svuotamento: più di quante ne tiene la memoria di un telefono (circa 15.000). */
const MAX_DISCARD = 20_000;
priv.post('/account/wipe-transactions', async (c) => {
  const b = await body<{ confirm?: string; discard?: string[] }>(c);
  if (b.confirm !== 'SVUOTA') return c.json({ error: 'Conferma mancante' }, 400);
  // Spese che il telefono aveva in coda quando si è confermato: fanno parte del bilancio svuotato. Un invio partito prima
  // e arrivato dopo lo svuotamento non le deve rimettere (caso 314): restano segnate come scartate (90 giorni).
  // Tutte, non le prime 500 (audit del 10 dic, D27: la 501ª tornava): una sola istruzione con l'elenco in JSON.
  const discard = [...new Set((Array.isArray(b.discard) ? b.discard : []).map(String).filter((x) => /^[A-Za-z0-9-]{8,64}$/.test(x)))];
  if (discard.length > MAX_DISCARD) return c.json({ error: `Troppe spese in attesa da scartare (${discard.length}, al massimo ${MAX_DISCARD})` }, 400);
  const db = c.env.DB;
  const u = c.get('userId');
  const counts = await db.prepare(`SELECT (SELECT COUNT(*) FROM transactions INDEXED BY tx_user_occurred WHERE user_id = ?1) AS all_tx,
      (SELECT COUNT(*) FROM transactions INDEXED BY tx_user_occurred WHERE user_id = ?1 AND deleted_at IS NULL) AS live,
      (SELECT COUNT(*) FROM transactions INDEXED BY tx_user_occurred WHERE user_id = ?1 AND instr(external_id, 'app:') = 1) AS apps,
      (SELECT COUNT(*) FROM captures WHERE user_id = ?1) AS caps`).bind(u).first<{ all_tx: number; live: number; apps: number; caps: number }>();
  const n = counts?.live ?? 0;
  // Movimenti tolti davvero (anche quelli già cancellati uno per uno): un DELETE su D1 conta solo la riga, più totale
  // del conto e registro (circa 4 righe), meno che segnarli come cancellati (5, e restavano a pesare su ogni lettura).
  // Anche le notifiche arrivate col database giù e non ancora registrate: dopo lo svuotamento non tornano (caso 05).
  const queued = await db.prepare('SELECT COUNT(*) AS n FROM inbound_queue WHERE token_hash IN (SELECT token_hash FROM devices WHERE user_id = ?)').bind(u).first<{ n: number }>();
  const estimate = (counts?.all_tx ?? 0) * ROWS_PER_TX_DELETE + (counts?.caps ?? 0) + (queued?.n ?? 0) + discard.length + (counts?.apps ?? 0);
  await checkWrites(c.env, estimate, 'Svuota il bilancio');
  await db.batch([
    db.prepare('DELETE FROM inbound_queue WHERE token_hash IN (SELECT token_hash FROM devices WHERE user_id = ?)').bind(u),
    // Le spese scartate dagli svuotamenti di prima restano scartate: un loro invio può arrivare dopo un secondo
    // svuotamento (audit del 10 dic, D27). Le prenotazioni delle ricevute invece si liberano con le ricevute.
    db.prepare('DELETE FROM capture_claims WHERE user_id = ? AND instr(hash, ?) != 1').bind(u, WIPED_CLIENT),
    db.prepare('DELETE FROM inbound_log WHERE user_id = ?').bind(u),
    db.prepare('DELETE FROM transaction_labels WHERE transaction_id IN (SELECT id FROM transactions WHERE user_id = ?)').bind(u),
    db.prepare('DELETE FROM trip_items WHERE user_id = ?').bind(u),
    forgetApps(db, u),
    db.prepare('DELETE FROM transactions WHERE user_id = ?').bind(u),
    db.prepare('DELETE FROM captures WHERE user_id = ?').bind(u),
    db.prepare('UPDATE devices SET last_capture_at = NULL WHERE user_id = ?').bind(u),
    db.prepare('INSERT OR IGNORE INTO capture_claims (user_id, hash, created_at) SELECT ?, ? || value, ? FROM json_each(?)').bind(u, WIPED_CLIENT, nowIso(), JSON.stringify(discard)),
  ]);
  await addWrites(c.env, estimate);
  return c.json({ ok: true, deleted: n, queued: queued?.n ?? 0 });
});
priv.post('/account/delete', async (c) => {
  const b = await body<{ password?: string }>(c);
  await deleteAccount(c, b.password ?? '');
  return c.json({ ok: true });
});
priv.route('/', catalogApi);
priv.route('/transactions', transactionsApi);
priv.route('/stats', statsApi);
priv.route('/capture', captureAdminApi);
priv.route('/cards', cardsApi);
priv.route('/merchants', merchantsApi);
priv.route('/push', pushApi);
priv.route('/sync', syncApi);
priv.route('/ai', aiApi);
priv.route('/backup', backupApi);
priv.route('/import/wallet', walletApi);
priv.route('/budgets', budgetsApi);
priv.route('/trips', tripsApi);
priv.route('/recurring', recurringApi);
priv.route('/insights', insightsApi);
priv.route('/assistant', assistantApi);
app.route('/api', priv);

app.all('/api/*', (c) => c.json({ error: 'Percorso non trovato' }, 404));

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    // Una notifica della coda (circa 20 chiamate a D1): il giro ne ha 50 in tutto, e le altre partono all'apertura dell'app.
    await drainInbound(env, ctx).catch(() => 0);
    await pendingHints(env, ctx).catch(() => {});
    await runRecurring(env).catch(() => 0);
    await dailyPush(env).catch(() => {});
    await pruneSyncLog(env).catch((e) => console.error('pulizia delle tracce', e));
    // Pulizia notturna: sessioni scadute, tentativi vecchi, notifiche scartate da oltre 90 giorni.
    const now = new Date().toISOString();
    const day = isoInDays(-1);
    const week = isoInDays(-7);
    const old = isoInDays(-90);
    await env.DB.batch([
      env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
      env.DB.prepare('DELETE FROM login_attempts WHERE at < ?').bind(day),
      env.DB.prepare('DELETE FROM capture_claims WHERE created_at < ?').bind(old),
      env.DB.prepare('DELETE FROM inbound_log WHERE at < ?').bind(isoInDays(-7)),
      env.DB.prepare("DELETE FROM captures WHERE received_at < ? AND status <> 'created' AND status IN ('duplicate', 'ignored', 'unrecognized')").bind(old),
      env.DB.prepare('DELETE FROM write_quota WHERE day < ?').bind(week.slice(0, 10)),
    ]);
    // Ospiti da togliere: senza più nessuna sessione (nessuno può più vedere i dati), oppure vuoti da una settimana.
    // «Vuoto» come per l'accesso a un account (`localData`): anche conti, budget, viaggi… sono dati (U07).
    // Gli id si cercano una volta sola e poi si usano nelle cancellazioni: la condizione «ha dati» legge categorie e
    // regole dell'ospite (centinaia di righe) e ripeterla in ognuna delle cancellazioni costava 25 volte tanto. Al massimo
    // 40 per notte (D1 accetta 100 valori per istruzione): gli altri la notte dopo.
    const { results: doomed } = await env.DB.prepare(`SELECT u.id FROM users u WHERE u.email IS NULL AND (
      (u.created_at < ?1 AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = u.id))
      OR (u.created_at < ?2 AND NOT (${guestHasDataSql('u.id')}))) LIMIT 40`).bind(day, week).all<{ id: string }>();
    const ids = doomed.map((d) => d.id);
    // Solo se è ancora un ospite: fra la lettura e la cancellazione potrebbe aver creato l'account.
    const marks = `${placeholders(ids)}) AND user_id IN (SELECT id FROM users WHERE email IS NULL`;
    const tables = ['ai_settings', 'card_settings', 'merchant_aliases', 'push_subscriptions', 'notify_queue', 'trip_items', 'trips', 'recurring', 'budgets', 'capture_sources', 'favorites', 'captures', 'transactions', 'rules', 'parsers', 'devices', 'labels', 'categories', 'accounts', 'sessions', 'sync_log', 'capture_claims', 'inbound_log'];
    await env.DB.batch([
      ...(ids.length ? [
        env.DB.prepare(`DELETE FROM transaction_labels WHERE transaction_id IN (SELECT id FROM transactions WHERE user_id IN (${marks}))`).bind(...ids),
        ...tables.map((t) => env.DB.prepare(`DELETE FROM ${t} WHERE user_id IN (${marks})`).bind(...ids)),
        env.DB.prepare(`DELETE FROM users WHERE id IN (${placeholders(ids)}) AND email IS NULL`).bind(...ids),
      ] : []),
      env.DB.prepare('DELETE FROM account_totals WHERE user_id NOT IN (SELECT id FROM users)'),
    ]);
  },
} satisfies ExportedHandler<Env>;
