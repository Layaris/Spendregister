// Ripartizione del reddito (Statistiche › Ripartizione del reddito, scelta del proprietario del 9 dic 2026).
// Un confronto separato dal Budget: le entrate del periodo che guardi, divise nelle quote del piano dell'utente
// (preset 25/10/10/25/10/20). Gli stessi conti per il server (worker/stats.ts, GET /stats/income) e per la copia sul
// telefono (shared/local.ts): le query raggruppano, qui si fanno le somme.
//
// Regole:
// - Base = entrate registrate nelle categorie di entrata che contano come reddito (`income_off` le esclude: rimborsi,
//   regali, vendite). Entrate senza categoria di entrata stanno fuori e si mostrano. Niente tasse stimate.
// - Consumo = spese (type 'expense') nette per categoria, come il Budget: un'uscita positiva in una categoria di spesa
//   riduce quella categoria. Ogni categoria va in un gruppo solo: vale la scelta della categoria, altrimenti quella
//   della madre (la più specifica vince); senza scelta → «Da classificare».
// - Messo via = spese nelle categorie scelte per Risparmio o Investimenti (non da un conto di destinazione: lì sono
//   operazioni dentro il broker) + giroconti verso i conti scelti da conti normali − giroconti da quei conti verso conti
//   normali. Da Risparmio a Investimenti = riclassifica: una quota cala e l'altra cresce, il totale no.
// - Entrate arrivate in un conto scelto (anche rimborsi) restano messe via; spese di consumo pagate da lì ne escono.
// - Le righe raggruppate (mese, categoria, conto) si arrotondano al centesimo prima di sommare: mesi e totale tornano,
//   ma su molti mesi il totale può scostarsi di qualche centesimo dalla somma esatta di Statistiche.
// - Correzioni del saldo (rivalutazioni), prelievi e giroconti tra conti normali non contano.
// - Importi in millesimi di euro (interi); obiettivi = base × quota divisa al centesimo (`splitTargets`), quote in
//   centesimi di punto.

import { shiftDay, zonedIso } from './time';

export type GroupId = 'home' | 'food' | 'ess' | 'fun' | 'save' | 'inv';
export type CatTarget = GroupId | 'out';
export type AllocId = 'save' | 'inv';

export interface GroupDef { id: GroupId; name: string; hint: string; kind: 'spend' | 'alloc'; block: 'ess' | 'fun' | 'away'; pct: number; color: string; icon: string }

export const INCOME_GROUPS: GroupDef[] = [
  { id: 'home', name: 'Casa', hint: 'affitto, bollette', kind: 'spend', block: 'ess', pct: 2500, color: '#C98512', icon: 'home' },
  { id: 'food', name: 'Spesa alimentare', hint: 'supermercato', kind: 'spend', block: 'ess', pct: 1000, color: '#E2603A', icon: 'basket' },
  { id: 'ess', name: 'Altri essenziali', hint: 'trasporti, salute, telefono…', kind: 'spend', block: 'ess', pct: 1000, color: '#2F6FD6', icon: 'health' },
  { id: 'fun', name: 'Sfizi', hint: 'ristoranti, shopping, vacanze', kind: 'spend', block: 'fun', pct: 2500, color: '#7A57D1', icon: 'bag' },
  { id: 'save', name: 'Risparmio liquido', hint: 'conto deposito, fondo emergenze', kind: 'alloc', block: 'away', pct: 1000, color: '#1C9BB8', icon: 'piggy' },
  { id: 'inv', name: 'Investimenti', hint: 'broker, ETF, pensione', kind: 'alloc', block: 'away', pct: 2000, color: '#4F5BD5', icon: 'growth' },
];
export const GROUP_IDS = INCOME_GROUPS.map((g) => g.id);
export const BLOCKS = [
  { id: 'ess' as const, name: 'Essenziali' },
  { id: 'fun' as const, name: 'Sfizi' },
  { id: 'away' as const, name: 'Da mettere via' },
];
export const OUT_NAME = 'Fuori dai consumi';
const isGroup = (x: unknown): x is GroupId => typeof x === 'string' && (GROUP_IDS as string[]).includes(x);
const isTarget = (x: unknown): x is CatTarget => x === 'out' || isGroup(x);
const isAlloc = (x: unknown): x is AllocId => x === 'save' || x === 'inv';

