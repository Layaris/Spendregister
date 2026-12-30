// Notifiche dell'app installata (Web Push, gratis: niente servizi esterni oltre al push del browser).
// Il server manda una spinta SENZA contenuto, firmata con le sue chiavi VAPID; il service worker chiede a
// /api/push/pending cosa mostrare. Così niente cifratura del contenuto da fare qui e niente testo nei server di Apple/Google.
// Cosa avvisa: budget all'80% e superato (subito, alla spesa), cattura ferma, movimenti da rivedere e, se acceso,
// promemoria degli abbonamenti il giorno prima (dal cron del mattino). Ogni avviso ha una chiave: mai due volte.
import { silentDevices } from '../shared/insights';
import { Hono } from 'hono';
import { formatMoney } from '../shared/money';
import { countOf } from '../shared/text';
import { type SavedRecurring } from '../shared/recurring';
import { nextCharges, SAVED_COLS } from './recurring';
import { DEFAULT_TIMEZONE, shiftDay, zonedIso } from '../shared/time';
import { budgetView } from './budgets';
import { getEurRate } from './fx';
import { bad, body, getSetting, getTimeZone, isoInDays, newId, nowIso, parseJson, uid, type AppEnv, type Env } from './lib';
import { FEATURE_DEFAULTS } from './auth';

