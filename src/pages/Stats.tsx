import { Spending } from './Spending';
// Statistiche come in Wallet: schede riassuntive (Saldo, Spesa, Flusso di cassa, Previsioni, Entrate),
// ognuna con il suo dettaglio, e il periodo scelto in basso uguale per tutte.
import type { BalanceDetails } from '../../shared/balance';
import { nocaseKey } from '../../shared/text';
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import type { Stats as StatsData, Tx } from '../api';
import { BalanceLine } from '../BalanceLine';
import { Icon } from '../icons';
import { MonthBars } from '../MonthBars';
import { setPeriod, usePeriodSpec } from '../period';
import { PeriodSheet, periodArrows } from '../PeriodSheet';
import { go } from '../router';
import { shiftDay } from '../../shared/time';
import { useRows } from '../rows';
import { useApi, useStore } from '../store';
import { CategoryIcon, HowItWorks, ErrorBox, Loading, RowIcon, TopBar, TxRow } from '../ui';
import { IncomePage, IncomeShare, PlanEditor } from './IncomeSplit';
import { bucketize, catLink, displayCurrency, eur, eurRound, fitSize, formatMoney, formatPercent, localDay, monthPeriod, periodOf, periodChange, comparison, countOf, formatDayShort, withArticle } from '../util';

const GREY = '#A9B6C7';

type View = 'spese' | 'flusso' | 'entrate' | 'saldo';

function useStatsData() {
  const store = useStore();
  const spec = usePeriodSpec();
  const period = periodOf(spec);
  const today = localDay();
  const stats = useApi<StatsData>(`/stats?from=${period.from}&to=${period.to}&today=${today}&links=1`, [store.review_count]);
  const balance = useApi<{ series: Array<{ day: string; balance: number }> }>(`/stats/balance?from=${period.from}&to=${period.to}&today=${today}`, [store.review_count]);
  return { store, period, s: stats.data, error: stats.error ?? balance.error, series: balance.data?.series };
}

/** Variazione rispetto al periodo precedente; `up` dice se salire è un bene (entrate) o un male (spese). */
function Delta({ now, before, up, span }: { now: number; before: number; up: 'good' | 'bad'; span: string }) {
  const pct = periodChange(now, before);
  if (pct == null) return null;
  const good = pct === 0 ? null : (pct > 0) === (up === 'good');
  return (
    <span className="delta">
    <span className="chip num" style={{ background: good == null ? 'var(--sunken)' : good ? 'var(--pos-soft)' : 'var(--neg-soft)', color: good == null ? 'var(--muted)' : good ? 'var(--pos)' : 'var(--neg)', fontSize: 13 }}>
      {pct > 0 ? '+' : ''}{pct}%
    </span>
    <small className="muted">su <span className="money">{eur(before)}</span> {span}</small>
    </span>
  );
}

export function Stats({ view }: { view?: string }) {
  if (view === 'reddito') return <IncomePage />;
  if (view === 'piano-reddito') return <PlanEditor />;
  if (view === 'mesi') return <Months />;
  if (view === 'paesi') return <Countries />;
  // Le quattro viste stanno nella stessa pagina (tavola 03, approvata l'11 dic 2026); gli indirizzi di prima aprono la
  // loro scheda, così i collegamenti salvati continuano a funzionare.
  return <Overview view={view === 'flusso' || view === 'entrate' || view === 'saldo' ? view : 'spese'} />;
}

const VIEWS: Array<{ id: View; label: string }> = [
  { id: 'spese', label: 'Spese' }, { id: 'entrate', label: 'Entrate' }, { id: 'flusso', label: 'Flusso' }, { id: 'saldo', label: 'Saldo' },
];

function Overview({ view }: { view: View }) {
  const { store, s, error, series, period } = useStatsData();
  // La scheda segue l'indirizzo e lo cambia: `App` rende sempre lo stesso componente, quindi senza questo un
  // collegamento a `#/statistiche/<vista>` lasciava lo schermo sulla scheda di prima (audit dell'11 dic 2026).
  const tab = view;
  const setTab = (v: View) => go(`/statistiche/${v}`);
  const cmp = s ? comparison(s) : null;
  const ongoing = s ? s.days.elapsed > 0 && s.days.elapsed < s.days.total : false;
  return (
    <div className={`stack stats-wide ${store.discreet ? 'discreet' : ''}`} style={{ gap: 12, paddingBottom: 72 }}>
      <div className="row between" style={{ flexWrap: 'wrap', rowGap: 6 }}>
        <h1 className="page-title" style={{ margin: 0 }}>Statistiche</h1>
        <PeriodPicker />
      </div>
      <div className="tabs" role="tablist" aria-label="Vista delle statistiche">
        {VIEWS.map((v) => (
          <button key={v.id} role="tab" aria-selected={tab === v.id} onClick={() => setTab(v.id)}>{v.label}</button>
        ))}
      </div>
      {displayCurrency() !== store.settings.display_currency && <p className="muted" style={{ margin: 0 }}>Cambio di oggi per {store.settings.display_currency} non disponibile: importi in euro.</p>}
      <ErrorBox error={error} />
      {!s ? !error && <Loading /> : (
        <>
          {tab === 'spese' ? <Spending key={s.from+s.to} s={s} label={period.label} warning={pendingText(s,'expense')}
            delta={cmp && <Delta now={cmp.now.spent} before={cmp.before.spent} span={cmp.span} up="bad"/>} /> : tab === 'entrate' ? <Income s={s} />
            : tab === 'flusso' ? <Cashflow s={s} /> : <><Balance series={series} label={period.label} /><ExplainBalance /></>}
          {tab !== 'saldo' && s.missing_fx > 0 && <p className="muted" style={{ margin: 0 }}>Totali parziali: {countOf(s.missing_fx, 'movimento', 'movimenti')} senza cambio {s.missing_fx === 1 ? 'vale' : 'valgono'} 0 € finché il cambio non arriva (Da rivedere).</p>}
          <Analyses from={period.from} to={period.to} forecast={ongoing ? s : null} />
        </>
      )}
    </div>
  );
}

