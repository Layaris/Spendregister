import { Hono } from 'hono';
import { appLabel, cardEnding, guessAppFromTitle, sourceKey, titleKey } from '../shared/apps';
import { bankReference, COUNTED_ONCE, isLikelyDuplicate, noticePrint, sameNotice, sameShopText, sha256Hex, type NoticePrint } from '../shared/dedupe';
import { foldSearch } from '../shared/text';
import { formatMoney, isCurrencyCode, MAX_AMOUNT, roundMilli, toMilli } from '../shared/money';
import { canonicalMerchant } from './merchants';
import { sameMerchant } from '../shared/merchants';
import { parseMacroBody } from '../shared/macrodroid';
import { QUEUE_SEPARATOR, splitShortcutQueue } from '../shared/shortcutQueue';
import { budgetPush } from './push';
import { replaceAutoTwin } from './recurring';
import { VISUAL, categoryText, cleanMerchantName, isQrMerchant, parseNotification, parseWithParser, type AiHint, type ParserDef } from '../shared/notification';
import { DEFAULT_TIMEZONE, hasZoneOffset, normalizePostedAt } from '../shared/time';
import { bad, body, fxMissingSql, groupsOf, HttpError, intBetween, isoInDays, placeholders, newId, notFound, nowIso, optText, randomToken, runBatchCount, text, uid, type AppEnv, type Env } from './lib';
import { aiCategorizeLater, applyCategory, WAIT_HINT } from './ai';
import { learnSource, renameCardStatements } from './cards';
import { accountInfo } from './auth';
import { isSeed } from './seed';
import { hasChoices } from '../shared/review';
import { activeAccountSql, AMBIGUOUS, ARCHIVED_TARGET, ASK_CATEGORY, NO_CATEGORY, categoryFromWords, DUPLICATE, FX_MISSING, LOW_CONFIDENCE, RULE_REVIEW, PICK_SOURCE, classify, convertToEur, defaultAccountSql, insertTransaction, insertTransactions, loadRules, ruleInputFromTx, type NewTx, type TxRow } from './transactions';

interface CapturePayload {
  text?: string;
  title?: string | null;
  app?: string | null;
  posted_at?: string | null;
  hint?: AiHint | null;
  amount?: string | number | null;
  currency?: string | null;
  merchant?: string | null;
  category?: string | null;
  /** Il comando del telefono sa chiedere la categoria ad Apple Intelligence se il server non la trova (comando v3). */
  can_hint?: string | boolean | null;
  /** Versione del comando iPhone (dalla 3). */
  v?: string | null;
  source?: string | null;
  /** Codice unico dato dal comando v4 alla spesa salvata sul telefono: un reinvio (anche ore dopo) non la duplica. */
  ref?: string | null;
}

const parsersSql = (db: D1Database, userId: string) =>
  db.prepare('SELECT id, name, app, pattern, flags, direction, default_currency FROM parsers WHERE user_id = ? AND enabled = 1 ORDER BY created_at').bind(userId);
export const loadParsers = async (db: D1Database, userId: string): Promise<ParserDef[]> => (await parsersSql(db, userId).all<ParserDef>()).results;

async function deviceForToken(db: D1Database, token: string) {
  return deviceByHash(db, await sha256Hex(token));
}

const unknownDevice = (): never => { throw new HttpError(401, 'Indirizzo non valido o revocato'); };

async function deviceByHash(db: D1Database, tokenHash: string) {
  const dev = await db
    .prepare('SELECT id, user_id, name, platform FROM devices WHERE token_hash = ? AND revoked_at IS NULL')
    .bind(tokenHash)
    .first<{ id: string; user_id: string; name: string; platform: string }>();
  return dev ?? unknownDevice();
}

export interface CaptureResult {
  status: 'created' | 'review' | 'duplicate' | 'ignored' | 'unrecognized';
  capture_id: string;
  transaction_id?: string;
  /** Stessa ricevuta ancora in elaborazione da un'altra consegna: non è ancora registrata. */
  in_flight?: boolean;
  summary?: string;
  /** Solo per le spese da rivedere: il testo della notifica che il comando iPhone mostra. */
  notify?: string;
  /** Uso interno: categoria mancante, da chiedere all'AI in background (non va al telefono). */
  needs_ai?: boolean;
  /** Uso interno: spesa o entrata (per l'elenco di categorie da proporre ad Apple Intelligence). */
  direction?: 'income' | 'expense';
  /** Comando v3: categorie tra cui Apple Intelligence deve scegliere (c'è solo se la categoria manca). */
  hint?: string;
}

/**
 * Una notifica in elaborazione lascia un segno fra le prenotazioni finché chi la sta registrando può ancora annullarla
 * (un errore dopo aver scritto la ricevuta, o la rata che non si riesce a sostituire, tolgono movimento e ricevuta).
 * Chi nel frattempo trova quella ricevuta e la riconosce come «già registrata» risponde `in_flight`: non è ancora
 * definitiva, quindi il telefono tiene la sua copia e la coda del server tiene la sua riga. Prima la seconda consegna
 * la dava per fatta e buttava la sua copia, poi la prima falliva e si annullava: la spesa spariva da tutte e due le
 * parti (audit del 19 dic 2026, C1b). Il segno scade da solo: un'elaborazione non dura un minuto.
 */
const BUSY_MS = 60_000;
// Il segno porta anche la prenotazione per cui lavora (`busy|<notifica>|<impronta>`): se il Worker viene interrotto fra
// la scrittura del movimento e quella della ricevuta, chi riprende quella prenotazione dopo il minuto sa quale tentativo
// è rimasto a metà e ne toglie il movimento prima di registrarla di nuovo (20 dic 2026: la spesa contava due volte).
// In mezzo stanno telefono e impronte della notifica (`busy|<notifica>|<telefono>,<titolo>,<corpo>|<impronta>`): la stessa
// notifica da un altro telefono la riconosce anche prima che la ricevuta sia scritta (30 dic 2026).
const busyKey = (captureId: string, claimHash = '', from = '') => `busy|${captureId}|${from ? `${from}|` : ''}${claimHash}`;
const busyRange = (captureId: string) => [`busy|${captureId}|`, `busy|${captureId}|~`];
const setBusy = (db: D1Database, userId: string, captureId: string, now: string, claimHash = '', from = '') =>
  db.prepare('INSERT OR REPLACE INTO capture_claims (user_id, hash, created_at) VALUES (?, ?, ?)').bind(userId, busyKey(captureId, claimHash, from), now);
/** Fine dell'elaborazione, riuscita o annullata: da qui la ricevuta (se c'è) è definitiva. */
export const releaseCapture = (db: D1Database, userId: string, captureId: string) =>
  db.prepare('DELETE FROM capture_claims WHERE user_id = ? AND hash >= ? AND hash < ?').bind(userId, ...busyRange(captureId)).run().catch(() => {});
/**
 * Tentativi rimasti a metà per questa prenotazione (segno più vecchio di un minuto, nessuna ricevuta scritta): si toglie
 * ciò che avevano scritto, come avrebbe fatto il loro annullamento.
 */
async function undoDead(db: D1Database, userId: string, claimHash: string, before: string) {
  const dead = (await db.prepare(`SELECT hash, created_at FROM capture_claims WHERE user_id = ? AND hash >= 'busy|' AND hash < 'busy}' AND created_at < ? AND substr(hash, ?) = ?`)
    .bind(userId, before, -(claimHash.length + 1), `|${claimHash}`).all<{ hash: string; created_at: string }>()).results;
  for (const d of dead) {
    const captureId = d.hash.split('|')[1];
    const written = await db.prepare('SELECT 1 FROM captures WHERE id = ? AND user_id = ?').bind(captureId, userId).first();
    if (!written) await undoAttempt(db, userId, captureId, d.created_at, false);
    await db.prepare('DELETE FROM capture_claims WHERE user_id = ? AND hash = ?').bind(userId, d.hash).run();
  }
}
/** «Già registrata» vale solo se chi l'ha registrata ha finito: altrimenti è ancora in corso. */
async function settled(db: D1Database, userId: string, r: CaptureResult): Promise<CaptureResult> {
  if (r.in_flight) return r;
  const busy = await db.prepare('SELECT 1 FROM capture_claims WHERE user_id = ? AND hash >= ? AND hash < ? AND created_at >= ?')
    .bind(userId, ...busyRange(r.capture_id), new Date(Date.now() - BUSY_MS).toISOString()).first();
  return busy ? { ...r, in_flight: true } : r;
}

/** Ora dell'ultima spesa del telefono, scritta insieme alla ricevuta. */
const touchDevice = (db: D1Database, deviceId: string) =>
  db.prepare('UPDATE devices SET last_capture_at = ? WHERE id = ?').bind(nowIso(), deviceId);

/**
 * `separate`: «È un'altra spesa», chiesto dall'utente su una copia: si registra senza confronti con quelle vicine.
 * Solo test: `failAfterInsert` fa fallire l'elaborazione dopo aver scritto il movimento (casi 190, 191).
 */
export interface CaptureOptions { failAfterInsert?: boolean; separate?: boolean }

/**
 * La stessa notifica arrivata da un altro telefono (30 dic 2026, richiesta del proprietario). Identica entro due minuti si
 * conta una volta sola, da sé; fino a dieci minuti (notifica consegnata in ritardo) resta un possibile doppione da
 * decidere. Il comando iPhone passa da un iPhone all'altro con iCloud, indirizzo compreso: con un solo telefono attivo
 * vale anche lo stesso indirizzo, ma solo entro mezzo minuto, perché lì due pagamenti veri uguali non si distinguono.
 */
const COPY_MS = 120_000;
const COPY_SAME_ADDRESS_MS = 30_000;
const LATE_COPY_MS = 10 * 60_000;
/** Riletture se, fra il confronto e la scrittura, un'altra notifica uguale ha registrato la sua spesa. */
const MAX_REREAD = 2;

