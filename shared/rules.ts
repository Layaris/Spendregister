// Motore delle regole: condizioni su merchant, importo, app, ora; fasce di importo con azioni diverse.

export type Nature = 'must' | 'need' | 'want';

export type ConditionField = 'merchant' | 'text' | 'app' | 'currency' | 'account' | 'amount_eur' | 'weekday' | 'hour' | 'source';
export type ConditionOp = 'contains' | 'not_contains' | 'equals' | 'starts' | 'regex' | 'lt' | 'lte' | 'gt' | 'gte' | 'between' | 'in';

export interface Condition {
  field: ConditionField;
  op: ConditionOp;
  value: string | number | Array<string | number>;
  value2?: number;
}

export interface RuleActions {
  category_id?: string;
  labels?: string[];
  nature?: Nature;
  merchant?: string;
  account_id?: string;
  ask?: string[];
  ignore?: boolean;
  review?: boolean;
}

/** Fascia di importo in euro: min incluso, max escluso. */
export interface Band {
  min?: number;
  max?: number;
  actions: RuleActions;
}

export interface RuleDefinition {
  conditions: Condition[];
  actions: RuleActions;
  bands?: Band[];
  /** Regola predefinita "morbida": vale solo se l'utente non ha già scelto una categoria per quel negozio. */
  soft?: boolean;
}

export const NATURES: Nature[] = ['must', 'need', 'want'];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * La definizione di una regola se ha la forma che il motore si aspetta (condizioni, azioni, fasce), altrimenti null.
 * Una definizione rovinata (file di backup scritto a mano) faceva fallire ogni spesa nuova dell'account al primo confronto.
 */
export function usableDefinition(d: unknown): RuleDefinition | null {
  if (!isObj(d) || !Array.isArray(d.conditions) || !isObj(d.actions)) return null;
  if (!d.conditions.every((c) => isObj(c) && typeof c.field === 'string' && typeof c.op === 'string')) return null;
  // Etichette e scelte di «Chiedimi» sono liste di testi: `"labels": 5` faceva fallire ogni spesa (audit Fable del 9 dic).
  const lists = (a: unknown) => isObj(a) && ['labels', 'ask'].every((k) => a[k] == null || (Array.isArray(a[k]) && (a[k] as unknown[]).every((x) => typeof x === 'string')));
  if (!lists(d.actions)) return null;
  if (d.bands != null && !(Array.isArray(d.bands) && d.bands.every((b) => isObj(b) && (b.actions == null || lists(b.actions))))) return null;
  return d as unknown as RuleDefinition;
}

export interface Rule {
  id: string;
  name: string;
  enabled: boolean;
  priority: number;
  definition: RuleDefinition;
}

export interface RuleInput {
  merchant: string | null;
  merchant_raw: string | null;
  text: string | null;
  app: string | null;
  currency: string;
  account_id: string | null;
  amount_eur: number;
  occurred_at: string;
  source: string;
  /** Carta o banca del movimento: «L'app o carta» confronta app e carta, dal vivo e sullo storico (caso 114). */
  card?: string | null;
  /** false se il controvalore in euro non si conosce (cambio mancante): soglie e fasce non si valutano (caso 118). */
  amount_known?: boolean;
}

export interface RuleResult {
  category_id?: string;
  labels: string[];
  nature?: Nature;
  merchant?: string;
  account_id?: string;
  ask?: string[];
  ignore: boolean;
  review: boolean;
  matched: string[];
}

function fieldValue(input: RuleInput, field: ConditionField): string | number | string[] | null {
  // occurred_at conserva il fuso del telefono: giorno e ora si leggono dalla stringa.
  const d = new Date(`${input.occurred_at.slice(0, 10)}T00:00:00Z`);
  switch (field) {
    case 'merchant': {
      // Nome e nome originale si confrontano uno per uno: «è uguale a» funziona su ciascuno (caso 125).
      const all = [input.merchant, input.merchant_raw].filter((x): x is string => !!x);
      return all.length ? all : null;
    }
    case 'text':
      return input.text;
    case 'app': {
      const all = [input.app, input.card].filter((x): x is string => !!x);
      return all.length ? all : null;
    }
    case 'currency':
      return input.currency;
    case 'account':
      return input.account_id;
    case 'amount_eur':
      return Math.abs(input.amount_eur);
    case 'weekday':
      return ((d.getUTCDay() + 6) % 7) + 1;
    case 'hour':
      return Number(input.occurred_at.slice(11, 13));
    case 'source':
      return input.source;
  }
}