/**
 * Le analisi che non stanno nelle quattro viste: una riga per ognuna, con il suo numero, invece di un riquadro da aprire (quarto
 * giro, proposta 7). I numeri si calcolano dopo il primo disegno: sono in fondo alla pagina, non la fanno aspettare.
 */
function Analyses({ from, to, forecast }: { from: string; to: string; forecast: StatsData | null }) {
  const { review_count } = useStore();
  const [ready, setReady] = useState(false);
  useEffect(() => { const t = setTimeout(() => setReady(true), 200); return () => clearTimeout(t); }, []);
  const countries = useApi<CountriesData>(ready ? `/stats/countries?from=${from}&to=${to}` : null, [review_count]).data?.countries ?? [];
  const text = (icon: string, title: string, note: ReactNode) => <><RowIcon name={icon} /><span className="grow"><b>{title}</b><small className="muted">{note}</small></span></>;
  const row = (icon: string, title: string, note: ReactNode, href: string) => <a className="lrow" href={href}>{text(icon, title, note)}<Icon name="next" size={16} /></a>;
  return (
    <section className="stack" style={{ gap: 10 }}>
      <h2 className="section-title">Altre analisi</h2>
      <div className="list analyses">
        {/* La previsione è solo un numero: non ha una pagina sua, quindi niente freccia. */}
        {forecast && <div className="lrow" style={{ cursor: 'default' }}>{text('target', 'A fine periodo', <>Spesi {eur(forecast.spent_to_date)} in {forecast.days.elapsed} di {forecast.days.total} giorni{forecast.planned ? `, già fissati ${eur(forecast.planned)}` : ''}</>)}<span className="num money">{eur(forecast.forecast)}</span></div>}
        {row('split', 'Ripartizione del reddito', ready ? <IncomeShare from={from} to={to} /> : 'Casa, spesa, sfizi e risparmio', '#/statistiche/reddito')}
        {row('days', 'Mese per mese', 'Ogni categoria negli ultimi mesi: dove la spesa cresce', '#/statistiche/mesi')}
        {row('plane', 'Paesi', countries.length > 1 ? countries.slice(0, 3).map((c) => `${c.flag} ${c.name}`).join(' · ') : 'Quanto spendi dove sei', '#/statistiche/paesi')}
        {ready && <Fees from={from} to={to} />}
      </div>
    </section>
  );
}

/** Giorno prima (date civili, senza fuso del telefono: caso 27, in Nuova Zelanda diventava il giorno dopo). */
const dayBefore = (day: string) => shiftDay(day, -1);
/** Movimenti senza cambio di un tipo: non sono «nessuna spesa» né «nessuna entrata» (casi 155 e 258). */
export function pendingText(s: { missing_fx: number; missing_fx_by_type?: { expense: number; income: number } }, kind: 'expense' | 'income'): string | null {
  const n = s.missing_fx_by_type ? s.missing_fx_by_type[kind] : kind === 'expense' ? s.missing_fx : 0;
  if (!n) return null;
  const one = n === 1;
  const what = kind === 'income' ? (one ? 'Un’entrata' : `${n} entrate`) : (one ? 'Una spesa' : `${n} spese`);
  return `${what} senza cambio: non ${one ? 'è contata' : 'sono contate'} nei totali finché il cambio non arriva.`;
}

export { catLink };


// ---- Dettagli ----

function Cashflow({ s }: { s: StatsData }) {
  const cmp = comparison(s);
  const flow = s.income - s.spent;
  const top = Math.max(s.income, s.spent, 1);
  const { buckets } = bucketize(s.from, s.to, s.daily, ['income', 'spent']);
  const max = Math.max(1, ...buckets.map((b) => Math.max(b.income, b.spent)));
  return (
    <>
      <section className="card">
        <div className="stack" style={{ gap: 2 }}>
          <span className="h2">Flusso di cassa</span>
          <span className="muted">Sto spendendo meno di quanto guadagno?</span>
        </div>
        <div className="row between">
          <span className={`hero-amount money ${flow >= 0 ? 'pos' : 'neg'}`} style={{ fontSize: fitSize(eur(flow, true), 34, 24) }}>{eur(flow, true)}</span>
          <Delta now={cmp.now.income - cmp.now.spent} before={cmp.before.income - cmp.before.spent} span={cmp.span} up="good" />
        </div>
        <FlowRow label="Entrate" value={s.income} max={top} color="var(--pos)" />
        <FlowRow label="Spese" value={s.spent} max={top} color="var(--neg)" />
        {s.income > 0 && <span className="muted" style={{ fontSize: 14 }}>{flow > 0 ? <>Hai messo da parte {withArticle('il', `${Math.max(1, Math.round((flow / s.income) * 100))}%`)} di quanto è entrato.</> : 'Non hai messo da parte niente.'}</span>}
      </section>
      <section className="card">
        <span className="h2">Andamento</span>
        <PairBars buckets={buckets.map((b) => ({ label: b.label, a: b.income, b: b.spent }))} max={max} />
        <div className="row" style={{ gap: 14, fontSize: 13 }}><Legend color="var(--pos)" label="Entrate" /><Legend color="var(--neg)" label="Spese" /></div>
      </section>
      <FlowDetail s={s} />
    </>
  );
}

