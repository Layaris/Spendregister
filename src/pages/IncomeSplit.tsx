// Statistiche › Ripartizione del reddito (scelta del proprietario del 9 dic 2026): le entrate del periodo divise nelle
// quote del piano (Casa, Spesa alimentare, Altri essenziali, Sfizi, Risparmio liquido, Investimenti) e il piano stesso.
// I conti sono in shared/income.ts (uguali sul server e sulla copia del telefono); qui solo come si mostrano.
import { useMemo, useState } from 'react';
import { api } from '../api';
import { Icon } from '../icons';
import { setPeriod, usePeriodSpec } from '../period';
import { go } from '../router';
import { useApi, useStore } from '../store';
import { ErrorBox, Loading, SheetDialog, Toggle, TopBar } from '../ui';
import { countOf, eur, localDay, MONTH_NAMES, periodOf } from '../util';
import { BLOCKS, DEFAULT_PCT, defaultPlan, formatBp, INCOME_GROUPS, OUT_NAME, parsePercent, type AllocId, type CatAmount, type CatTarget, type GroupDef, type GroupId, type GroupLine, type IncomePlan, type IncomeScope, type IncomeView } from '../../shared/income';
import { daysBetween, monthStart, shiftDay } from '../../shared/time';
import { catLink, PeriodPicker } from './Stats';

const G = Object.fromEntries(INCOME_GROUPS.map((g) => [g.id, g])) as Record<GroupId, GroupDef>;
const SPEND: GroupId[] = ['home', 'food', 'ess', 'fun'];
const GREY = '#A9B6C7';
const ESS_COLOR = '#C98512';
const AWAY_COLOR = '#1C9BB8';

