import { Spending } from './Spending';
// Statistiche come in Wallet: schede riassuntive (Saldo, Spesa, Flusso di cassa, Previsioni, Entrate),
// ognuna con il suo dettaglio, e il periodo scelto in basso uguale per tutte.
import type { BalanceDetails } from '../../shared/balance';
import { Fragment, useState } from 'react';
import type { Stats as StatsData, Tx } from '../api';
import { Icon } from '../icons';
import { setPeriod, usePeriodSpec } from '../period';
import { PeriodSheet, periodArrows } from '../PeriodSheet';
import { go } from '../router';
import { shiftDay } from '../../shared/time';
import { useApi, useStore } from '../store';
import { CategoryIcon, HowItWorks, ErrorBox, Loading, TopBar, TxRow } from '../ui';
import { IncomePage, IncomeTile, PlanEditor } from './IncomeSplit';
import { bucketize, catLink, displayCurrency, eur, eurRound, fitSize, formatMoney, formatPercent, localDay, periodOf, periodChange, comparison, countOf, svgPath, formatDayShort, withArticle, yearOf } from '../util';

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
  const [more, setMore] = useState(false);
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
          {/* Le analisi che non stanno nelle quattro viste restano qui, chiuse (tavola 03: «Altre analisi»). */}
          <section className="card" style={{ padding: 0, gap: 0 }}>
            <button className="row between" style={{ background: 'none', border: 0, padding: 14, color: 'inherit', textAlign: 'left' }}
              onClick={() => setMore(!more)} aria-expanded={more}>
              <span className="stack" style={{ gap: 2 }}>
                <b style={{ fontSize: 17 }}>Altre analisi</b>
                <span className="muted" style={{ fontSize: 14 }}>Reddito, mese per mese, paesi e commissioni</span>
              </span>
              <Icon name={more ? 'down' : 'next'} size={18} />
            </button>
            {more && (
              <div className="stack" style={{ gap: 12, padding: '0 14px 14px' }}>
                <IncomeTile from={period.from} to={period.to} />
                {ongoing && <Tile to="spese" label="Previsione a fine periodo" value={eur(s.forecast)} note={`Spesa finora ${eur(s.spent_to_date)} in ${s.days.elapsed} di ${s.days.total} giorni${s.planned ? ` · già fissati ${eur(s.planned)} nei prossimi giorni` : ''}`} />}
                <a href="#/statistiche/mesi" className="card" style={{ flexDirection: 'row', alignItems: 'center', gap: 12, textDecoration: 'none', color: 'inherit', padding: '16px 18px' }}>
                  <span className="grow stack" style={{ gap: 4 }}>
                    <span className="h2">Mese per mese</span>
                    <span style={{ fontSize: 15 }}>Ogni categoria negli ultimi 6 mesi: dove la spesa cresce</span>
                  </span>
                  <Icon name="next" size={18} />
                </a>
                <CountriesTile from={period.from} to={period.to} />
                <FeesCard from={period.from} to={period.to} />
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function Tile({ to, label, value, chart, extra, note, tone }: { to: View; label: string; value: string; chart?: React.ReactNode; extra?: React.ReactNode; note?: string; tone?: 'pos' | 'neg' }) {
  return (
    <a href={`#/statistiche/${to}`} className="card" style={{ flexDirection: 'row', alignItems: 'center', gap: 12, textDecoration: 'none', color: 'inherit', padding: '16px 18px' }}>
      <span className="grow stack" style={{ gap: 4 }}>
        <span className="label">{label}</span>
        <span className={`big money ${tone ?? ''}`} style={{ fontSize: 26 }}>{value}</span>
        {note && <span className="muted" style={{ fontSize: 13 }}>{note}</span>}
      </span>
      {extra}
      {chart && <span style={{ width: 96, flexShrink: 0, display: 'flex', justifyContent: 'flex-end' }}>{chart}</span>}
    </a>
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
  const txs = useApi<{ items: Tx[] }>(`/transactions?from=${s.from}&to=${s.to}&type=${kind}&limit=200`, [store.review_count, kind]);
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
        <span className="h2">Tutti i movimenti</span>
        {!txs.data ? <Loading error={txs.error} /> : !txs.data.items.length ? <p className="empty" style={{ padding: 8 }}>Niente in questo periodo.</p>
          : <div className="movement-list home-recent">{txs.data.items.map((t) => <TxRow key={t.id} t={t} inMovements />)}</div>}
        {txs.data && txs.data.items.length >= 200 && <span className="muted" style={{ fontSize: 13 }}>Sono i 200 più recenti: gli altri in Movimenti.</span>}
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
      {values.length > 1 && <Line values={values} first={series[0].day} last={series[series.length - 1].day} />}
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




function Line({ values, first, last }: { values: number[]; first: string; last: string }) {
  const w = 340;
  const h = 170;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => [(i / (values.length - 1)) * (w - 8) + 4, h - 12 - ((v - min) / span) * (h - 24)]);
  const line = svgPath(pts);
  return (
    <div className="stack" style={{ gap: 4 }}>
      {/* Una riga sola: «max» a sinistra e «min» a destra sembravano riferiti ai due estremi del grafico. */}
      <span className="muted" style={{ fontSize: 12 }}><span className="num money">min {eur(min)}</span> · <span className="num money">max {eur(max)}</span></span>
      <svg viewBox={`0 0 ${w} ${h}`} width="100%" height={h} preserveAspectRatio="none" role="img" aria-label="Andamento del saldo">
        <path d={`${line} L${pts.at(-1)![0]} ${h} L4 ${h} Z`} fill="var(--accent-soft)" />
        <path d={line} fill="none" stroke="var(--accent)" strokeWidth={2.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="row between muted" style={{ fontSize: 12 }}><span>{formatDayShort(first)}{yearOf(first)}</span><span>{last === localDay() ? 'oggi' : formatDayShort(last) + yearOf(last)}</span></div>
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


/** Commissioni e prelievi del periodo, per carta. Nascosta se non ce ne sono. */
function FeesCard({ from, to }: { from: string; to: string }) {
  const store = useStore();
  const r = useApi<{ cards: Array<{ card: string; fees: number; fees_n: number; cash: number; cash_n: number; fx: number; fx_pct: number | null }>; fees: number; cash: number; fx: number; fx_missing?: number }>(`/stats/fees?from=${from}&to=${to}`, [store.review_count]);
  if (!r.data || !r.data.cards.length) return null;
  return (
    <section className="card" style={{ padding: '16px 18px', gap: 10 }}>
      <div className="row between">
        <span className="h2">Costi bancari</span>
        <b className="num money">{eur(r.data.fees + r.data.fx)}</b>
      </div>
      <span className="muted" style={{ fontSize: 13, marginTop: -4 }}>Commissioni, costo del cambio stimato e contanti prelevati, per carta. Il costo del cambio si stima dalle carte di cui hai scritto un addebito.</span>
      {!!r.data.fx_missing && <span className="muted" style={{ fontSize: 13 }}>Costo del cambio parziale: {countOf(r.data.fx_missing, 'spesa', 'spese')} senza cambio non {r.data.fx_missing === 1 ? 'è contata' : 'sono contate'}.</span>}
      {r.data.cards.map((c) => (
        <div key={c.card} className="row between" style={{ fontSize: 15, alignItems: 'flex-start' }}>
          <span>{c.card || <span className="muted">Senza carta</span>}</span>
          <span className="stack" style={{ gap: 2, alignItems: 'flex-end' }}>
            {c.fees > 0 && <span className="num money">{eur(c.fees)} <span className="muted" style={{ fontSize: 13 }}>{c.fees_n === 1 ? 'commissione' : `${c.fees_n} commissioni`}</span></span>}
            {c.fx > 0 && <span className="num money">{eur(c.fx)} <span className="muted" style={{ fontSize: 13 }}>cambio ({formatPercent(c.fx_pct ?? 0)}%)</span></span>}
            {c.cash > 0 && <span className="num money muted" style={{ fontSize: 13 }}>{c.cash_n === 1 ? '1 prelievo' : `${c.cash_n} prelievi`} · {eur(c.cash)}</span>}
          </span>
        </div>
      ))}
    </section>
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


/** Riquadro in Statistiche: i paesi del periodo, se ce n'è più di uno. */
function CountriesTile({ from, to }: { from: string; to: string }) {
  const store = useStore();
  const r = useApi<CountriesData>(`/stats/countries?from=${from}&to=${to}`, [store.review_count]);
  const list = r.data?.countries ?? [];
  if (list.length < 2) return null;
  return (
    <a href="#/statistiche/paesi" className="card" style={{ textDecoration: 'none', color: 'inherit', padding: '16px 18px', gap: 8 }}>
      <span className="row between"><span className="h2">Per paese</span><Icon name="next" size={18} /></span>
      {list.slice(0, 3).map((c) => (
        <span key={c.country} className="row between" style={{ fontSize: 15 }}>
          <span>{c.flag} {c.name}{c.home ? <span className="muted"> · casa</span> : ''}</span>
          <b className="num money">{eur(c.spent)}</b>
        </span>
      ))}
    </a>
  );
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