export interface IncomePlan {
  v: 1;
  /** Quote in centesimi di punto (2500 = 25%), somma 10000. */
  pct: Record<GroupId, number>;
  /** Categoria di spesa → gruppo (o fuori dai consumi). Una figlia senza scelta segue la madre. */
  cats: Record<string, CatTarget>;
  /** Categorie di entrata che non contano come reddito (la figlia segue la madre). */
  income_off: string[];
  /** Conti di destinazione: i giroconti verso di loro sono messi via. */
  accounts: Record<string, AllocId>;
  /** Ultima modifica (ISO) del piano salvato; null = piano consigliato, mai salvato. */
  updated_at: string | null;
}

export interface CatRow { id: string; parent_id: string | null; kind: string; nature: string | null; archived?: number | null }
export interface AccRow { id: string; type?: string | null }

const baseId = (id: string) => id.split('~')[0];
/** Solo le chiavi proprie: un id come «constructor» (backup scritto a mano) non deve trovare i membri di Object. */
const own = <T>(o: Record<string, T>, k: string): T | undefined => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);
export const DEFAULT_PCT: Record<GroupId, number> = Object.fromEntries(INCOME_GROUPS.map((g) => [g.id, g.pct])) as Record<GroupId, number>;
/** Entrate che di base non contano come reddito: non sono soldi nuovi guadagnati. */
const INCOME_OFF = ['cat_income_refund', 'cat_income_gifts', 'cat_income_sales'];

/**
 * Piano consigliato per le categorie e i conti di adesso: Casa e Spesa e supermercato ai loro gruppi, «Risparmi e
 * investimenti» negli Investimenti, i prelievi in contanti fuori dai consumi (i contanti si spendono dopo), il resto
 * dalla natura della categoria («Devo» e «Ho bisogno» → Altri essenziali, «Voglio» → Sfizi). Le figlie senza natura
 * diversa seguono la madre. Conti di tipo risparmio e investimento (import da Wallet) già scelti.
 */
export function defaultPlan(categories: CatRow[], accounts: AccRow[]): IncomePlan {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const cats: Record<string, CatTarget> = {};
  const fixed: Record<string, CatTarget> = { cat_home: 'home', cat_food_groceries: 'food', cat_invest: 'inv', cat_fin_atm: 'out' };
  const fromNature = (n: string | null): CatTarget | null => (n === 'want' ? 'fun' : n === 'must' || n === 'need' ? 'ess' : null);
  for (const c of [...categories].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (c.kind !== 'expense') continue;
    const mine = own(fixed, baseId(c.id));
    if (mine) { cats[c.id] = mine; continue; }
    const parent = c.parent_id ? byId.get(c.parent_id) : undefined;
    // Figlia di un gruppo con una scelta fissa (es. Casa): segue la madre.
    if (parent && own(fixed, baseId(parent.id))) continue;
    const t = fromNature(c.nature);
    const pt = parent ? fromNature(parent.nature) : null;
    if (t && t !== pt) cats[c.id] = t;
    else if (t && !parent) cats[c.id] = t;
  }
  const income_off = categories.filter((c) => c.kind === 'income' && INCOME_OFF.includes(baseId(c.id))).map((c) => c.id).sort();
  const acc: Record<string, AllocId> = {};
  for (const a of accounts) if (a.type === 'savings') acc[a.id] = 'save'; else if (a.type === 'investment') acc[a.id] = 'inv';
  return { v: 1, pct: { ...DEFAULT_PCT }, cats, income_off, accounts: acc, updated_at: null };
}

/** Piano salvato e leggibile, o null (si usa il consigliato). Mai un errore: un valore rovinato non blocca la pagina. */
export function readPlan(raw: unknown): IncomePlan | null {
  const v = typeof raw === 'string' ? (() => { try { return JSON.parse(raw); } catch { return null; } })() : raw;
  const r = checkPlan(v);
  return typeof r === 'string' ? null : { ...r, updated_at: typeof (v as { updated_at?: unknown }).updated_at === 'string' ? (v as { updated_at: string }).updated_at : null };
}