/** Quota di una parte sulla base, con un decimale («27,5%»); null senza base. */
export function shareText(part: number, base: number): string | null {
  if (base <= 0) return null;
  const v = Math.round((part * 1000) / base) / 10;
  return `${v.toLocaleString('it-IT', { minimumFractionDigits: 0, maximumFractionDigits: 1 })}%`;
}
const monthName = (m: string) => `${MONTH_NAMES[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const dayLabel = (day: string) => `${Number(day.slice(8, 10))} ${MONTH_NAMES[Number(day.slice(5, 7)) - 1].slice(0, 3)}`;
const sumOf = (lines: GroupLine[], ids: GroupId[]) => lines.filter((l) => ids.includes(l.id)).reduce((a, l) => a + l.amount, 0);
/** Obiettivi sommati; le quote da mettere via senza conto né categoria («Da configurare») non contano. */
const targetOf = (lines: GroupLine[], ids: GroupId[]) => lines.filter((l) => ids.includes(l.id) && (!l.alloc || l.alloc.configured)).reduce((a, l) => a + (l.target ?? 0), 0);
const isUnset = (l: GroupLine) => !!l.alloc && !l.alloc.configured;
const pctOf = (lines: GroupLine[], ids: GroupId[]) => lines.filter((l) => ids.includes(l.id)).reduce((a, l) => a + l.pct, 0);
/** Almeno una quota da mettere via ha un conto o una categoria: altrimenti «da configurare», mai 0 €. */
const awayConfigured = (s: IncomeScope) => s.groups.some((l) => l.alloc?.configured);

function useIncome() {
  const store = useStore();
  const spec = usePeriodSpec();
  const period = periodOf(spec);
  const today = localDay();
  const r = useApi<IncomeView>(`/stats/income?from=${period.from}&to=${period.to}&today=${today}`, [store.review_count, store.settings.income_plan?.updated_at]);
  return { store, period, today, data: r.data, error: r.error };
}

/** Frase di margine o sforamento: periodo aperto «di margine / oltre soglia», chiuso «Sotto / Oltre soglia di». */
function statusText(diff: number, open: boolean) {
  if (diff >= 0) return <b style={{ color: 'var(--pos)' }}>{open ? `${eur(diff)} di margine` : `Sotto soglia di ${eur(diff)}`}</b>;
  return <b style={{ color: 'var(--neg)' }}>{open ? `${eur(-diff)} oltre soglia` : `Oltre soglia di ${eur(-diff)}`}</b>;
}

function SplitBar({ s, height = 12 }: { s: IncomeScope; height?: number }) {
  const ess = sumOf(s.groups, ['home', 'food', 'ess']);
  const fun = sumOf(s.groups, ['fun']);
  const away = Math.max(0, s.saved);
  const parts: Array<[number, string]> = [[ess, ESS_COLOR], [fun, G.fun.color], [s.unmapped.amount, GREY], [away, AWAY_COLOR]];
  const whole = Math.max(s.income, parts.reduce((a, [v]) => a + Math.max(0, v), 0));
  if (whole <= 0) return <div style={{ height, borderRadius: height / 2, background: 'var(--sunken)' }} />;
  return (
    <div style={{ display: 'flex', height, borderRadius: height / 2, overflow: 'hidden', background: 'var(--sunken)' }} aria-hidden="true">
      {parts.map(([v, c], i) => v > 0 && <div key={i} style={{ width: `${(v / whole) * 100}%`, background: c }} />)}
    </div>
  );
}
function IncomeComposition({ s }: { s: IncomeScope }) {
  const [expanded, setExpanded] = useState(false);
  const entries = [
    { name: 'Essenziali', color: ESS_COLOR, value: eur(sumOf(s.groups, ['home', 'food', 'ess'])) },
    { name: 'Sfizi', color: G.fun.color, value: eur(sumOf(s.groups, ['fun'])) },
    ...(s.unmapped.amount > 0 ? [{ name: 'Da classificare', color: GREY, value: eur(s.unmapped.amount) }] : []),
    { name: 'Messo via', color: AWAY_COLOR, value: awayConfigured(s) ? eur(s.saved) : 'Da configurare' },
    { name: 'Non assegnato', color: 'var(--sunken)', value: eur(s.unassigned) },
  ];
  return <div className="income-composition" data-expanded={expanded}>
    <h3>Composizione del reddito</h3>
    <button className="composition-toggle" aria-expanded={expanded} aria-controls="income-legend" onClick={() => setExpanded(!expanded)}>
      Composizione del reddito<span className="disclosure-chevron" aria-hidden="true" />
    </button>
    <SplitBar s={s} />
    <dl id="income-legend">{entries.map(({ name, color, value }) => <div key={name}>
      <dt><i aria-hidden="true" style={{ backgroundColor: color }} />{name}</dt><dd className="num">{value}</dd>
    </div>)}</dl>
  </div>;
}

/** Scheda nella pagina Statistiche, dopo «Flusso di cassa». */
export function IncomeTile({ from, to }: { from: string; to: string }) {
  const today = localDay();
  const r = useApi<IncomeView>(`/stats/income?from=${from}&to=${to}&today=${today}`);
  const s = r.data?.total;
  const over = s?.base_ok ? s.groups.filter((l) => l.id !== 'save' && l.id !== 'inv' && l.target != null && l.amount > l.target).length : 0;
  const awayPct = s ? pctOf(s.groups, ['save', 'inv']) : 0;
  const awayOk = s ? awayConfigured(s) : false;
  return (
    <a href="#/statistiche/reddito" className="card" style={{ flexDirection: 'row', alignItems: 'center', gap: 12, textDecoration: 'none', color: 'inherit', padding: '16px 18px' }}>
      <span className="grow stack" style={{ gap: 4 }}>
        <span className="label">Ripartizione del reddito</span>
        {!s ? <span className="muted" style={{ fontSize: 15 }}>{r.error ? 'Non disponibile' : 'Caricamento…'}</span>
          : s.base_ok ? (
            <>
              <span className="big" style={{ fontSize: 24 }}>{awayOk ? `${shareText(s.saved, s.income)} messo via` : 'Messo via da configurare'}</span>
              <span className="muted" style={{ fontSize: 13 }}>obiettivo {formatBp(awayPct)}{over ? ` · ${countOf(over, 'gruppo', 'gruppi')} oltre soglia` : ' · consumi sotto soglia'}</span>
            </>
          ) : <span style={{ fontSize: 15 }}>Nessuna entrata nel reddito in questo periodo</span>}
      </span>
      {s?.base_ok && <span style={{ width: 96, flexShrink: 0 }}><SplitBar s={s} height={14} /></span>}
      <Icon name="next" size={18} />
    </a>
  );
}

export function IncomePage() {
  const { store, period, today, data, error } = useIncome();
  const [open, setOpen] = useState<GroupId | 'none' | 'out' | null>(null);
  return (
    <div className={`stack finance-page income-page ${store.discreet ? 'discreet' : ''}`} style={{ gap: 12, paddingBottom: 72 }}>
      {/* Il periodo sta qui in alto, come in Statistiche: la barra sospesa in basso copriva le quote (audit grafico del 12 dic 2026). */}
      <TopBar heading title="Ripartizione del reddito" backTo="/statistiche"
        right={<button className="iconbtn" aria-label="Il tuo piano" onClick={() => go('/statistiche/piano-reddito')}><Icon name="filters" size={20} /></button>} />
      <PeriodPicker />
      <ErrorBox error={error} />
      {!data ? <Loading error={error} /> : (
        <IncomeBody v={data} title={period.label} today={today} onOpen={setOpen} />
      )}
      {data && open && <GroupSheet v={data} id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function IncomeBody({ v, title, today, onOpen }: { v: IncomeView; title: string; today: string; onOpen: (id: GroupId | 'none' | 'out') => void }) {
  const s = v.total;
  const essIds: GroupId[] = ['home', 'food', 'ess'];
  const moved = s.groups.find((l) => l.id === 'inv')?.alloc?.moved_in ?? 0;
  const movedBack = s.groups.find((l) => l.id === 'save')?.alloc?.moved_in ?? 0;
  const multi = v.months.length > 0;
  return (
    <>
      {(v.plan_newer || !v.saved_plan || multi) && (
        <div className="row wrap" style={{ gap: 6, padding: '0 4px' }}>
          {v.plan_newer && <span className="chip warn"><Icon name="warn" size={12} /> Calcolato con il piano attuale</span>}
          {!v.saved_plan && <span className="chip">Piano consigliato</span>}
          {multi && <span className="chip">{countOf(v.months.length + v.months_hidden, 'mese', 'mesi')}{v.months.some((m) => m.partial) ? ' · con mesi parziali' : ''}</span>}
        </div>
      )}
      <SummaryCard s={s} v={v} title={title} today={today} />
      {s.base_ok ? null : (
        <div className="card warn" style={{ gap: 4, padding: '14px 16px' }}>
          <b>Nessuna entrata nel reddito in questo periodo</b>
          <span className="muted" style={{ fontSize: 13.5 }}>Senza una base non si calcolano quote, obiettivi né margini: qui sotto vedi solo quanto hai speso per gruppo.{s.income_missing ? ' Alcune entrate aspettano il cambio.' : ''}</span>
        </div>
      )}
      <div className="income-groups">
        <div className="income-group-column">
          <BlockHead title="Essenziali" pct={pctOf(s.groups, essIds)} spent={sumOf(s.groups, essIds)} target={s.base_ok ? targetOf(s.groups, essIds) : null} open={s.open} />
          <div className="list">{essIds.map((id) => <SpendRow key={id} l={s.groups.find((x) => x.id === id)!} s={s} onOpen={onOpen} />)}</div>
          <BlockHead title="Sfizi" pct={pctOf(s.groups, ['fun'])} spent={sumOf(s.groups, ['fun'])} target={s.base_ok ? targetOf(s.groups, ['fun']) : null} open={s.open} />
          <div className="list"><SpendRow l={s.groups.find((x) => x.id === 'fun')!} s={s} onOpen={onOpen} /></div>
          {s.unmapped.count > 0 && (
            <div className="card warn" style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: '14px 16px' }}>
              <span className="lrow-ic" style={{ background: 'var(--warn-soft)', color: 'var(--warn)' }}><Icon name="question" size={18} /></span>
              <button className="grow stack" style={{ gap: 2, background: 'none', border: 0, padding: 0, textAlign: 'left', color: 'inherit', cursor: 'pointer' }} onClick={() => onOpen('none')}>
                <b>Da classificare · <span className="num money">{eur(s.unmapped.amount)}</span></b>
                <span className="muted" style={{ fontSize: 13 }}>{countOf(s.unmapped.count, 'spesa', 'spese')} in categorie senza gruppo. Contano nei consumi, non in un gruppo.</span>
              </button>
              <button className="btn small" onClick={() => go('/statistiche/piano-reddito?tab=cat')}>Associa</button>
            </div>
          )}
        </div>
        <div className="income-group-column">
          <BlockHead title="Da mettere via" pct={awayConfigured(s) ? pctOf(s.groups.filter((l) => !isUnset(l)), ['save', 'inv']) : pctOf(s.groups, ['save', 'inv'])} spent={s.saved} target={s.base_ok ? targetOf(s.groups, ['save', 'inv']) : null} open={s.open} alloc unset={!awayConfigured(s)}
            note={awayConfigured(s) ? s.groups.filter(isUnset).map((l) => `${G[l.id].name} da configurare: fuori dal subtotale`).join(' · ') : undefined} />
          <div className="list">{(['save', 'inv'] as AllocId[]).map((id) => <AllocRow key={id} l={s.groups.find((x) => x.id === id)!} s={s} onOpen={onOpen} />)}</div>
        </div>
      </div>
      {(moved > 0 || movedBack > 0) && (
        <div className="card" style={{ background: 'var(--blue-soft)', boxShadow: 'none', border: 0, gap: 6, padding: '14px 16px' }}>
          <span className="row" style={{ gap: 8, color: 'var(--blue-ink)' }}><Icon name="transfer" size={18} />
            <b>{moved > 0 ? `${eur(moved)} spostati dal risparmio agli investimenti` : `${eur(movedBack)} spostati dagli investimenti al risparmio`}</b></span>
          <span style={{ fontSize: 13.5, color: 'var(--blue-ink)' }}>Passano da una quota all'altra: il totale messo via resta {eur(s.saved)}, non si contano due volte.</span>
        </div>
      )}
      {s.out.count > 0 && (
        <button className="card" onClick={() => onOpen('out')} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: '12px 16px', textAlign: 'left', color: 'inherit', cursor: 'pointer' }}>
          <span className="grow stack" style={{ gap: 2 }}><b style={{ fontSize: 15 }}>{OUT_NAME} · <span className="num money">{eur(s.out.amount)}</span></b>
            <span className="muted" style={{ fontSize: 13 }}>{countOf(s.out.count, 'movimento', 'movimenti')} (es. prelievi in contanti): non sono consumo né risparmio.</span></span>
          <Icon name="next" size={16} />
        </button>
      )}
      <p className="muted" style={{ margin: 0, padding: '0 6px', fontSize: 13 }}>Non contano come reddito né come consumo: giroconti tra i tuoi conti, correzioni del saldo e le spese nelle categorie del risparmio pagate da un conto di risparmio o investimento (operazioni dentro il broker).</p>
      {multi && <MonthsCard v={v} today={today} />}
      {multi && <GroupsTrend v={v} />}
    </>
  );
}

function SummaryCard({ s, v, title, today }: { s: IncomeScope; v: IncomeView; title: string; today: string }) {
  const store = useStore();
  const awayT = s.base_ok ? targetOf(s.groups, ['save', 'inv']) : null;
  const closedMonths = v.months.filter((m) => !m.partial);
  const avg = closedMonths.length ? Math.round(closedMonths.reduce((a, m) => a + m.income, 0) / closedMonths.length) : null;
  const outText = s.income_out.slice(0, 3).map((c) => `${c.category_id ? store.catName(c.category_id) : 'senza categoria'} ${eur(c.amount)}`).join(' · ');
  return (
    <section className="card finance-card income-summary">
      <div className="income-period"><b>{title}</b><span>{s.open ? `In corso · fino a oggi, ${dayLabel(today)}` : 'Chiuso'}</span></div>
      {(s.missing > 0 || s.review > 0) && (
        <span className="income-warning">
          <Icon name="warn" size={15} /> {[s.missing ? `${countOf(s.missing, 'movimento', 'movimenti')} senza cambio (contano 0)` : '', s.review ? `${countOf(s.review, 'da rivedere', 'da rivedere')}` : ''].filter(Boolean).join(' · ')}: numeri provvisori
        </span>
      )}
      <div className={s.base_ok ? 'income-flow with-composition' : 'income-flow'}>
        <div className="income-ledger">
          <span className="muted">Entrate nel reddito</span>
          <b className="hero-amount money" style={{ color: s.income > 0 ? 'var(--pos)' : undefined }}>{eur(s.income)}</b>
          {(avg != null || outText) && <small>{avg != null && `Media dei mesi chiusi ${eur(avg)}`}{avg != null && outText ? ' · ' : ''}{outText && `fuori: ${outText}`}</small>}
          <dl>
            <div><dt>Uscite di consumo{s.base_ok && <small>{shareText(s.consumption, s.income)} del reddito</small>}</dt><dd className="num money">{eur(-s.consumption)}</dd></div>
            <div className="income-subtotal"><dt>Differenza prima di accantonare</dt>
              <dd className="num money" style={{ color: s.before < 0 ? 'var(--neg)' : undefined }}>{eur(s.before, true)}</dd></div>
            <div><dt>Messo via{awayConfigured(s) && awayT != null && <small>obiettivo {eur(awayT)}</small>}</dt>
              {awayConfigured(s) ? <dd className="num money">{eur(s.saved)}</dd> : <dd className="finance-warning">Da configurare</dd>}</div>
            <div className="income-unassigned"><dt>Non ancora assegnato</dt>
              <dd className="num money" style={{ color: s.unassigned < 0 ? 'var(--neg)' : undefined }}>{eur(s.unassigned, s.unassigned < 0)}</dd></div>
          </dl>
        </div>
        {s.base_ok && <IncomeComposition s={s} />}
      </div>
      {s.open && <span className="muted" style={{ fontSize: 13 }}>Il margine è rispetto alla tua quota: non è il saldo in banca né un invito a spendere. Le entrate future non si contano.</span>}
      {v.plan_newer && <span className="muted" style={{ fontSize: 13 }}>{v.saved_plan ? 'Il piano è stato cambiato dopo l’inizio del periodo' : 'Il piano non è mai stato salvato'}: i mesi passati sono rifatti con le quote di oggi. I margini di un mese non passano al mese dopo.</span>}
    </section>
  );
}

function BlockHead({ title, pct, spent, target, open, alloc = false, unset = false, note }: { title: string; pct: number; spent: number; target: number | null; open: boolean; alloc?: boolean; unset?: boolean; note?: string }) {
  const diff = target == null ? 0 : target - spent;
  return (
    <div className="row between" style={{ padding: '0 6px', margin: '10px 0 -4px', alignItems: 'flex-end', gap: 8 }}>
      <span className="stack" style={{ gap: 0 }}><span className="section-title" style={{ margin: 0, padding: 0 }}>{title}</span><span className="muted" style={{ fontSize: 12.5 }}>obiettivo {formatBp(pct)} · subtotale</span>{note && <span style={{ fontSize: 12.5, color: 'var(--warn)' }}>{note}</span>}</span>
      <span className="muted num" style={{ fontSize: 12.5, textAlign: 'right', lineHeight: 1.35 }}>
        {unset ? <b style={{ color: 'var(--warn)' }}>da configurare</b> : target == null ? eur(spent) : <>{eur(spent)} su {eur(target)}<br />
          {alloc ? <b style={{ color: diff > 0 ? 'var(--blue-ink)' : 'var(--pos)' }}>{diff > 0 ? `mancano ${eur(diff)}` : diff < 0 ? `${eur(-diff)} in più` : 'raggiunto'}</b> : statusText(diff, open)}</>}
      </span>
    </div>
  );
}

function Warn({ l }: { l: GroupLine }) {
  if (!l.missing && !l.review) return null;
  const parts = [l.missing ? `${countOf(l.missing, 'movimento', 'movimenti')} senza cambio` : '', l.review ? `${l.review} da rivedere` : ''].filter(Boolean);
  return <span className="chip warn" style={{ marginLeft: 44, whiteSpace: 'normal', width: 'auto', alignSelf: 'flex-start' }}><Icon name="warn" size={12} /> {parts.join(' · ')}: totale provvisorio</span>;
}

function SpendRow({ l, s, onOpen }: { l: GroupLine; s: IncomeScope; onOpen: (id: GroupId) => void }) {
  const g = G[l.id];
  const t = l.target;
  const diff = t == null ? 0 : t - l.amount;
  const max = Math.max(t ?? 0, l.amount, 1);
  const fill = t == null ? 0 : (Math.min(Math.max(l.amount, 0), t) / max) * 100;
  const over = t != null && l.amount > t ? ((l.amount - t) / max) * 100 : 0;
  return (
    <button className="lrow" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8, padding: '14px 16px' }} onClick={() => onOpen(l.id)}>
      <span className="row" style={{ gap: 12 }}>
        <span className="lrow-ic" style={{ background: `${g.color}22`, color: g.color }}><Icon name={g.icon} size={18} /></span>
        <span className="grow stack" style={{ gap: 1, minWidth: 0 }}><b style={{ fontSize: 16 }}>{g.name}</b><span className="muted" style={{ fontSize: 13 }}>obiettivo {formatBp(l.pct)}</span></span>
        <span className="stack" style={{ gap: 1, alignItems: 'flex-end' }}><b className="num money" style={{ fontSize: 16 }}>{eur(l.amount)}</b>
          {s.base_ok && <span className="muted num" style={{ fontSize: 13 }}>{shareText(l.amount, s.income)} effettivo</span>}</span>
        <span className="lrow-chev"><Icon name="next" size={16} /></span>
      </span>
      {t != null && (
        <span style={{ position: 'relative', height: 10, borderRadius: 5, background: 'var(--sunken)', marginLeft: 44 }} aria-hidden="true">
          <span style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${fill}%`, background: diff >= 0 ? 'var(--pos)' : g.color, borderRadius: over ? '5px 0 0 5px' : 5 }} />
          {over > 0 && <span style={{ position: 'absolute', left: `${fill}%`, top: 0, bottom: 0, width: `${over}%`, background: 'var(--neg)', borderRadius: '0 5px 5px 0' }} />}
          <span style={{ position: 'absolute', left: `calc(${((t ?? 0) / max) * 100}% - 1px)`, top: -3, width: 2, height: 16, background: 'var(--ink)', opacity: 0.45, borderRadius: 1 }} />
        </span>
      )}
      {t != null
        ? <span style={{ fontSize: 14, marginLeft: 44 }}>{eur(l.amount)} spesi su {eur(t)} · {statusText(diff, s.open)}</span>
        : l.count === 0 ? <span className="muted" style={{ fontSize: 13, marginLeft: 44 }}>Nessuna spesa</span> : null}
      <Warn l={l} />
    </button>
  );
}