/** Dettaglio di entrate e spese nella stessa pagina del flusso: per categoria e movimento per movimento. */
function FlowDetail({ s }: { s: StatsData }) {
  const store = useStore();
  const [kind, setKind] = useState<'expense' | 'income'>('expense');
  const rows = kind === 'income' ? s.income_by_category : s.by_category;
  const total = kind === 'income' ? s.income : s.spent;
  const top = Math.max(1, ...rows.map((c) => c.total));
  const txs = useApi<{ items: Tx[]; summary?: { count: number } }>(`/transactions?from=${s.from}&to=${s.to}&type=${kind}&sum=1&limit=5`, [store.review_count, kind]);
  const all = txs.data?.summary?.count ?? 0;
  const color = kind === 'income' ? 'var(--pos)' : 'var(--neg)';
  return (
    <>
      {/* Il selettore sta dentro la scheda che comanda: sospeso fra due schede non si capiva a cosa servisse. */}
      <section className="card">
        <div className="seg" role="group" aria-label="Dettaglio">
          <button aria-pressed={kind === 'expense'} onClick={() => setKind('expense')}>Spese {eur(s.spent)}</button>
          <button aria-pressed={kind === 'income'} onClick={() => setKind('income')}>Entrate {eur(s.income)}</button>
        </div>
        <span className="h2">{kind === 'income' ? 'Entrate' : 'Spese'} per categoria</span>
        {!rows.length && <p className="empty" style={{ padding: 8 }}>{pendingText(s, kind) ?? `${kind === 'income' ? 'Nessuna entrata' : 'Nessuna spesa'} in questo periodo.`}</p>}
        {rows.map((c) => (
          <a key={c.category_id ?? 'none'} href={`#${catLink(c.category_id, s.from, s.to, kind, kind === 'income')}`} className="stack" style={{ gap: 6, textDecoration: 'none', color: 'inherit' }}>
            <span className="row between" style={{ fontSize: 15 }}>
              <span className="row" style={{ gap: 9, minWidth: 0 }}><CategoryIcon id={c.category_id} size={28} /><span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{store.catName(c.category_id)} <span className="muted" style={{ fontSize: 13 }}>· {c.count}</span></span></span>
              <span className="num money" style={{ fontWeight: 600 }}>{eur(c.total)} <span className="muted" style={{ fontWeight: 400, fontSize: 13 }}>{total ? Math.round((c.total / total) * 100) : 0}%</span></span>
            </span>
            <div className="bar"><div style={{ width: `${(c.total / top) * 100}%`, background: store.cat(c.category_id)?.color ?? color }} /></div>
          </a>
        ))}
      </section>
      <section className="card">
        <div className="row between">
          <h2 className="h2">Ultimi movimenti</h2>
          {all > 5 && <a className="see-all" href={`#/movimenti?from=${s.from}&to=${dayBefore(s.to)}&type=${kind}`}>{kind === 'income' ? 'Vedi tutte' : 'Vedi tutti'} e {all}<Icon name="next" size={13} /></a>}
        </div>
        {!txs.data ? <Loading error={txs.error} /> : !txs.data.items.length ? <p className="empty" style={{ padding: 8 }}>Niente in questo periodo.</p>
          : <div className="movement-list home-recent">{txs.data.items.map((t) => <TxRow key={t.id} t={t} inMovements day />)}</div>}
      </section>
    </>
  );
}

function Income({ s }: { s: StatsData }) {
  const cmp = comparison(s);
  const store = useStore();
  const top = Math.max(1, ...s.income_by_category.map((c) => c.total));
  return (
    <>
      <section className="card">
        <div className="row between">
          <span className="stack" style={{ gap: 2 }}><span className="label">Entrate</span><span className="big money pos" style={{ fontSize: 28 }}>{eur(s.income)}</span></span>
          <Delta now={cmp.now.income} before={cmp.before.income} span={cmp.span} up="good" />
        </div>
      </section>
      <IncomeMonths />
      <Payers from={s.from} to={s.to} />
      <section className="card">
        <span className="h2">Per categoria</span>
        {s.income_by_category.length === 0 && <p className="empty" style={{ padding: 8 }}>{pendingText(s, 'income') ?? 'Nessuna entrata in questo periodo.'}</p>}
        {s.income_by_category.length > 0 && pendingText(s, 'income') && <p className="muted" style={{ margin: 0 }}>{pendingText(s, 'income')}</p>}
        {/* Le entrate sono sommate per categoria esatta: la riga del gruppo apre solo i suoi movimenti, non quelli delle figlie (R3). */}
        {s.income_by_category.map((c) => (
          <a key={c.category_id ?? 'none'} href={`#${catLink(c.category_id, s.from, s.to, 'income', true)}`} className="stack" style={{ gap: 6, textDecoration: 'none', color: 'inherit' }}>
            <span className="row between" style={{ fontSize: 16, fontWeight: 600 }}><span className="row" style={{ gap: 9 }}><CategoryIcon id={c.category_id} size={28} />{store.catName(c.category_id)}</span><span className="num money">{eur(c.total)}</span></span>
            <span className="bar" style={{ height: 12, borderRadius: 6 }}><span style={{ display: 'block', height: '100%', borderRadius: 6, width: `${(c.total / top) * 100}%`, background: 'var(--pos)' }} /></span>
          </a>
        ))}
      </section>
    </>
  );
}

