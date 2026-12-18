// Uso senza account: chi apre l'app riceve un account "ospite" (senza email) e può usarla subito,
// anche con la cattura dal telefono. Quando entra in un account esistente sceglie cosa fare dei dati.
import { markReceiptTwins } from './capture';
import { openingToAdd, runBatch } from './lib';

export type LoginChoice = 'account' | 'merge' | 'replace';
export type RegisterChoice = 'keep' | 'fresh';

export interface LocalData { transactions: number; devices: number; other?: number }

/** Dove stanno i dati di un account (`u`: l'espressione dell'id), tolti quelli iniziali (id con «~», conti a zero). */
const DATA = {
  transactions: (u: string) => [`transactions WHERE user_id = ${u} AND deleted_at IS NULL`],
  devices: (u: string) => [`devices WHERE user_id = ${u} AND revoked_at IS NULL`],
  other: (u: string) => [
    `budgets WHERE user_id = ${u}`, `favorites WHERE user_id = ${u}`, `recurring WHERE user_id = ${u}`, `trips WHERE user_id = ${u}`,
    `labels WHERE user_id = ${u}`, `accounts WHERE user_id = ${u} AND (instr(id, '~') = 0 OR initial_balance <> 0)`,
    `categories WHERE user_id = ${u} AND instr(id, '~') = 0`, `rules WHERE user_id = ${u} AND instr(id, '~') = 0`,
    // Un lettore per banca si può salvare prima di collegare un telefono (audit del 10 dic, D22).
    `parsers WHERE user_id = ${u}`,
  ],
};

/**
 * Condizione SQL «l'ospite `u` ha dati» per la pulizia notturna: gli stessi di `localData`, più le chiavi dell'AI (U07: un
 * ospite con conti, budget o viaggi ma senza movimenti veniva cancellato dopo 7 giorni, sessione compresa).
 */
export const guestHasDataSql = (u: string) => [...DATA.transactions(u), ...DATA.devices(u), ...DATA.other(u), `ai_settings WHERE user_id = ${u}`]
  .map((w) => `EXISTS (SELECT 1 FROM ${w})`).join(' OR ');

/**
 * Quanti dati ha l'ospite: se non ha nulla non serve chiedere niente. Contano anche conti, budget, preferiti,
 * ricorrenti, viaggi, etichette e categorie o regole create a mano prima del primo movimento (caso 94).
 */
export async function localData(db: D1Database, userId: string): Promise<LocalData> {
  const count = (k: keyof typeof DATA) => DATA[k]('?1').map((w) => `(SELECT COUNT(*) FROM ${w})`).join(' + ');
  const r = await db.prepare(`SELECT ${count('transactions')} AS transactions, ${count('devices')} AS devices, ${count('other')} AS other`).bind(userId).first<LocalData>();
  return { transactions: r?.transactions ?? 0, devices: r?.devices ?? 0, other: r?.other ?? 0 };
}

export const hasData = (d: LocalData) => d.transactions + d.devices + (d.other ?? 0) > 0;

const DATA_TABLES = ['card_settings', 'merchant_aliases', 'trip_items', 'trips', 'recurring', 'budgets', 'capture_sources', 'favorites', 'captures', 'transactions', 'rules', 'parsers', 'devices', 'labels', 'categories', 'accounts'];