function AllocRow({ l, s, onOpen }: { l: GroupLine; s: IncomeScope; onOpen: (id: GroupId) => void }) {
  const g = G[l.id];
  const configured = l.alloc?.configured ?? false;
  const t = l.target;
  const left = t == null ? 0 : t - l.amount;
  if (!configured) {
    return (
      <div className="lrow" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8, padding: '14px 16px', cursor: 'default' }}>
        <span className="row" style={{ gap: 12 }}>
          <span className="lrow-ic" style={{ background: `${g.color}22`, color: g.color }}><Icon name={g.icon} size={18} /></span>
          <span className="grow stack" style={{ gap: 1 }}><b style={{ fontSize: 16 }}>{g.name}</b><span className="muted" style={{ fontSize: 13 }}>obiettivo {formatBp(l.pct)}{t != null ? ` · ${eur(t)}` : ''}</span></span>
          <span className="chip warn">Da configurare</span>
        </span>
        <span className="muted" style={{ fontSize: 13.5, marginLeft: 44 }}>Scegli un conto o una categoria dove finisce questa quota: finché non lo fai qui non vedi 0 €, perché Ledgy non sa riconoscerla.</span>
        <button className="btn small" style={{ marginLeft: 44, alignSelf: 'flex-start' }} onClick={() => go('/statistiche/piano-reddito?tab=base')}>Configura</button>
      </div>
    );
  }
  return (
    <button className="lrow" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8, padding: '14px 16px' }} onClick={() => onOpen(l.id)}>
      <span className="row" style={{ gap: 12 }}>
        <span className="lrow-ic" style={{ background: `${g.color}22`, color: g.color }}><Icon name={g.icon} size={18} /></span>
        <span className="grow stack" style={{ gap: 1, minWidth: 0 }}><b style={{ fontSize: 16 }}>{g.name}</b>
          <span className="muted" style={{ fontSize: 13 }}>obiettivo {formatBp(l.pct)}{s.base_ok ? ` · ${shareText(l.amount, s.income)} ${s.open ? 'finora' : 'effettivo'}` : ''}</span></span>
        {t != null && <span className="chip" style={{ background: left > 0 ? 'var(--blue-soft)' : 'var(--pos-soft)', color: left > 0 ? 'var(--blue-ink)' : 'var(--pos)' }}>{left > 0 ? (s.open ? 'In corso' : 'Sotto obiettivo') : 'Raggiunto'}</span>}
        <span className="lrow-chev"><Icon name="next" size={16} /></span>
      </span>
      {t != null && t > 0 && <span className="bar" style={{ height: 10, borderRadius: 5, marginLeft: 44 }}><div style={{ width: `${Math.max(0, Math.min(100, (l.amount / t) * 100))}%`, background: g.color, borderRadius: 5 }} /></span>}
      <span className="row wrap" style={{ marginLeft: 44, gap: '4px 12px', justifyContent: 'space-between', fontSize: 13 }}>
        <span className="stack" style={{ gap: 0 }}><span className="muted">Accantonato</span><b className="num money" style={{ fontSize: 15 }}>{eur(l.amount)}</b></span>
        {t != null && <span className="stack" style={{ gap: 0, alignItems: 'center' }}><span className="muted">Obiettivo</span><b className="num money" style={{ fontSize: 15 }}>{eur(t)}</b></span>}
        {t != null && <span className="stack" style={{ gap: 0, alignItems: 'flex-end' }}><span className="muted">{left >= 0 ? 'Mancano' : 'In più'}</span><b className="num money" style={{ fontSize: 15, color: left > 0 ? 'var(--blue-ink)' : 'var(--pos)' }}>{eur(Math.abs(left))}</b></span>}
      </span>
      <Warn l={l} />
    </button>
  );
}