/**
 * Entrate per mese dai giorni di una lettura di più mesi. La media è dei mesi interi: quello in corso non è finito, e i mesi
 * prima della prima entrata non la abbassano.
 */
export function incomeMonths(daily: Array<{ day: string; income: number }>, months: string[]): { bars: Array<{ month: string; value: number }>; mean: number | null } {
  const bars = months.map((month) => ({ month, value: daily.reduce((n, d) => (d.day.startsWith(month) ? n + d.income : n), 0) }));
  const full = bars.slice(0, -1);
  const paid = full.slice(Math.max(0, full.findIndex((b) => b.value !== 0)));
  return { bars, mean: full.some((b) => b.value !== 0) ? paid.reduce((n, b) => n + b.value, 0) / paid.length : null };
}

/** Gli ultimi sei mesi di entrate (quarto giro, proposta 8). Sempre fino a oggi, qualunque sia il periodo scelto. */
function IncomeMonths() {
  const store = useStore();
  const six = Array.from({ length: 6 }, (_, i) => monthPeriod(i - 5));
  const { data } = useApi<StatsData>(`/stats?from=${six[0].from}&to=${six[5].to}&today=${localDay()}`, [store.review_count]);
  if (!data) return null;
  const { bars, mean } = incomeMonths(data.daily, six.map((m) => m.from.slice(0, 7)));
  if (store.discreet || bars.every((b) => b.value <= 0)) return null;
  return (
    <section className="card">
      <div className="row between"><h2 className="h2">Ultimi sei mesi</h2>{mean != null && <span className="muted" style={{ fontSize: 13 }}>in media <b className="num money">{eurRound(Math.round(mean))}</b></span>}</div>
      <MonthBars months={bars} color="var(--pos)" partial={bars[5].month} />
    </section>
  );
}

/** Le entrate per nome, dalla più grande. Senza nome non c'è un elenco da aprire. */
export function payers(rows: Tx[]): Array<{ name: string | null; total: number; count: number }> {
  const by = new Map<string, { name: string | null; total: number; count: number }>();
  for (const t of rows) {
    if (t.type !== 'income' || t.duplicate_of != null) continue;
    const key = t.merchant ? nocaseKey(t.merchant) : '';
    const p = by.get(key) ?? { name: t.merchant || null, total: 0, count: 0 };
    by.set(key, { ...p, total: p.total + t.amount_eur, count: p.count + 1 });
  }
  return [...by.values()].sort((a, b) => b.total - a.total);
}

/** Da chi arrivano le entrate del periodo: un tocco apre tutti i movimenti di quel nome. */
function Payers({ from, to }: { from: string; to: string }) {
  const [all, setAll] = useState(false);
  const list = payers(useRows(`type=income&from=${from}&to=${to}`).rows ?? []);
  if (!list.length) return null;
  return (
    <section className="card">
      <h2 className="h2">Da chi arrivano</h2>
      <div>
        {list.slice(0, all ? undefined : 6).map((p) => {
          const inner = <><span className="grow"><b>{p.name ?? 'Senza nome'}</b><small className="muted">{countOf(p.count, 'volta', 'volte')}</small></span><b className="num money pos">{eur(p.total)}</b></>;
          return p.name
            ? <a key={p.name} className="row shop" href={`#/movimenti?merchant=${encodeURIComponent(p.name)}&type=income`}>{inner}<Icon name="next" size={15} /></a>
            : <div key="-" className="row shop">{inner}</div>;
        })}
      </div>
      {!all && list.length > 6 && <button className="btn ghost" onClick={() => setAll(true)}>Mostra tutti e {list.length}</button>}
    </section>
  );
}

function ExplainBalance() {
  const store = useStore();
  const today = localDay();
  const [date, setDate] = useState(() => shiftDay(today.slice(0, 7) + '-01', -1));
  const [chosen, choose] = useState('');
  return <section className={`card stack ${store.discreet ? 'discreet' : ''}`}>
    <h2 className="h2">Spiegami il saldo della Home</h2>
    <label>Confronta con la fine del giorno<input className="input" type="date" max={today} value={date}
      onChange={e => { setDate(e.target.value); choose(''); }} /></label>
    <button className="btn" disabled={!date || date > today} onClick={() => choose(date)}>Spiegami la differenza</button>
    {chosen && <Breakdown key={chosen} date={chosen} today={today} />}
  </section>;
}