/** Dalla notifica al movimento: lettura, cambio, regole, doppioni. */
export async function processCapture(db: D1Database, userId: string, deviceId: string | null, payload: CapturePayload, existingCaptureId?: string,
  opts: CaptureOptions = {}): Promise<CaptureResult> {
  const p = { ...payload, title: payload.title ? String(payload.title).slice(0, 300) : null, app: payload.app ? String(payload.app).slice(0, 200) : guessAppFromTitle(payload.title) };
  let text = (p.text ?? '').toString().trim().slice(0, 4000);
  // Banche Android con l'importo solo nel titolo e il corpo vuoto (verifica B del 13 dic 2026): il titolo è il
  // testo della notifica. Non si ripete nel titolo, perché la lettura unisce i due campi.
  if (!text && p.title) { text = p.title.trim().slice(0, 4000); p.title = null; }
  if (!text) bad('Testo della notifica mancante');
  const hint: AiHint | null = p.hint ?? (p.amount != null ? { amount: p.amount, currency: p.currency, merchant: p.merchant, category: p.category } : null);
  const ref = p.ref ? String(p.ref).slice(0, 80) : null;
  // Con l'ora della notifica, due pagamenti uguali in momenti diversi sono due eventi (caso 104); il reinvio dello
  // stesso evento porta la stessa ora o lo stesso codice.
  const posted = p.posted_at != null && String(p.posted_at).trim() ? String(p.posted_at).trim().slice(0, 40) : null;
  // Con il riferimento della banca la stessa ricevuta è sempre lo stesso evento, a qualunque ora e da qualunque telefono
  // arrivi (casi 212, 223: la v6 manda l'ora di esecuzione, diversa a ogni inoltro).
  // Il riferimento della banca vale più del codice del file della coda: la stessa ricevuta arrivata diretta da un telefono
  // e dalla coda di un altro (codici diversi) è un solo pagamento (caso 304). Senza riferimento vale il codice.
  const bankRef = bankReference(text);
  let hash = await sha256Hex(bankRef ? `rrn|${bankRef}` : ref ? `ref|${ref}` : `${p.app ?? ''}|${p.title ?? ''}|${text}${posted ? `|${posted}` : ''}`);
  const captureId = existingCaptureId ?? newId('cap');
  const received = nowIso();
  // Un evento riconoscibile (codice o ora) si "prenota" in modo atomico: due consegne simultanee non creano due
  // spese (caso 108). Se l'elaborazione fallisce la prenotazione si toglie, così il reinvio non va perso.
  const claim = !existingCaptureId && (ref || posted || bankRef);
  if (claim) {
    const takeSql = (h: string) => db.prepare('INSERT OR IGNORE INTO capture_claims (user_id, hash, created_at) VALUES (?, ?, ?) RETURNING 1').bind(userId, h, received);
    const take = (h: string) => takeSql(h).all();
    // Indice forzato sull'impronta (audit del 10 dic, secondo giro): senza, il pianificatore sceglieva quello che dà
    // l'ordine (`captures_user`) e scorreva tutte le notifiche dell'account a ogni notifica nuova.
    const seenSql = (h: string) => db.prepare('SELECT id, transaction_id, status, text, app, title FROM captures INDEXED BY captures_hash WHERE user_id = ? AND hash = ? AND id <> ? ORDER BY received_at LIMIT 1').bind(userId, h, captureId);
    const seenOf = (h: string) => seenSql(h).first<SeenCapture>();
    // La prenotazione e la notifica già ricevuta con la stessa impronta si leggono insieme: dopo l'unione di un ospite, un
    // ripristino o i 90 giorni della pulizia notturna la prenotazione non c'è più ma la ricevuta sì, e senza il codice del
    // telefono il controllo dopo guarda solo 30 minuti (audit del 10 dic, D18: 31 € addebitati due volte). Vale come
    // prenotata: stessa ricevuta = doppione, altrimenti la variante come sotto.
    /** Prenotazione senza notifica da più di un minuto: si libera, si toglie ciò che il tentativo morto aveva scritto, si riprende. */
    const takeStale = async (h: string) => {
      const old = new Date(Date.now() - BUSY_MS).toISOString();
      const freed = await db.prepare('DELETE FROM capture_claims WHERE user_id = ? AND hash = ? AND created_at < ? RETURNING 1').bind(userId, h, old).all();
      if (!freed.results.length) return { results: [] };
      await undoDead(db, userId, h, old);
      return take(h);
    };
    const [took, before] = await db.batch([takeSql(hash), seenSql(hash)]);
    const known = (before.results[0] ?? null) as SeenCapture | null;
    let got: { results: unknown[] } = known ? { results: [] } : took;
    // Prenotazione riuscita, ma questa ricevuta può essere già registrata sotto la chiave della sua variante: la
    // prenotazione primaria sparisce con la pulizia dei 90 giorni, un'unione o un ripristino, e allora il reinvio
    // contava il pagamento una seconda volta (audit del 13 dic: −160 € invece di −80).
    if (got.results.length && bankRef) {
      const keys = await ownVariant(db, userId, { app: p.app ?? null, title: p.title ?? null, text, hint });
      for (const [i, k] of keys.entries()) {
        const twin = await seenOf(await sha256Hex(`rrn|${bankRef}|${k}`));
        // La chiave senza negozio è quella di prima del 12 dic 2026: vale solo se è proprio la stessa ricevuta
        // (stesso testo), se no due acquisti diversi con lo stesso riferimento tornerebbero a confondersi (T1).
        if (twin && (i === 0 || twin.text === text)) {
          await db.prepare('DELETE FROM capture_claims WHERE user_id = ? AND hash = ?').bind(userId, hash).run().catch(() => {});
          return settled(db, userId, { status: 'duplicate', capture_id: twin.id, transaction_id: twin.transaction_id ?? undefined });
        }
      }
    }
    if (!got.results.length) {
      let seen = known ?? await seenOf(hash);
      // Prenotazione rimasta senza la sua notifica (es. dopo «Sostituisci» col backup di prima): non è un doppione, la
      // ricevuta si registra (caso 305). Solo se la prenotazione ha più di un minuto: una consegna contemporanea ancora
      // in corso non ha ancora scritto la notifica.
      if (!seen) got = await takeStale(hash);
      // Stesso riferimento della banca ma non lo stesso pagamento: l'avviso «in attesa» o «rifiutato» seguito dalla
      // ricevuta contabilizzata (caso 308), o due banche che usano lo stesso numero locale per acquisti diversi (caso
      // 309). Vale la seconda prenotazione per riferimento, valuta e importo: la stessa ricevuta reinviata resta una.
      if (!got.results.length && seen && bankRef) {
        // Sotto la stessa impronta primaria l'account può avere più ricevute: due profili riuniti ne registrano ognuno
        // una, perché nel suo profilo la prenotazione riusciva (audit del 13 dic: il reinvio della seconda diventava un
        // terzo pagamento, −69 € invece di −50). Si guardano tutte e vale la prima di cui questa è la stessa ricevuta.
        const others = (await db.prepare(`SELECT id, transaction_id, status, text, app, title FROM captures INDEXED BY captures_hash
            WHERE user_id = ? AND hash = ? AND id <> ? ORDER BY received_at LIMIT 5`).bind(userId, hash, captureId).all<SeenCapture>()).results;
        let variant: string | null = null;
        for (const cand of others.length ? others : [seen]) {
          const v = await bankVariant(db, userId, cand, { app: p.app, title: p.title, text, hint });
          if (!v) { seen = cand; variant = null; break; }
          variant ??= v;
        }
        if (variant) {
          hash = await sha256Hex(`rrn|${bankRef}|${variant}`);
          // Come per l'impronta principale: la notifica già registrata vale quanto la prenotazione. Dopo l'unione di un
          // ospite, un ripristino o la pulizia dei 90 giorni la prenotazione della variante non c'è più ma la ricevuta
          // sì, e senza questo controllo il reinvio diventava un secondo pagamento (G7, audit del 12 dic di Codex).
          let twin = await seenOf(hash);
          // Ricevuta registrata prima del 12 dic 2026: la sua chiave non aveva il negozio. Vale solo con lo stesso
          // testo, così due acquisti diversi con lo stesso riferimento restano due (T1).
          if (!twin && variant.includes('|')) {
            const old = await seenOf(await sha256Hex(`rrn|${bankRef}|${variant.slice(0, variant.lastIndexOf('|'))}`));
            if (old && old.text === text) twin = old;
          }
          got = twin ? { results: [] } : await take(hash);
          if (!got.results.length) {
            seen = twin ?? await seenOf(hash);
            // Anche la prenotazione di una variante può essere rimasta senza notifica (tentativo interrotto): restava
            // «in corso» per sempre e la riga non usciva mai dalla coda.
            if (!seen) got = await takeStale(hash);
          }
        }
      }
      // Senza notifica salvata la prima consegna è ancora in corso (e può fallire): il comando v8 non toglie la spesa dal
      // suo file finché non è davvero registrata (in_flight).
      if (!got.results.length) return settled(db, userId, { status: 'duplicate', capture_id: seen?.id ?? captureId, transaction_id: seen?.transaction_id ?? undefined, ...(seen ? {} : { in_flight: true }) });
    }
  } else if (existingCaptureId && bankRef && !opts.separate) {
    // «Riprova» su una notifica rimasta non riconosciuta (di solito dopo aver aggiunto un lettore): non prenota niente,
    // perché la sua riga c'è già, ma la stessa ricevuta può essere già diventata un movimento arrivando da un'altra
    // notifica dello stesso riferimento della banca (audit del 13 dic: −160 € invece di −80). Si guardano l'impronta
    // primaria e le chiavi di variante che questa ricevuta produce, e vale solo se è davvero la stessa ricevuta.
    const paid = (h: string) => db.prepare(`SELECT id, transaction_id, status, text, app, title FROM captures INDEXED BY captures_hash
        WHERE user_id = ? AND hash = ? AND id <> ? AND transaction_id IS NOT NULL ORDER BY received_at LIMIT 1`).bind(userId, h, captureId).first<SeenCapture>();
    const n = { app: p.app ?? null, title: p.title ?? null, text, hint };
    for (const k of ['', ...(await ownVariant(db, userId, n)).map((v) => `|${v}`)]) {
      const cand = await paid(await sha256Hex(`rrn|${bankRef}${k}`));
      if (!cand || await bankVariant(db, userId, cand, n)) continue;
      await db.prepare('UPDATE captures SET status = ?, detail = ?, transaction_id = ? WHERE id = ? AND user_id = ?')
        .bind('duplicate', 'Stessa ricevuta già registrata', cand.transaction_id, captureId, userId).run();
      return { status: 'duplicate', capture_id: captureId, transaction_id: cand.transaction_id ?? undefined };
    }
  }
  try {
    // Il segno «in corso» si mette prima che la ricevuta diventi visibile (con le prime letture); lo toglie chi chiama,
    // quando ha finito tutto ciò che può ancora annullarla (`releaseCapture`), o qui sotto se l'elaborazione fallisce.
    return await processClaimed(db, userId, deviceId, p, text, hint, ref, hash, captureId, received, claim ? hash : '', existingCaptureId, opts);
  } catch (e) {
    // Elaborazione fallita a metà: si toglie ciò che questo tentativo ha scritto, così il reinvio (dalla coda del server o
    // dal telefono) riparte pulito e non aggiunge una seconda copia (caso 190: tre accrediti da 40 € e un addebito).
    // Il profilo non c'è più: l'ospite è appena entrato in un account. Non è un rifiuto: la notifica va in coda e si
    // registra nell'account, dove è passato il telefono (24 dic 2026).
    const moved = e instanceof HttpError && e.status === 409;
    if (moved || !(e instanceof HttpError)) await undoAttempt(db, userId, captureId, received, !existingCaptureId).catch(() => {});
    if (claim) await db.prepare('DELETE FROM capture_claims WHERE user_id = ? AND hash = ?').bind(userId, hash).run().catch(() => {});
    if (!existingCaptureId) await releaseCapture(db, userId, captureId);
    throw moved ? new Error(e.message) : e;
  }
}

/** Valuta e importo con segno: ciò che distingue due avvisi con lo stesso riferimento della banca. */
const keyOf = (p: { currency: string; direction: string; amount: number }) => `${p.currency}|${p.direction === 'income' ? '' : '-'}${toMilli(p.amount)}`;
const shop = (m: string | null) => (m ? foldSearch(m).replace(/\s+/g, ' ').trim() : '');
/**
 * Lo stesso negozio scritto in due modi dalla notifica e dall'SMS della stessa banca: accenti, trattini, sigle o il
 * quartiere in più («Café Batu-Bolong» e «CAFE BATU BOLONG», «WARUNG MADE» e «WARUNG MADE UBUD»). Con lo stesso
 * riferimento e lo stesso importo restano una ricevuta sola (D5, PR 19 ripresa il 20 dic 2026); due negozi davvero
 * diversi no (T1, D04), con il criterio di `sameMerchant`: una parola generica da sola («Warung») non basta.
 */
const sameShopName = (a: string, b: string) => a === b || sameMerchant(a, b);

/**
 * Le chiavi della variante che questa ricevuta ha di per sé, senza confronto con la notifica di prima: la chiave di
 * adesso (con il negozio) e quella senza, che è come si salvavano prima del 12 dic 2026. Servono a riconoscere il
 * reinvio di una ricevuta registrata come variante quando la sua prenotazione primaria non c'è più (pulizia dei 90
 * giorni, unione, ripristino) o è stata salvata con la chiave vecchia.
 */
async function ownVariant(db: D1Database, userId: string, n: { app: string | null; title: string | null; text: string; hint: AiHint | null }): Promise<string[]> {
  const parsers = await loadParsers(db, userId);
  const now = parseNotification(n, parsers);
  if (!now) return [];
  const plain = (n.hint && parseNotification({ ...n, hint: null }, parsers)) || now;
  const key = keyOf(now);
  const b = shop(plain.merchant);
  return b ? [`${key}|${b}`, key] : [key];
}

/**
 * Una ricevuta con lo stesso riferimento della banca di una notifica già arrivata è un evento diverso se quella non era un
 * pagamento (in attesa, rifiutata: nessun movimento) o se l'importo letto è un altro. Restituisce la chiave del pagamento
 * («EUR|-80000») oppure null se è la stessa ricevuta.
 */
async function bankVariant(db: D1Database, userId: string, seen: SeenCapture,
  n: { app: string | null; title: string | null; text: string; hint: AiHint | null }): Promise<string | null> {
  if (seen.status === 'duplicate') return null;
  const parsers = await loadParsers(db, userId);
  const now = parseNotification(n, parsers);
  if (!now) return null; // anche questa non è un pagamento: niente da registrare
  const key = keyOf(now);
  // Senza i campi suggeriti dal telefono: il nome di Apple Intelligence non deve cambiare la chiave.
  const plain = (n.hint && parseNotification({ ...n, hint: null }, parsers)) || now;
  const b = shop(plain.merchant);
  // Il negozio sta sempre nella chiave, non solo quando l'importo coincide: con lo stesso riferimento, due acquisti
  // diversi dello stesso importo (80 €, poi 12 € e 12 € in due negozi) avevano la stessa chiave e il terzo si perdeva
  // (T1, audit del 12 dic di Codex). La stessa ricevuta reinviata non arriva mai qui: esce sotto con `null`.
  const withShop = (k: string) => (b ? `${k}|${b}` : k);
  if (!seen.transaction_id && seen.status === 'unrecognized') return withShop(key);
  // Il confronto con la notifica di prima si fa sul solo testo, per tutte e due (audit del 10 dic, secondo giro): la
  // lettura del telefono (`amount` nel corpo) poteva scegliere un altro importo dello stesso testo, e la stessa ricevuta
  // reinviata diventava un secondo pagamento. Stesso testo = stessa lettura = stessa ricevuta.
  // Con l'app e il titolo con cui è arrivata, non quelli di adesso: l'importo può stare nel titolo, e rileggere il
  // vecchio testo sotto il titolo nuovo faceva sembrare la stessa ricevuta due pagamenti diversi (T3, 12 dic).
  const before = seen.text ? parseNotification({ app: seen.app ?? null, title: seen.title ?? null, text: seen.text, hint: null }, parsers) : null;
  if (!before) {
    // Il testo di prima non si legge più: il lettore che l'aveva letto è stato spento o cambiato. La ricevuta registrata
    // resta il riferimento, quindi si confronta con il movimento che aveva creato (audit del 13 dic: una spesa di
    // un'altra banca con lo stesso riferimento spariva, −80 € invece di −92). Senza movimento non era un pagamento.
    const tx = seen.transaction_id
      ? await db.prepare('SELECT currency, amount, merchant_raw, merchant FROM transactions WHERE id = ? AND user_id = ? AND deleted_at IS NULL')
        .bind(seen.transaction_id, userId).first<{ currency: string; amount: number; merchant_raw: string | null; merchant: string | null }>()
      : null;
    if (!tx) return null;
    const milli = roundMilli(toMilli(now.amount), now.currency) * (now.direction === 'income' ? 1 : -1);
    if (tx.currency !== now.currency || tx.amount !== milli) return withShop(key);
    const was = shop(tx.merchant_raw ?? tx.merchant);
    return was && b && !sameShopName(was, b) ? `${key}|${b}` : null;
  }
  if (keyOf(before) !== keyOf(plain)) return withShop(key);
  // Stesso importo ma un altro negozio: due banche che riusano lo stesso numero per due acquisti (audit del 10 dic, D04:
  // 35 € in cartoleria e 35 € in farmacia diventavano uno). La stessa ricevuta inoltrata da due telefoni ha lo stesso
  // testo e lo stesso negozio (casi 212, 223); senza negozio letto non si può dire, e resta una.
  const a = shop(before.merchant);
  return a && b && !sameShopName(a, b) ? `${key}|${b}` : null;
}