function GroupSheet({ v, id, onClose }: { v: IncomeView; id: GroupId | 'none' | 'out'; onClose: () => void }) {
  const store = useStore();
  const s = v.total;
  const l = id === 'none' || id === 'out' ? null : s.groups.find((x) => x.id === id)!;
  const name = id === 'none' ? 'Da classificare' : id === 'out' ? OUT_NAME : G[id].name;
  const cats: CatAmount[] = id === 'none' ? s.unmapped.cats : id === 'out' ? s.out.cats : l!.cats;
  const a = l?.alloc;
  const alloc = id === 'save' || id === 'inv';
  // Le spese fatte dentro un conto della stessa quota (acquisti nel broker) non contano: l'elenco le lascia fuori (D09).
  // Solo quelli: una spesa pagata dal conto dell'altra quota conta qui, e con tutti i conti scelti l'elenco la perdeva (R4).
  const destinations = Object.keys(v.plan.accounts).filter((k) => v.plan.accounts[k] === id).join(' ');
  const catLabel = (c: string | null) => {
    if (!c) return 'Senza categoria';
    const p = store.parentOf(c);
    return p && p.id !== c ? `${p.name} › ${store.catName(c)}` : store.catName(c);
  };
  return (
    <SheetDialog label={name} onClose={onClose}>
      <div className="modal card sheet" role="dialog" aria-modal="true" aria-label={name} onClick={(e) => e.stopPropagation()} style={{ overflowY: 'auto', gap: 10 }}>
        <div className="row between"><span className="stack" style={{ gap: 2 }}><h2 className="h2">{name}</h2>
          {l && <span className="muted" style={{ fontSize: 13 }}>obiettivo {formatBp(l.pct)} del reddito{l.target != null ? ` · ${eur(l.target)}` : ''}</span>}</span>
          <button className="btn ghost" onClick={onClose}>Chiudi</button></div>
        {l && l.target != null && !alloc && <div style={{ fontSize: 15 }}>{eur(l.amount)} spesi su {eur(l.target)} · {statusText(l.target - l.amount, s.open)}</div>}
        {id === 'none' && <span className="muted" style={{ fontSize: 13.5 }}>Categorie senza gruppo nel tuo piano. Associale a un gruppo: i movimenti restano come sono.</span>}
        {cats.length > 0 && <span className="label">{alloc ? 'Spese nelle categorie scelte' : 'Categorie'}</span>}
        <div className="stack" style={{ gap: 0 }}>
          {cats.map((c) => (
            <a key={c.category_id ?? '-'} href={`#${catLink(c.category_id, s.from, s.to, 'expense', true)}${alloc && destinations ? `&notacc=${encodeURIComponent(destinations)}` : ''}`} className="row between" style={{ color: 'inherit', textDecoration: 'none', fontSize: 15, padding: '8px 0', borderBottom: '1px solid var(--line)' }}>
              <span>{catLabel(c.category_id)} <span className="muted">· {c.count}</span></span>
              <span className="row" style={{ gap: 4 }}><b className="num money">{eur(c.amount)}</b><span className="lrow-chev"><Icon name="next" size={14} /></span></span>
            </a>
          ))}
        </div>
        {a && (a.transfers_in || a.withdrawn || a.moved_in || a.moved_out || a.income_in || a.spent_from) ? (
          <>
            <span className="label">Movimenti dei conti scelti</span>
            <div className="stack" style={{ gap: 4, fontSize: 15 }}>
              {a.transfers_in > 0 && <span className="row between"><span>Versati da conti normali</span><b className="num money">{eur(a.transfers_in)}</b></span>}
              {a.moved_in > 0 && <span className="row between"><span>Arrivati da {id === 'inv' ? 'Risparmio liquido' : 'Investimenti'}</span><b className="num money">{eur(a.moved_in)}</b></span>}
              {a.moved_out > 0 && <span className="row between"><span>Passati a {id === 'inv' ? 'Risparmio liquido' : 'Investimenti'}</span><b className="num money">{eur(-a.moved_out)}</b></span>}
              {a.withdrawn > 0 && <span className="row between"><span>Ripresi verso conti normali</span><b className="num money">{eur(-a.withdrawn)}</b></span>}
              {a.income_in !== 0 && <span className="row between"><span>Entrate arrivate qui</span><b className="num money">{eur(a.income_in)}</b></span>}
              {a.spent_from !== 0 && <span className="row between"><span>Spese pagate da qui</span><b className="num money">{eur(-a.spent_from)}</b></span>}
            </div>
            <a className="btn" href={`#/movimenti?type=transfer&from=${s.from}&to=${shiftDay(s.to, -1)}`}>Giroconti del periodo</a>
          </>
        ) : null}
        {cats.length === 0 && !(a && (a.transfers_in || a.withdrawn || a.moved_in || a.moved_out || a.income_in || a.spent_from)) && <span className="muted">Nessun movimento in questo periodo.</span>}
        {id === 'none' && <button className="btn primary" onClick={() => { onClose(); go('/statistiche/piano-reddito?tab=cat'); }}>Associa le categorie</button>}
      </div>
    </SheetDialog>
  );
}