function Breakdown({ date, today }: { date: string; today: string }) {
  const { accounts } = useStore();
  const { data: d, error } = useApi<BalanceDetails>(`/stats/explain?date=${date}&today=${today}`);
  if (!d || error) return <Loading error={error} />;
  const total = accounts.reduce((n, a) => n + (a.balance_eur ?? 0), 0);
  const missing = d.missing || accounts.some(a => a.balance_eur == null);
  const fx = total - d.start - d.income - d.expense - d.transfer - d.future;
  const lines: Array<[string, number]> = [['Partenza ricostruita', d.start], ['Entrate', d.income], ['Spese', d.expense],
    ['Giroconti e rettifiche', d.transfer], [missing ? 'Differenza non verificabile' : 'Cambi e arrotondamenti', fx], ['Movimenti futuri', d.future], ['Saldo della Home', total]];
  return <div className="stack">
    {lines.map(([text, value]) => <div key={text} className="row between wrap"><span>{text}</span><b className="money">{eur(value)}</b></div>)}
    <div className="context-banner row between wrap">Variazione <strong className="money">{eur(total - d.start, true)}</strong></div>
    {missing ? <small className="finance-warning">Totali parziali. Mancano dei cambi.</small> : null}
    <small>Solo conti attivi. Saldi iniziali al cambio attuale, movimenti ai cambi registrati. La differenza include la rivalutazione dei conti, anche per le operazioni più vecchie.</small>
    {d.upcoming.length > 0 && <details><summary>Vedi le prossime registrazioni incluse (fino a 12)</summary>
      {d.upcoming.map(t => <a className="lrow" key={t.id} href={`#/m/${encodeURIComponent(t.id)}`}>
        <span className="grow">{formatDayShort(t.day)} · {t.merchant || 'Movimento'}</span><b className="money">{eur(t.amount)}</b></a>)}
    </details>}
  </div>;
}

function Balance({ series, label }: { series?: Array<{ day: string; balance: number }>; label: string }) {
  if (!series) return <Loading />;
  const values = series.map((p) => p.balance);
  return (
    <section className="card">
      <span className="label">{label}</span>
      {values.length ? <span className="big money" style={{ fontSize: 28 }}>{eur(values[values.length - 1])}</span> : <p className="empty">Nessun saldo disponibile per questo periodo.</p>}
      {values.length > 1 && <BalanceLine points={series} money={eur} label="Andamento del saldo" />}
      <span className="muted" style={{ fontSize: 14 }}>Include i conti archiviati e usa il cambio registrato su ciascun movimento.</span>
    </section>
  );
}

// ---- Grafici ----

function Legend({ color, label }: { color: string; label: string }) {
  return <span className="row money" style={{ gap: 6 }}><span style={{ width: 10, height: 10, borderRadius: 3, background: color }} />{label}</span>;
}

function FlowRow({ label, value, max, color }: { label: string; value: number; max: number; color: string }) {
  return (
    <div className="stack" style={{ gap: 6 }}>
      <span className="row between" style={{ fontSize: 16, fontWeight: 600 }}><span>{label}</span><span className="num money">{eur(value)}</span></span>
      <span className="bar" style={{ height: 14, borderRadius: 7 }}><span style={{ display: 'block', height: '100%', borderRadius: 7, width: `${(value / max) * 100}%`, background: color }} /></span>
    </div>
  );
}

/** Dove appoggiare l'etichetta di un istogramma: la prima a sinistra, l'ultima a destra, le altre al centro. */
const edge = (i: number, step: number, n: number): 'flex-start' | 'flex-end' | 'center' => (i === 0 ? 'flex-start' : i + step > n - 1 ? 'flex-end' : 'center');