export function matchCondition(c: Condition, input: RuleInput): boolean {
  if (c.field === 'amount_eur' && input.amount_known === false) return false;
  const v = fieldValue(input, c.field);
  if (v == null) return c.op === 'not_contains';
  if (Array.isArray(v)) {
    // Più valori (nome e nome originale, app e carta): «non contiene» vale se nessuno contiene, il resto se uno basta.
    return c.op === 'not_contains' ? v.every((x) => matchOne(c, x)) : v.some((x) => matchOne(c, x));
  }
  return matchOne(c, v);
}

const NUMERIC_OPS = new Set(['lt', 'lte', 'gt', 'gte', 'between']);

// Espressioni delle regole già compilate (null = non valida): «Applica al passato» prova la stessa regola su migliaia di
// movimenti e compilarla ogni volta pesa sui 10 ms di CPU. Senza il flag «g» una RegExp non ha stato fra una prova e l'altra.
const COMPILED = new Map<string, RegExp | null>();
function compiled(source: string): RegExp | null {
  let re = COMPILED.get(source);
  if (re === undefined) {
    try { re = new RegExp(source, 'i'); } catch { re = null; }
    if (COMPILED.size >= 200) COMPILED.clear();
    COMPILED.set(source, re);
  }
  return re;
}

function matchOne(c: Condition, v: string | number): boolean {
  if (NUMERIC_OPS.has(c.op)) {
    const n = Number(v);
    const a = Number(c.value);
    if (c.op === 'lt') return n < a;
    if (c.op === 'lte') return n <= a;
    if (c.op === 'gt') return n > a;
    if (c.op === 'gte') return n >= a;
    return n >= a && n < Number(c.value2);
  }
  // «È uguale a» su un numero (importo, ora, giorno) confronta i valori, non le cifre: «2,50» è 2.5 e «09» è 9. Prima
  // una regola così non valeva mai, senza dirlo (22 dic 2026).
  if (c.op === 'equals' && typeof v === 'number') return String(c.value).trim() !== '' && Number(String(c.value).trim().replace(',', '.')) === v;
  const s = String(v).toLowerCase();
  if (c.op === 'in') return (Array.isArray(c.value) ? c.value : [c.value]).some((x) => String(x).toLowerCase() === s);
  const target = String(c.value).toLowerCase();
  if (c.op === 'contains') return s.includes(target);
  if (c.op === 'not_contains') return !s.includes(target);
  if (c.op === 'equals') return s === target;
  if (c.op === 'starts') return s.startsWith(target);
  if (c.op === 'regex') return compiled(String(c.value))?.test(String(v)) ?? false;
  return false;
}

export function ruleMatches(rule: Rule, input: RuleInput): boolean {
  return rule.enabled && rule.definition.conditions.every((c) => matchCondition(c, input));
}

export function bandFor(bands: Band[] | undefined, amountEur: number): Band | null {
  if (!bands?.length) return null;
  const a = Math.abs(amountEur);
  return bands.find((b) => (b.min == null || a >= b.min) && (b.max == null || a < b.max)) ?? null;
}

/**
 * Applica le regole in ordine di priorità. Il primo valore impostato vince per categoria,
 * natura, nome e conto; le etichette si sommano. Una regola che rinomina il merchant
 * è vista dalle regole successive.
 */
export function evaluateRules(rules: Rule[], original: RuleInput): RuleResult {
  const input = { ...original };
  const out: RuleResult = { labels: [], ignore: false, review: false, matched: [] };
  const sorted = [...rules].sort((a, b) => a.priority - b.priority);
  for (const rule of sorted) {
    if (!ruleMatches(rule, input)) continue;
    out.matched.push(rule.id);
    const band = input.amount_known === false ? null : bandFor(rule.definition.bands, input.amount_eur);
    const actions: RuleActions = { ...rule.definition.actions, ...(band?.actions ?? {}) };
    if (actions.merchant && !out.merchant) {
      out.merchant = actions.merchant;
      input.merchant = actions.merchant;
    }
    if (actions.ask?.length && !out.category_id && !out.ask) out.ask = actions.ask;
    if (actions.category_id && !out.category_id && !out.ask) out.category_id = actions.category_id;
    if (actions.nature && !out.nature) out.nature = actions.nature;
    if (actions.account_id && !out.account_id) out.account_id = actions.account_id;
    if (actions.labels) for (const l of actions.labels) if (!out.labels.includes(l)) out.labels.push(l);
    if (actions.ignore) out.ignore = true;
    if (actions.review) out.review = true;
  }
  return out;
}