/** Mese per mese: ogni riga apre quel mese (stesso selettore delle Statistiche). */
function MonthsCard({ v, today }: { v: IncomeView; today: string }) {
  const awayPct = pctOf(v.total.groups, ['save', 'inv']);
  const consPct = 10000 - awayPct;
  const openMonth = (m: string) => {
    const now = today.slice(0, 7);
    const offset = (Number(m.slice(0, 4)) - Number(now.slice(0, 4))) * 12 + Number(m.slice(5, 7)) - Number(now.slice(5, 7));
    setPeriod({ kind: 'month', offset });
    window.scrollTo({ top: 0 });
  };
  return (
    <section className="card" style={{ gap: 10 }}>
      <div className="row between"><span className="label">Mese per mese</span><span className="muted" style={{ fontSize: 12 }}>tacca = {formatBp(consPct)}, limite dei consumi</span></div>
      {v.months_hidden > 0 && <span className="muted" style={{ fontSize: 13 }}>Ultimi {v.months.length} mesi; {countOf(v.months_hidden, 'mese più vecchio è', 'mesi più vecchi sono')} solo nel totale.</span>}
      {[...v.months].reverse().map((m) => {
        const overs = m.base_ok ? m.groups.filter((l) => SPEND.includes(l.id) && l.target != null && l.amount > l.target).length : 0;
        const awayT = m.base_ok ? targetOf(m.groups, ['save', 'inv']) : 0;
        const days = daysBetween(m.from, m.to);
        return (
          <button key={m.month} onClick={() => openMonth(m.month!)} className="stack" style={{ gap: 7, padding: 12, borderRadius: 14, border: m.open ? '1.5px dashed var(--accent)' : 0, background: m.open ? 'var(--accent-soft)' : 'var(--tile)', textAlign: 'left', color: 'inherit', cursor: 'pointer' }}>
            <span className="row between" style={{ gap: 8 }}><b style={{ fontSize: 15.5 }}>{cap(monthName(m.month!))}</b>
              {m.open ? <span className="chip ok">In corso · {countOf(days, 'giorno', 'giorni')}</span> : m.partial ? <span className="chip">Parziale · {countOf(days, 'giorno', 'giorni')}</span> : <span className="chip">Chiuso</span>}</span>
            {m.base_ok && <span style={{ position: 'relative', display: 'block' }}><SplitBar s={m} height={14} /><span style={{ position: 'absolute', left: `${consPct / 100}%`, top: -4, width: 2, height: 22, background: 'var(--ink)', opacity: 0.5 }} /></span>}
            <span className="row between" style={{ fontSize: 13.5, gap: 8 }}>
              <span>Entrate <b className="num money">{eur(m.income)}</b></span>
              {m.base_ok ? <>
                <span>Consumi <b className="num">{shareText(m.consumption, m.income)}</b></span>
                {awayConfigured(m)
                  ? <span>Messo via <b className="num" style={{ color: m.saved >= awayT ? 'var(--pos)' : 'var(--blue-ink)' }}>{shareText(m.saved, m.income)}</b></span>
                  : <span>Messo via <b style={{ color: 'var(--warn)' }}>da configurare</b></span>}
              </> : <span>Consumi <b className="num money">{eur(m.consumption)}</b></span>}
            </span>
            <span className="muted" style={{ fontSize: 12.5 }}>
              {!m.base_ok ? 'Nessuna entrata nel reddito: niente quote' : overs ? `${countOf(overs, 'gruppo', 'gruppi')} oltre soglia${m.open ? ' finora' : ''}` : m.open ? 'Tutti sotto soglia finora' : 'Tutti sotto soglia'}
              {m.unmapped.amount > 0 ? ` · ${eur(m.unmapped.amount)} da classificare` : ''}{m.missing ? ` · ${m.missing} senza cambio` : ''}
            </span>
          </button>
        );
      })}
    </section>
  );
}