/** Controllo di un piano mandato dall'app: il piano pulito o il motivo del rifiuto. */
export function checkPlan(v: unknown): Omit<IncomePlan, 'updated_at'> & { updated_at: null } | string {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 'Piano non valido';
  const p = v as Record<string, unknown>;
  const pctIn = p.pct as Record<string, unknown> | undefined;
  if (!pctIn || typeof pctIn !== 'object' || Array.isArray(pctIn)) return 'Quote mancanti';
  const pct = {} as Record<GroupId, number>;
  let sum = 0;
  for (const g of GROUP_IDS) {
    const x = pctIn[g];
    if (typeof x !== 'number' || !Number.isInteger(x) || x < 0 || x > 10000) return 'Ogni quota va da 0 a 100%';
    pct[g] = x;
    sum += x;
  }
  if (sum !== 10000) return `Il totale è ${formatBp(sum)}: deve fare esattamente 100%`;
  const id = (k: unknown) => typeof k === 'string' && k.length > 0 && k.length <= 200 && k !== '__proto__';
  const catsIn = p.cats ?? {};
  if (typeof catsIn !== 'object' || Array.isArray(catsIn) || Object.keys(catsIn).length > 1000) return 'Associazioni non valide';
  const cats: Record<string, CatTarget> = {};
  for (const [k, t] of Object.entries(catsIn as Record<string, unknown>)) {
    if (!id(k) || !isTarget(t)) return 'Associazioni non valide';
    cats[k] = t;
  }
  const offIn = p.income_off ?? [];
  if (!Array.isArray(offIn) || offIn.length > 500 || !offIn.every(id)) return 'Entrate escluse non valide';
  const accIn = p.accounts ?? {};
  if (typeof accIn !== 'object' || Array.isArray(accIn) || Object.keys(accIn).length > 200) return 'Conti non validi';
  const accounts: Record<string, AllocId> = {};
  for (const [k, t] of Object.entries(accIn as Record<string, unknown>)) {
    if (!id(k) || !isAlloc(t)) return 'Conti non validi';
    accounts[k] = t;
  }
  return { v: 1, pct, cats, income_off: [...new Set(offIn as string[])].sort(), accounts, updated_at: null };
}

/** Percentuale scritta a mano («12,5», «12.5», «12») → centesimi di punto, o il motivo del rifiuto. */
export function parsePercent(text: string): number | string {
  const s = text.trim().replace('%', '').trim().replace(',', '.');
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s)) return 'Scrivi un numero da 0 a 100, al massimo due decimali';
  const [i, d = ''] = s.split('.');
  const bp = Number(i) * 100 + Number(d.padEnd(2, '0'));
  return bp > 10000 ? 'Al massimo 100%' : bp;
}
/** Centesimi di punto → «12,5%». */
export const formatBp = (bp: number) => `${(bp / 100).toLocaleString('it-IT', { maximumFractionDigits: 2 })}%`;

/** Gruppo di una categoria di spesa: la sua scelta, altrimenti quella della madre; null = da classificare. */
export function groupOf(plan: Pick<IncomePlan, 'cats'>, parentOf: Map<string, string | null>, cat: string | null): CatTarget | null {
  if (!cat) return null;
  const mine = own(plan.cats, cat);
  if (mine) return mine;
  const p = parentOf.get(cat);
  return (p && own(plan.cats, p)) || null;
}
const incomeCounts = (plan: Pick<IncomePlan, 'income_off'>, parentOf: Map<string, string | null>, cat: string) => {
  const off = new Set(plan.income_off);
  const p = parentOf.get(cat);
  return !off.has(cat) && !(p && off.has(p));
};

// ---- Righe raggruppate dalle query (server e copia) ----

/** Movimenti non giroconto raggruppati per mese, categoria, conto e tipo. */
export interface IncomeRow { month: string; category_id: string | null; account_id: string | null; type: string; total: number; count: number; missing: number; review: number }
/** Un lato di giroconto in un conto scelto, con il conto dell'altro lato (null se non c'è). */
export interface TransferRow { month: string; account_id: string | null; other: string | null; amount: number; amount_eur: number; missing: number }

