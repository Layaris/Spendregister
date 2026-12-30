// Proposte grafiche del 22 dic 2026: le regole che decidono cosa si vede, senza browser.
import { existsSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { feesView } from '../../shared/cardfx';
import { leftThisMonth } from '../../shared/recurring';
import { sameDaysBefore } from '../../shared/time';
import { bulkTargets, pickable } from '../../src/BulkBar';
import { accountIcon, categoryIcon } from '../../src/categoryIcons';
import { ICON_NAMES } from '../../src/icons';
import { THEME_ICON } from '../../shared/themes';
import { isEvening, readEvening, themeNow } from '../../src/evening';
import { arrivedSince, lastLook, looked, watchVisits } from '../../src/arrivals';
import { pointAt } from '../../src/BalanceLine';
import { runsFast } from '../../src/budgetBar';
import { digitsOf, grouped, pressKey, toPrecision, totalMilli, type Typed } from '../../src/Keypad';
import { placeOf, setOrder } from '../../src/listOrder';
import { accountFlows } from '../../src/pages/Account';
import { withoutDraft } from '../../src/pages/Assistant';
import { withoutTwins } from '../../src/pages/Capture';
import { feeLines, feeRows } from '../../src/pages/Fees';
import { feesText } from '../../src/pages/Home';
import { merchantVisits } from '../../src/pages/Merchant';
import { monthRange, periodChip } from '../../src/pages/Movements';
import { subscriptionGroups, whenDue } from '../../src/pages/Recurring';
import { plainWords, ruleEffect } from '../../src/pages/Rules';
import { chartTop } from '../../src/pages/Spending';
import { incomeMonths, monthChange, payers } from '../../src/pages/Stats';
import { splitTrips } from '../../src/pages/Trips';
import { motionFor } from '../../src/router';
import { showBadge } from '../../src/shortcuts';
import { tripToday } from '../../src/TripNow';
import { accountFor, hintAccount, merchantHints } from '../../src/txForm';
import { flungDown, usualCategories } from '../../src/ui';
import { comparison, dayRange, dayWith, formatWhen, spanText, todayBudget, withArticle } from '../../src/util';

describe('Statistiche', () => {
  it.each([
    ['mese a metà', '2026-12-01', '2027-01-01', '2026-12-22', ['2026-11-01', '2026-11-23']],
    ['mese prima più corto: non sconfina', '2026-03-01', '2026-04-01', '2026-03-30', ['2026-02-01', '2026-03-01']],
    ['ultimo giorno: vale il periodo intero', '2026-12-01', '2027-01-01', '2026-12-31', null],
    ['periodo passato', '2026-11-01', '2026-12-01', '2026-12-22', null],
  ])('F1 · stessi giorni del periodo prima, %s', (_n, from, to, today, want) => {
    expect(sameDaysBefore(from, to, today)).toEqual(want);
  });
  it('F1 · a mese in corso si confronta solo ciò che è già successo', () => {
    const day = (d: string, spent: number) => ({ day: d, spent, income: 0, must: 0, need: 0, want: 0 });
    const s = {
      spent: 900, income: 0, daily: [day('2026-12-10', 300), day('2026-12-30', 600)],
      previous: { from: '2026-11-01', to: '2026-12-01', spent: 5_000, income: 0 },
      previous_same: { from: '2026-11-01', to: '2026-11-23', spent: 400, income: 0 },
    };
    expect(comparison(s as never, '2026-12-22')).toMatchObject({ now: { spent: 300 }, before: { spent: 400 }, span: 'dal 1° al 22 nov' });
    expect(comparison({ ...s, previous_same: null } as never, '2026-12-22')).toMatchObject({ now: { spent: 900 }, before: { spent: 5_000 } });
  });
  it('F1 · confrontando con un altro anno si dice quale', () => {
    expect(spanText('2025-01-01', '2025-12-23', '2026-12-22')).toBe('dal 1° gen al 22 dic 2025');
    expect(spanText('2026-12-01', '2026-12-02', '2027-01-01')).toBe('il 1° dic 2026');
    expect(spanText('2026-12-08', '2026-12-09', '2026-12-22')).toBe('l’8 dic');
    expect(spanText('2026-10-08', '2026-11-12', '2026-12-22')).toBe('dall’8 ott all’11 nov');
  });
  it('24 dic 2026 · articoli davanti ai numeri («il 88%») e periodi con anni diversi («1 gen – 5 gen 2026»)', () => {
    expect(['8%', '11%', '18%', '80%', '88%', '1%', '100%', '8/12/2026'].map((x) => withArticle('il', x)))
      .toEqual(['l’8%', 'l’11%', 'il 18%', 'l’80%', 'l’88%', 'l’1%', 'il 100%', 'l’8/12/2026']);
    expect([withArticle('al', '80%'), withArticle('del', '11/12/2026'), dayWith('dal', '2026-12-01')]).toEqual(['all’80%', 'dell’11/12/2026', 'dal 1° dic']);
    expect([dayRange('2024-01-01', '2026-01-05'), dayRange('2026-12-24', '2026-12-24'), dayRange('2026-12-03', '2026-12-09')])
      .toEqual(['1 gen 2024 – 5 gen 2026', '24 dic 2026', '3 dic – 9 dic 2026']);
  });
  it('G2 · un picco solo non schiaccia gli altri giorni, giorni simili restano in scala', () => {
    expect(chartTop([600_000, 80_000, 20_000, 0])).toEqual({ top: 120_000, cut: true, mean: 33_333 });
    expect(chartTop([90_000, 80_000, 10_000])).toEqual({ top: 90_000, cut: false, mean: 60_000 });
    expect(chartTop([50_000, 0]).cut).toBe(false);
    // Importi piccoli: la decina sopra il secondo giorno supera il picco e non c'è niente da tagliare.
    expect(chartTop([9_500, 3_000, 0])).toEqual({ top: 9_500, cut: false, mean: 4_167 });
  });
  it('G9 · l’ultimo mese intero contro la media dei mesi prima, senza i mesi vuoti prima dell’archivio', () => {
    expect(monthChange([400, 600, 800, 50])).toBe(300);
    expect(monthChange([0, 0, 600, 600, 50], 2)).toBe(0);
    expect(monthChange([600, 50])).toBeNull();
  });
});

describe('Budget, Viaggi, Abbonamenti e Regole', () => {
  it('G4 · corre più del mese chi ha usato una quota più alta dei giorni passati', () => {
    expect(runsFast({ spent: 80_000, amount: 100_000 } as never, 71)).toBe(true);
    expect(runsFast({ spent: 60_000, amount: 100_000 } as never, 71)).toBe(false);
  });
  it('G8 · prima i viaggi che contano adesso, poi i finiti dal più recente', () => {
    const t = (id: string, start_date: string, end_date: string) => ({ id, start_date, end_date });
    const r = splitTrips([t('vecchio', '2026-01-01', '2026-01-05'), t('lontano', '2027-03-01', '2027-03-05'), t('in corso', '2026-12-20', '2026-12-22'), t('recente', '2026-11-01', '2026-11-05')], '2026-12-22');
    expect(r.next.map((x) => x.id)).toEqual(['in corso', 'lontano']);
    expect(r.past.map((x) => x.id)).toEqual(['recente', 'vecchio']);
  });
  it('F4 · nel mese restano le settimanali una per volta, senza rate saltate né mesi dopo', () => {
    const sub = (next_date: string | null, period: 'week' | 'month', amount_eur: number, skipped: string[] = []) => ({ next_date, period, every: 1, amount_eur, skipped });
    expect(leftThisMonth([
      sub('2026-12-15', 'week', -10_000), // 15, 22 e 29
      sub('2026-12-28', 'month', -5_000, ['2026-12-28']),
      sub('2027-01-05', 'month', -99_000),
      sub(null, 'month', -99_000),
    ], '2026-12-22')).toEqual({ total: 30_000, count: 3 });
  });
  it('G6 · le condizioni delle regole si leggono a parole', () => {
    expect(plainWords('regex', '\\bgrab\\b|go-?jek')).not.toContain('\\bgrab\\b');
    expect(plainWords('regex', '\\bgrab\\b|gofood')).toEqual(['grab', 'gofood']);
    expect(plainWords('contains', 'a|b')).toEqual(['a|b']);
    // Con le fasce decidono loro: la categoria di base rimasta sotto non è l'effetto della regola.
    expect(ruleEffect({ conditions: [], actions: { category_id: 'cibo' }, bands: [{ max: 2, actions: {} }, { min: 2, actions: {} }] }, (id) => id)).toBe('Dipende dall’importo: 2 fasce');
    expect(ruleEffect({ conditions: [], actions: { category_id: 'cibo' } }, (id) => id)).toBe('cibo');
  });
});

describe('Movimenti e Aggiungi', () => {
  it('24 dic 2026 · una data di un altro anno dice quale (dal 1° gennaio «mer 23 dic» era di prima)', () => {
    vi.useFakeTimers({ now: new Date('2027-01-02T10:00:00') });
    try {
      expect([formatWhen('2026-12-23T09:15:00+08:00'), formatWhen('2027-01-01', false), formatWhen('2026-12-23', false, false)])
        .toEqual(['mer 23 dic 2026, 09:15', 'ven 1 gen', 'mer 23 dic']);
      expect([periodChip('2026-12-01', '2026-12-05'), periodChip('2026-12-30', '2027-01-02'), periodChip('2026-12-01')])
        .toEqual(['1 dic – 5 dic 2026', '30 dic 2026 – 2 gen', 'dal 1° dic 2026']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('24 dic 2026 · togliendo le bozze dell’Assistente non resta un fumetto vuoto né «Salva gli altri 0»', () => {
    const draft = { type: 'expense' as const, amount: 5, currency: 'EUR', merchant: 'Bar', date: '2026-12-24', time: null, note: null, category_id: null };
    expect(withoutDraft({ role: 'assistant', drafts: [draft] }, 0)).toEqual({ role: 'assistant', text: 'Nessun movimento da salvare.' });
    expect(withoutDraft({ role: 'assistant', drafts: [{ ...draft, done: true }, draft] }, 1)).toMatchObject({ saved: 1 });
    expect(withoutDraft({ role: 'assistant', drafts: [draft, draft] }, 1).saved).toBeUndefined();
  });

  it('F8 · il mese finisce nel suo ultimo giorno', () => {
    expect(monthRange('2028-02')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(monthRange('2026-12')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
  });
  it('F7 · la categoria vale per un tipo solo e i giroconti restano com’erano', () => {
    const items = [{ type: 'expense' }, { type: 'income' }, { type: 'transfer' }] as Array<{ type: 'expense' | 'income' | 'transfer' }>;
    expect(bulkTargets(items, 'category')).toEqual({ kind: 'expense', targets: [items[0]] });
    expect(bulkTargets(items.slice(1), 'category')).toEqual({ kind: 'income', targets: [items[1]] });
    expect(bulkTargets(items, 'other').targets).toEqual(items.slice(0, 2));
    expect([pickable({ id: 'attesa-1' }), pickable({ id: 'tx_1' })]).toEqual([false, true]);
  });
  const past = (merchant: string, account_id: string | null, extra = {}) => ({ type: 'expense', currency: 'IDR', account_id, merchant, category_id: 'cat', amount: -1, source: 'capture', ...extra });
  it('F5 · la valuta propone i contanti usati a mano, mai un conto archiviato', () => {
    const accounts = [{ id: 'bca', currency: 'IDR' }, { id: 'cash', currency: 'IDR' }, { id: 'eur', currency: 'EUR' }];
    expect(accountFor('IDR', [past('A', 'chiuso', { source: 'manual' }), past('B', 'bca'), past('C', 'cash', { source: 'manual' })], accounts)).toBe('cash');
    expect(accountFor('IDR', [past('B', 'cash')], accounts)).toBe('cash');
    expect(accountFor('IDR', [], accounts)).toBe('bca');
    expect(accountFor('CHF', [], accounts)).toBeNull();
  });
  it('F6 · il conto dell’ultima volta vale solo se va bene per la valuta che si scrive', () => {
    const accounts = [{ id: 'cash', currency: 'IDR' }, { id: 'eur', currency: 'EUR' }];
    expect(hintAccount({ account_id: 'cash', currency: 'IDR' }, 'IDR', accounts)).toBe('cash');
    expect(hintAccount({ account_id: 'cash', currency: 'IDR' }, 'EUR', accounts)).toBeNull();
    expect(hintAccount({ account_id: 'eur', currency: 'USD' }, 'USD', accounts)).toBe('eur');
    expect(hintAccount({ account_id: 'chiuso', currency: 'IDR' }, 'IDR', accounts)).toBeNull();
  });
  it('F6 · negozi già usati: prima chi inizia così, con l’ultima categoria nota', () => {
    const list = [past('Bar Crate', 'a'), past('Crate Cafe', 'a', { category_id: null }), past('crate cafe', 'b', { category_id: 'caffe' }), past('Altro', 'a')];
    expect(merchantHints('crate', list).map((h) => [h.merchant, h.category_id])).toEqual([['Crate Cafe', 'caffe'], ['Bar Crate', 'cat']]);
    expect(merchantHints('c', list)).toEqual([]);
  });
});

describe('F9 · tema della sera', () => {
  const store = new Map<string, string>();
  let dark = false;
  beforeEach(() => {
    store.clear();
    dark = false;
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    vi.stubGlobal('matchMedia', () => ({ matches: dark }));
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('è spento finché non lo si accende', () => {
    expect(readEvening().on).toBe(false);
    expect(themeNow('blue', new Date(2026, 11, 22, 21))).toBe('blue');
  });
  // Il primo disegno lo decide public/theme.js, poi comanda l'app: se non sono d'accordo la pagina lampeggia.
  it.each([
    ['prima delle 18:30', 18, 29, false, 'ossidiana', 'blue'],
    ['dalle 18:30', 18, 30, false, 'navy', 'navy'],
    ['fino alle 6:29', 6, 29, false, 'ossidiana', 'ossidiana'],
    ['dalle 6:30', 6, 30, false, 'ossidiana', 'blue'],
    ['di giorno col telefono scuro', 12, 0, true, 'yuhi', 'yuhi'],
    ['tema della sera non valido', 22, 0, false, 'inventato', 'ossidiana'],
  ])('%s: app e primo disegno scelgono lo stesso tema', (_n, h, m, phone, evening, want) => {
    dark = phone;
    const now = new Date(2026, 11, 22, h, m);
    vi.useFakeTimers({ now, toFake: ['Date'] });
    store.set('ledgy-theme', 'blue');
    store.set('ledgy-evening', JSON.stringify({ on: true, theme: evening }));
    expect(themeNow('blue', now)).toBe(want);
    expect(isEvening(now, phone)).toBe(want !== 'blue');
    const root = { dataset: {} as Record<string, string> };
    new Function('document', 'window', 'localStorage', readFileSync('public/theme.js', 'utf8'))(
      { documentElement: root, querySelector: () => null }, { matchMedia: () => ({ matches: dark }) }, localStorage);
    expect(root.dataset.theme).toBe(want);
  });
});

describe('Secondo giro di proposte', () => {
  it.each([
    ['resta la quota di oggi', 310_000, 0, 1, 31, { quota: 10_000, left: 10_000 }],
    ['lo speso di oggi si toglie dalla quota di stamattina, non dai giorni dopo', 96_000, 4_000, 22, 31, { quota: 10_000, left: 6_000 }],
    ['oggi oltre, il mese no', 70_000, 30_000, 22, 31, { quota: 10_000, left: -20_000 }],
    ['ultimo giorno: tutto quello che resta', 5_000, 1_000, 31, 31, { quota: 6_000, left: 5_000 }],
  ])('1 · quanto si può spendere oggi: %s', (_n, left, today, day, days, want) => {
    expect(todayBudget(left, today, day, days)).toEqual(want);
  });
  it('14 · abbonamenti da verificare, di questo mese e più avanti, con il loro totale', () => {
    const sub = (state: string, next_date: string, amount_eur: number, period = 'month') => ({ state, next_date, amount_eur, period, every: 1, skipped: [] });
    const groups = subscriptionGroups([
      sub('upcoming', '2027-01-05', -9_000), sub('upcoming', '2026-12-24', -5_000), sub('late', '2026-12-10', -7_000), sub('upcoming', '2026-12-23', -2_000, 'week'),
    ] as Parameters<typeof subscriptionGroups>[0], '2026-12-22');
    expect(groups.map((g) => [g.key, g.items.length, g.total])).toEqual([['check', 1, 7_000], ['month', 2, 9_000], ['later', 1, 9_000]]);
    expect(['2026-12-22', '2026-12-23', '2026-12-25', '2026-12-21', null].map((d) => whenDue(d, '2026-12-22'))).toEqual(['oggi', 'domani', 'fra 3 giorni', '', '']);
  });
});

describe('Terzo giro di proposte', () => {
  const sprite = readFileSync('src/assets/ledgy-icons.svg', 'utf8');
  it('1 · ogni sottocategoria e ogni nome di icona hanno il loro disegno, uno solo', () => {
    const drawn = [...sprite.matchAll(/<symbol id="ledgy-([^"]+)"/g)].map((m) => m[1]);
    expect([...drawn].sort()).toEqual([...ICON_NAMES].sort());
    const seeds = [...readFileSync('worker/seed.ts', 'utf8').matchAll(/\['(cat_\w+)', '/g)].map((m) => m[1]);
    expect(seeds.length).toBeGreaterThan(80);
    const used = seeds.map((id) => categoryIcon(`${id}~usr_a~usr_b`, 'dots'));
    expect(used.filter((name) => !drawn.includes(name))).toEqual([]);
    expect(categoryIcon('cat_vehicle_fuel~usr_a', 'scooter')).toBe('fuel');
    expect([categoryIcon('cat_mia', 'food'), categoryIcon(null, 'dots')]).toEqual(['food', 'dots']);
  });
  it.each([
    ['cash', 'Revolut', 'bank'], ['general', 'Contanti IDR', 'cash'], ['savings', 'Conto', 'piggy'], ['general', 'Deposito', 'piggy'],
    ['general', 'Carta Wise', 'card'], ['general', 'Cartagena', 'bank'], ['investment', 'Conto', 'growth'], ['card', 'Deposito', 'card'],
  ])('3 · icona del conto: %s «%s»', (type, name, want) => expect(accountIcon({ type, name })).toBe(want));
  it.each(Object.entries(THEME_ICON))('6 · l’icona dell’app segue il tema del giorno: %s', (theme, icon) => {
    // La sera cambia i colori, non l'icona.
    const saved: Record<string, string> = { 'ledgy-theme': theme, 'ledgy-evening': JSON.stringify({ on: true, theme: theme === 'navy' ? 'light' : 'navy' }) };
    const links: Record<string, string> = {};
    new Function('document', 'window', 'localStorage', readFileSync('public/theme.js', 'utf8'))({
      documentElement: { dataset: {} },
      querySelector: (q: string) => (q.startsWith('link') ? { setAttribute: (_: string, v: string) => { links[q] = v; } } : null),
    }, { matchMedia: () => ({ matches: true }) }, { getItem: (k: string) => saved[k] ?? null });
    expect(links['link[rel="apple-touch-icon"]']).toBe(`/brand/apple-touch-icon-${icon}.png`);
    const manifest = JSON.parse(readFileSync(`public${links['link[rel="manifest"]']}`, 'utf8'));
    expect(manifest.icons[0].src).toBe(`/brand/app-icon-${icon}-192.png`);
    for (const file of [links['link[rel="apple-touch-icon"]'], ...manifest.icons.map((x: { src: string }) => x.src)]) expect(existsSync(`public${file}`)).toBe(true);
  });
});

describe('Quarto giro di proposte (24 dic 2026)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('1 · un pannello si chiude trascinato tanto, o con un colpo veloce, non per un dito che scivola', () => {
    expect([flungDown(120, 900), flungDown(60, 80), flungDown(60, 400), flungDown(20, 10), flungDown(-200, 50)]).toEqual([true, true, false, false, false]);
  });
  it('3 · le categorie più usate, dalla più frequente, solo quelle che si possono scegliere', () => {
    const rows = ['bar', 'spesa', null, 'bar', 'spenta', 'spenta', 'spenta', 'spesa', 'bar', 'casa'].map((category_id) => ({ category_id }));
    expect(usualCategories(rows, (id) => id !== 'spenta')).toEqual(['bar', 'spesa', 'casa']);
    expect(usualCategories(rows, () => true, 2)).toEqual(['bar', 'spenta']);
  });

  // 20: i tasti del tastierino, da quello che si preme a ciò che si salva.
  const type = (keys: string, precision: number, from: Typed = { parts: [], digits: '' }) =>
    keys.split(' ').reduce((t, k) => pressKey(t, k, precision), from);
  it.each([
    ['tre conti in rupie', '4 5 000 + 1 8 000 + 7 000', 0, ['45000', '18000'], '7000', 70_000_000],
    ['due decimali al massimo', '1 2 , 5 0 9', 2, [], '12,50', 12_500],
    ['le rupie non hanno la virgola', '1 , 5', 0, [], '15', 15_000],
    ['nessuno zero davanti', '0 000 7', 2, [], '7', 7_000],
    ['«,» da sola è zero virgola', ', 5', 2, [], '0,5', 500],
    ['+ due volte, o su zero, non somma niente', '+ 5 + + 3', 2, ['5'], '3', 8_000],
    ['«5,» sommato è 5', '5 , + 1', 2, ['5'], '1', 6_000],
    ['cancellando si torna all’importo di prima del +', '5 + 3 del del del', 2, [], '', 0],
    ['oltre il tetto dei conti il tasto non fa niente', '9 000 000 000 000 000', 0, [], '9000000000000', 9e15],
  ])('20 · tastierino: %s', (_n, keys, precision, parts, digits, milli) => {
    const t = type(keys, precision);
    expect([t.parts, t.digits, totalMilli(t)]).toEqual([parts, digits, milli]);
  });
  it('20 · cambiando valuta gli importi già scritti prendono i suoi decimali', () => {
    expect(toPrecision({ parts: ['1,9'], digits: '2,4' }, 'IDR')).toEqual({ parts: ['2'], digits: '2' });
    expect(toPrecision({ parts: ['1,9'], digits: '2,' }, 'EUR')).toEqual({ parts: ['1,9'], digits: '2,' });
    expect([grouped('1234567,5'), grouped(''), digitsOf(12.5), digitsOf(null)]).toEqual(['1.234.567,5', '0', '12,5', '']);
  });

  it.each([
    ['un dettaglio entra da destra', ['movimenti'], ['m', 'tx_1'], 'new', 'in'],
    ['con la freccia se ne va', ['m', 'tx_1'], ['movimenti'], 'back', 'back'],
    ['col gesto del telefono non si aggiunge niente', ['m', 'tx_1'], ['movimenti'], 'gesture', null],
    ['fra due sezioni una dissolvenza', [], ['movimenti'], 'new', 'fade'],
    ['un’altra vista di Statistiche è la stessa pagina', ['statistiche', 'spese'], ['statistiche', 'flusso'], 'new', null],
    ['Mese per mese no', ['statistiche', 'flusso'], ['statistiche', 'mesi'], 'new', 'in'],
    ['la spesa in attesa che diventa quella vera', ['m', 'attesa-1'], ['m', 'tx_1'], 'new', null],
    ['una sezione di Altro è più interna', ['altro'], ['altro', 'conti'], 'new', 'in'],
  ] as const)('11 · %s', (_n, now, next, way, want) => expect(motionFor([...now], [...next], way)).toBe(want));

  it('15 · nuovo è ciò che il server ha registrato da solo dopo l’ultimo sguardo, anche con una data vecchia', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    const row = (id: string, source: string, created_at: string) => ({ id, source, created_at });
    const seen = [row('a', 'capture', '2026-12-24T01:00:00Z'), row('b', 'manual', '2026-12-24T02:00:00Z')];
    expect(arrivedSince(seen, lastLook())).toEqual([]); // mai guardato: niente è «nuovo»
    looked(seen);
    looked([row('vecchio', 'capture', '2026-12-01T00:00:00Z')]); // un elenco filtrato non riporta indietro il segno
    const rows = [row('c', 'capture', '2026-12-24T03:00:00Z'), row('d', 'manual', '2026-12-24T03:00:00Z'), row('e', 'recurring', '2026-12-24T03:00:00Z'), ...seen];
    expect(arrivedSince(rows, lastLook()).map((t) => t.id)).toEqual(['c', 'e']);
  });
  it('15 · l’elenco lasciato aperto: tornando dopo una pausa lunga è un’altra visita, dopo un attimo no', () => {
    vi.useFakeTimers();
    let on = () => {};
    const page = { visibilityState: 'visible', addEventListener: (_k: string, f: () => void) => { on = f; }, removeEventListener: () => { on = () => {}; } };
    vi.stubGlobal('document', page);
    const calls: string[] = [];
    const away = (ms: number) => { page.visibilityState = 'hidden'; on(); vi.advanceTimersByTime(ms); page.visibilityState = 'visible'; on(); };
    const stop = watchVisits(() => calls.push('visto'), () => calls.push('di nuovo'));
    away(20_000);
    expect(calls).toEqual(['visto']);
    away(3 * 3600_000);
    expect(calls).toEqual(['visto', 'visto', 'di nuovo']);
    stop();
    expect(calls.at(-1)).toBe('visto');
    vi.useRealTimers();
  });
  it('22 · il posto nell’elenco esiste solo per i movimenti che ci stanno', () => {
    setOrder({ query: 'type=expense', ids: ['a', 'b', 'c'], more: false });
    expect([placeOf('b')?.index, placeOf('z')]).toEqual([1, null]);
  });
  it('26 · il numero sull’icona: quanti da rivedere, niente quando sono finiti o il telefono non lo sa fare', () => {
    const calls: unknown[] = [];
    const nav = { setAppBadge: async (n: number) => void calls.push(n), clearAppBadge: async () => void calls.push('via') };
    showBadge(3, nav as never);
    showBadge(0, nav as never);
    showBadge(3, {} as never);
    expect(calls).toEqual([3, 'via']);
  });
  it('25 · il giorno sotto il dito non esce dal grafico', () => {
    expect([-0.2, 0, 0.5, 0.99, 1.3].map((x) => pointAt(x, 91))).toEqual([0, 0, 45, 89, 90]);
  });
  it('19 · il viaggio di oggi: solo nei suoi giorni, e di due la tappa cominciata dopo', () => {
    const t = (id: string, start_date: string, end_date: string) => ({ id, start_date, end_date });
    const trips = [t('Asia', '2026-12-01', '2027-01-31'), t('Bangkok', '2026-12-20', '2026-12-24'), t('dopo', '2026-12-25', '2026-12-28')];
    expect(['2026-11-30', '2026-12-10', '2026-12-24', '2026-12-26', '2027-02-01'].map((d) => tripToday(trips, d)?.id)).toEqual([undefined, 'Asia', 'Bangkok', 'dopo', undefined]);
  });

  const tx = (o: Record<string, unknown>) => ({ type: 'expense', source: 'manual', currency: 'EUR', amount: -1_000, amount_eur: -1_000, fx_rate: 1, occurred_at: '2026-12-10T10:00:00+08:00', duplicate_of: null, split_group: null, merchant: 'Bar', ...o });
  it('17 · scheda di un conto: il saldo all’indietro, in entrata e in uscita nel mese, i giroconti a parte', () => {
    const rows = [
      tx({ amount: -50_000_000, amount_eur: -2_500, currency: 'IDR', occurred_at: '2026-12-26T10:00:00+08:00' }), // dopo oggi: è già nel saldo
      tx({ amount: -20_000_000, amount_eur: -1_000, currency: 'IDR' }),
      tx({ amount: -5_000, amount_eur: -5_000, occurred_at: '2026-12-09T10:00:00+08:00' }), // in euro: vale il controvalore
      tx({ amount: 300_000_000, amount_eur: 15_000, currency: 'IDR', type: 'transfer', source: 'capture', occurred_at: '2026-12-08T10:00:00+08:00' }),
      tx({ amount: 7_000_000, amount_eur: 350, currency: 'IDR', type: 'transfer', source: 'adjustment', occurred_at: '2026-12-08T11:00:00+08:00' }),
      tx({ amount: -99_000_000, amount_eur: -5_000, currency: 'IDR', duplicate_of: 'x' }),
      tx({ amount: -1_000_000, amount_eur: -50, currency: 'IDR', occurred_at: '2026-11-30T10:00:00+08:00' }),
    ];
    const f = accountFlows(rows as never, { balance: 500_000_000, currency: 'IDR' }, 0.00005, '2026-12-07', '2026-12-10');
    expect(f).toMatchObject({ income: 0, spent: 170_000_000, movedIn: 300_000_000, movedOut: 0, future: -50_000_000 });
    expect(f.series.map((p) => [p.day.slice(8), p.balance / 1e6])).toEqual([['07', 363], ['08', 670], ['09', 570], ['10', 550]]);
  });
  it('18 · scheda di un negozio: una spesa divisa è una visita sola, i doppioni non contano', () => {
    const rows = [tx({ id: 'a' }), tx({ id: 'b', split_group: 'b', amount_eur: -3_000 }), tx({ id: 'c', split_group: 'b', amount_eur: -2_000 }), tx({ id: 'd', duplicate_of: 'a' }), tx({ id: 'e', type: 'income', amount_eur: 700 }), tx({ id: 'f', currency: 'IDR', amount_eur: 0, fx_rate: null })];
    expect(merchantVisits(rows as never, 'expense').map((v) => [v.t.id, v.eur, v.parts, v.missing])).toEqual([['a', 1_000, 1, false], ['b', 5_000, 2, false], ['f', 0, 1, true]]);
    expect(merchantVisits(rows as never, 'income').map((v) => v.eur)).toEqual([700]);
  });
  it('8 · entrate: la media è dei mesi interi da quando ci sono entrate, e chi paga è uno anche scritto in due modi', () => {
    const months = ['2026-09', '2026-10', '2026-11', '2026-12'];
    const r = incomeMonths([{ day: '2026-10-05', income: 2_000 }, { day: '2026-11-05', income: 1_000 }, { day: '2026-12-05', income: 9_000 }], months);
    expect([r.bars.map((b) => b.value), r.mean]).toEqual([[0, 2_000, 1_000, 9_000], 1_500]);
    expect(incomeMonths([{ day: '2026-12-05', income: 9_000 }], months).mean).toBeNull();
    const pay = (merchant: string | null, amount_eur: number, extra = {}) => tx({ type: 'income', merchant, amount_eur, ...extra });
    expect(payers([pay('Cliente', 500), pay('Studio', 900), pay('CLIENTE', 600), pay(null, 50), pay('Studio', 900, { duplicate_of: 'x' })] as never))
      .toEqual([{ name: 'Cliente', total: 1_100, count: 2 }, { name: 'Studio', total: 900, count: 1 }, { name: null, total: 50, count: 1 }]);
  });
});

describe('Costi bancari (27 dic 2026)', () => {
  it('sotto una riga ci sono solo i movimenti contati nel suo totale', () => {
    const t = (id: string, o: object) => ({ id, type: 'expense', card: null, duplicate_of: null, transfer_group: null, source: 'manual', amount: -1, ...o }) as never;
    const rows = [t('senza', {}), t('visa', { card: 'Visa' }), t('copia', { duplicate_of: 'senza' }),
      t('prelievo', { type: 'transfer', transfer_group: 'g', source: 'capture' }), t('contanti', { type: 'transfer', transfer_group: 'g', source: 'capture', amount: 1 }), t('giroconto', { type: 'transfer', transfer_group: 'h' })];
    const ids = (card: string, kind: 'fees' | 'cash') => feeRows(rows, card, kind).map((x) => x.id);
    expect([ids('', 'fees'), ids('Visa', 'fees'), ids('', 'cash')]).toEqual([['senza'], ['visa'], ['senza', 'prelievo']]);
  });
  it('l’avviso dice anche le commissioni senza carta: l’elenco fa il totale', () => {
    const said = (amount: number, cards: Array<{ card: string; total: number }>) => feesText({ amount, cards }).replace(/\u00a0/g, ' ');
    expect(said(900_830, [{ card: 'Revolut', total: 2000 }])).toBe('Revolut 2,00 € · Senza carta 898,83 €');
    expect(said(2000, [{ card: 'Revolut', total: 2000 }])).toBe('Revolut 2,00 €');
    expect(said(998_700, [])).toBe('Tocca per vederle una per una');
  });
  it('un ricarico a zero resta in vista, se no non si potrebbe più correggere', () => {
    const c = { card: 'Visa', fees: 0, fees_n: 1, cash: 0, cash_n: 0, fx: 0, fx_pct: 0, fx_missing: 0 };
    expect(feeLines(c)).toEqual(['fees', 'fx']);
    expect(feeLines({ ...c, fx_pct: null, cash_n: 2 })).toEqual(['fees', 'cash']);
    const row = { card: 'Visa', currency: 'IDR', fees: 0, fees_n: 0, cash: 0, cash_n: 0, paid: 5000, paid_missing: 0 };
    expect(feesView([row], [{ card: 'Visa', currency: 'USD', markup_bp: 0, sample_tx_id: null, sample_charged: null, updated_at: '' }], { fees: 'f', cash: 'c' }).cards.length).toBe(1);
  });
});

describe('Cattura con due telefoni (30 dic 2026)', () => {
  it('una notifica non riconosciuta arrivata da entrambi si mostra una volta, due avvisi dello stesso telefono restano due', () => {
    const riga = (id: string, device_id: string | null, s: number, status = 'unrecognized', text = 'Nuovo accesso al conto') =>
      ({ id, device_id, status, title: 'Revolut', text: id === 'b1' ? `Revolut\n\n${text}` : text, received_at: new Date(Date.UTC(2026, 11, 30, 2, 0, s)).toISOString() });
    const viste = (...righe: Array<ReturnType<typeof riga>>) => withoutTwins(righe).map((c) => c.id);
    expect(viste(riga('a1', 'A', 9), riga('b1', 'B', 4))).toEqual(['a1']);
    expect(viste(riga('b2', 'B', 63), riga('a2', 'A', 60), riga('b1', 'B', 3), riga('a1', 'A', 0))).toHaveLength(2);
    expect(viste(riga('b1', 'B', 5), riga('a1', 'A', 0, 'created'))).toEqual(['a1']);
    // Tardi, dallo stesso telefono, con un altro testo o già registrate: non si nasconde niente.
    for (const altra of [riga('b1', 'B', 125), riga('a2', 'A', 5), riga('b1', 'B', 5, 'unrecognized', 'Altro'), riga('b1', 'B', 5, 'duplicate')]) {
      expect(viste(altra, riga('a1', 'A', 0, altra.status === 'duplicate' ? 'created' : undefined))).toHaveLength(2);
    }
  });
});