/** Gruppi mese per mese: colonna con la quota del reddito, linea dell'obiettivo. Scorre di lato con molti mesi. */
function GroupsTrend({ v }: { v: IncomeView }) {
  const s = v.total;
  const shown = v.months;
  return (
    <section className="card" style={{ gap: 0 }}>
      <div className="row between" style={{ paddingBottom: 10 }}><span className="label">Gruppi, quota del reddito</span><span className="muted" style={{ fontSize: 12 }}>··· obiettivo · * parziale</span></div>
      {INCOME_GROUPS.map((g) => {
        const l = s.groups.find((x) => x.id === g.id)!;
        const alloc = g.kind === 'alloc';
        const t = l.target;
        const d = t == null ? 0 : t - l.amount;
        if (isUnset(l)) {
          return (
            <div key={g.id} className="row between" style={{ gap: 8, padding: '12px 0', borderTop: '1px solid var(--line)' }}>
              <span className="row" style={{ gap: 8 }}><span className="lrow-ic" style={{ width: 26, height: 26, background: `${g.color}22`, color: g.color }}><Icon name={g.icon} size={15} /></span><b>{g.name}</b></span>
              <span className="chip warn">Da configurare</span>
            </div>
          );
        }
        return (
          <div key={g.id} className="stack" style={{ gap: 6, padding: '12px 0', borderTop: '1px solid var(--line)' }}>
            <div className="row between"><span className="row" style={{ gap: 8 }}><span className="lrow-ic" style={{ width: 26, height: 26, background: `${g.color}22`, color: g.color }}><Icon name={g.icon} size={15} /></span><b>{g.name}</b></span><span className="muted" style={{ fontSize: 13 }}>obiettivo {formatBp(l.pct)}</span></div>
            <div className="row" style={{ gap: 4, padding: '0 4px', overflowX: 'auto' }}>
              {shown.map((m) => {
                const ml = m.groups.find((x) => x.id === g.id)!;
                const p = m.income > 0 ? (ml.amount * 10000) / m.income : 0;
                const bad = alloc ? p < l.pct : p > l.pct;
                const col = !m.base_ok ? GREY : alloc ? (bad ? 'var(--blue-ink)' : 'var(--pos)') : bad ? 'var(--neg)' : 'var(--pos)';
                const top = Math.max(l.pct * 1.4, 1);
                const h = m.base_ok ? Math.max(2, Math.min(34, (Math.max(0, p) / top) * 34)) : 2;
                return (
                  <span key={m.month} className="stack" style={{ gap: 3, alignItems: 'center', flex: '1 0 34px', minWidth: 34 }}>
                    <span style={{ position: 'relative', height: 36, width: 22, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
                      <span style={{ position: 'absolute', left: -6, right: -6, bottom: (l.pct / top) * 34, borderTop: '1.5px dotted var(--muted)' }} />
                      <span style={{ width: 16, height: h, borderRadius: '4px 4px 2px 2px', background: m.partial ? `repeating-linear-gradient(135deg,${col} 0 3px,transparent 3px 6px)` : col, outline: m.partial ? `1.5px solid ${col}` : undefined, outlineOffset: -1.5 }} />
                    </span>
                    <b className="num" style={{ fontSize: 12, color: col }}>{m.base_ok ? shareText(ml.amount, m.income) : '—'}</b>
                    <span className="muted" style={{ fontSize: 11 }}>{MONTH_NAMES[Number(m.month!.slice(5, 7)) - 1].slice(0, 3)}{m.partial ? '*' : ''}</span>
                  </span>
                );
              })}
              <span className="stack" style={{ gap: 2, alignItems: 'flex-end', flex: '1.4 0 56px' }}><span className="muted" style={{ fontSize: 11 }}>Periodo</span><b className="num" style={{ fontSize: 15 }}>{s.base_ok ? shareText(l.amount, s.income) : '—'}</b></span>
            </div>
            {t != null && (
              <span style={{ fontSize: 13 }}>{eur(l.amount)} su {eur(t)} · {alloc
                ? <b style={{ color: d > 0 ? 'var(--blue-ink)' : 'var(--pos)' }}>{d > 0 ? `mancano ${eur(d)}` : d < 0 ? `${eur(-d)} in più` : 'raggiunto'}</b>
                : statusText(d, s.open)}</span>
            )}
          </div>
        );
      })}
    </section>
  );
}

// ---- Il piano ----

type Tab = 'pct' | 'cat' | 'base';

export function PlanEditor() {
  // Scheda iniziale dal collegamento («Associa» → Categorie, «Configura» → Reddito e conti).
  const startTab = new URLSearchParams(location.hash.split('?')[1] ?? '').get('tab');
  const store = useStore();
  const today = localDay();
  const thisMonth = monthStart(today);
  const lastMonth = monthStart(today, -1);
  // Piano (salvato o consigliato) e entrate dell'ultimo mese chiuso per l'anteprima in euro.
  const r = useApi<IncomeView>(`/stats/income?from=${lastMonth}&to=${thisMonth}&today=${today}`, [store.settings.income_plan?.updated_at]);
  return (
    <div className="stack" style={{ gap: 12, paddingBottom: 24 }}>
      <TopBar heading title="Il tuo piano" backTo="/statistiche/reddito" />
      {!r.data ? <Loading error={r.error} /> : <PlanForm key={r.data.plan.updated_at ?? 'default'} view={r.data} startTab={startTab === 'cat' || startTab === 'base' ? startTab : 'pct'} lastMonth={lastMonth} />}
    </div>
  );
}

function PlanForm({ view, startTab, lastMonth }: { view: IncomeView; startTab: Tab; lastMonth: string }) {
  const store = useStore();
  const plan = view.plan;
  const [tab, setTab] = useState<Tab>(startTab);
  const [texts, setTexts] = useState<Record<GroupId, string>>(() => Object.fromEntries(INCOME_GROUPS.map((g) => [g.id, formatBp(plan.pct[g.id]).replace('%', '')])) as Record<GroupId, string>);
  const [cats, setCats] = useState<Record<string, CatTarget>>(plan.cats);
  const [off, setOff] = useState<string[]>(plan.income_off);
  const [accounts, setAccounts] = useState<Record<string, AllocId>>(plan.accounts);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsed = INCOME_GROUPS.map((g) => [g.id, parsePercent(texts[g.id])] as const);
  const bad = parsed.filter(([, x]) => typeof x === 'string');
  const pct = Object.fromEntries(parsed.map(([id, x]) => [id, typeof x === 'number' ? x : 0])) as Record<GroupId, number>;
  const total = Object.values(pct).reduce((a, b) => a + b, 0);
  const totalOk = bad.length === 0 && total === 10000;
  const isDefault = INCOME_GROUPS.every((g) => pct[g.id] === DEFAULT_PCT[g.id]) && bad.length === 0;
  const base = view.total.income;

  const save = async () => {
    if (!totalOk) return;
    setBusy(true); setError(null);
    try {
      const next: Omit<IncomePlan, 'updated_at'> = { v: 1, pct, cats, income_off: off, accounts };
      await api('/settings', { method: 'PUT', json: { income_plan: next } });
      await store.refresh();
      store.toast('Piano salvato: i movimenti non cambiano');
      go('/statistiche/reddito');
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const resetAll = async () => {
    setBusy(true); setError(null);
    try {
      await api('/settings', { method: 'PUT', json: { income_plan: null } });
      await store.refresh();
      store.toast('Piano consigliato ripristinato');
      go('/statistiche/reddito');
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <>
      <div className="seg" role="group" aria-label="Parti del piano">
        {([['pct', 'Percentuali'], ['cat', 'Categorie'], ['base', 'Reddito e conti']] as Array<[Tab, string]>).map(([k, label]) => (
          <button key={k} aria-pressed={tab === k} onClick={() => setTab(k)}>{label}</button>
        ))}
      </div>
      {tab === 'pct' && (
        <>
          <p className="lead" style={{ fontSize: 14.5 }}>Quote del reddito netto del periodo che guardi. Valgono per tutti i periodi, anche passati: lì vedrai «Calcolato con il piano attuale».</p>
          <div className="card" style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: '12px 14px' }}>
            <span className="grow stack" style={{ gap: 2 }}><b style={{ fontSize: 15 }}>Piano consigliato</b><span className="muted num" style={{ fontSize: 13 }}>{INCOME_GROUPS.map((g) => DEFAULT_PCT[g.id] / 100).join(' · ')}</span></span>
            <button className="btn small" disabled={isDefault} onClick={() => setTexts(Object.fromEntries(INCOME_GROUPS.map((g) => [g.id, String(DEFAULT_PCT[g.id] / 100)])) as Record<GroupId, string>)}>{isDefault ? 'In uso' : 'Ripristina'}</button>
          </div>
          <div className="list">
            {BLOCKS.map((b) => {
              const ids = INCOME_GROUPS.filter((g) => g.block === b.id);
              return (
                <div key={b.id}>
                  <div className="row between" style={{ padding: '10px 16px 4px', background: 'var(--tile)' }}><span className="label">{b.name}</span>
                    <span className="num" style={{ fontWeight: 700, fontSize: 14, color: 'var(--muted)' }}>{formatBp(ids.reduce((a, g) => a + pct[g.id], 0))} <span style={{ fontWeight: 500, fontSize: 12 }}>subtotale</span></span></div>
                  {ids.map((g) => {
                    const p = parsed.find(([id]) => id === g.id)![1];
                    const err = typeof p === 'string';
                    return (
                      <label key={g.id} className="lrow" style={{ minHeight: 58, cursor: 'default' }}>
                        <span className="lrow-ic" style={{ background: `${g.color}22`, color: g.color }}><Icon name={g.icon} size={18} /></span>
                        <span className="grow stack" style={{ gap: 0, minWidth: 0 }}><b style={{ fontSize: 16 }}>{g.name}</b>
                          <span className="muted" style={{ fontSize: 12.5 }}>{err ? <span style={{ color: 'var(--neg)' }}>{p}</span> : base > 0 ? `≈ ${eur(Math.round((base * (p as number)) / 10000))} su ${monthName(lastMonth.slice(0, 7))}` : g.hint}</span></span>
                        <span className="row" style={{ gap: 4 }}>
                          <input className="input num" inputMode="decimal" aria-label={`Quota ${g.name}`} value={texts[g.id]} onChange={(e) => setTexts({ ...texts, [g.id]: e.target.value })}
                            style={{ width: 74, minHeight: 40, textAlign: 'right', fontWeight: 600, ...(err ? { borderColor: 'var(--neg)', color: 'var(--neg)' } : {}) }} /><b>%</b>
                        </span>
                      </label>
                    );
                  })}
                </div>
              );
            })}
            <div className="row between" style={{ padding: '14px 16px', borderTop: '1.5px solid var(--line)', background: totalOk ? 'var(--pos-soft)' : 'var(--neg-soft)' }}>
              <b style={{ fontSize: 16 }}>Totale</b>
              <b className="num" style={{ fontSize: 20, color: totalOk ? 'var(--pos)' : 'var(--neg)' }}>{formatBp(total)} {totalOk ? '✓' : ''}</b>
            </div>
          </div>
          {!totalOk && (
            <div className="card" role="alert" style={{ background: 'var(--danger-soft)', boxShadow: 'none', border: 0, gap: 4, padding: '12px 14px', color: 'var(--danger)' }}>
              <b>{bad.length ? 'Una quota non è un numero valido' : `Il totale è ${formatBp(total)}: ${total < 10000 ? `mancano ${formatBp(10000 - total).replace('%', '')} punti` : `${formatBp(total - 10000).replace('%', '')} punti di troppo`}`}</b>
              <span style={{ fontSize: 14 }}>Ogni quota va da 0 a 100, anche con la virgola (es. 12,5), e la somma deve fare esattamente 100%. I subtotali non si sommano di nuovo.</span>
            </div>
          )}
        </>
      )}
      {tab === 'cat' && <CatsTab cats={cats} setCats={setCats} view={view} />}
      {tab === 'base' && <BaseTab off={off} setOff={setOff} accounts={accounts} setAccounts={setAccounts} cats={cats} />}
      <ErrorBox error={error} />
      <button className="btn block primary" disabled={!totalOk || busy} onClick={save}>{busy ? 'Salvataggio…' : 'Salva il piano'}</button>
      {!totalOk && tab !== 'pct' && <span className="muted" style={{ fontSize: 13, padding: '0 6px' }}>Per salvare sistema prima le percentuali: il totale è {formatBp(total)}.</span>}
      {view.saved_plan && <button className="btn ghost" disabled={busy} onClick={resetAll}>Torna al piano consigliato (quote, categorie e conti)</button>}
      <p className="muted" style={{ margin: 0, padding: '0 6px', fontSize: 13 }}>Cambiare o ripristinare il piano non tocca nessun movimento.</p>
    </>
  );
}

const TARGET_OPTIONS: Array<[CatTarget, string]> = [...INCOME_GROUPS.map((g) => [g.id, g.name] as [CatTarget, string]), ['out', OUT_NAME]];

function CatsTab({ cats, setCats, view }: { cats: Record<string, CatTarget>; setCats: (c: Record<string, CatTarget>) => void; view: IncomeView }) {
  const store = useStore();
  const expense = store.categories.filter((c) => c.kind === 'expense');
  const archived = (store.archived_categories ?? []).filter((c) => c.kind === 'expense');
  const parents = expense.filter((c) => !c.parent_id || !expense.some((p) => p.id === c.parent_id));
  const childrenOf = useMemo(() => {
    const m = new Map<string, typeof expense>();
    for (const c of expense) if (c.parent_id) m.set(c.parent_id, [...(m.get(c.parent_id) ?? []), c]);
    return m;
  }, [expense]);
  const set = (id: string, v: string) => {
    const next = { ...cats };
    if (v) next[id] = v as CatTarget; else delete next[id];
    setCats(next);
  };
  const effective = (id: string, parent: string | null) => cats[id] ?? (parent ? cats[parent] : undefined);
  const unmapped = expense.filter((c) => !effective(c.id, c.parent_id ?? null));
  const reset = () => {
    // Le scelte di oggi ripartono dalle nature: le categorie che non ci sono più (archiviate) restano come sono.
    const ids = new Set(expense.map((c) => c.id));
    const kept = Object.fromEntries(Object.entries(cats).filter(([k]) => !ids.has(k)));
    setCats({ ...kept, ...defaultPlan(expense, []).cats });
  };
  const lastUnmapped = view.total.unmapped;
  return (
    <>
      <p className="lead" style={{ fontSize: 14.5 }}>Ogni categoria va in un solo gruppo. Si associa la categoria, non il movimento: i movimenti restano dove sono.</p>
      <div className="card" style={{ gap: 6, padding: '12px 14px', background: 'var(--blue-soft)', boxShadow: 'none', border: 0, color: 'var(--blue-ink)' }}>
        <b>Madre e figlia in gruppi diversi? Vince la figlia.</b>
        <span style={{ fontSize: 13.5 }}>Una sottocategoria con «Come la madre» segue il gruppo della madre; se scegli un gruppo per lei, le sue spese contano solo lì, una volta.</span>
      </div>
      {unmapped.length > 0 && (
        <div className="card warn" style={{ gap: 4, padding: '12px 14px' }}>
          <b>Da classificare · {countOf(unmapped.length, 'categoria', 'categorie')}</b>
          <span className="muted" style={{ fontSize: 13.5 }}>Le loro spese contano nei consumi ma in nessun gruppo.{lastUnmapped.amount > 0 ? ` Il mese scorso: ${eur(lastUnmapped.amount)}.` : ''}</span>
        </div>
      )}
      <div className="list">
        {parents.map((p) => (
          <div key={p.id}>
            <CatLine id={p.id} name={p.name} value={cats[p.id] ?? ''} onChange={(v) => set(p.id, v)} empty={p.parent_id && cats[p.parent_id] ? 'Come la madre' : 'Da classificare'} warn={!effective(p.id, p.parent_id ?? null)} />
            {(childrenOf.get(p.id) ?? []).map((c) => (
              <CatLine key={c.id} id={c.id} name={c.name} child value={cats[c.id] ?? ''} onChange={(v) => set(c.id, v)}
                empty="Come la madre" note={cats[c.id] ? undefined : `→ ${TARGET_OPTIONS.find(([k]) => k === cats[p.id])?.[1] ?? 'da classificare'}`} warn={!effective(c.id, p.id)} />
            ))}
          </div>
        ))}
      </div>
      {archived.length > 0 && (
        <>
          <span className="section-title">Categorie archiviate</span>
          <span className="muted" style={{ fontSize: 13, padding: '0 6px' }}>Contano ancora nei periodi passati: associale se le loro spese restano in «Da classificare».</span>
          <div className="list">
            {archived.map((c) => (
              <CatLine key={c.id} id={c.id} name={c.parent_id ? `${store.catName(c.parent_id)} › ${c.name}` : c.name} value={cats[c.id] ?? ''} onChange={(v) => set(c.id, v)}
                empty={c.parent_id && cats[c.parent_id] ? 'Come la madre' : 'Da classificare'} warn={!effective(c.id, c.parent_id ?? null)} />
            ))}
          </div>
        </>
      )}
      <button className="btn" onClick={reset}>Riparti dalle nature delle categorie</button>
      <p className="muted" style={{ margin: 0, padding: '0 6px', fontSize: 13 }}>Proposta dalle nature che Ledgy ha già: Casa e Spesa e supermercato ai loro gruppi, «Risparmi e investimenti» negli Investimenti, prelievi fuori dai consumi, «Devo» e «Ho bisogno» → Altri essenziali, «Voglio» → Sfizi. Si salva solo con «Salva il piano».</p>
    </>
  );
}

function CatLine({ id, name, value, onChange, empty, child = false, warn, note }: { id: string; name: string; value: string; onChange: (v: string) => void; empty: string; child?: boolean; warn: boolean; note?: string }) {
  return (
    <div className="lrow" style={{ cursor: 'default', minHeight: 50, paddingLeft: child ? 40 : 16, gap: 10 }}>
      <span className="grow stack" style={{ minWidth: 0, gap: 0 }}><span style={{ fontSize: child ? 15 : 16, fontWeight: child ? 400 : 600 }}>{name}</span>
        {note && <span className="muted" style={{ fontSize: 12.5 }}>{note}</span>}</span>
      <select className="input" aria-label={`Gruppo di ${name}`} data-cat={id} value={value} onChange={(e) => onChange(e.target.value)}
        style={{ width: 'auto', maxWidth: '52%', minHeight: 38, fontSize: 14, ...(warn ? { borderColor: 'var(--warn)' } : {}) }}>
        <option value="">{empty}</option>
        {TARGET_OPTIONS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
      </select>
    </div>
  );
}

function BaseTab({ off, setOff, accounts, setAccounts, cats }: { off: string[]; setOff: (v: string[]) => void; accounts: Record<string, AllocId>; setAccounts: (v: Record<string, AllocId>) => void; cats: Record<string, CatTarget> }) {
  const store = useStore();
  const income = store.categories.filter((c) => c.kind === 'income');
  const isOff = (id: string, parent: string | null) => off.includes(id) || (!!parent && off.includes(parent));
  const toggle = (id: string, on: boolean) => setOff(on ? off.filter((x) => x !== id) : [...off, id]);
  const allocCats = (g: AllocId) => Object.entries(cats).filter(([, t]) => t === g).map(([id]) => store.catName(id)).filter(Boolean);
  return (
    <>
      <span className="section-title">Cosa conta come reddito</span>
      <div className="list">
        {income.map((c) => {
          const parentOff = !!c.parent_id && off.includes(c.parent_id);
          return (
            <div key={c.id} className="lrow" style={{ cursor: 'default', minHeight: 50, paddingLeft: c.parent_id ? 40 : 16 }}>
              <span className="grow stack" style={{ gap: 1 }}><span>{c.name}</span>
                {parentOff && <span className="muted" style={{ fontSize: 12.5 }}>Fuori perché è fuori la madre</span>}</span>
              <Toggle on={!isOff(c.id, c.parent_id)} label={`${c.name} conta come reddito`} onChange={(on) => { if (!parentOff) toggle(c.id, on); }} />
            </div>
          );
        })}
      </div>
      <p className="muted" style={{ margin: 0, padding: '0 6px', fontSize: 13 }}>Conta l’incasso così come lo registri: se un’entrata è lorda, registra il netto. Ledgy non stima le tasse. Saldi iniziali, correzioni del saldo, giroconti ed entrate senza categoria di entrata non sono mai reddito.</p>
      <span className="section-title">Dove finisce quello che metti via</span>
      <div className="list">
        {store.accounts.map((a) => (
          <div key={a.id} className="lrow" style={{ cursor: 'default', minHeight: 50, gap: 10 }}>
            <span className="grow stack" style={{ gap: 1, minWidth: 0 }}><span>{a.name}</span><span className="muted" style={{ fontSize: 12.5 }}>{a.currency}{a.type === 'savings' ? ' · risparmio' : a.type === 'investment' ? ' · investimento' : ''}</span></span>
            <select className="input" aria-label={`Quota del conto ${a.name}`} value={accounts[a.id] ?? ''} style={{ width: 'auto', maxWidth: '55%', minHeight: 38, fontSize: 14 }}
              onChange={(e) => { const n = { ...accounts }; if (e.target.value) n[a.id] = e.target.value as AllocId; else delete n[a.id]; setAccounts(n); }}>
              <option value="">Conto normale</option>
              <option value="save">Risparmio liquido</option>
              <option value="inv">Investimenti</option>
            </select>
          </div>
        ))}
      </div>
      {(['save', 'inv'] as AllocId[]).map((g) => {
        const accs = store.accounts.filter((a) => accounts[a.id] === g).map((a) => a.name);
        const cs = allocCats(g);
        const ok = accs.length > 0 || cs.length > 0;
        return (
          <div key={g} className="card" style={{ gap: 6, padding: '12px 14px' }}>
            <div className="row between"><span className="row" style={{ gap: 8 }}><span className="lrow-ic" style={{ width: 28, height: 28, background: `${G[g].color}22`, color: G[g].color }}><Icon name={G[g].icon} size={16} /></span><b>{G[g].name}</b></span>
              <span className={`chip ${ok ? 'ok' : 'warn'}`}>{ok ? 'Attivo' : 'Da configurare'}</span></div>
            {ok ? <span style={{ fontSize: 14 }}>{accs.length > 0 && <>Conti: <b>{accs.join(', ')}</b> (giroconti in entrata da conti normali). </>}{cs.length > 0 && <>Categorie: <b>{cs.join(', ')}</b> (spese registrate lì).</>}</span>
              : <span className="muted" style={{ fontSize: 13.5 }}>Scegli qui sopra un conto, o nella scheda Categorie una categoria: finché non lo fai vedrai «Da configurare», non 0 €.</span>}
          </div>
        );
      })}
      <div className="card" style={{ gap: 6, padding: '12px 14px' }}>
        <b style={{ fontSize: 15 }}>Cosa conta</b>
        <span style={{ fontSize: 13.5 }}>✓ Spese nelle categorie scelte (es. «Risparmi e investimenti»), se partono da un conto normale.<br />✓ Giroconti da un conto normale a un conto scelto qui; quelli all’indietro si tolgono.<br />↔ Da Risparmio liquido a Investimenti: passa da una quota all’altra, il totale non cresce.<br />✗ Prelievi, giroconti tra conti normali, operazioni dentro i conti scelti, rivalutazioni e correzioni del saldo.</span>
      </div>
    </>
  );
}