export interface CatAmount { category_id: string | null; amount: number; count: number }
export interface GroupLine {
  id: GroupId;
  pct: number;
  /** Obiettivo in millesimi di euro; null senza una base positiva. */
  target: number | null;
  /** Spesa netta (gruppi di spesa) o messo via (Risparmio, Investimenti). */
  amount: number;
  count: number;
  missing: number;
  review: number;
  cats: CatAmount[];
  /** Solo per Risparmio e Investimenti. */
  alloc?: {
    configured: boolean; from_categories: number; transfers_in: number; withdrawn: number; moved_in: number; moved_out: number;
    /** Entrate arrivate in un conto scelto, anche fuori dal reddito (restano messe via). */
    income_in: number;
    /** Spese di consumo pagate da un conto scelto (escono da quanto messo via). */
    spent_from: number;
  };
}
export interface IncomeScope {
  from: string;
  /** Fine esclusa, già fermata a domani se il periodo arriva a oggi. */
  to: string;
  month: string | null;
  open: boolean;
  partial: boolean;
  income: number;
  income_count: number;
  income_missing: number;
  /** Entrate che non contano come reddito: per categoria (null = senza categoria di entrata). */
  income_out: CatAmount[];
  consumption: number;
  groups: GroupLine[];
  unmapped: { amount: number; count: number; missing: number; cats: CatAmount[] };
  out: { amount: number; count: number; cats: CatAmount[] };
  saved: number;
  /** Entrate − consumi. */
  before: number;
  /** Entrate − consumi − messo via (può essere negativo). */
  unassigned: number;
  /** Movimenti senza cambio (contano 0) e da rivedere: il confronto non è certo. */
  missing: number;
  review: number;
  /** Base positiva: solo allora ci sono quote e margini. */
  base_ok: boolean;
}
export interface IncomeView {
  from: string;
  to: string;
  today: string;
  plan: IncomePlan;
  saved_plan: boolean;
  /** Il piano è stato cambiato dopo l'inizio del periodo (o non è mai stato salvato e il periodo è passato). */
  plan_newer: boolean;
  total: IncomeScope;
  months: IncomeScope[];
  /** Mesi tolti dal dettaglio mese per mese (intervalli molto lunghi). */
  months_hidden: number;
}

const MAX_MONTHS = 36;
const nextMonth = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
};

/** Fine effettiva: mai oltre oggi compreso (niente entrate o spese future nei periodi aperti). */
export function incomeRange(from: string, to: string, today: string): { from: string; to: string; open: boolean } {
  const tomorrow = shiftDay(today, 1);
  const end = to > tomorrow ? tomorrow : to;
  return { from, to: end < from ? from : end, open: to > today };
}

const byAmount = (a: CatAmount, b: CatAmount) => b.amount - a.amount || ((a.category_id ?? '') < (b.category_id ?? '') ? -1 : (a.category_id ?? '') > (b.category_id ?? '') ? 1 : 0);
/**
 * Obiettivi dei gruppi in millesimi, calcolati in centesimi interi col metodo dei resti più grandi: la somma degli
 * obiettivi è sempre la base arrotondata al centesimo, così righe e subtotali tornano al centesimo. A pari resto vince
 * l'ordine dei gruppi (deterministico).
 */
export function splitTargets(base: number, pct: Record<GroupId, number>): Record<GroupId, number> {
  const cents = Math.round(base / 10);
  const parts = GROUP_IDS.map((id, i) => {
    const raw = cents * pct[id];
    return { id, i, cents: Math.floor(raw / 10000), rest: raw % 10000 };
  });
  const total = GROUP_IDS.reduce((a, id) => a + pct[id], 0);
  // Con un piano che fa 100% i centesimi avanzati sono meno dei gruppi; con un piano rovinato non si aggiunge nulla.
  let left = total === 10000 ? cents - parts.reduce((a, p) => a + p.cents, 0) : 0;
  for (const p of [...parts].sort((a, b) => b.rest - a.rest || a.i - b.i)) {
    if (left <= 0) break;
    if (p.rest > 0) { p.cents += 1; left -= 1; }
  }
  return Object.fromEntries(parts.map((p) => [p.id, p.cents * 10])) as Record<GroupId, number>;
}