const enc = new TextEncoder();
const b64u = (buf: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

interface Vapid { pub: string; jwk: JsonWebKey }

/** Chiavi VAPID del server: create alla prima richiesta e tenute nella tabella settings (mai mandate all'app, tranne la pubblica). `saved`: già lette. */
async function vapid(db: D1Database, saved?: string | null): Promise<{ pub: string; key: CryptoKey }> {
  saved ??= await getSetting(db, 'vapid');
  if (saved == null) {
    const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    const pub = b64u(await crypto.subtle.exportKey('raw', pair.publicKey) as ArrayBuffer);
    const jwk = (await crypto.subtle.exportKey('jwk', pair.privateKey)) as JsonWebKey;
    // Se due richieste le creano insieme, resta la prima.
    await db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('vapid', ?)").bind(JSON.stringify({ pub, jwk } satisfies Vapid)).run();
    saved = await getSetting(db, 'vapid');
  }
  const v = JSON.parse(saved!) as Vapid;
  const key = await crypto.subtle.importKey('jwk', v.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  return { pub: v.pub, key };
}

async function vapidHeader({ pub, key }: { pub: string; key: CryptoKey }, endpoint: string, subject: string): Promise<string> {
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${head}.${claims}`));
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${pub}`;
}

/** Manda la spinta a tutti i telefoni dell'utente; toglie le iscrizioni che il servizio dice scadute. */
async function pushUser(env: Env, userId: string): Promise<number> {
  const db = env.DB;
  const [subs, saved] = await db.batch<Record<string, string>>([
    db.prepare('SELECT id, endpoint FROM push_subscriptions WHERE user_id = ?').bind(userId),
    db.prepare("SELECT key, value FROM settings WHERE key IN ('app_origin', 'vapid')"),
  ]);
  if (!subs.results.length) return 0;
  const setting = (key: string) => saved.results.find((r) => r.key === key)?.value;
  const subject = setting('app_origin') ?? 'https://ledgy.app';
  const keys = await vapid(db, setting('vapid'));
  let sent = 0;
  for (const s of subs.results) {
    try {
      const res = await fetch(s.endpoint, {
        method: 'POST',
        headers: { TTL: '86400', Urgency: 'normal', Authorization: await vapidHeader(keys, s.endpoint, subject) },
      });
      if (res.status === 404 || res.status === 410) await db.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(s.id).run();
      else if (res.ok) sent++;
    } catch { /* rete: si riprova al prossimo avviso */ }
  }
  return sent;
}

export interface Note { kind: string; dedupe: string; title: string; body: string; url?: string }

/**
 * Avvisi nati insieme: tutti in coda, poi una spinta sola. Con una spinta per avviso il telefono li prendeva tutti alla
 * prima, e a ogni spinta dopo, non trovando più niente, mostrava anche «Ci sono novità sulle tue spese» (22 dic 2026).
 */
async function notifyAll(env: Env, userId: string, notes: Note[]): Promise<number> {
  if (!notes.length) return 0;
  // Una volta sola per chiave: `RETURNING` dice quali sono davvero nuovi.
  const wrote = await env.DB.batch(notes.map((n) => env.DB.prepare(`INSERT OR IGNORE INTO notify_queue (id, user_id, kind, dedupe, title, body, url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING 1`)
    .bind(newId('ntf'), userId, n.kind, n.dedupe, n.title.slice(0, 120), n.body.slice(0, 300), n.url ?? '/', nowIso())));
  return wrote.some((r) => r.results.length) ? pushUser(env, userId) : 0;
}

interface PushUser { id: string; features: string | null; display_currency: string | null; timezone: string | null }

const featuresOf = (u: PushUser): Record<string, boolean> => ({ ...FEATURE_DEFAULTS, ...parseJson<Record<string, boolean>>(u.features, {}) });

/** Importo in euro (millesimi) scritto nella valuta di visualizzazione. */
async function money(db: D1Database, eurMilli: number, currency: string | null, day: string): Promise<string> {
  const cur = currency ?? 'EUR';
  const rate = cur === 'EUR' ? null : await getEurRate(db, cur, day);
  return formatMoney(rate ? Math.round(eurMilli / rate.eurPerUnit) : eurMilli, rate ? cur : 'EUR');
}

/** `null` se l'utente non ha notifiche accese su nessun telefono. */
const pushUserRow = (db: D1Database, userId: string) =>
  db.prepare('SELECT id, features, display_currency, timezone FROM users WHERE id = ?1 AND EXISTS (SELECT 1 FROM push_subscriptions WHERE user_id = ?1)').bind(userId).first<PushUser>();

/** Dopo una spesa: budget del mese all'80% o superato. Non legge niente se l'utente non ha le notifiche. */
export async function budgetPush(env: Env, userId: string): Promise<void> {
  const db = env.DB;
  const u = await pushUserRow(db, userId);
  if (!u || !featuresOf(u).push_budget) return;
  const today = zonedIso(new Date(), u.timezone ?? (await getTimeZone(db, userId))).slice(0, 10);
  const month = today.slice(0, 7);
  const v = await budgetView(db, userId, month, today);
  const notes: Note[] = [];
  const cash = (n: number) => money(db, n, u.display_currency, today);
  // Stesse soglie dell'avviso nell'app (`budgetAlert`, caso 259): «superato» solo oltre l'importo, non uguale (U14: la
  // notifica diceva «superato» a speso = budget e la chiave usata non lasciava partire quella vera dopo).
  // Con il riporto il disponibile del mese può essere già finito (sforamenti dei mesi prima): ogni spesa è oltre.
  const level = (spent: number, amount: number) => (spent > amount ? 100 : spent * 100 >= amount * 80 ? 80 : 0);
  const pct = !v.total ? 0 : v.total.amount > 0 ? level(v.total.spent, v.total.amount) : v.total.rollover && v.total.spent > 0 ? 100 : 0;
  if (v.total && pct === 100) {
    notes.push({ kind: 'budget', dedupe: `budget:${month}:100`, title: 'Budget del mese superato',
      body: `Hai speso ${await cash(v.total.spent)} su ${await cash(v.total.amount)}.`, url: '/#/budget' });
  } else if (v.total && pct === 80) {
    notes.push({ kind: 'budget', dedupe: `budget:${month}:80`, title: "Budget del mese all'80%",
      body: `Restano ${await cash(v.total.left)} per ${countOf(v.days.total - v.days.elapsed + 1, 'giorno', 'giorni')}.`, url: '/#/budget' });
  }
  const over = [...v.categories.map((c) => ({ c, yearly: false })), ...v.yearly.map((c) => ({ c, yearly: true }))];
  for (const { c, yearly } of over) {
    if (c.amount > 0 && level(c.spent, c.amount) === 100) {
      const name = (await db.prepare('SELECT name FROM categories WHERE id = ? AND user_id = ?').bind(c.category_id, userId).first<{ name: string }>())?.name ?? 'Categoria';
      notes.push({ kind: 'budget', dedupe: yearly ? `budget:${month.slice(0, 4)}:anno:${c.category_id}` : `budget:${month}:${c.category_id}`,
        title: `Budget ${yearly ? 'annuale ' : ''}di ${name} superato`, body: `${await cash(c.spent)} su ${await cash(c.amount)} ${yearly ? "quest'anno" : 'questo mese'}.`, url: '/#/budget' });
    }
  }
  await notifyAll(env, userId, notes);
}

/** Cron del mattino: cattura ferma, movimenti da rivedere, abbonamenti di domani. Solo per chi ha le notifiche. */
export async function dailyPush(env: Env): Promise<void> {
  const db = env.DB;
  const { results: users } = await db.prepare(`SELECT id, features, display_currency, timezone FROM users WHERE id IN (SELECT DISTINCT user_id FROM push_subscriptions)`).all<PushUser>();
  for (const u of users) {
    try {
      const notes: Note[] = [];
      const f = featuresOf(u);
      const today = zonedIso(new Date(), u.timezone ?? DEFAULT_TIMEZONE).slice(0, 10);
      // Insieme: ogni lettura in fila toglie una delle 50 chiamate a D1 concesse al giro della notte (30 dic 2026).
      const [devices, review, saved] = await db.batch<never>([
        db.prepare('SELECT name, last_capture_at FROM devices WHERE user_id = ? AND revoked_at IS NULL AND last_capture_at IS NOT NULL').bind(u.id),
        db.prepare("SELECT COUNT(*) AS n FROM transactions INDEXED BY tx_review WHERE user_id = ? AND status = 'review' AND deleted_at IS NULL").bind(u.id),
        db.prepare(`SELECT ${SAVED_COLS} FROM recurring WHERE user_id = ? AND status = 'confirmed'`).bind(u.id),
      ]);
      if (f.push_capture) {
        const devs = devices.results as Array<{ name: string; last_capture_at: string }>;
        // Ogni telefono per conto suo: uno che manda spese non nasconde un altro fermo (caso 142).
        for (const a of silentDevices(devs, today)) {
          notes.push({ kind: 'capture_silent', dedupe: a.id, title: 'La cattura delle spese è ferma',
            body: `${a.device} non manda spese da ${a.days} giorni: controlla il comando o i permessi.`, url: '/#/cattura' });
        }
      }
      if (f.push_review) {
        const n = (review.results as Array<{ n: number }>)[0]?.n ?? 0;
        if (n > 0) {
          notes.push({ kind: 'review', dedupe: `review:${today}`, title: n === 1 ? 'Un movimento da rivedere' : `${n} movimenti da rivedere`,
            body: 'Scegli la categoria con un tocco.', url: '/#/rivedere' });
        }
      }
      if (f.sub_reminders) {
        const tomorrow = shiftDay(today, 1);
        const subs = saved.results as SavedRecurring[];
        // Stessa data della pagina Abbonamenti (audit dell'8 dic sera, A8).
        const next = await nextCharges(db, u.id, subs, today);
        for (const [i, s] of subs.entries()) {
          if (next[i].next_date !== tomorrow) continue;
          notes.push({ kind: 'subscription', dedupe: `sub:${s.id}:${tomorrow}`, title: `Domani: ${s.merchant}`,
            body: `Circa ${await money(db, Math.abs(s.amount_eur), u.display_currency, today)}. Se non ti serve più, è il momento di disdire.`, url: '/#/ricorrenti' });
        }
      }
      await notifyAll(env, u.id, notes);
    } catch { /* un utente con un problema non ferma gli altri */ }
  }
  // Gli avvisi «una volta sola» che restano veri a lungo (budget annuale superato, telefono fermo) tengono la loro chiave
  // più di un anno: tolta dopo 30 giorni l'avviso tornava ogni mese (audit Fable del 9 dic).
  await db.prepare(`DELETE FROM notify_queue WHERE created_at < ?1 AND (created_at < ?2 OR NOT (kind = 'capture_silent' OR instr(dedupe, ':anno:') > 0))`)
    .bind(isoInDays(-30), isoInDays(-400)).run();
}

export const pushApi = new Hono<AppEnv>();

pushApi.get('/key', async (c) => c.json({ key: (await vapid(c.env.DB)).pub }));

pushApi.get('/status', async (c) => {
  const r = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?').bind(uid(c)).first<{ n: number }>();
  return c.json({ devices: r?.n ?? 0 });
});

/** Servizi di notifica dei browser: l'iscrizione può puntare solo a loro (il server ci manda le spinte). */
const PUSH_HOSTS = ['push.apple.com', 'fcm.googleapis.com', 'android.googleapis.com', 'push.services.mozilla.com', 'notify.windows.com'];

const validEndpoint = (e: string | undefined, allowHttp: boolean): string => {
  try {
    const u = new URL(e ?? '');
    if (allowHttp && u.protocol === 'http:' && e!.length <= 1000) return u.toString(); // solo test: servizio di push finto
    const known = PUSH_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
    // Solo i servizi di notifica veri: altrimenti chiunque poteva far mandare richieste dal server a indirizzi a sua scelta.
    if (u.protocol !== 'https:' || !known || e!.length > 1000) throw new Error();
    return u.toString();
  } catch {
    bad('Iscrizione alle notifiche non valida');
  }
};

pushApi.post('/subscribe', async (c) => {
  const b = await body<{ endpoint?: string }>(c);
  const endpoint = validEndpoint(b.endpoint, !!c.env.PUSH_HTTP);
  const db = c.env.DB;
  const now = nowIso();
  // L'indirizzo dell'app serve come contatto nella firma VAPID (lo chiede Apple).
  await db.batch([
    db.prepare(`INSERT INTO push_subscriptions (id, user_id, endpoint, created_at, last_ok_at) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, last_ok_at = excluded.last_ok_at`).bind(newId('psh'), uid(c), endpoint, now, now),
    db.prepare("INSERT INTO settings (key, value) VALUES ('app_origin', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(new URL(c.req.url).origin),
  ]);
  return c.json({ ok: true });
});

/** L'indirizzo come lo salva `/subscribe` (`URL.toString()`): «Disattiva» e `/pending` devono trovarlo uguale (audit Fable del 9 dic). */
const sameEndpoint = (e: unknown): string => {
  if (typeof e !== 'string') return '';
  try { return new URL(e).toString(); } catch { return e; }
};

pushApi.post('/unsubscribe', async (c) => {
  const b = await body<{ endpoint?: string }>(c);
  await c.env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').bind(uid(c), sameEndpoint(b.endpoint)).run();
  return c.json({ ok: true });
});

// La prova dice se almeno un telefono l'ha davvero ricevuta (caso 144): con l'unica iscrizione scaduta (410) il
// server la toglie e risponde `sent: 0, subscriptions: 0`, così l'app propone di riattivare.
pushApi.post('/test', async (c) => {
  const sent = await notifyAll(c.env, uid(c), [{ kind: 'test', dedupe: `test:${Date.now()}`, title: 'Notifiche attive', body: 'Da ora Ledgy ti avvisa qui.', url: '/#/altro/alerts' }]);
  const left = (await c.env.DB.prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?').bind(uid(c)).first<{ n: number }>())?.n ?? 0;
  return c.json({ ok: !!sent, sent, subscriptions: left });
});

/**
 * Chiamata dal service worker quando arriva una spinta: l'indirizzo dell'iscrizione fa da chiave (lo conoscono solo
 * il telefono e il servizio di push). Ogni telefono riceve gli avvisi arrivati dopo la sua ultima richiesta, e quanti
 * movimenti ci sono da rivedere: è il numero sull'icona dell'app, che ad app chiusa si aggiorna solo qui.
 */
export const pushPublicApi = new Hono<AppEnv>();
pushPublicApi.post('/pending', async (c) => {
  const b = await body<{ endpoint?: string }>(c);
  const db = c.env.DB;
  const sub = await db.prepare('SELECT id, user_id, last_ok_at FROM push_subscriptions WHERE endpoint = ?').bind(sameEndpoint(b.endpoint)).first<{ id: string; user_id: string; last_ok_at: string | null }>();
  if (!sub) return c.json({ items: [] });
  const since = sub.last_ok_at ?? isoInDays(-1);
  const [{ results }, review] = await Promise.all([
    db.prepare('SELECT id, title, body, url, created_at FROM notify_queue WHERE user_id = ? AND created_at > ? ORDER BY created_at LIMIT 5')
      .bind(sub.user_id, since).all<{ id: string; title: string; body: string; url: string; created_at: string }>(),
    db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE user_id = ? AND status = 'review' AND deleted_at IS NULL").bind(sub.user_id).first<{ n: number }>(),
  ]);
  const last = results.at(-1)?.created_at ?? null;
  if (last) await db.prepare('UPDATE push_subscriptions SET last_ok_at = ? WHERE id = ?').bind(last, sub.id).run();
  return c.json({ items: results.map(({ id, title, body: text, url }) => ({ id, title, body: text, url })), review: review?.n ?? 0 });
});