/** Cancella tutti i dati di un account; con `andUser` anche sessioni e account. */
export function deleteUserStatements(db: D1Database, id: string, andUser = true): D1PreparedStatement[] {
  return [
    db.prepare('DELETE FROM transaction_labels WHERE transaction_id IN (SELECT id FROM transactions WHERE user_id = ?)').bind(id),
    ...DATA_TABLES.map((t) => db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).bind(id)),
    ...(andUser ? [db.prepare('DELETE FROM ai_settings WHERE user_id = ?').bind(id), db.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').bind(id), db.prepare('DELETE FROM notify_queue WHERE user_id = ?').bind(id), db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id), db.prepare('DELETE FROM users WHERE id = ?').bind(id), db.prepare('DELETE FROM sync_log WHERE user_id = ?').bind(id), db.prepare('DELETE FROM capture_claims WHERE user_id = ?').bind(id), db.prepare('DELETE FROM inbound_log WHERE user_id = ?').bind(id)] : []),
  ];
}

/** Copia le impostazioni dell'AI dall'ospite all'account, se l'account non le ha (sono configurazione, non dati: passano sempre). */
export function aiCopy(db: D1Database, from: string, to: string) {
  return db.prepare(`INSERT OR IGNORE INTO ai_settings (user_id, enabled, gemini_key, nanogpt_key, gemini_model, nanogpt_model, updated_at)
                     SELECT ?, enabled, gemini_key, nanogpt_key, gemini_model, nanogpt_model, updated_at FROM ai_settings WHERE user_id = ?`).bind(to, from);
}

/** Le notifiche attivate su questo telefono passano all'account, in ogni modo di entrare (U16: un ospite vuoto le perdeva). */
export function pushMove(db: D1Database, from: string, to: string) {
  return db.prepare('UPDATE push_subscriptions SET user_id = ? WHERE user_id = ?').bind(to, from);
}

/** I dati iniziali hanno l'id con il suffisso dell'account: cat_food~usr_a ↔ cat_food~usr_b. */
function swap(id: string, from: string, to: string): string {
  return id.endsWith(`~${from}`) ? `${id.slice(0, -from.length - 1)}~${to}` : id;
}

interface Cat { id: string; name: string; parent_id: string | null; kind: string }
interface Named { id: string; name: string; currency?: string; archived?: number; initial_balance?: number; external_id?: string | null }
interface RuleRow { id: string; definition: string }

/**
 * Porta i dati dell'ospite `g` nell'account `a`:
 * - account: tiene solo i dati dell'account, quelli dell'ospite si cancellano;
 * - replace: i dati dell'account si cancellano e al loro posto vanno quelli dell'ospite;
 * - merge: si sommano; categorie, conti, etichette e regole uguali (stesso id iniziale o stesso nome) si uniscono.
 * I telefoni collegati dall'ospite passano all'account e continuano a funzionare.
 */
export async function adoptGuest(db: D1Database, g: string, a: string, mode: LoginChoice): Promise<void> {
  // Le notifiche attivate su questo telefono restano attive anche dopo l'accesso, in ogni caso.
  const push = pushMove(db, g, a);
  if (mode === 'account') return runBatch(db, [aiCopy(db, g, a), push, ...deleteUserStatements(db, g)]);
  const move = (t: string) => db.prepare(`UPDATE ${t} SET user_id = ? WHERE user_id = ?`).bind(a, g);
  if (mode === 'replace') {
    return runBatch(db, [
      ...deleteUserStatements(db, a, false),
      ...DATA_TABLES.slice().reverse().map(move), // prima conti e categorie, poi chi li usa
      // Il piano del reddito parla di conti e categorie: con quelli dell'ospite va il suo (audit del 10 dic: D07).
      db.prepare('UPDATE users SET income_plan = (SELECT income_plan FROM users WHERE id = ?1) WHERE id = ?2 AND income_plan IS NOT (SELECT income_plan FROM users WHERE id = ?1)').bind(g, a),
      aiCopy(db, g, a),
      push,
      ...deleteUserStatements(db, g),
    ]);
  }

  const all = <T>(sql: string, id: string) => db.prepare(sql).bind(id).all<T>().then((r) => r.results);
  const [gCats, aCats, gAcc, aAcc, gLab, aLab, gRules, aRules, plans] = await Promise.all([
    all<Cat>('SELECT id, name, parent_id, kind FROM categories WHERE user_id = ? ORDER BY parent_id IS NOT NULL', g),
    all<Cat>('SELECT id, name, parent_id, kind FROM categories WHERE user_id = ?', a),
    all<Named>('SELECT id, name, currency, archived, initial_balance, external_id FROM accounts WHERE user_id = ?', g),
    all<Named>('SELECT id, name, currency, archived, initial_balance, external_id FROM accounts WHERE user_id = ?', a),
    all<Named>('SELECT id, name FROM labels WHERE user_id = ?', g),
    all<Named>('SELECT id, name FROM labels WHERE user_id = ?', a),
    all<RuleRow>('SELECT id, definition FROM rules WHERE user_id = ?', g),
    all<RuleRow>('SELECT id, definition FROM rules WHERE user_id = ?', a),
    db.prepare('SELECT id, income_plan FROM users WHERE id IN (?, ?)').bind(g, a).all<{ id: string; income_plan: string | null }>().then((r) => r.results),
  ]);
  const norm = (s: string) => s.trim().toLowerCase();
  const stmts: D1PreparedStatement[] = [];

  // Categorie: stesso id iniziale, oppure stesso nome, tipo e categoria madre.
  const aCatIds = new Set(aCats.map((c) => c.id));
  const aCatName = new Map(aCats.map((c) => [c.id, c.name]));
  const catKey = (kind: string, parentName: string, name: string) => `${kind}|${norm(parentName)}|${norm(name)}`;
  const aCatByKey = new Map(aCats.map((c) => [catKey(c.kind, c.parent_id ? aCatName.get(c.parent_id) ?? '' : '', c.name), c.id]));
  const gCatName = new Map(gCats.map((c) => [c.id, c.name]));
  const catMap = new Map<string, string>();
  for (const c of gCats) {
    const same = swap(c.id, g, a);
    const target = (same !== c.id && aCatIds.has(same) ? same : null)
      ?? aCatByKey.get(catKey(c.kind, c.parent_id ? gCatName.get(c.parent_id) ?? '' : '', c.name));
    if (target) catMap.set(c.id, target);
    else stmts.push(db.prepare('UPDATE categories SET user_id = ?, parent_id = ? WHERE id = ?')
      .bind(a, c.parent_id ? catMap.get(c.parent_id) ?? c.parent_id : null, c.id));
  }

  // Conti ed etichette: stesso id iniziale o stesso nome.
  // Codici esterni già usati dai conti dell'account (Wallet, `app:<codice>`): un codice sta su un conto solo.
  const codesOf = (r: Named) => String(r.external_id ?? '').split(' ').filter(Boolean);
  const usedCodes = new Set(aAcc.flatMap(codesOf));
  const aById = new Map(aAcc.map((r) => [r.id, r]));
  const byName = (gRows: Named[], aRows: Named[], table: string) => {
    const ids = new Set(aRows.map((r) => r.id));
    // Conti: stesso nome e stessa valuta (caso 89); etichette: stesso nome.
    const nameKey = (r: Named) => `${norm(r.name)}|${r.currency ?? ''}`;
    // Un conto archiviato dell'account non assorbe un conto attivo omonimo dell'ospite (caso 315): per nome si cerca
    // prima tra i conti nello stesso stato.
    const names = new Map(aRows.filter((r) => !r.archived).map((r) => [nameKey(r), r.id]));
    const archivedNames = new Map(aRows.filter((r) => r.archived).map((r) => [nameKey(r), r.id]));
    const map = new Map<string, string>();
    // Un conto dell'account riceve al massimo un conto dell'ospite: due «Banca» dell'ospite non finiscono nello stesso
    // conto (caso 292: tre spese e un saldo iniziale solo). Le etichette invece si uniscono tutte per nome.
    const taken = new Set<string>();
    for (const r of gRows) {
      // Lo stesso conto di partenza si riconosce in due modi: un conto iniziale ha lo stesso id con il suffisso
      // dell'ospite al posto di quello dell'account (`acc~ospite` → `acc~account`); un conto creato dall'utente e
      // arrivato qui da un backup dell'account ha l'id dell'account con un suffisso in più (`acc` → `acc~ospite`).
      const seedId = swap(r.id, g, a);
      const backId = r.id.endsWith(`~${g}`) ? r.id.slice(0, -g.length - 1) : null;
      const viaSeed = seedId !== r.id && ids.has(seedId) ? seedId : null;
      const viaBackup = backId && ids.has(backId) ? backId : null;
      const same = viaSeed ?? viaBackup ?? seedId;
      const twin = aRows.find((x) => x.id === same);
      const sameCur = !r.currency || twin?.currency === r.currency;
      // Il conto iniziale si unisce solo se ha ancora lo stesso nome: rinominati in «Cassa famiglia» e «Cassa personale»
      // sono due conti (caso 244: il saldo iniziale dell'ospite, €500, spariva). La copia arrivata da un backup
      // dell'account è invece quel conto anche quando qui è stata rinominata: la sua apertura è la stessa apertura e
      // tenerla da parte la conta due volte (audit del 18 dic 2026: 83 € diventavano 183 €; con due conti rinominati
      // a vicenda il nome portava per giunta ogni conto dentro l'altro, 563 € invece di 263 €).
      const sameName = !r.currency || !viaSeed || (twin && nameKey(twin) === nameKey(r));
      const sameOrigin = !!(viaSeed ?? viaBackup) && sameCur && sameName && (!twin?.archived || !!r.archived);
      const found = (sameOrigin ? same : null)
        ?? (r.archived ? archivedNames.get(nameKey(r)) ?? names.get(nameKey(r)) : names.get(nameKey(r)));
      const target = found && !(table === 'accounts' && taken.has(found)) ? found : undefined;
      if (target) {
        map.set(r.id, target); taken.add(target);
        // Il conto dell'ospite sparisce dentro quello dell'account: il suo saldo iniziale va sommato, altrimenti quei
        // soldi non tornano più da nessuna parte (audit dell'11 dic 2026: 100 € persi unendo due «Banca»). La valuta è
        // la stessa, perché i conti si abbinano solo a parità di valuta. Due conti nati dallo stesso (backup
        // dell'account aperto come ospite) hanno però lo stesso identico saldo iniziale, che è un'apertura sola e non
        // va sommata due volte (G5, audit del 12 dic di Codex: 83 € diventavano 183 €).
        // Nemmeno quando i due sono lo stesso conto arrivato per altra strada: lo stesso conto Wallet importato nei
        // due profili ha il suo codice esterno in comune, e l'ospite nato da un backup dell'account porta il segno
        // dell'apertura che ha già preso da lì (audit del 13 dic: 420 € diventavano 920 €).
        if (table === 'accounts' && !sameOrigin) {
          const add = openingToAdd(r, aById.get(target) ?? { id: target });
          if (add) stmts.push(db.prepare('UPDATE accounts SET initial_balance = initial_balance + ? WHERE id = ? AND user_id = ?').bind(add, target, a));
        }
        // Il conto assorbito porta con sé i suoi codici esterni, altrimenti l'account perde il collegamento a Wallet e
        // la seconda importazione della stessa banca crea un conto nuovo accanto a quello già pieno (S1, audit del 12
        // dic di Codex: 420 € diventavano 840 €). Un codice già tenuto da un altro conto dell'account resta dov'è.
        if (table === 'accounts') {
          const add = codesOf(r).filter((c) => !usedCodes.has(c));
          for (const c of add) usedCodes.add(c);
          if (add.length) stmts.push(db.prepare(`UPDATE accounts SET external_id = CASE WHEN external_id IS NULL OR external_id = '' THEN ?1 ELSE external_id || ' ' || ?1 END WHERE id = ?2 AND user_id = ?3`).bind(add.join(' '), target, a));
        }
      }
      else if (table === 'accounts') {
        // Conto che resta a sé: tiene solo i codici esterni che nessun conto dell'account ha già, così lo stesso conto
        // Wallet non finisce su due conti (S1).
        const keep = codesOf(r).filter((c) => !usedCodes.has(c));
        for (const c of keep) usedCodes.add(c);
        stmts.push(db.prepare('UPDATE accounts SET user_id = ?, external_id = ? WHERE id = ?').bind(a, keep.join(' ') || null, r.id));
      }
      else stmts.push(db.prepare(`UPDATE ${table} SET user_id = ? WHERE id = ?`).bind(a, r.id));
    }
    return map;
  };
  const accMap = byName(gAcc, aAcc, 'accounts');
  const labMap = byName(gLab, aLab, 'labels');

  // Regole: quelle iniziali che l'account ha già si uniscono; le altre passano, con categorie e conti tradotti.
  const ids = new Map([...catMap, ...accMap]);
  const translate = (json: string) => json.replace(/"([^"\\]+)"/g, (m, s: string) => (ids.has(s) ? `"${ids.get(s)}"` : m));
  const aRuleIds = new Set(aRules.map((r) => r.id));
  const ruleMap = new Map<string, string>();
  for (const r of gRules) {
    const same = swap(r.id, g, a);
    if (same !== r.id && aRuleIds.has(same)) ruleMap.set(r.id, same);
    else stmts.push(db.prepare('UPDATE rules SET user_id = ?, definition = ? WHERE id = ?').bind(a, translate(r.definition), r.id));
  }

  // Movimenti: categorie, scelte "chiedimi", conti, regole ed etichette tradotti, poi passano all'account.
  for (const [from, to] of catMap) {
    stmts.push(db.prepare('UPDATE transactions SET category_id = ? WHERE user_id = ? AND category_id = ?').bind(to, g, from));
    stmts.push(db.prepare("UPDATE transactions SET review_choices = replace(review_choices, ?, ?) WHERE user_id = ? AND instr(review_choices, ?) > 0")
      .bind(`"${from}"`, `"${to}"`, g, `"${from}"`));
  }
  for (const [from, to] of accMap) stmts.push(db.prepare('UPDATE transactions SET account_id = ? WHERE user_id = ? AND account_id = ?').bind(to, g, from));
  // Piano del reddito: se l'account non ne ha uno vale quello dell'ospite, con conti e categorie tradotti (D07). Con due
  // piani resta quello dell'account.
  const guestPlan = plans.find((p) => p.id === g)?.income_plan;
  if (guestPlan && !plans.find((p) => p.id === a)?.income_plan) {
    stmts.push(db.prepare('UPDATE users SET income_plan = ? WHERE id = ? AND income_plan IS NULL').bind(translate(guestPlan), a));
  }
  for (const [from, to] of ruleMap) {
    stmts.push(db.prepare('UPDATE transactions SET rule_ids = replace(rule_ids, ?, ?) WHERE user_id = ? AND instr(rule_ids, ?) > 0').bind(`"${from}"`, `"${to}"`, g, `"${from}"`));
  }
  for (const [from, to] of labMap) {
    stmts.push(db.prepare('UPDATE OR IGNORE transaction_labels SET label_id = ? WHERE label_id = ?').bind(to, from));
  }
  // Un movimento con lo stesso id esterno (es. importato due volte da Wallet) resta all'ospite e si cancella.
  // Movimento che l'account ha già (stesso id esterno): etichette e viaggi dell'ospite passano al movimento dell'account
  // (caso 201: l'etichetta spariva e il viaggio passava da 70 € a zero).
  // Lo stesso movimento si riconosce anche dall'id: quello dell'ospite nato da un backup dell'account ha l'id
  // dell'account con il suffisso dell'ospite in più, come già i conti e le regole. Senza questo una rettifica, una
  // rata registrata da Ledgy (il suo `rec:` è tradotto, quindi l'id esterno non coincide più) o le due gambe di un
  // prelievo si aggiungevano una seconda volta (audit del 13 dic: 500 € di contanti diventavano 1.000).
  const origin = (col: string) => `substr(${col}, 1, length(${col}) - length(?2) - 1)`;
  const fromAccount = (col: string) => `(substr(${col}, -length(?2) - 1) = '~' || ?2 AND EXISTS (SELECT 1 FROM transactions x WHERE x.user_id = ?1 AND x.id = ${origin(col)}))`;
  const twinOf = (col: string) => `(CASE WHEN ${fromAccount(col)} THEN ${origin(col)} ELSE
      (SELECT x.id FROM transactions x JOIN transactions h ON h.external_id = x.external_id WHERE h.id = ${col} AND h.user_id = ?2 AND x.user_id = ?1) END)`;
  const dupes = `(SELECT h.id FROM transactions h WHERE h.user_id = ?2 AND (${fromAccount('h.id')}
    OR (h.external_id IS NOT NULL AND EXISTS (SELECT 1 FROM transactions x WHERE x.user_id = ?1 AND x.external_id = h.external_id))))`;
  stmts.push(db.prepare(`INSERT OR IGNORE INTO transaction_labels (transaction_id, label_id) SELECT ${twinOf('tl.transaction_id')}, tl.label_id FROM transaction_labels tl WHERE tl.transaction_id IN ${dupes}`).bind(a, g));
  stmts.push(db.prepare(`UPDATE OR IGNORE trip_items SET transaction_id = ${twinOf('trip_items.transaction_id')} WHERE user_id = ?2 AND transaction_id IN ${dupes}`).bind(a, g));
  // Le altre quote di una spesa divisa il cui originale l'account ha già (stesso id esterno) restano con lui: l'account
  // conta già il pagamento intero (caso 164: 100 CHF più altri 40).
  stmts.push(db.prepare(`UPDATE OR IGNORE transactions SET user_id = ?1 WHERE user_id = ?2 AND NOT ${fromAccount('transactions.id')} AND NOT (split_group IS NOT NULL AND split_group IN (
      SELECT h.id FROM transactions h WHERE h.user_id = ?2 AND h.external_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM transactions x WHERE x.user_id = ?1 AND x.external_id = h.external_id)))`).bind(a, g));
  for (const t of ['devices', 'parsers', 'captures']) stmts.push(move(t));
  // Chiavi dell'AI: passano all'account solo se l'account non ne ha già.
  stmts.push(aiCopy(db, g, a));
  // Preferiti: con categorie e conti tradotti come i movimenti.
  for (const [from, to] of catMap) stmts.push(db.prepare('UPDATE favorites SET category_id = ? WHERE user_id = ? AND category_id = ?').bind(to, g, from));
  for (const [from, to] of accMap) stmts.push(db.prepare('UPDATE favorites SET account_id = ? WHERE user_id = ? AND account_id = ?').bind(to, g, from));
  stmts.push(move('favorites'));
  // Carte riconosciute: se l'account ne ha già una per la stessa fonte vince quella dell'account.
  for (const [from, to] of accMap) {
    stmts.push(db.prepare('UPDATE capture_sources SET account_id = ? WHERE user_id = ? AND account_id = ?').bind(to, g, from));
    stmts.push(db.prepare('UPDATE recurring SET account_id = ? WHERE user_id = ? AND account_id = ?').bind(to, g, from));
  }
  stmts.push(db.prepare('UPDATE OR IGNORE capture_sources SET user_id = ? WHERE user_id = ?').bind(a, g));
  // Budget e spese ricorrenti: categorie tradotte; se l'account ne ha già uno uguale vince quello dell'account. Viaggi: passano.
  for (const [from, to] of catMap) {
    stmts.push(db.prepare('UPDATE OR IGNORE budgets SET category_id = ? WHERE user_id = ? AND category_id = ?').bind(to, g, from));
    stmts.push(db.prepare('UPDATE recurring SET category_id = ? WHERE user_id = ? AND category_id = ?').bind(to, g, from));
  }
  for (const t of ['budgets', 'recurring']) stmts.push(db.prepare(`UPDATE OR IGNORE ${t} SET user_id = ? WHERE user_id = ?`).bind(a, g));
  for (const t of ['trips', 'trip_items']) stmts.push(move(t));
  // Ricarichi delle carte e nomi uniti dei negozi: se l'account ne ha già uno uguale vince quello dell'account.
  for (const t of ['card_settings', 'merchant_aliases']) stmts.push(db.prepare(`UPDATE OR IGNORE ${t} SET user_id = ? WHERE user_id = ?`).bind(a, g));
  stmts.push(push);
  stmts.push(...deleteUserStatements(db, g));
  // Le quote di una spesa divisa che restano all'ospite si cancellano con lui, ma le loro voci di viaggio erano già
  // passate all'account (`trip_items` non ha chiave esterna): restava una riga che punta a un movimento che non esiste
  // più, per sempre, anche nel backup e nella copia sul telefono (audit del 12 dic 2026, terzo giro).
  stmts.push(db.prepare('DELETE FROM trip_items WHERE user_id = ? AND NOT EXISTS (SELECT 1 FROM transactions t WHERE t.id = trip_items.transaction_id AND t.user_id = ?)').bind(a, a));
  await runBatch(db, stmts);
  // La stessa ricevuta registrata nei due profili: la copia dell'ospite diventa un possibile doppione (caso 329).
  await markReceiptTwins(db, a);
}