/**
 * Il piano sulle categorie e sui conti di adesso. Un backup rimesso in un altro profilo o l'unione di un ospite
 * aggiungono un suffisso agli id (`cat_home~usr_a` → `cat_home~usr_a~usr_b`): una chiave che non c'è più vale per
 * l'unica categoria (o conto) con la stessa radice; le chiavi che non trovano niente si tolgono. Così le associazioni
 * non finiscono in «Da classificare» e un conto sparito non fa sembrare «configurato» il risparmio.
 */
export function resolvePlan(plan: IncomePlan, categories: Array<{ id: string }>, accounts: Array<{ id: string }>): IncomePlan {
  const remap = <T>(map: Record<string, T>, ids: string[]): Record<string, T> => {
    const have = new Set(ids);
    const byRoot = new Map<string, string[]>();
    for (const id of ids) byRoot.set(baseId(id), [...(byRoot.get(baseId(id)) ?? []), id]);
    const out: Record<string, T> = {};
    // Prima le chiavi esatte, poi quelle tradotte (non sostituiscono una scelta esatta).
    for (const [k, v] of Object.entries(map)) if (have.has(k)) out[k] = v;
    for (const [k, v] of Object.entries(map)) {
      if (have.has(k)) continue;
      const c = byRoot.get(baseId(k));
      if (c?.length === 1 && !Object.prototype.hasOwnProperty.call(out, c[0])) out[c[0]] = v;
    }
    return out;
  };
  const catIds = categories.map((c) => c.id);
  const off = Object.keys(remap(Object.fromEntries(plan.income_off.map((k) => [k, true])), catIds)).sort();
  return { ...plan, cats: remap(plan.cats, catIds), income_off: off, accounts: remap(plan.accounts, accounts.map((a) => a.id)) };
}