/** Notifica già ricevuta con la stessa impronta: testo, app e titolo com'erano quando è arrivata. */
type SeenCapture = { id: string; transaction_id: string | null; status: string; text: string | null; app?: string | null; title?: string | null };

/** Toglie una notifica già elaborata (movimenti, notifica ricevuta e prenotazione) per rifarla da capo al reinvio. */
async function undoCapture(db: D1Database, userId: string, captureId: string) {
  const cap = await db.prepare('SELECT hash FROM captures WHERE id = ? AND user_id = ?').bind(captureId, userId).first<{ hash: string }>();
  await undoAttempt(db, userId, captureId, '0000', true);
  if (cap) await db.prepare('DELETE FROM capture_claims WHERE user_id = ? AND hash = ?').bind(userId, cap.hash).run();
}

/** Toglie i movimenti (con le etichette) e la notifica ricevuta scritti da un tentativo fallito. */
async function undoAttempt(db: D1Database, userId: string, captureId: string, since: string, dropCapture: boolean) {
  const own = 'SELECT id FROM transactions WHERE user_id = ? AND capture_id = ? AND created_at >= ?';
  await db.batch([
    db.prepare(`DELETE FROM transaction_labels WHERE transaction_id IN (${own})`).bind(userId, captureId, since),
    db.prepare('DELETE FROM transactions WHERE user_id = ? AND capture_id = ? AND created_at >= ?').bind(userId, captureId, since),
    // «Riprova» su una notifica già ricevuta: se risultava registrata con il movimento appena tolto torna da riprovare,
    // altrimenti restava «già creata» per sempre, senza la spesa (24 dic 2026).
    dropCapture ? db.prepare('DELETE FROM captures WHERE id = ? AND user_id = ?').bind(captureId, userId)
      : db.prepare(`UPDATE captures SET status = 'unrecognized', detail = 'Non registrata: puoi riprovare', transaction_id = NULL
          WHERE id = ? AND user_id = ? AND transaction_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM transactions t WHERE t.id = captures.transaction_id)`).bind(captureId, userId),
  ]);
}

/**
 * Motivi «da rivedere» che i due lati di un prelievo non ereditano dalla spesa: un prelievo non ha categoria, e
 * «Lettura incerta» dice solo che manca il nome del negozio, che a un prelievo non serve (audit dell'8 dic sera, A3).
 */
const SKIP_ON_LEG = new Set([NO_CATEGORY, ASK_CATEGORY, LOW_CONFIDENCE]);