function PairBars({ buckets, max }: { buckets: Array<{ label: string; a: number; b: number }>; max: number }) {
  const step = Math.ceil(buckets.length / 6);
  return (
    <div className="stack" style={{ gap: 4 }}>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: buckets.length > 20 ? 2 : 6, height: 120 }} aria-hidden="true">
        {buckets.map((x, i) => (
          <div key={i} style={{ flex: 1, display: 'flex', alignItems: 'flex-end', gap: 1, height: '100%', minWidth: 0 }}>
            <div style={{ flex: 1, height: `${(x.a / max) * 100}%`, background: 'var(--pos)', borderRadius: 2 }} />
            <div style={{ flex: 1, height: `${(x.b / max) * 100}%`, background: 'var(--neg)', borderRadius: 2 }} />
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', gap: buckets.length > 20 ? 2 : 6 }} className="muted">
        {buckets.map((x, i) => <span key={i} style={{ flex: 1, minWidth: 0, fontSize: 11, display: 'flex', justifyContent: edge(i, step, buckets.length), whiteSpace: 'nowrap' }}>{i % step === 0 ? x.label : ''}</span>)}
      </div>
    </div>
  );
}

// ---- Periodo ----

/**
 * Il periodo in alto a destra, accanto al titolo della pagina: frecce per scorrere, tocco sul nome per
 * scegliere. Sostituisce la barra sospesa in basso, che copriva i numeri (audit grafico del 12 dic 2026).
 */
export function PeriodPicker() {
  const spec = usePeriodSpec();
  const period = periodOf(spec);
  const [open, setOpen] = useState(false);
  const arrows = periodArrows(spec.kind);
  return (
    <div className="period-one">
      {arrows && <button aria-label="Periodo precedente" onClick={() => setPeriod({ ...spec, offset: spec.offset - 1 })}><Icon name="back" size={16} /></button>}
      <button className="period-name" onClick={() => setOpen(true)} aria-haspopup="dialog">{period.label}<Icon name="down" size={13} /></button>
      {arrows && <button aria-label="Periodo successivo" disabled={spec.offset >= 0} onClick={() => setPeriod({ ...spec, offset: spec.offset + 1 })}><Icon name="next" size={16} /></button>}
      {open && <PeriodSheet onClose={() => setOpen(false)} />}
    </div>
  );
}


/** Commissioni, costo del cambio e prelievi del periodo: una riga con il totale, che si apre carta per carta. */
function Fees({ from, to }: { from: string; to: string }) {
  const store = useStore();
  const [open, setOpen] = useState(false);
  const { data } = useApi<{ cards: Array<{ card: string; fees: number; fees_n: number; cash: number; cash_n: number; fx: number; fx_pct: number | null }>; fees: number; cash: number; fx: number; fx_missing?: number }>(`/stats/fees?from=${from}&to=${to}`, [store.review_count]);
  const some = !!data?.cards.length;
  const head = <><RowIcon name="card" /><span className="grow"><b>Costi bancari</b><small className="muted">{data && !some ? 'Nessuna commissione in questo periodo' : 'Commissioni, cambio stimato e prelievi, per carta'}</small></span></>;
  if (!some) return <div className="lrow" style={{ cursor: 'default' }}>{head}</div>;
  return (
    <>
      <button type="button" className="lrow" aria-expanded={open} onClick={() => setOpen(!open)}>{head}<span className="num money">{eur(data.fees + data.fx)}</span><Icon name={open ? 'down' : 'next'} size={16} /></button>
      {open && (
        <div className="stack fees">
          {!!data.fx_missing && <span className="muted" style={{ fontSize: 13 }}>Costo del cambio parziale: {countOf(data.fx_missing, 'spesa', 'spese')} senza cambio non {data.fx_missing === 1 ? 'è contata' : 'sono contate'}.</span>}
          {data.cards.map((c) => (
            <div key={c.card} className="row between" style={{ fontSize: 15, alignItems: 'flex-start' }}>
              <span>{c.card || <span className="muted">Senza carta</span>}</span>
              <span className="stack" style={{ gap: 2, alignItems: 'flex-end' }}>
                {c.fees > 0 && <span className="num money">{eur(c.fees)} <span className="muted" style={{ fontSize: 13 }}>{c.fees_n === 1 ? 'commissione' : `${c.fees_n} commissioni`}</span></span>}
                {c.fx > 0 && <span className="num money">{eur(c.fx)} <span className="muted" style={{ fontSize: 13 }}>cambio ({formatPercent(c.fx_pct ?? 0)}%)</span></span>}
                {c.cash > 0 && <span className="num money muted" style={{ fontSize: 13 }}>{c.cash_n === 1 ? '1 prelievo' : `${c.cash_n} prelievi`} · {eur(c.cash)}</span>}
              </span>
            </div>
          ))}
          <span className="muted" style={{ fontSize: 13 }}>Il costo del cambio si stima dalle carte di cui hai scritto un addebito.</span>
        </div>
      )}
    </>
  );
}

/** Mese per mese: le categorie principali negli ultimi mesi, con quanti euro in più o in meno ha preso l'ultimo mese intero rispetto alla media dei mesi prima. */
/**
 * Quanti euro in più o in meno l'ultimo mese intero rispetto alla media dei mesi interi prima, da `start` in poi:
 * «+180%» su 4 € faceva più rumore di «+20%» su 500 €. Il mese in corso (l'ultimo valore) non è finito e non conta.
 */
export function monthChange(values: number[], start = 0): number | null {
  const full = values.slice(start, -1);
  const before = full.slice(0, -1);
  return before.length ? full[full.length - 1] - before.reduce((a, b) => a + b, 0) / before.length : null;
}

function Months() {
  const store = useStore();
  // Su uno schermo stretto 6 mesi non ci stanno e le cifre restavano tagliate: si parte da 3 (audit grafico del 12 dic).
  const [n, setN] = useState(() => (typeof window !== 'undefined' && window.innerWidth < 500 ? 3 : 6));
  const r = useApi<{ months: string[]; categories: Array<{ category_id: string | null; values: number[]; total: number }>; totals: number[] }>(`/stats/months?months=${n}&today=${localDay()}`, [store.review_count]);
  const label = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('it-IT', { month: 'short', timeZone: 'UTC' }).replace('.', '');
  // Senza decimali da un euro in su, così le colonne si leggono incolonnate; sotto l'euro restano, altrimenti
  // 0,75 € diventerebbe 0 € (caso 150; audit grafico del 12 dic 2026).
  const short = (v: number) => (!v ? '–' : eurRound(v));
  const SHOWN = 12;
  // I mesi vuoti prima della prima spesa dell'archivio non abbassano la media.
  const start = Math.max(0, r.data?.totals.findIndex((v) => v !== 0) ?? 0);
  const diffCell = (values: number[]) => {
    const d = monthChange(values, start);
    if (d == null || Math.abs(d) < 1000) return <td className="num diff">{d == null ? '' : '='}</td>;
    return <td className="num money diff" style={{ color: d > 0 ? 'var(--neg)' : 'var(--pos)' }}>{d > 0 ? '+' : '−'}{eurRound(Math.abs(d))}</td>;
  };
  return (
    <div className={`stack months-page ${store.discreet ? 'discreet' : ''}`} style={{ gap: 12, paddingBottom: 24 }}>
      <TopBar heading title="Mese per mese" backTo="/statistiche" />
      <div className="seg" role="group" aria-label="Quanti mesi">
        {[3, 6, 12].map((k) => <button key={k} aria-pressed={n === k} onClick={() => setN(k)}>{k} mesi</button>)}
      </div>
      <ErrorBox error={r.error} />
      {!r.data ? !r.error && <Loading /> : !r.data.categories.length ? <p className="empty">Nessuna spesa in questi mesi.</p> : (
        <section className="card" style={{ padding: 0, overflow: 'hidden' }}>
          <div className="mscroll">
            <table className="mtable">
              <thead>
                <tr><th>Categoria</th>{r.data.months.map((m, i) => <th key={m} className="num">{label(m)}{i === r.data!.months.length - 1 ? '*' : ''}</th>)}<th className="num diff">{label(r.data.months.at(-2) ?? r.data.months[0])} vs media</th></tr>
              </thead>
              <tbody>
                {r.data.categories.slice(0, SHOWN).map((c) => {
                  const max = Math.max(...c.values, 1);
                  return (
                    <tr key={c.category_id ?? 'none'} onClick={() => go(`/movimenti/${c.category_id ? encodeURIComponent(c.category_id) : '-'}`)}>
                      {/* Un collegamento vero: si raggiunge con Tab e si apre con Invio (caso 153). */}
                      <td><a href={`#/movimenti/${c.category_id ? encodeURIComponent(c.category_id) : '-'}`} className="row" style={{ gap: 8, color: 'inherit', textDecoration: 'none' }} onClick={(e) => e.stopPropagation()}><span className="dot" style={{ background: store.cat(c.category_id)?.color ?? GREY }} /><span className="cut">{store.catName(c.category_id)}</span></a></td>
                      {c.values.map((v, i) => <td key={i} className="num money" style={{ background: v ? `color-mix(in srgb, ${store.cat(c.category_id)?.color ?? GREY} ${Math.round((v / max) * 22)}%, transparent)` : undefined }}>{short(v)}</td>)}
                      {diffCell(c.values)}
                    </tr>
                  );
                })}
                {/* Le categorie oltre le prime 12 non spariscono dal conto: una riga «Altre» le somma (caso 154). */}
                {r.data.categories.length > SHOWN && (
                  <tr className="other"><td>Altre {r.data.categories.length - SHOWN} categorie</td>{r.data.months.map((_, i) => <td key={i} className="num money">{short(r.data!.categories.slice(SHOWN).reduce((a, c) => a + c.values[i], 0))}</td>)}{diffCell(r.data.months.map((_, i) => r.data!.categories.slice(SHOWN).reduce((a, c) => a + c.values[i], 0)))}</tr>
                )}
                <tr className="total"><td>Totale</td>{r.data.totals.map((v, i) => <td key={i} className="num money">{short(v)}</td>)}{diffCell(r.data.totals)}</tr>
              </tbody>
            </table>
          </div>
          <p className="muted" style={{ fontSize: 12.5, margin: 0, padding: '0 14px 12px' }}>* mese in corso. L’ultima colonna dice quanto in più o in meno hai speso nell’ultimo mese intero rispetto alla media dei mesi prima.</p>
        </section>
      )}
    </div>
  );
}

interface CountriesData {
  home: string | null;
  countries: Array<{
    country: string; currency: string; name: string; flag: string; home: boolean; spent: number; count: number; days: number; per_day: number;
    /** Importo nella valuta del paese; spese senza cambio, con gli importi per valuta. */
    amount: number; missing: number; missing_amounts: Array<{ currency: string; amount: number }>;
    /** Di cui abbonamenti (euro) e giorni in cui il paese è stimato (né spese del giorno né vicini). */
    subscriptions: number; estimated_days: number;
    stays: Array<{ from: string; to: string; days: number; spent: number; count: number }>;
  }>;
}


/** Statistiche › Paesi: spese per paese (dove eri quel giorno) e soggiorni all'estero trovati da soli. */
function Countries() {
  const store = useStore();
  const spec = usePeriodSpec();
  const period = periodOf(spec);
  const r = useApi<CountriesData>(`/stats/countries?from=${period.from}&to=${period.to}`, [store.review_count]);
  const [open, setOpen] = useState<string | null>(null);
  const showMovements = (country: string, from?: string, to?: string) => {
    try { sessionStorage.setItem('ledgy-filters', JSON.stringify({ country, type: 'expense', ...(from ? { from, to } : { from: period.from, to: dayBefore(period.to) }) })); } catch { /* ignora */ }
    go('/movimenti');
  };
  const countries = r.data?.countries ?? [];
  const count = countries.reduce((sum, c) => sum + c.count, 0);
  const total = countries.reduce((sum, c) => sum + c.spent, 0);
  const partial = countries.some((c) => c.missing);
  const maxSpent = Math.max(0, ...countries.map((c) => c.spent));
  const maxDaily = Math.max(0, ...countries.map((c) => c.per_day));
  const stays = countries.flatMap((c) => c.stays.map((stay) => ({ ...stay, c }))).sort((a, b) => b.from.localeCompare(a.from));
  const wide = countries.some((c) => eur(c.spent).length > 10 || eur(c.per_day).length > 10);
  const metric = (value: number, max: number, daily = false) => (
    <span className={`ux-bar ${daily ? 'ux-day' : ''}`}>
      <b className="money">{eur(value)}</b>
      {!store.discreet && max > 0 && <span aria-hidden="true"><span style={{ width: `${value * 100 / max}%` }} /></span>}
    </span>
  );
  return (
    <div className={`workbench finance-page stack ux-paesi${wide ? ' ux-accom' : ''}`}>
      <TopBar heading title="Per paese" backTo="/statistiche" right={<PeriodPicker />} />
      <ErrorBox error={r.error} />
      <div className="ux-grid ux-countrygrid">
        {!r.data ? !r.error && <Loading /> : !countries.length ? <p className="empty">Nessuna spesa in questo periodo.</p> : (
          <section className="card finance-card ux-table">
            <div className="ux-world">
              <div>
                <span>{partial ? 'Totale parziale' : 'Spese'} in {countOf(countries.length, 'paese', 'paesi')}</span>
                <strong className="money">{eur(total)}</strong>
              </div>
              <span className="ux-tile"><Icon name="list" size={15} />{countOf(count, 'spesa', 'spese')}</span>
            </div>
            <div>
              <div className="ux-th"><b>Paese</b><b>Totale</b><b>Al giorno</b><span /></div>
              {countries.map((c) => (
                <Fragment key={c.country}>
                  <button className="ux-countryrow" aria-expanded={open === c.country} onClick={() => setOpen(open === c.country ? null : c.country)}>
                    <span className="ux-place">
                      <span className="ux-flag" aria-hidden="true">{c.flag}</span>
                      <span><b>{c.name}</b><small>{countOf(c.days, 'giorno', 'giorni')}{c.home && ' · casa'}</small></span>
                    </span>
                    {metric(c.spent, maxSpent)}{metric(c.per_day, maxDaily, true)}
                    <Icon name={open === c.country ? 'down' : 'next'} size={17} />
                  </button>
                  {c.missing > 0 && <small className="finance-warning">{c.missing} senza cambio · {c.missing_amounts.map((m) => formatMoney(m.amount, m.currency)).join(' + ')}</small>}
                  {c.subscriptions > 0 && <small>Di cui abbonamenti {eur(c.subscriptions)}</small>}
                  {c.estimated_days > 0 && <small>{countOf(c.estimated_days, 'giorno stimato', 'giorni stimati')}</small>}
                  {open === c.country && <div className="stack ux-countrydetail">
                    <b>{countOf(c.count, 'spesa', 'spese')} · {c.name}</b>
                    <CountryDetail country={c.country} from={period.from} to={period.to} />
                    <button className="btn" onClick={() => showMovements(c.country)}>Vedi le spese</button>
                  </div>}
                </Fragment>
              ))}
            </div>
            <small className="ux-caption">La media conta solo i giorni con spese.{!store.discreet && ' La barra piena indica il valore più alto della colonna.'}</small>
          </section>
        )}
        {stays.length > 0 && <section className="card finance-card ux-visits">
          <h2>Soggiorni all’estero</h2>
          <div>{stays.map((s) => (
            <button className="ux-stay" key={s.c.country + s.from} onClick={() => showMovements(s.c.country, s.from, s.to)}>
              <span className="ux-flag" aria-hidden="true">{s.c.flag}</span>
              <span><b>{s.c.name}</b><small>{formatDayShort(s.from)} – {formatDayShort(s.to)} · {countOf(s.days, 'giorno', 'giorni')}</small></span>
              <span><b className="money">{eur(s.spent)}</b><small>{countOf(s.count, 'spesa', 'spese')}</small></span>
              <Icon name="next" size={16} />
            </button>
          ))}</div>
        </section>}
        <HowItWorks>Ogni spesa conta nel paese in cui eri quel giorno, in base alle spese, ai viaggi e alle tue correzioni. Un abbonamento in dollari non ti porta negli Stati Uniti. I giorni vicini all’estero formano un soggiorno. Quando mancano indizi, Ledgy stima il paese in base agli ultimi sei mesi. Per correggerlo, apri una spesa di quel giorno e scegli il paese.</HowItWorks>
      </div>
    </div>
  );
}

function CountryDetail({ country, from, to }: { country: string; from: string; to: string }) {
  const store = useStore();
  const r = useApi<StatsData>(`/stats?from=${from}&to=${to}&country=${country}&today=${localDay()}`, [store.review_count]);
  if (!r.data) return <Loading error={r.error} />;
  return (
    <div className="stack" style={{ gap: 6 }}>
      {r.data.by_category.filter((x) => x.total > 0).slice(0, 8).map((x) => (
        <span key={x.category_id ?? 'none'} className="row between" style={{ fontSize: 14 }}>
          <span>{store.catName(x.category_id)}</span>
          <span className="num money">{eur(x.total)} <span className="muted">{!store.discreet && `${Math.round((x.total / Math.max(1, r.data!.spent)) * 100)}%`}</span></span>
        </span>
      ))}
    </div>
  );
}