/** Millesimi al centesimo, metà lontano dallo zero: i numeri mostrati si sommano senza scarti. */
const cents = (milli: number) => (milli < 0 ? -1 : 1) * Math.round(Math.abs(milli) / 10) * 10;
const monthIndex = (m: string) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1;
const monthOf = (i: number) => `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;

/**
 * Conti della ripartizione. `rows` e `transfers` coprono [range.from, range.to) (`incomeRange`); `categories` e il piano
 * (già passato da `resolvePlan`) dicono gruppo e reddito di ogni riga. Ogni importo mostrato è in centesimi interi:
 * le categorie e i giroconti si arrotondano uno per uno e gruppi, subtotali, consumi e differenze sono le loro somme.
 */
export function computeIncome(args: { from: string; to: string; today: string; plan: IncomePlan; saved: boolean; categories: CatRow[]; rows: IncomeRow[]; transfers: TransferRow[]; timezone?: string }): IncomeView {
  const { plan, today } = args;
  const range = incomeRange(args.from, args.to, today);
  const parentOf = new Map(args.categories.map((c) => [c.id, c.parent_id]));
  const kindOf = new Map(args.categories.map((c) => [c.id, c.kind]));
  const accGroup = (a: string | null) => (a ? own(plan.accounts, a) ?? null : null);
  const configured = (g: AllocId) => Object.values(plan.accounts).includes(g) || Object.values(plan.cats).includes(g);

  const scope = (from: string, to: string, month: string | null, rows: IncomeRow[], transfers: TransferRow[]): IncomeScope => {
    const lines = new Map<GroupId, GroupLine>(INCOME_GROUPS.map((g) => [g.id, { id: g.id, pct: plan.pct[g.id], target: null, amount: 0, count: 0, missing: 0, review: 0, cats: [] }]));
    const catMaps = new Map<string, Map<string | null, CatAmount>>();
    const addCat = (key: string, cat: string | null, amount: number, count: number) => {
      const m = catMaps.get(key) ?? new Map<string | null, CatAmount>();
      const x = m.get(cat) ?? { category_id: cat, amount: 0, count: 0 };
      x.amount += amount; x.count += count;
      m.set(cat, x); catMaps.set(key, m);
    };
    // Categorie arrotondate al centesimo, dalla più grande; la somma è quella del gruppo.
    const catsOf = (key: string) => [...(catMaps.get(key)?.values() ?? [])].map((c) => ({ ...c, amount: cents(c.amount) })).sort(byAmount);
    const total = (list: CatAmount[]) => list.reduce((a, c) => a + c.amount, 0);
    let income = 0, incomeCount = 0, incomeMissing = 0, missing = 0, review = 0;
    const unmapped = { amount: 0, count: 0, missing: 0, cats: [] as CatAmount[] };
    const out = { amount: 0, count: 0, cats: [] as CatAmount[] };
    const raw: Record<AllocId, { transfers_in: number; withdrawn: number; moved_in: number; moved_out: number; income_in: number; spent_from: number }> = {
      save: { transfers_in: 0, withdrawn: 0, moved_in: 0, moved_out: 0, income_in: 0, spent_from: 0 },
      inv: { transfers_in: 0, withdrawn: 0, moved_in: 0, moved_out: 0, income_in: 0, spent_from: 0 },
    };
    for (const r0 of rows) {
      // Ogni riga raggruppata (mese, categoria, conto) al centesimo prima di sommare: mesi e totale tornano uguali.
      const r = { ...r0, total: cents(r0.total) };
      const cat = r.category_id;
      const acc = accGroup(r.account_id);
      if (r.type === 'income') {
        // Reddito: categoria di entrata che conta. Il resto (rimborsi, senza categoria…) si mostra a parte, ma un'entrata
        // da rivedere o senza cambio rende provvisoria anche la base: potrebbe essere reddito (stipendio non ancora
        // classificato) o valere di più.
        const inBase = !!cat && kindOf.get(cat) === 'income' && incomeCounts(plan, parentOf, cat);
        if (inBase) {
          income += r.total; incomeCount += r.count; incomeMissing += r.missing;
        } else addCat('income_out', cat && kindOf.get(cat) === 'income' ? cat : null, r.total, r.count);
        // Ogni entrata arrivata in un conto di risparmio (stipendio, interessi, ma anche un rimborso) è messa via: i soldi
        // sono lì, e le spese pagate da lì la tolgono. Si sommano mese per mese senza scarti (niente tetti per periodo).
        if (acc) {
          const l = lines.get(acc)!;
          raw[acc].income_in += r.total;
          l.count += r.count; l.missing += r.missing; l.review += r.review;
        }
        missing += r.missing; review += r.review;
        continue;
      }
      if (r.type !== 'expense') continue;
      const spent = -r.total;
      const g = cat && kindOf.has(cat) ? groupOf(plan, parentOf, cat) : null;
      if (g === 'save' || g === 'inv') {
        // Spesa nella categoria di una quota pagata dal conto di quella stessa quota: è un'operazione dentro il broker,
        // i soldi erano già lì e non conta.
        if (acc === g) continue;
        const l = lines.get(g)!;
        l.count += r.count; l.missing += r.missing; l.review += r.review;
        addCat(g, cat, spent, r.count);
        // Pagata dal conto dell'altra quota (un ETF comprato coi soldi del deposito): esce da quella ed entra in questa,
        // come il giroconto fra i due conti. Prima il conto scelto faceva saltare tutto e la spesa spariva da tutte e due
        // le quote (audit dell'11 dic 2026).
        if (acc) {
          const o = lines.get(acc)!;
          raw[acc].spent_from += spent;
          o.count += r.count; o.missing += r.missing; o.review += r.review;
        }
        // Anche qui una voce senza cambio o da rivedere rende provvisori i numeri della pagina (audit del 10 dic: D10).
        missing += r.missing; review += r.review;
        continue;
      }
      // Una spesa pagata da un conto di risparmio o investimento esce da quanto messo via (e conta come sempre).
      if (acc) { const l = lines.get(acc)!; raw[acc].spent_from += spent; l.count += r.count; l.missing += r.missing; l.review += r.review; }
      if (g === 'out') {
        out.count += r.count;
        addCat('out', cat, spent, r.count);
        // Fuori dai consumi, ma pagata da un conto di risparmio: tocca il «messo via», quindi senza cambio o da rivedere
        // rende provvisori anche il riepilogo e il mese, non solo la riga della quota (R5, 20 dic 2026).
        if (acc) { missing += r.missing; review += r.review; }
        continue;
      } else if (g) {
        const l = lines.get(g)!;
        l.count += r.count; l.missing += r.missing; l.review += r.review;
        addCat(g, cat, spent, r.count);
      } else {
        unmapped.count += r.count; unmapped.missing += r.missing;
        addCat('none', cat && kindOf.has(cat) ? cat : null, spent, r.count);
      }
      missing += r.missing; review += r.review;
    }
    for (const t of transfers) {
      const g = accGroup(t.account_id);
      if (!g) continue;
      const other = accGroup(t.other);
      const v = cents(Math.abs(t.amount_eur));
      if (t.amount > 0) {
        if (other === g) continue;
        const l = lines.get(g)!;
        l.count += 1; l.missing += t.missing; missing += t.missing;
        if (other) {
          // Da una quota all'altra: riclassifica, il totale messo via non cambia.
          const o = lines.get(other)!;
          o.count += 1; o.missing += t.missing;
          raw[g].moved_in += v; raw[other].moved_out += v;
        } else raw[g].transfers_in += v;
      } else if (t.amount < 0 && !other) {
        // Ripreso verso un conto normale: si toglie da quanto messo via.
        const l = lines.get(g)!;
        l.count += 1; l.missing += t.missing; missing += t.missing;
        raw[g].withdrawn += v;
      }
    }
    income = cents(income);
    const base_ok = income > 0;
    const targets = base_ok ? splitTargets(income, plan.pct) : null;
    let consumption = 0;
    for (const l of lines.values()) {
      l.cats = catsOf(l.id);
      l.target = targets ? targets[l.id] : null;
      if (l.id === 'save' || l.id === 'inv') {
        const a = raw[l.id];
        const from_categories = total(l.cats);
        l.amount = from_categories + a.transfers_in + a.moved_in - a.moved_out - a.withdrawn + a.income_in - a.spent_from;
        l.alloc = { configured: configured(l.id), from_categories, ...a };
      } else {
        l.amount = total(l.cats);
        consumption += l.amount;
      }
    }
    unmapped.cats = catsOf('none');
    unmapped.amount = total(unmapped.cats);
    consumption += unmapped.amount;
    out.cats = catsOf('out');
    out.amount = total(out.cats);
    const saved = lines.get('save')!.amount + lines.get('inv')!.amount;
    const isOpen = to > today;
    const monthStart = month ? `${month}-01` : from;
    const monthEnd = month ? `${nextMonth(month)}-01` : to;
    return {
      from, to, month, open: isOpen, partial: from !== monthStart || to !== monthEnd || isOpen,
      income, income_count: incomeCount, income_missing: incomeMissing,
      income_out: catsOf('income_out'),
      consumption, groups: [...lines.values()], unmapped, out, saved,
      before: income - consumption, unassigned: income - consumption - saved, missing, review, base_ok,
    };
  };

  const total = scope(range.from, range.to, null, args.rows, args.transfers);
  // Mese per mese: solo i mesi già iniziati, ognuno tagliato sul periodo; con intervalli lunghi gli ultimi 36.
  const first = monthIndex(range.from);
  const last = monthIndex(shiftDay(range.to, -1));
  const count = Math.max(0, last - first + 1);
  const months: IncomeScope[] = [];
  if (count > 1) {
    for (let i = Math.max(first, last - MAX_MONTHS + 1); i <= last; i++) {
      const mo = monthOf(i);
      const from = `${mo}-01` < range.from ? range.from : `${mo}-01`;
      const end = `${nextMonth(mo)}-01`;
      const to = end > range.to ? range.to : end;
      months.push(scope(from, to, mo, args.rows.filter((r) => r.month === mo), args.transfers.filter((t) => t.month === mo)));
    }
  }
  // Giorno della modifica nel fuso del bilancio (a Bali il 1° dicembre alle 7 è ancora il 30 novembre in UTC).
  const changed = plan.updated_at ? (args.timezone && !Number.isNaN(Date.parse(plan.updated_at)) ? zonedIso(new Date(plan.updated_at), args.timezone).slice(0, 10) : plan.updated_at.slice(0, 10)) : null;
  const planNewer = changed ? changed > range.from : range.from < today.slice(0, 7) + '-01';
  return {
    from: range.from, to: range.to, today, plan, saved_plan: args.saved,
    plan_newer: planNewer, total, months, months_hidden: count > 1 ? count - months.length : 0,
  };
}