async function processClaimed(db: D1Database, userId: string, deviceId: string | null, p: CapturePayload & { title: string | null; app: string | null }, text: string,
  hint: AiHint | null, ref: string | null, hash: string, captureId: string, received: string, claimHash: string, existingCaptureId?: string, opts: CaptureOptions = {}, reread = 0): Promise<CaptureResult> {
  const print = await noticePrint(p.title, text);
  const saveSql = (status: string, detail: string | null, txId: string | null = null) => (existingCaptureId
    ? db.prepare('UPDATE captures SET status = ?, detail = ?, transaction_id = ? WHERE id = ? AND user_id = ?').bind(status, detail, txId, captureId, userId)
    : db.prepare('INSERT INTO captures (id, user_id, device_id, received_at, posted_at, app, title, text, hint, hash, status, detail, transaction_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(captureId, userId, deviceId, received, p.posted_at ?? null, p.app ?? null, p.title ?? null, text, hint ? JSON.stringify(hint) : null, hash, status, detail, txId));
  const save = (status: string, detail: string | null, txId: string | null = null) => saveSql(status, detail, txId).run();

  // Tutto ciò che serve prima di leggere il testo, in un viaggio solo verso D1 insieme al segno «in corso». Il piano
  // gratuito concede 50 chiamate a D1 per richiesta: una notifica ne faceva 22-24, quindi già la seconda della coda le
  // superava (23 dic 2026).
  type Seen = { id: string; transaction_id: string | null };
  const [parserRows, zone, again, recent] = await db.batch<Record<string, unknown>>([
    parsersSql(db, userId),
    db.prepare('SELECT timezone FROM users WHERE id = ?').bind(userId),
    // Spesa dalla coda del comando già arrivata (la risposta si era persa senza rete).
    db.prepare('SELECT id, transaction_id FROM captures INDEXED BY captures_hash WHERE user_id = ? AND hash = ? LIMIT 1').bind(userId, hash),
    db.prepare("SELECT id, transaction_id FROM captures INDEXED BY captures_hash WHERE user_id = ? AND hash = ? AND received_at >= ? AND status IN ('created', 'review') LIMIT 1")
      .bind(userId, hash, new Date(Date.now() - 30 * 60_000).toISOString()),
    ...(existingCaptureId ? [] : [setBusy(db, userId, captureId, received, claimHash, `${deviceId ?? ''},${print.title},${print.body}`)]),
  ]);
  const parsers = parserRows.results as unknown as ParserDef[];
  const timeZone = (zone.results[0]?.timezone as string | null) ?? DEFAULT_TIMEZONE;
  if (!existingCaptureId && ref && again.results.length) {
    const seen = again.results[0] as Seen;
    return settled(db, userId, { status: 'duplicate', capture_id: seen.id, transaction_id: seen.transaction_id ?? undefined });
  }
  if (!existingCaptureId && recent.results.length) {
    const dup = recent.results[0] as Seen;
    // L'originale è ancora in elaborazione: niente copia «doppione» che punti a un movimento che può sparire.
    const first = await settled(db, userId, { status: 'duplicate', capture_id: dup.id, transaction_id: dup.transaction_id ?? undefined });
    if (first.in_flight) return first;
    await save('duplicate', 'Stessa notifica già ricevuta', dup.transaction_id);
    return { status: 'duplicate', capture_id: captureId, transaction_id: dup.transaction_id ?? undefined };
  }

  const parsed = parseNotification({ app: p.app, title: p.title, text, hint }, parsers);
  // Lo stesso tetto degli importi scritti a mano (`MAX_AMOUNT`, U18): oltre è un numero letto male (un telefono, un codice) e
  // rovinerebbe `account_totals` anche dopo l'eliminazione (audit Fable del 9 dic).
  if (!parsed || !(parsed.amount <= MAX_AMOUNT)) {
    await save('unrecognized', 'Nessun importo riconosciuto');
    return { status: 'unrecognized', capture_id: captureId };
  }

  const occurred = normalizePostedAt(p.posted_at, timeZone);
  // Fuso del telefono (comando iPhone): dice dove eri, per il paese della spesa (shared/countries.ts).
  const phoneTz = hasZoneOffset(p.posted_at) ? 1 : null;
  const sign = parsed.direction === 'income' ? 1 : -1;
  const amount = roundMilli(toMilli(parsed.amount), parsed.currency) * sign;
  const merchantRaw = parsed.merchant;
  // Carta e conto imparati per questa fonte (titolo o app), altrimenti il nome dell'app se si conosce.
  const key = sourceKey(p.app, p.title);
  const precise = titleKey(p.app, p.title);
  // Carta e conto imparati per una chiave (fonte, telefono o carta scritta nella notifica), tutti in una lettura.
  // Prima quello imparato per questo telefono: due iPhone con la stessa banca (stesso titolo) ma carte diverse vanno ognuno
  // sul suo conto (caso 253: entrambi finivano su Lavoro).
  // Ancora prima la carta scritta nella notifica: due carte della stessa banca sullo stesso telefono (caso 300).
  const ending = cardEnding(text);
  const from = precise ?? key;
  const byCardKey = ending && from ? `card:${from}|${ending}` : null;
  const byDeviceKey = deviceId && from ? `dev:${deviceId}|${from}` : null;
  const keys = [...new Set([byCardKey, byDeviceKey, precise, key].filter((k): k is string => !!k))];
  // Cambio, nome unito, fonti imparate e regole non dipendono l'uno dall'altro: si leggono insieme.
  type Source = { key: string; card: string | null; account_id: string | null };
  const [conv, merchant, sources, rulesOf] = await Promise.all([
    convertToEur(db, amount, parsed.currency, occurred),
    canonicalMerchant(db, userId, cleanMerchantName(merchantRaw)),
    keys.length ? db.prepare(`SELECT key, card, account_id FROM capture_sources WHERE user_id = ? AND key IN (${placeholders(keys)})`).bind(userId, ...keys).all<Source>().then((r) => r.results) : [],
    loadRules(db, userId),
  ]);
  const learned = new Map(sources.map((r) => [r.key, r]));
  const firstOf = (...list: Array<string | null | undefined>) => list.map((k) => (k ? learned.get(k) : undefined)).find((r) => !!r) ?? null;
  const byDevice = firstOf(byCardKey, byDeviceKey);
  const general = firstOf(precise, key);
  // Il telefono decide il conto; la carta resta quella scelta per la banca (il telefono ne impara solo il conto).
  const source = byDevice ? { card: general?.card ?? null, account_id: byDevice.account_id } : general;
  // Ordine: carta scritta dall'utente per questa fonte ('' = nessuna carta, scelta), poi il lettore per banca, poi l'app.
  const card = source && source.card != null ? source.card || null : parsed.bank ?? appLabel(p.app);

  const rules = await classify(db, userId, {
    merchant, merchant_raw: merchantRaw, text, app: p.app ?? null, card, currency: parsed.currency, account_id: null,
    amount_eur: (conv?.amount_eur ?? 0) / 1000, amount_known: parsed.currency === 'EUR' || !!conv, occurred_at: occurred, source: 'capture',
  }, parsed.direction, [hint?.category, categoryText(text, parsed.amount)], rulesOf);
  if (rules.ignore) {
    await save('ignored', `Ignorata dalla regola ${rules.matched.join(', ')}`);
    return { status: 'ignored', capture_id: captureId };
  }

  const finalMerchant = rules.merchant ?? merchant;
  const category = rules.category_id;
  const categoryVia = rules.via;

  // Doppioni: stessa spesa arrivata da un altro telefono poco prima.
  const at = Date.parse(occurred);
  const windowStart = new Date(at - LATE_COPY_MS).toISOString();
  const windowEnd = new Date(at + LATE_COPY_MS).toISOString();
  // Una spesa divisa vale per il suo totale: la stessa ricevuta da 100 € dopo la divisione 70+30 è un doppione, un
  // acquisto vero da 30 € no (caso 169).
  const bankRef = bankReference(text);
  type Near = { id: string; amount: number; amount_eur: number; currency: string; merchant_raw: string | null; occurred_at: string; split_group: string | null; card: string | null; capture_id: string | null; deleted_at: string | null };
  // Tutte le spese da notifica di quei minuti, anche corrette o eliminate: la copia dell'altro telefono non le rimette.
  // Le quote di una spesa divisa si leggono qualunque sia la loro valuta: se la quota rimasta nella valuta della
  // notifica fosse l'unica letta, il gruppo non si troverebbe affatto (audit del 18 dic 2026).
  // Conto imparato (fonte o regola) ma archiviato: la spesa va sul conto principale e si chiede di controllare (caso 236).
  const wantedAccount = rules.account_id ?? source?.account_id ?? null;
  const [nearby, wanted, main, ...copyRows] = await db.batch<Record<string, unknown>>([
    db.prepare(`SELECT id, amount, amount_eur, currency, merchant_raw, occurred_at, split_group, card, capture_id, deleted_at FROM transactions INDEXED BY tx_user_time
      WHERE user_id = ? AND source = 'capture' AND occurred_utc BETWEEN ? AND ?`)
      .bind(userId, windowStart, windowEnd),
    activeAccountSql(db, userId, wantedAccount ?? ''),
    defaultAccountSql(db, userId),
    ...(deviceId && !opts.separate ? copySql(db, userId, deviceId, windowStart, windowEnd) : []),
  ]);
  const around = opts.separate ? [] : nearby.results as unknown as Near[];
  const copy = await copyOf(copyRows.map((x) => x.results), { deviceId, captureId, print, at, ref, samePayment: (n) => n.currency === parsed.currency && n.amount === amount && sameShopText(n.merchant_raw, merchantRaw) }, around);
  if (copy && !copy.late) {
    await save('duplicate', `${COUNTED_ONCE}: ${copy.sameAddress ? 'stessa notifica due volte in pochi secondi' : 'stessa notifica da un altro telefono'}`, copy.txId);
    return { status: 'duplicate', capture_id: captureId, transaction_id: copy.txId };
  }
  const nearRows = around.filter((n) => !n.deleted_at);
  const chosenAccount = (wanted.results[0]?.id as string | undefined) ?? null;
  const mainAccount = (main.results[0]?.id as string | undefined) ?? null;
  // Il totale di ogni spesa divisa conta tutte le sue quote, anche quelle spostate a un'altra ora (caso 207).
  const groups = [...new Set(nearRows.map((r) => r.split_group).filter((g): g is string => !!g))].slice(0, 90);
  type Group = { sum: number; head: string; eur: number; cur: string | null; no_fx: number; mine: number };
  const groupTotal = new Map<string, Group>();
  if (groups.length) {
    for (const g of (await db.prepare(`SELECT split_group AS g, SUM(amount) AS sum, SUM(amount_eur) AS eur,
          CASE WHEN MIN(currency) = MAX(currency) THEN MIN(currency) END AS cur,
          SUM(CASE WHEN ${fxMissingSql()} THEN 1 ELSE 0 END) AS no_fx, SUM(CASE WHEN currency = ?1 THEN 1 ELSE 0 END) AS mine,
          MIN(CASE WHEN id = split_group THEN id END) AS head, MIN(id) AS any_id FROM transactions
        WHERE user_id = ?2 AND deleted_at IS NULL AND split_group IN (${groups.map((_, i) => `?${i + 3}`).join(', ')}) GROUP BY split_group`)
      .bind(parsed.currency, userId, ...groups).all<Group & { g: string; head: string | null; any_id: string }>()).results) {
      groupTotal.set(g.g, { sum: g.sum, head: g.head ?? g.any_id, eur: g.eur, cur: g.cur, no_fx: g.no_fx, mine: g.mine });
    }
  }
  // Una spesa divisa in quote di valute diverse (24 € + 420.000 Rp) non ha un totale nella valuta della notifica: i due
  // importi sommati davano «420.024 EUR» e la stessa ricevuta inoltrata da un altro telefono diventava un secondo
  // pagamento (audit del 18 dic 2026: −90 € invece di −45). Con le valute miste si confronta il controvalore in euro.
  const myEur = conv ? Math.abs(conv.amount_eur) * sign : (parsed.currency === 'EUR' ? amount : null);
  const wholes = new Map<string, Near & { eur?: boolean }>();
  for (const r of nearRows) {
    const key = r.split_group ?? r.id;
    if (wholes.has(key)) continue;
    const g = r.split_group ? groupTotal.get(r.split_group) : undefined;
    if (!g) { if (r.currency === parsed.currency && r.amount === amount) wholes.set(key, r); continue; }
    if (g.cur === parsed.currency) wholes.set(key, { ...r, id: g.head, amount: g.sum, currency: g.cur });
    // Il confronto in euro vale solo per le quote in valute miste, e solo se una di loro e' nella valuta della notifica.
    // Una spesa divisa tutta in euro si confronta come quella intera: un acquisto vero da 50 $ (45 €) un minuto dopo
    // non e' la stessa ricevuta, ma dopo la divisione 24+21 veniva escluso come possibile doppione (audit del 19 dic
    // 2026, regressione della correzione del 18: −45 € invece di −90).
    else if (g.cur == null && g.mine > 0 && myEur != null && !g.no_fx) wholes.set(key, { ...r, id: g.head, amount: g.eur, currency: 'EUR', eur: true });
  }
  // Riferimenti della banca diversi: due pagamenti, anche a un minuto (caso 232). Il nome della carta da solo no: due
  // telefoni possono inoltrare la stessa ricevuta da app con titoli diversi.
  const refs = new Map<string, string | null>();
  const capIds = [...new Set([...wholes.values()].map((w) => w.capture_id).filter((x): x is string => !!x))].slice(0, 90);
  if (bankRef && capIds.length) {
    for (const r of (await db.prepare(`SELECT id, text FROM captures WHERE +user_id = ? AND id IN (${placeholders(capIds)})`).bind(userId, ...capIds)
      .all<{ id: string; text: string | null }>()).results) refs.set(r.id, r.text ? bankReference(r.text) : null);
  }
  const distinct = (n: Near) => !!bankRef && !!n.capture_id && !!refs.get(n.capture_id) && refs.get(n.capture_id) !== bankRef;
  const near = [...wholes.values()];
  const twin = near.find((n) => !!copy && n.capture_id === copy.captureId) ?? near.find((n) => !distinct(n)
    && isLikelyDuplicate(n, { amount: n.eur ? myEur! : amount, currency: n.eur ? 'EUR' : parsed.currency, merchant_raw: merchantRaw, occurred_at: occurred }));

  const reasons: string[] = [];
  if (wantedAccount && !chosenAccount) reasons.push(ARCHIVED_TARGET);
  if (twin) reasons.push(DUPLICATE);
  if (rules.ask) reasons.push(ASK_CATEGORY);
  if (parsed.ambiguous) reasons.push(AMBIGUOUS);
  if (!conv) reasons.push(FX_MISSING);
  if (!category && !rules.ask) reasons.push(isQrMerchant(finalMerchant) ? 'Pagato a un QR: scegli la categoria (la prossima volta allo stesso QR va da sola)' : NO_CATEGORY);
  if (parsed.confidence === 'low') reasons.push(LOW_CONFIDENCE);
  if (rules.review) reasons.push(RULE_REVIEW);
  const status = reasons.length ? 'review' : 'confirmed';

  // Due telefoni mandano la stessa notifica nello stesso istante: ognuno legge prima che l'altro abbia scritto, e la spesa
  // contava due volte. La scrittura vale solo se nel frattempo non è comparsa un'altra spesa uguale; se c'è si rilegge.
  const alone = opts.separate || reread >= MAX_REREAD ? undefined : {
    sql: `NOT EXISTS (SELECT 1 FROM transactions x INDEXED BY tx_user_time WHERE x.user_id = ? AND x.occurred_utc BETWEEN ? AND ? AND x.source = 'capture'
      AND x.deleted_at IS NULL AND x.currency = ? AND x.amount = ? AND x.capture_id IS NOT ? AND x.id NOT IN (SELECT value FROM json_each(?)))`,
    binds: [userId, windowStart, windowEnd, parsed.currency, amount, captureId, JSON.stringify(around.map((n) => n.id))],
  };
  const readAgain = (e: unknown) => {
    if (!alone || !(e instanceof HttpError) || e.status !== 409) throw e;
    return processClaimed(db, userId, deviceId, p, text, hint, ref, hash, captureId, received, claimHash, existingCaptureId, opts, reread + 1);
  };

  // Prelievo al bancomat (o cambio valuta): i soldi passano dal conto principale ai contanti della valuta prelevata.
  // Non è una spesa: la spesa vera arriva quando si pagano i contanti. Si spegne in Funzioni (atm_transfer).
  if (parsed.direction !== 'income' && isSeed(category, 'cat_fin_atm') && (await accountInfo(db, userId)).features.atm_transfer) {
    const cash = await cashAccountFor(db, userId, parsed.currency);
    // Lo stesso conto imparato di poco sopra: non si richiede al database una seconda volta.
    const learned = chosenAccount;
    // Conto da cui si preleva: mai lo stesso contante in cui entrano i soldi (caso 52). Se non si sa, si chiede.
    const fallback = mainAccount;
    const from = learned && learned !== cash ? learned : fallback && fallback !== cash && !learned ? fallback : null;
    // I motivi della lettura e delle regole valgono anche qui (audit dell'8 dic sera, A3): un importo letto male non
    // diventa un giroconto confermato. Si parte da quelli della spesa invece di riscriverli (audit dell'11 dic): erano
    // due elenchi a mano, e un motivo nuovo non arrivava qui, dove senza motivi il lato nasce confermato e muove i saldi.
    const legReasons = [...reasons.filter((r) => !SKIP_ON_LEG.has(r) && !r.startsWith('Pagato a un QR')), ...(from ? [] : [PICK_SOURCE])];
    const group = newId('trf');
    const abs = Math.abs(amount);
    const absEur = conv ? Math.abs(conv.amount_eur) : 0;
    const leg = (account: string | null, sign: number): NewTx => ({
      type: 'transfer', account_id: account, amount: abs * sign, currency: parsed.currency, occurred_at: occurred,
      merchant_raw: merchantRaw, merchant: sign > 0 ? `Prelievo ${finalMerchant ?? ''}`.trim() : finalMerchant ?? 'Prelievo', category_id: null, nature: null, card,
      source: 'capture', status: legReasons.length ? 'review' : 'confirmed', review_reason: legReasons.join(' · ') || null, transfer_group: group,
      // Due prelievi uguali a un minuto: la coppia nuova resta un prelievo, esclusa dai saldi finché non si decide (caso 51).
      duplicate_of: twin?.id ?? null, capture_id: captureId, rule_ids: rules.matched, labels: [], phone_tz: phoneTz,
      ...(conv ? { amount_eur: absEur * sign, fx_rate: conv.fx_rate, fx_date: conv.fx_date } : { amount_eur: 0 }),
    });
    // I due lati insieme, in un solo batch: mai l'accredito senza l'addebito (caso 190).
    let inId: string;
    try { [inId] = await insertTransactions(db, userId, [leg(cash, 1), leg(from, -1)], alone); } catch (e) { return readAgain(e); }
    if (opts.failAfterInsert) throw new Error('D1_ERROR: scrittura finta fallita');
    await db.batch([saveSql(legReasons.length ? 'review' : 'created', [parsed.via, `prelievo verso ${parsed.currency === 'EUR' ? 'Contanti' : `Contanti ${parsed.currency}`}`].filter(Boolean).join(' · '), inId),
      ...(deviceId ? [touchDevice(db, deviceId)] : [])]);
    return { status: legReasons.length ? 'review' : 'created', capture_id: captureId, transaction_id: inId, summary: `Prelievo ${formatMoney(abs, parsed.currency)}` };
  }

  let txId: string;
  try {
    txId = await insertTransaction(db, userId, {
      type: parsed.direction === 'income' ? 'income' : 'expense',
      account_id: chosenAccount ?? mainAccount,
      amount, currency: parsed.currency, occurred_at: occurred,
      merchant_raw: merchantRaw, merchant: finalMerchant, category_id: category,
      nature: rules.nature ?? null, card, source: 'capture', status,
      review_reason: reasons.join(' · ') || null, review_choices: rules.ask ?? null,
      duplicate_of: twin?.id ?? null, capture_id: captureId, rule_ids: rules.matched, labels: rules.labels, phone_tz: phoneTz,
      ...(conv ?? {}),
    }, alone);
  } catch (e) { return readAgain(e); }
  if (opts.failAfterInsert) throw new Error('D1_ERROR: scrittura finta fallita');
  // Natura, ricevuta e ora del telefono in una scrittura sola: se fallisce, l'annullamento toglie anche il movimento.
  const detail = [parsed.via, categoryVia ? `categoria da ${categoryVia}` : null].filter(Boolean).join(' · ');
  await db.batch([
    ...(!rules.nature && category ? [db.prepare(`UPDATE transactions SET nature = (SELECT COALESCE(c.nature, p.nature) FROM categories c LEFT JOIN categories p ON p.id = c.parent_id AND p.user_id = c.user_id
        WHERE c.id = ?1 AND c.user_id = ?3) WHERE id = ?2 AND user_id = ?3`).bind(category, txId, userId)] : []),
    saveSql(status === 'review' ? 'review' : 'created', detail, txId),
    ...(deviceId ? [touchDevice(db, deviceId)] : []),
  ]);
  const summary = `${finalMerchant ?? 'Spesa'} ${formatMoney(conv?.amount_eur ?? amount, conv ? 'EUR' : parsed.currency)}`;
  return {
    status: status === 'review' ? 'review' : 'created',
    capture_id: captureId,
    transaction_id: txId,
    summary,
    ...(status === 'review' ? { notify: `Da rivedere: ${summary}` } : {}),
    // Il verso serve a chi chiama anche quando la categoria c'è: con una notifica di entrata partiva lo stesso l'avviso
    // «Budget del mese superato» (audit del 12 dic 2026, terzo giro: era restituito solo nel ramo `needs_ai`, quindi
    // `direction !== 'income'` era sempre vero).
    direction: parsed.direction === 'income' ? 'income' as const : 'expense' as const,
    // QR personale di WeChat o Alipay: il nome non c'è, né l'AI né Apple Intelligence possono indovinare.
    ...(!category && !rules.ask && !isQrMerchant(finalMerchant) ? { needs_ai: true } : {}),
  };
}

/**
 * La spesa già registrata di cui questa notifica è la copia. Ogni telefono manda una copia di ogni pagamento, quindi una
 * spesa accoglie una copia sola per telefono: due caffè uguali di fila restano due, in qualunque ordine arrivino.
 */
async function copyOf(read: Array<Array<Record<string, unknown>>>, me: { deviceId: string | null; captureId: string; print: NoticePrint; at: number; ref: string | null; samePayment: (n: CopyNear) => boolean },
  around: CopyNear[]): Promise<{ txId: string; captureId: string; late: boolean; sameAddress: boolean } | null> {
  if (!read.length) return null;
  const [linked, busy, others] = read as [CopyLink[], Array<{ hash: string }>, Array<{ n: number }>];
  const near = new Map<string, CopyNear>();
  for (const n of around) if (n.capture_id && n.capture_id !== me.captureId && !near.has(n.capture_id)) near.set(n.capture_id, n);
  const origin = new Map<string, { device: string | null; print: NoticePrint; txId: string | null }>();
  // Chi ha già scritto la spesa ma non ancora la ricevuta: telefono e impronte stanno nel segno «in corso».
  for (const b of busy) {
    const [, id, from] = b.hash.split('|');
    const [device, title, body] = (from ?? '').split(',');
    if (body) origin.set(id, { device: device || null, print: { title, body }, txId: null });
  }
  for (const k of linked) if (near.has(k.id)) origin.set(k.id, { device: k.device_id, print: await noticePrint(k.title, k.text), txId: k.transaction_id });
  let best: { txId: string; captureId: string; late: boolean; sameAddress: boolean; gap: number } | null = null;
  for (const [id, n] of near) {
    const o = origin.get(id);
    if (!o || !sameNotice(o.print, me.print, me.samePayment(n))) continue;
    const gap = Math.abs(Date.parse(n.occurred_at) - me.at);
    // Telefono sconosciuto (tolto da un ripristino): come lo stesso indirizzo, con più prudenza.
    const sameAddress = !o.device || o.device === me.deviceId;
    if (sameAddress ? gap > COPY_SAME_ADDRESS_MS || !!me.ref || others[0].n > 0 : gap > LATE_COPY_MS) continue;
    const ids = new Set([o.txId, ...around.filter((x) => x.capture_id === id).map((x) => x.id)]);
    if (linked.some((k) => k.id !== id && k.device_id === me.deviceId && ids.has(k.transaction_id))) continue;
    if (!best || gap < best.gap) best = { txId: o.txId ?? n.id, captureId: id, late: gap > COPY_MS, sameAddress, gap };
  }
  return best;
}
/** Le notifiche legate alle spese di quei minuti, quelle ancora in corso e gli altri telefoni attivi: nel batch delle vicine. */
const copySql = (db: D1Database, userId: string, deviceId: string, from: string, to: string) => [
  db.prepare(`SELECT k.id, k.device_id, k.title, k.text, k.transaction_id FROM transactions t INDEXED BY tx_user_time
      CROSS JOIN captures k INDEXED BY captures_tx ON k.user_id = t.user_id AND k.transaction_id = t.id
      WHERE t.user_id = ? AND t.source = 'capture' AND t.occurred_utc BETWEEN ? AND ?`).bind(userId, from, to),
  db.prepare("SELECT hash FROM capture_claims WHERE user_id = ? AND hash >= 'busy|' AND hash < 'busy}'").bind(userId),
  db.prepare('SELECT COUNT(*) AS n FROM devices WHERE user_id = ? AND id <> ? AND revoked_at IS NULL AND last_seen_at >= ?').bind(userId, deviceId, isoInDays(-2)),
];
type CopyLink = { id: string; device_id: string | null; title: string | null; text: string; transaction_id: string };
type CopyNear = { id: string; amount: number; currency: string; merchant_raw: string | null; occurred_at: string; capture_id: string | null };

/** Il conto contanti di una valuta (tipo "cash"); se manca si crea "Contanti IDR", "Contanti USD"… */
async function cashAccountFor(db: D1Database, userId: string, currency: string): Promise<string> {
  const find = () => db.prepare("SELECT id FROM accounts WHERE user_id = ? AND type = 'cash' AND currency = ? AND archived = 0 ORDER BY position, created_at LIMIT 1")
    .bind(userId, currency).first<{ id: string }>();
  const row = await find();
  if (row) return row.id;
  // Creato solo se manca ancora, in un'unica istruzione: due primi prelievi in parallelo non creano due portafogli (caso 237).
  await db.prepare(`INSERT INTO accounts (id, user_id, name, type, currency, initial_balance, position, created_at)
      SELECT ?, ?, ?, 'cash', ?, 0, (SELECT COALESCE(MAX(position), 0) + 1 FROM accounts WHERE user_id = ?), ?
      WHERE NOT EXISTS (SELECT 1 FROM accounts WHERE user_id = ? AND type = 'cash' AND currency = ? AND archived = 0)`)
    .bind(newId('acc'), userId, `Contanti ${currency}`, currency, userId, nowIso(), userId, currency).run();
  return (await find())!.id;
}

/** Ingresso pubblico per i telefoni: /api/in/<token>. Accetta JSON o testo semplice. */
export const inboundApi = new Hono<AppEnv>();

/**
 * Registro di ogni richiesta del telefono (tabella inbound_log, Altro › Cattura): ora, percorso, versione del comando,
 * dimensione e inizio del corpo, risposta del server. Serve a capire se un'automazione arriva fin qui e cosa manda
 * (30 nov 2026: col comando v4/v5 le spese non arrivavano e non si sapeva perché). Il token non si salva mai.
 */
inboundApi.use('*', async (c, next) => {
  const parts = c.req.path.split('/').filter(Boolean); // api, in, <token>, [batch|hint|ping]
  const token = parts[2] ?? '';
  const sub = parts[3] ?? '';
  let raw = '';
  try { raw = await c.req.text(); } catch { /* corpo illeggibile */ }
  await next();
  const res = c.res;
  const status = res.status;
  let result: string | null = null;
  try {
    if ((res.headers.get('content-type') ?? '').includes('json')) {
      const j = await res.clone().json() as Record<string, unknown>;
      result = [j.status, j.error, j.count != null ? `${j.count} lette` : null, j.queued ? `${j.queued} in coda` : null, j.hint ? 'chiede la categoria' : null]
        .filter(Boolean).join(' · ').slice(0, 200) || null;
    }
  } catch { /* risposta non JSON */ }
  c.executionCtx.waitUntil((async () => {
    // Indirizzo sconosciuto: niente da attribuire, quindi nessuna riga.
    await c.env.DB.prepare(`INSERT INTO inbound_log (user_id, device_id, at, path, version, content_type, bytes, sample, status, result)
        SELECT user_id, id, ?, ?, ?, ?, ?, ?, ?, ? FROM devices WHERE token_hash = ?`)
      .bind(nowIso(), sub || 'notifica', c.req.query('v') ?? null, (c.req.header('content-type') ?? '').slice(0, 80) || null,
        raw.length, raw.slice(0, 300) || null, status, result, await sha256Hex(token))
      .run();
  })().catch(() => {}));
});

/** Legge la notifica dal corpo grezzo (JSON, modulo o testo semplice). */
async function readPayload(type: string, raw: string): Promise<CapturePayload> {
  let payload: CapturePayload;
  if (type.includes('application/json')) {
    try { payload = JSON.parse(raw) as CapturePayload; } catch { throw new HttpError(400, 'JSON non valido'); }
    // `null`, un numero o un elenco non sono una notifica: niente campi, quindi «Testo della notifica mancante» subito
    // (con `null` la richiesta finiva in coda e si riprovava cinque volte).
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) payload = {};
  } else if (type.includes('form')) {
    payload = Object.fromEntries((await new Request('https://x/', { method: 'POST', headers: { 'content-type': type }, body: raw }).formData()).entries()) as unknown as CapturePayload;
  } else payload = (parseMacroBody(raw) as CapturePayload | null) ?? { text: raw };
  // Titolo, app, negozio, categoria e valuta sono testi: un oggetto al loro posto (automazione configurata male) non ferma la spesa.
  // Un titolo fatto di sole cifre può arrivare come numero: resta il titolo (30 dic 2026: la spesa finiva in coda per niente).
  for (const k of ['title', 'app', 'merchant', 'category', 'currency'] as const) if (payload[k] != null) payload[k] = typeof payload[k] === 'object' ? null : String(payload[k]);
  if (typeof payload.posted_at !== 'string' && typeof payload.posted_at !== 'number') payload.posted_at = null;
  if (typeof payload.hint === 'string') {
    try { payload.hint = JSON.parse(payload.hint); } catch { payload.hint = null; }
  }
  return payload;
}

async function receive(env: Env, ctx: Pick<ExecutionContext, 'waitUntil'>, tokenHash: string, type: string, raw: string, receivedAt?: string, spent?: Set<string>) {
  // Solo test: il testo marcato fa finta che il database sia giù (dalla coda no: è tornato); con "-SEMPRE" l'errore
  // resta anche dalla coda, come una notifica che fa sempre fallire il server.
  if (env.TEST_DB_DOWN && raw.includes(env.TEST_DB_DOWN) && (!receivedAt || raw.includes(`${env.TEST_DB_DOWN}-SEMPRE`))) throw new Error('D1_ERROR: database finto giù');
  // Un corpo che non si legge risponde 400, ma solo a un indirizzo che esiste.
  const payload = await readPayload(type, raw).catch(async (e) => { await deviceByHash(env.DB, tokenHash); throw e; });
  // Versione del comando: la v3 la manda; il comando vecchio (v1) si riconosce dai campi letti con Apple Intelligence.
  const version = payload.v ? String(payload.v).slice(0, 10) : payload.can_hint ? '3' : payload.source === 'ios-shortcut' ? '1' : null;
  const dev = await env.DB.prepare('UPDATE devices SET last_seen_at = ?, client_version = COALESCE(?, client_version) WHERE token_hash = ? AND revoked_at IS NULL RETURNING id, user_id')
    .bind(nowIso(), version, tokenHash).first<{ id: string; user_id: string }>() ?? unknownDevice();
  // Dalla coda: l'ora della spesa è quella in cui la notifica era arrivata, non quella in cui si registra.
  if (receivedAt && !payload.posted_at) payload.posted_at = receivedAt;
  // Solo test: «-DOPO» nel testo fa fallire la prima elaborazione dopo aver scritto il movimento (non quella dalla coda).
  const failAfterInsert = !!env.TEST_DB_DOWN && raw.includes(`${env.TEST_DB_DOWN.replace('GIU', 'DOPO')}`) && !receivedAt;
  const captured = await processCapture(env.DB, dev.user_id, dev.id, payload, undefined, { failAfterInsert });
  // Anche il telefono che arriva sempre secondo sta mandando le spese: senza, dopo due giorni partiva «cattura ferma».
  if (captured.status === 'duplicate') await touchDevice(env.DB, dev.id).run().catch(() => {});
  try {
    return await afterCapture(env, ctx, dev, payload, raw, receivedAt, captured, spent);
  } finally {
    // Una ricevuta nuova è definitiva solo da qui: prima, la rata non sostituita può ancora annullarla.
    if (!captured.in_flight) await releaseCapture(env.DB, dev.user_id, captured.capture_id);
  }
}

/** Dopo la registrazione: la rata che questa spesa sostituisce, l'avviso del budget, la categoria da chiedere. */
async function afterCapture(env: Env, ctx: Pick<ExecutionContext, 'waitUntil'>, dev: { id: string; user_id: string }, payload: CapturePayload, raw: string,
  receivedAt: string | undefined, captured: CaptureResult, spent?: Set<string>) {
  const { needs_ai: needsAi, direction, ...result } = captured;
  // Spesa ricorrente già registrata da sola nei giorni vicini: vale questa vera (niente doppione), con la sua categoria.
  // Solo per una spesa nuova: il reinvio della stessa ricevuta («duplicate», stesso movimento) non tocca altre rate (caso 185).
  let twin: Awaited<ReturnType<typeof replaceAutoTwin>> | null = null;
  if (result.transaction_id && direction !== 'income' && result.status !== 'duplicate') {
    try {
      // Solo test: «-RICONCILIA» nel testo fa fallire la prima sostituzione della rata (caso 213).
      const failWrite = !!env.TEST_DB_DOWN && raw.includes(env.TEST_DB_DOWN.replace('GIU', 'RICONCILIA')) && !receivedAt;
      twin = await replaceAutoTwin(env.DB, dev.user_id, result.transaction_id, { failWrite });
    } catch (e) {
      // La sostituzione della rata non è riuscita: si toglie anche la spesa appena scritta, così il reinvio (dalla coda)
      // rifà tutto invece di trovare un «doppione» e lasciare spesa e rata insieme (caso 213).
      await undoCapture(env.DB, dev.user_id, result.capture_id).catch(() => {});
      throw e;
    }
  }
  const needs_ai = needsAi && !twin?.category_id;
  // Budget all'80% o superato: avviso sul telefono (solo per chi ha attivato le notifiche).
  if (result.transaction_id && direction !== 'income') {
    if (spent) spent.add(dev.user_id); else ctx.waitUntil(budgetPush(env, dev.user_id).catch(() => {}));
  }
  if (needs_ai && result.transaction_id) {
    // Categoria mancante. Il comando v3 la chiede ad Apple Intelligence (gratis, sul telefono) scegliendo tra queste
    // categorie e la rimanda a /hint; se non arriva, l'AI del server la cerca più tardi (pendingHints).
    if (payload.can_hint && !receivedAt && result.capture_id) {
      const kind = direction === 'income' ? 'income' : 'expense';
      const { results } = await env.DB.prepare('SELECT name FROM categories WHERE user_id = ? AND kind = ? AND archived = 0 AND parent_id IS NOT NULL ORDER BY name')
        .bind(dev.user_id, kind).all<{ name: string }>();
      await env.DB.prepare("UPDATE captures SET detail = COALESCE(detail, '') || ? WHERE id = ?").bind(WAIT_HINT, result.capture_id).run();
      return { ...result, hint: results.map((r) => r.name).join(', ') };
    }
    // Altrimenti la chiede all'AI dopo aver risposto, così il comando del telefono non aspetta.
    ctx.waitUntil(aiCategorizeLater(env, dev.user_id, result.transaction_id));
  }
  return result;
}

inboundApi.post('/:token', async (c) => {
  const type = c.req.header('content-type') ?? '';
  const raw = (await c.req.text()).slice(0, 20_000);
  const tokenHash = await sha256Hex(c.req.param('token'));
  try {
    const result = await receive(c.env, c.executionCtx, tokenHash, type, raw);
    c.executionCtx.waitUntil(drainInbound(c.env, c.executionCtx).catch(() => {}));
    return c.json(result);
  } catch (e) {
    if (e instanceof HttpError) throw e;
    // Database non disponibile: la notifica non si perde, si mette in coda e si registra appena torna.
    try {
      await c.env.DB.prepare('INSERT INTO inbound_queue (token_hash, content_type, body, received_at) VALUES (?, ?, ?, ?)').bind(tokenHash, type, raw, nowIso()).run();
    } catch {
      console.error('Notifica persa: database non disponibile', e);
      throw e;
    }
    return c.json({ status: 'queued', summary: 'Ricevuta: la registro appena il server risponde' }, 202);
  }
});

/**
 * Secondo invio del comando v3: negozio e categoria letti da Apple Intelligence per una spesa senza categoria.
 * Prima il nome esatto di una categoria dell'account, poi lo storico e le parole chiave; se non basta, l'AI del server.
 */
inboundApi.post('/:token/hint', async (c) => {
  const env = c.env;
  const dev = await deviceByHash(env.DB, await sha256Hex(c.req.param('token')));
  const b = await body<{ capture_id?: string; merchant?: string | null; category?: string | null }>(c);
  const t = await env.DB.prepare(`SELECT t.*, c.text AS cap_text, c.app AS cap_app
      FROM captures c JOIN transactions t ON t.id = c.transaction_id AND t.user_id = c.user_id WHERE c.id = ? AND c.user_id = ? AND t.deleted_at IS NULL`)
    .bind(String(b.capture_id ?? ''), dev.user_id)
    .first<TxRow & { cap_text: string | null; cap_app: string | null }>();
  if (!t) notFound('Spesa non trovata');
  if (t.category_id || hasChoices(t.review_choices)) return c.json({ status: 'ok' });
  const kind = t.type === 'income' ? 'income' : 'expense';
  const clean = (v: unknown) => String(v ?? '').replace(/^["'«\s]+|["'»\s.]+$/g, '').slice(0, 80);
  const name = clean(b.category);
  const merchant = clean(b.merchant) || null;
  let found = name
    ? (await env.DB.prepare('SELECT id FROM categories WHERE user_id = ? AND kind = ? AND archived = 0 AND name = ? COLLATE NOCASE ORDER BY parent_id IS NULL LIMIT 1')
      .bind(dev.user_id, kind, name).first<{ id: string }>())?.id ?? null
    : null;
  let via = 'Apple Intelligence';
  if (!found && merchant && merchant.toLowerCase() !== (t.merchant ?? '').toLowerCase()) {
    // Apple Intelligence ha riconosciuto il negozio con un nome più chiaro: si riprovano storico e regole con quello, con
    // valuta, importo, conto, carta e ora della spesa vera (U25: si passavano EUR, 0 € e adesso, e le regole su quei
    // campi non scattavano).
    const r = await classify(env.DB, dev.user_id, { ...ruleInputFromTx(t, t.cap_text, t.cap_app), merchant }, kind, [name]);
    found = r.category_id;
    if (found) via = `Apple Intelligence e ${r.via}`;
  }
  if (!found && name) {
    found = await categoryFromWords(env.DB, dev.user_id, kind, name);
    if (found) via = 'Apple Intelligence e parole chiave';
  }
  if (found) {
    await applyCategory(env.DB, dev.user_id, t, found, `categoria da ${via}: ${name || merchant}`);
    return c.json({ status: 'ok' });
  }
  await env.DB.prepare('UPDATE captures SET detail = REPLACE(COALESCE(detail, \'\'), ?, \'\') WHERE id = ?').bind(WAIT_HINT, t.capture_id).run();
  c.executionCtx.waitUntil(aiCategorizeLater(env, dev.user_id, t.id));
  return c.json({ status: 'ai' });
});

/** Spese che aspettavano Apple Intelligence da più di 3 minuti (il comando si è fermato prima): ci pensa l'AI del server. */
export async function pendingHints(env: Env, ctx: Pick<ExecutionContext, 'waitUntil'>, userId?: string): Promise<void> {
  const from = isoInDays(-2);
  const to = new Date(Date.now() - 3 * 60_000).toISOString();
  const { results } = await env.DB.prepare(`SELECT id, user_id, transaction_id FROM captures WHERE ${userId ? 'user_id = ? AND ' : "status <> 'created' AND "}received_at >= ? AND received_at < ?
      AND instr(detail, ?) > 0 AND transaction_id IS NOT NULL LIMIT 10`)
    .bind(...(userId ? [userId] : []), from, to, WAIT_HINT).all<{ id: string; user_id: string; transaction_id: string }>();
  for (const r of results) {
    // Solo chi toglie davvero il segno passa all'AI (U23): due giri insieme non la chiamano due volte.
    const took = await env.DB.prepare('UPDATE captures SET detail = REPLACE(detail, ?1, \'\') WHERE id = ?2 AND instr(detail, ?1) > 0 RETURNING 1').bind(WAIT_HINT, r.id).all();
    if (took.results.length) ctx.waitUntil(aiCategorizeLater(env, r.user_id, r.transaction_id).catch(() => {}));
  }
}

/** Tentativi prima di dare per persa una notifica in coda che dà sempre errore. */
const MAX_QUEUE_TRIES = 5;
/** Spese del file del comando iPhone elaborate subito; le altre passano dalla coda. */
const BATCH_NOW = 2;
/**
 * Notifiche della coda registrate per volta. Il piano gratuito concede 50 chiamate a D1 per richiesta e una notifica ne
 * fa circa 20: con cinque insieme dalla terza in poi D1 rifiutava, il tentativo contava lo stesso e dopo cinque giri una
 * spesa buona finiva «non registrata» (23 dic 2026). Anche due erano troppe: con l'avvio dell'app si arrivava a 51, senza
 * contare budget e AI, e la categoria dell'AI si chiede una volta sola (30 dic 2026). L'app torna subito a chiedere le altre.
 */
const DRAIN_MAX = 1;

/**
 * Registra le notifiche rimaste in coda, le più vecchie prima, poche per volta (limite di CPU del piano gratuito).
 * Una notifica che dà sempre lo stesso errore non blocca le altre: dopo 5 tentativi finisce tra le notifiche
 * ricevute come "non registrata" (si può riprovare dall'app) e la coda va avanti. Se il database è ancora giù
 * (non si riesce nemmeno a segnare il tentativo) ci si ferma e si riprova dopo.
 */
export async function drainInbound(env: Env, ctx: Pick<ExecutionContext, 'waitUntil'>): Promise<number> {
  // Prima le notifiche mai provate, poi le piu' vecchie: una che fallisce sempre passa in fondo e non tiene ferme
  // quelle dietro di lei (audit del 18 dic 2026: tredici notifiche guaste di un telefono bloccavano per una quindicina
  // di giri quelle buone di un altro, il tempo di esaurire i cinque tentativi di ognuna). La coda e' corta: si svuota
  // appena il server torna, e un indice in piu' costerebbe una riga scritta per ogni notifica messa da parte.
  const { results } = await env.DB.prepare('SELECT id, token_hash, content_type, body, received_at, tries FROM inbound_queue ORDER BY tries, id LIMIT ?')
    .bind(DRAIN_MAX).all<{ id: number; token_hash: string; content_type: string | null; body: string; received_at: string; tries: number }>();
  let done = 0;
  // Conti a cui guardare il budget: una volta alla fine, non dopo ogni notifica.
  const spent = new Set<string>();
  for (const q of results) {
    // Presa in carico: `/api/sync`, il bootstrap, il cron e ogni notifica in arrivo chiamano questa funzione, quindi
    // più giri possono partire insieme e leggere le stesse righe. Chi riesce a portare avanti `tries` ha il lavoro;
    // gli altri saltano la riga invece di rielaborarla (audit del 13 dic 2026 di Codex, blocco 1).
    let mine: { results: unknown[] };
    try {
      mine = await env.DB.prepare('UPDATE inbound_queue SET tries = tries + 1 WHERE id = ? AND tries = ? RETURNING 1').bind(q.id, q.tries).all();
    } catch {
      break; // database ancora giù: si riprova più tardi
    }
    if (!mine.results.length) continue;
    try {
      const r = await receive(env, ctx, q.token_hash, q.content_type ?? '', q.body, q.received_at, spent);
      if (r.in_flight) {
        // Un'altra consegna della stessa ricevuta è ancora in corso e può fallire: la riga resta in coda (il
        // tentativo non conta) e si riprova al prossimo giro. Cancellarla qui perdeva la spesa quando l'altra
        // consegna si annullava (audit del 19 dic 2026, C1).
        await env.DB.prepare('UPDATE inbound_queue SET tries = tries - 1 WHERE id = ? AND token_hash = ? AND received_at = ? AND tries > 0')
          .bind(q.id, q.token_hash, q.received_at).run().catch(() => {});
        continue;
      }
    } catch (e) {
      if (!(e instanceof HttpError)) {
        const error = String((e as Error)?.message ?? e).slice(0, 300);
        // Il tentativo è già contato dalla presa in carico: qui si annota solo perché è fallito.
        await env.DB.prepare('UPDATE inbound_queue SET last_error = ? WHERE id = ?').bind(error, q.id).run().catch(() => {});
        if (q.tries + 1 < MAX_QUEUE_TRIES) continue; // errore di questa notifica: le altre vanno avanti
        // Ultimo tentativo: la notifica diventa «non registrata» fra le ricevute. Se nemmeno questo riesce (il
        // database è ancora giù, ed è proprio il caso che riempie la coda) la voce resta: cancellarla la farebbe
        // sparire senza movimento e senza traccia (audit del 13 dic 2026 di Codex, blocco 1).
        try {
          await giveUp(env.DB, q, error);
        } catch {
          continue;
        }
      }
      // Errori veri (indirizzo revocato, testo vuoto) o troppi tentativi: si toglie dalla coda.
    }
    // `id` è un INTEGER PRIMARY KEY, cioè il rowid: SQLite lo riusa dopo una cancellazione. Un giro lento che cancella
    // per solo id può portarsi via la notifica che nel frattempo ha preso quel numero, quindi si cancella la riga solo
    // se è ancora la stessa.
    await env.DB.prepare('DELETE FROM inbound_queue WHERE id = ? AND token_hash = ? AND received_at = ?').bind(q.id, q.token_hash, q.received_at).run();
    done++;
  }
  for (const userId of spent) ctx.waitUntil(budgetPush(env, userId).catch(() => {}));
  return done;
}

/** Notifica in coda che non si riesce a registrare: resta visibile tra le notifiche ricevute, da riprovare a mano. */
async function giveUp(db: D1Database, q: { token_hash: string; content_type: string | null; body: string; received_at: string }, error: string) {
  const dev = await db.prepare('SELECT id, user_id FROM devices WHERE token_hash = ?').bind(q.token_hash).first<{ id: string; user_id: string }>();
  if (!dev) return;
  let p: CapturePayload = { text: q.body };
  try { p = await readPayload(q.content_type ?? '', q.body); } catch { /* resta il testo grezzo */ }
  const text = String(p.text ?? q.body).slice(0, 4000) || '(vuota)';
  await db.prepare(`INSERT INTO captures (id, user_id, device_id, received_at, posted_at, app, title, text, hint, hash, status, detail, transaction_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 'unrecognized', ?, NULL)`)
    .bind(newId('cap'), dev.user_id, dev.id, q.received_at, p.posted_at ?? q.received_at, p.app ?? null, p.title ?? null, text,
      await sha256Hex(`errore|${q.received_at}|${text}`), `Non registrata dopo ${MAX_QUEUE_TRIES} tentativi: ${error}. Puoi riprovare da qui.`)
    .run();
}

/**
 * Comando iPhone v4: il file della coda con una o più spese salvate sul telefono (shared/shortcutQueue.ts). Ognuna
 * passa come una notifica normale, con la sua ora; il codice unico evita i doppioni se il file torna di nuovo.
 * L'ultima è quella appena arrivata: solo per lei il comando può chiedere la categoria ad Apple Intelligence.
 */
const BATCH_MAX_CHARS = 5_000_000;
/** Il file della coda dei comandi v4/v5: dal telefono (/batch) o caricato a mano dall'app dopo il passaggio alla v6 (caso 229). */
async function processQueueFile(env: Env, ctx: Pick<ExecutionContext, 'waitUntil'>, tokenHash: string, raw: string, version: string | undefined) {
  // Mai tagliare il file: il comando v5 lo svuota appena vede «count», e le spese oltre il taglio andavano perse (caso
  // 188, 115 spese in 425.000 caratteri). Un file più grande di ogni coda realistica si rifiuta intero, senza «count»:
  // resta sul telefono.
  if (raw.length > BATCH_MAX_CHARS) {
    await deviceByHash(env.DB, tokenHash);
    return { status: 413 as const, json: { error: 'File della coda troppo grande: le spese restano sul telefono' } };
  }
  const { items, broken } = splitShortcutQueue(raw);
  const v = String(version ?? '').slice(0, 10) || null;
  // Comando v8: la risposta dice quali spese tenere nel file (`keep`, il loro testo originale): il comando toglie dal file
  // solo il resto, quindi una spesa non presa in carico in modo durevole (consegna ancora in corso, errore) resta lì.
  const v8 = Number(v) >= 8;
  const keepText = (chunks: string[]) => chunks.map((c) => `${QUEUE_SEPARATOR}${c}`).join('');
  if (!items.length) {
    await deviceByHash(env.DB, tokenHash); // indirizzo sbagliato o revocato: 401 come per le notifiche
    // Solo pezzi illeggibili: senza «count» i comandi v5-v7 non svuotano il file (si possono recuperare a mano).
    if (broken.length) return { status: 200 as const, json: { status: 'unreadable', unreadable: broken.length, ...(v8 ? { ok: '1', keep: keepText(broken), refs: [] } : {}) } as Record<string, unknown> };
    return { status: 200 as const, json: { status: 'empty', count: 0, ...(v8 ? { ok: '1', keep: '', refs: [] } : {}) } as Record<string, unknown> };
  }
  const payloadOf = (it: (typeof items)[number], i: number) =>
    JSON.stringify({ source: 'ios-shortcut', title: it.title, text: it.text, posted_at: it.posted_at, ref: it.ref, v, ...(i === items.length - 1 ? { can_hint: '1' } : {}) });
  let last: Record<string, unknown> = {};
  let queued = 0;
  let start = 0;
  const taken = new Set<number>();
  // Tante spese accumulate senza rete: elaborarle tutte qui supererebbe i 10 ms di CPU del piano gratuito, la richiesta
  // fallirebbe e il file sul telefono non si svuoterebbe più. Le più vecchie vanno in coda (un INSERT l'una) e si
  // registrano a gruppi poco dopo; qui si elabora solo l'ultima, quella appena arrivata.
  if (items.length > BATCH_NOW) {
    await deviceByHash(env.DB, tokenHash); // indirizzo sbagliato o revocato: 401 prima di mettere in coda
    const now = nowIso();
    const older = items.slice(0, -1);
    for (let i = 0; i < older.length; i += 50) {
      await env.DB.batch(older.slice(i, i + 50).map((it, k) => env.DB.prepare('INSERT INTO inbound_queue (token_hash, content_type, body, received_at) VALUES (?, ?, ?, ?)')
        .bind(tokenHash, 'application/json', payloadOf(it, i + k), now)));
      for (let k = 0; k < older.slice(i, i + 50).length; k++) taken.add(i + k);
    }
    queued = older.length;
    start = items.length - 1;
  }
  for (let i = start; i < items.length; i++) {
    const it = items[i];
    const payload = payloadOf(it, i);
    try {
      last = await receive(env, ctx, tokenHash, 'application/json', payload);
      // Registrata (o già registrata prima). Una consegna dello stesso codice ancora in corso non conta: può fallire.
      if (!last.in_flight) taken.add(i);
    } catch (e) {
      if (e instanceof HttpError) throw e;
      // Database non disponibile: in coda sul server, con la sua ora (posted_at), come le notifiche singole.
      try {
        await env.DB.prepare('INSERT INTO inbound_queue (token_hash, content_type, body, received_at) VALUES (?, ?, ?, ?)').bind(tokenHash, 'application/json', payload, nowIso()).run();
        queued++;
        taken.add(i);
      } catch { /* resta sul telefono */ }
      last = { status: 'queued' };
    }
  }
  ctx.waitUntil(drainInbound(env, ctx).catch(() => 0));
  const all = taken.size === items.length;
  // I comandi v5-v7 svuotano il file appena vedono «count»: si manda solo se ogni spesa del file è presa in carico, così
  // un file con una consegna ancora in corso resta sul telefono e i reinvii non duplicano (codice). Un pezzo illeggibile
  // invece non lo blocca: non ha il segno o non ha testo, quindi non diventerà mai una spesa, e prima teneva il file
  // pieno per sempre, rimettendo in coda tutte le altre spese a ogni invio (audit del 12 dic 2026, terzo giro).
  // Resta contato in `unreadable`, che si legge in Altro › Cattura.
  const { in_flight: _f, ...lastOut } = last as Record<string, unknown> & { in_flight?: boolean };
  void _f;
  return {
    status: 200 as const,
    json: {
      ...lastOut, ...(all ? { count: items.length } : { partial: true, read: items.length }), ...(broken.length ? { unreadable: broken.length } : {}), queued,
      ...(v8 ? { ok: '1', refs: items.filter((_, i) => taken.has(i)).map((it) => it.ref), keep: keepText(items.filter((_, i) => !taken.has(i)).map((it) => it.raw)) } : {}),
    },
  };
}

inboundApi.post('/:token/batch', async (c) => {
  const r = await processQueueFile(c.env, c.executionCtx, await sha256Hex(c.req.param('token')), await c.req.text(), c.req.query('v'));
  return c.json(r.json, r.status);
});

inboundApi.post('/:token/ping', async (c) => {
  const dev = await deviceForToken(c.env.DB, c.req.param('token'));
  await c.env.DB.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').bind(nowIso(), dev.id).run();
  return c.json({ ok: true, device: dev.name });
});

/**
 * Stessa ricevuta registrata due volte in profili diversi e poi riunita (unione dell'ospite o backup «Aggiungi»): due
 * notifiche con la stessa impronta (riferimento della banca, codice, ora) e due movimenti. Il secondo arrivato diventa un
 * possibile doppione del primo, come alla cattura: non conta nei saldi e si decide in Da rivedere (caso 329: −80 € due volte).
 */
export async function markReceiptTwins(db: D1Database, userId: string): Promise<number> {
  // Si parte dalle impronte ripetute (audit dell'8 dic sera, A1: senza questo filtro il pianificatore scorreva tutte le
  // notifiche dell'account per ogni movimento), poi il confronto si fa sulle righe, non in SQL: servono la somma delle
  // quote di una spesa divisa e i due lati di un prelievo, che una sola UPDATE non sa mettere insieme.
  const { results: caps } = await db.prepare(`SELECT hash, id, transaction_id, received_at FROM captures
      WHERE user_id = ?1 AND transaction_id IS NOT NULL
        AND hash IN (SELECT hash FROM captures WHERE user_id = ?1 AND transaction_id IS NOT NULL GROUP BY hash HAVING COUNT(*) > 1)
      ORDER BY hash, received_at, id`).bind(userId).all<{ hash: string; id: string; transaction_id: string; received_at: string }>();
  if (!caps.length) return 0;
  const COLS = 'id, amount, currency, merchant, merchant_raw, split_group, transfer_group, deleted_at, duplicate_of';
  const rows = new Map<string, TwinRow>();
  const keep = (list: TwinRow[]) => { for (const t of list) rows.set(t.id, t); };
  for (const part of groupsOf([...new Set(caps.map((k) => k.transaction_id))])) {
    keep((await db.prepare(`SELECT ${COLS} FROM transactions WHERE +user_id = ? AND id IN (${placeholders(part)})`)
      .bind(userId, ...part).all<TwinRow>()).results);
  }
  // Le altre righe del gruppo: le quote di una spesa divisa e l'altro lato di un prelievo.
  for (const col of ['split_group', 'transfer_group'] as const) {
    const ids = [...new Set([...rows.values()].map((t) => t[col]).filter((g): g is string => !!g))];
    for (const part of groupsOf(ids)) {
      keep((await db.prepare(`SELECT ${COLS} FROM transactions WHERE user_id = ? AND ${col} IN (${placeholders(part)})`)
        .bind(userId, ...part).all<TwinRow>()).results);
    }
  }
  const live = (t: TwinRow) => t.deleted_at == null && t.duplicate_of == null;
  const keyOf = (t: TwinRow) => t.split_group ?? t.transfer_group ?? t.id;
  const members = new Map<string, TwinRow[]>();
  for (const t of rows.values()) {
    const k = keyOf(t);
    members.set(k, [...(members.get(k) ?? []), t]);
  }
  /** Quanto è costato davvero: la somma delle quote di una spesa divisa, il lato che esce di un prelievo. */
  const money = (t: TwinRow) => {
    const group = members.get(keyOf(t)) ?? [t];
    if (t.transfer_group) return (group.find((x) => live(x) && x.amount < 0) ?? t).amount;
    if (t.split_group) return group.filter(live).reduce((n, x) => n + x.amount, 0);
    return t.amount;
  };
  // Il negozio è quello letto dalla notifica (`merchant_raw`), non quello che si vede: rinominarlo in uno dei due
  // profili faceva sembrare due pagamenti la stessa ricevuta (audit del 13 dic: −160 € invece di −80).
  const sign = (t: TwinRow) => `${t.currency}|${money(t)}|${shop(t.merchant_raw ?? t.merchant)}`;
  const now = nowIso();
  const stmts: D1PreparedStatement[] = [];
  let hash = '';
  let original: TwinRow | null = null;
  let done = new Set<string>();
  for (const k of caps) {
    if (k.hash !== hash) { hash = k.hash; original = null; done = new Set(); }
    const row = rows.get(k.transaction_id);
    if (!row || !live(row) || done.has(keyOf(row))) continue;
    done.add(keyOf(row));
    if (!original) { original = row; continue;  }
    // Stesso riferimento della banca ma soldi o negozio diversi: sono due pagamenti, non una ricevuta rimandata.
    if (sign(row) !== sign(original)) continue;
    for (const part of members.get(keyOf(row)) ?? [row]) {
      if (!live(part)) continue;
      stmts.push(db.prepare(`UPDATE transactions SET duplicate_of = ?1, status = 'review',
          review_reason = CASE WHEN review_reason IS NULL OR review_reason = '' THEN ?2 WHEN instr(review_reason, ?2) > 0 THEN review_reason ELSE review_reason || ' · ' || ?2 END,
          updated_at = ?3 WHERE id = ?4 AND user_id = ?5 AND deleted_at IS NULL AND duplicate_of IS NULL RETURNING 1`)
        .bind(original.id, DUPLICATE, now, part.id, userId));
    }
  }
  return stmts.length ? runBatchCount(db, stmts) : 0;
}

/** Movimento di una ricevuta ripetuta, con quanto serve a capire se è davvero lo stesso pagamento. */
type TwinRow = { id: string; amount: number; currency: string; merchant: string | null; merchant_raw: string | null;
  split_group: string | null; transfer_group: string | null; deleted_at: string | null; duplicate_of: string | null };

/** Gestione di telefoni, notifiche ricevute e lettori (richiede accesso). */
export const captureAdminApi = new Hono<AppEnv>();

/**
 * Spese rimaste nel file Ledgy-coda.txt di un comando v4/v5 già sostituito dalla v6: l'utente carica il file e le spese
 * si registrano come le avrebbe mandate il telefono, ognuna una volta sola grazie al suo codice (caso 229).
 */
captureAdminApi.post('/devices/:id/queue-file', async (c) => {
  const dev = await c.env.DB.prepare('SELECT token_hash FROM devices WHERE id = ? AND user_id = ? AND revoked_at IS NULL').bind(c.req.param('id'), uid(c)).first<{ token_hash: string }>();
  if (!dev) notFound();
  const r = await processQueueFile(c.env, c.executionCtx, dev.token_hash, await c.req.text(), 'file');
  return c.json(r.json, r.status);
});

/** Ultime richieste di un telefono (registro di diagnosi, al massimo 30). */
captureAdminApi.get('/devices/:id/log', async (c) => {
  const { results } = await c.env.DB.prepare(`SELECT at, path, version, content_type, bytes, sample, status, result FROM inbound_log
      WHERE device_id = ? AND user_id = ? ORDER BY id DESC LIMIT 30`).bind(c.req.param('id'), uid(c)).all();
  return c.json({ items: results });
});

captureAdminApi.get('/devices', async (c) => {
  const { results } = await c.env.DB
    .prepare('SELECT id, name, platform, method, token_hint, created_at, last_seen_at, last_capture_at, client_version FROM devices WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at')
    .bind(uid(c))
    .all();
  return c.json({ items: results });
});

async function issueToken(db: D1Database, deviceId: string, origin: string) {
  const token = randomToken(24);
  const hash = await sha256Hex(token);
  // Le ricevute già accettate e messe nella coda del server con l'indirizzo di prima passano a quello nuovo: il telefono
  // le ha già tolte dal suo file. Prima «Nuovo indirizzo» le faceva scartare (audit del 10 dic, D02: di 24 ne
  // arrivavano 6). Una notifica arrivata dopo con l'indirizzo vecchio resta rifiutata.
  await db.batch([
    db.prepare('UPDATE inbound_queue SET token_hash = ?1 WHERE token_hash = (SELECT token_hash FROM devices WHERE id = ?2)').bind(hash, deviceId),
    db.prepare('UPDATE devices SET token_hash = ?, token_hint = ? WHERE id = ?').bind(hash, token.slice(-4), deviceId),
  ]);
  return { token, url: `${origin}/api/in/${token}` };
}

captureAdminApi.post('/devices', async (c) => {
  const b = await body<{ name?: string; platform?: string; method?: string }>(c);
  const name = text(b.name, 80, 'Dai un nome al telefono');
  const id = newId('dev');
  await c.env.DB
    .prepare('INSERT INTO devices (id, user_id, name, platform, method, token_hash, token_hint, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, uid(c), name, optText(b.platform, 20, 'Telefono') ?? 'ios', optText(b.method, 20, 'Metodo') ?? 'shortcut', `pending-${id}`, '', nowIso())
    .run();
  const issued = await issueToken(c.env.DB, id, new URL(c.req.url).origin);
  return c.json({ id, ...issued }, 201);
});

captureAdminApi.post('/devices/:id/token', async (c) => {
  const id = c.req.param('id');
  const dev = await c.env.DB.prepare('SELECT id FROM devices WHERE id = ? AND user_id = ? AND revoked_at IS NULL').bind(id, uid(c)).first();
  if (!dev) notFound();
  return c.json(await issueToken(c.env.DB, id, new URL(c.req.url).origin));
});

captureAdminApi.delete('/devices/:id', async (c) => {
  await c.env.DB.prepare('UPDATE devices SET revoked_at = ? WHERE id = ? AND user_id = ?').bind(nowIso(), c.req.param('id'), uid(c)).run();
  return c.json({ ok: true });
});

/** Quante notifiche dalla data indicata (riepilogo «Ultime 24 ore»): tutte, non solo le ultime 30 dell'elenco (caso 324). */
captureAdminApi.get('/summary', async (c) => {
  const since = c.req.query('since') ?? '';
  const from = /^\d{4}-\d{2}-\d{2}T/.test(since) ? since : isoInDays(-1);
  const r = await c.env.DB.prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(status = 'created'), 0) AS created, COALESCE(SUM(status = 'review'), 0) AS review
      FROM captures WHERE user_id = ? AND received_at >= ?`).bind(uid(c), from).first<{ total: number; created: number; review: number }>();
  return c.json({ total: r?.total ?? 0, created: r?.created ?? 0, review: r?.review ?? 0 });
});

captureAdminApi.get('/captures', async (c) => {
  const status = c.req.query('status');
  const limit = intBetween(c.req.query('limit'), 50, 1, 200);
  const stmt = status
    ? c.env.DB.prepare('SELECT * FROM captures WHERE user_id = ? AND status = ? ORDER BY received_at DESC LIMIT ?').bind(uid(c), status, limit)
    : c.env.DB.prepare(`SELECT c.*, t.card, t.merchant AS tx_merchant, t.amount AS tx_amount, t.currency AS tx_currency
        FROM captures c LEFT JOIN transactions t ON t.id = c.transaction_id AND t.user_id = c.user_id
        WHERE c.user_id = ? ORDER BY c.received_at DESC LIMIT ?`).bind(uid(c), limit);
  const { results } = await stmt.all();
  return c.json({ items: results });
});

/** Carta di una notifica, con un tocco: vale per tutte quelle con lo stesso titolo (o app), passate e future. */
captureAdminApi.post('/captures/:id/card', async (c) => {
  const b = await body<{ card?: string | null }>(c);
  const cap = await c.env.DB.prepare('SELECT app, title FROM captures WHERE id = ? AND user_id = ?').bind(c.req.param('id'), uid(c)).first<{ app: string | null; title: string | null }>();
  if (!cap) notFound();
  // La schermata promette "tutte quelle con lo stesso titolo": con app e titolo la scelta vale per quel titolo (caso 64).
  const key = titleKey(cap.app, cap.title) ?? sourceKey(cap.app, cap.title);
  if (!key) bad('Questa notifica non ha né titolo né app: scegli la carta dal movimento');
  return c.json(await learnSource(c.env.DB, uid(c), key, b.card ?? null, undefined));
});

/** Rielabora una notifica (per esempio dopo aver aggiunto un lettore). */
captureAdminApi.post('/captures/:id/retry', async (c) => {
  const db = c.env.DB;
  const u = uid(c);
  const id = c.req.param('id');
  // «È un'altra spesa»: la copia di un altro telefono contata una volta sola diventa una spesa a sé.
  const separate = c.req.query('separate') === '1';
  // Una riprova per volta, con lo stesso segno «in corso» delle notifiche che arrivano: due tocchi di fila registravano
  // la spesa due volte (la seconda come possibile doppione, o contata, secondo l'ordine). Audit del 22 dic 2026.
  const now = nowIso();
  const took = await db.prepare(`INSERT INTO capture_claims (user_id, hash, created_at) VALUES (?, ?, ?)
      ON CONFLICT (user_id, hash) DO UPDATE SET created_at = excluded.created_at WHERE created_at < ? RETURNING 1`)
    .bind(u, busyKey(id), now, new Date(Date.now() - BUSY_MS).toISOString()).all();
  if (!took.results.length) throw new HttpError(409, 'Questa notifica è già in elaborazione');
  try {
    // Si legge dopo aver preso il segno: chi ha finito un attimo prima ha già scritto il suo movimento.
    const cap = await db.prepare('SELECT * FROM captures WHERE id = ? AND user_id = ?').bind(id, u).first<{
      id: string; device_id: string | null; app: string | null; title: string | null; text: string; hint: string | null; posted_at: string | null; transaction_id: string | null; status: string; detail: string | null;
    }>();
    if (!cap) notFound();
    if (cap.transaction_id && !(separate && cap.status === 'duplicate' && cap.detail?.startsWith(COUNTED_ONCE))) bad('Questa notifica ha già creato un movimento');
    const result = await processCapture(db, u, cap.device_id, {
      text: cap.text, title: cap.title, app: cap.app, posted_at: cap.posted_at, hint: cap.hint ? JSON.parse(cap.hint) : null,
    }, cap.id, { separate });
    return c.json(result);
  } finally {
    await releaseCapture(db, u, id);
  }
});

/** Prova a mano: incolli una notifica e vedi cosa succederebbe, senza salvare nulla. */
captureAdminApi.post('/test', async (c) => {
  const b = await body<{ text?: unknown; app?: unknown }>(c);
  // Testo e app solo come testi: un elenco o un oggetto come app davano 500 in `appMatches` (U42).
  const sample = text(b.text, 5000, 'Incolla il testo di una notifica');
  const parsed = parseNotification({ app: optText(b.app, 200, 'App'), text: sample }, await loadParsers(c.env.DB, uid(c)));
  return c.json({ parsed, merchant: cleanMerchantName(parsed?.merchant) });
});

captureAdminApi.get('/parsers', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM parsers WHERE user_id = ? ORDER BY created_at').bind(uid(c)).all();
  return c.json({ items: results });
});

interface ParserInput {
  name?: string;
  app?: string;
  pattern?: string;
  flags?: string;
  direction?: 'expense' | 'income';
  default_currency?: string | null;
  sample?: string | null;
  enabled?: boolean;
}

function validatePattern(pattern: unknown): asserts pattern is string {
  if (typeof pattern !== 'string') bad('Modello non valido');
  try {
    new RegExp(pattern);
  } catch (e) {
    bad(`Espressione non valida: ${(e as Error).message}`);
  }
  if (!pattern.includes('(?<amount>')) bad('Il lettore deve avere il gruppo (?<amount>…)');
}

/** I campi di un lettore mandati dal browser, controllati: solo quelli presenti (gli altri restano come sono). */
function parserFields(b: ParserInput) {
  if (b.pattern !== undefined) validatePattern(b.pattern);
  if (b.direction != null && b.direction !== 'expense' && b.direction !== 'income') bad('Verso non valido: spesa o entrata');
  const currency = b.default_currency == null || b.default_currency === '' ? b.default_currency === undefined ? undefined : null : String(b.default_currency).toUpperCase();
  if (currency && !isCurrencyCode(currency)) bad('Valuta non valida');
  // Nome e app vuoti valgono «non indicati»: la prova di un modello si fa anche prima di dargli un nome.
  return {
    name: optText(b.name, 60, 'Nome') || undefined,
    app: optText(b.app, 120, 'App') || undefined,
    pattern: b.pattern as string | undefined,
    flags: b.flags == null ? undefined : String(b.flags).includes('i') ? 'i' : '',
    direction: b.direction ?? undefined,
    default_currency: currency,
    sample: b.sample === undefined ? undefined : typeof b.sample === 'string' ? b.sample.slice(0, 2000) : null,
  };
}

captureAdminApi.post('/parsers', async (c) => {
  const b = await body<ParserInput>(c);
  const f = parserFields(b);
  if (!f.name || !f.app || !f.pattern) bad('Servono nome, app e modello');
  const id = newId('prs');
  await c.env.DB
    .prepare('INSERT INTO parsers (id, user_id, name, app, pattern, flags, direction, default_currency, sample, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, uid(c), f.name, f.app, f.pattern, f.flags ?? 'i', f.direction ?? 'expense', f.default_currency ?? null, f.sample ?? null, b.enabled === false ? 0 : 1, nowIso())
    .run();
  if (f.pattern.startsWith(VISUAL)) return c.json({ id, applied: 0 }, 201);
  // Le spese già arrivate da quella fonte e senza carta prendono il nome del lettore.
  const applied = await c.env.DB
    .prepare(`UPDATE transactions SET card = ? WHERE user_id = ? AND card IS NULL AND capture_id IN (
                SELECT id FROM captures WHERE user_id = ? AND instr(lower(COALESCE(title, '') || ' ' || COALESCE(app, '')), lower(?)) > 0) RETURNING 1`)
    .bind(f.name, uid(c), uid(c), f.app)
    .all();
  return c.json({ id, applied: applied.results.length }, 201);
});

captureAdminApi.put('/parsers/:id', async (c) => {
  const b = await body<ParserInput>(c);
  const f = parserFields(b);
  const cur = await c.env.DB.prepare('SELECT * FROM parsers WHERE id = ? AND user_id = ?').bind(c.req.param('id'), uid(c)).first<Record<string, unknown>>();
  if (!cur) notFound();
  await c.env.DB
    .prepare('UPDATE parsers SET name = ?, app = ?, pattern = ?, flags = ?, direction = ?, default_currency = ?, sample = ?, enabled = ? WHERE id = ? AND user_id = ?')
    .bind(f.name ?? cur.name, f.app ?? cur.app, f.pattern ?? cur.pattern, f.flags ?? cur.flags, f.direction ?? cur.direction,
      f.default_currency !== undefined ? f.default_currency : cur.default_currency, f.sample !== undefined ? f.sample : cur.sample,
      b.enabled === undefined ? cur.enabled : b.enabled ? 1 : 0, c.req.param('id'), uid(c))
    .run();
  // Lettore rinominato: anche la carta delle spese che portavano il vecchio nome.
  // Come «Rinomina» in Carte: anche la fonte imparata (la notifica dopo riprendeva il nome di prima) e il costo del cambio.
  if (f.name && f.name !== cur.name) await c.env.DB.batch(renameCardStatements(c.env.DB, uid(c), cur.name as string, f.name));
  return c.json({ ok: true });
});

captureAdminApi.delete('/parsers/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM parsers WHERE id = ? AND user_id = ?').bind(c.req.param('id'), uid(c)).run();
  return c.json({ ok: true });
});

captureAdminApi.post('/parsers/test', async (c) => {
  const b = await body<ParserInput & { text?: string }>(c);
  if (!b.pattern || typeof b.text !== 'string' || !b.text) bad('Servono modello e testo');
  const f = parserFields(b);
  const r = parseWithParser({ id: 'test', name: f.name ?? 'prova', app: f.app ?? '', pattern: f.pattern!, flags: f.flags ?? 'i', direction: f.direction ?? 'expense', default_currency: f.default_currency ?? null }, b.text);
  return c.json({ parsed: r });
});
