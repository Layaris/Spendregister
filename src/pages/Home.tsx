import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { api, type Stats, type Tx } from '../api';
import { Icon } from '../icons';
import { BrandMark, BudgetWallet } from '../Brand';
import { setPeriod, usePeriodSpec } from '../period';
import { PeriodSheet, periodArrows } from '../PeriodSheet';
import { useApi, useStore } from '../store';
import { outboxOwner } from '../outbox';
import { ThemePicker } from '../ThemePicker';
import { accountIcon } from '../categoryIcons';
import { TripNow } from '../TripNow';
import { roundMilli } from '../../shared/money';
import { RowIcon, TxRow, CategoryIcon, Loading, Sheet } from '../ui';
import { shiftDay } from '../../shared/time';
import { catLink, displayCurrency, eur, fitSize, formatDayShort, formatMoney, localDay, monthPeriod, pct, periodOf, periodChange, comparison, readStored, countOf, partialTotalNote, svgPath, todayBudget, withArticle, signedPercent } from '../util';
import { BudgetBar, runsFast, share } from '../budgetBar';
import type { BudgetView } from '../../shared/budget';
import { useRecurring } from '../subscriptions';

interface Alert { id: string; kind: 'unusual' | 'duplicate' | 'fees' | 'budget' | 'capture_silent'; days?: number; device?: string; tx?: string; amount?: number; avg?: number; merchant?: string | null; category_id?: string; pct?: number; yearly?: boolean; cards?: Array<{ card: string; total: number }> }
interface Forecast { months: number; spent: number | null; expected_spend?: number; income?: number; expected_income?: number }
interface Insights { alerts: Alert[]; forecast: Forecast | null; week: { from: string; to: string; spent: number; count: number; previous: number; top: Array<{ category_id: string | null; total: number }>; missing_fx?: number; previous_missing_fx?: number } | null }

/** Di chi sono le commissioni del mese: anche quelle senza carta, se no l'elenco non faceva il totale scritto sopra. */
export function feesText(a: Pick<Alert, 'amount' | 'cards'>): string {
  const cards = a.cards ?? [];
  const rest = (a.amount ?? 0) - cards.reduce((sum, c) => sum + c.total, 0);
  if (!cards.length) return 'Tocca per vederle una per una';
  return [...cards, ...(rest >= 10 ? [{ card: 'Senza carta', total: rest }] : [])].map((c) => `${c.card} ${eur(c.total)}`).join(' · ');
}

/** Titolo, testo e link di un avviso (importi nella valuta di visualizzazione). */
function alertText(a: Alert, catName: (id: string | null | undefined) => string): { title: string; text: string; href: string } {
  if (a.kind === 'unusual') return { title: `Spesa insolita: ${a.merchant}`, text: `${eur(a.amount ?? 0)}, di solito circa ${eur(a.avg ?? 0)}`, href: `#/m/${a.tx}` };
  if (a.kind === 'duplicate') return { title: `Possibile doppione${a.merchant ? `: ${a.merchant}` : ''}`, text: `Due movimenti da ${eur(a.amount ?? 0)} a meno di un’ora. Se è lo stesso, eliminane uno.`, href: `#/m/${a.tx}` };
  if (a.kind === 'capture_silent') return { title: `Nessuna spesa dal telefono da ${a.days} giorni`, text: `${a.device ?? 'Il telefono'} non manda notifiche: controlla la batteria, i permessi o il comando. Se non hai speso con la carta, ignora.`, href: '#/cattura' };
  if (a.kind === 'fees') return { title: `Commissioni bancarie: ${eur(a.amount ?? 0)} questo mese`, text: feesText(a), href: a.category_id ? `#${catLink(a.category_id, `${a.id.slice(5)}-01`, shiftDay(localDay(), 1), 'expense')}` : '#/statistiche/spese' };
  const name = a.category_id === '*' ? 'Budget del mese' : `Budget ${a.yearly ? 'annuale ' : ''}${catName(a.category_id)}`;
  const left = a.amount ?? 0;
  return { title: `${name}: ${(a.pct ?? 0) >= 100 ? 'superato' : left <= 0 ? 'finito' : withArticle('al', `${a.pct}%`)}`, text: left >= 0 ? `Ti restano ${eur(left)}` : `Sei oltre di ${eur(-left)}`, href: '#/budget' };
}

/** Schede della Home: si accendono, si spengono e si riordinano (Personalizza). */
export const HOME_WIDGETS: Array<[string, string]> = [
  ['balance', 'Saldo totale dei conti'], ['hero', 'Budget mensile'], ['alerts', 'Avvisi'], ['week', 'La tua settimana'], ['budget', 'Budget per categoria'], ['review', 'Da rivedere'], ['recurring', 'Abbonamenti in arrivo'], ['forecast', 'Previsione a fine mese'], ['accounts', 'Conti'],
  ['cashflow', 'Entrate e uscite'], ['top', 'Spese principali'], ['cards', 'Spesa per carta'], ['recent', 'Ultimi movimenti'],
];
// Più corta dal 22 dic 2026 (G5): prima ciò che chiede una scelta; la spesa per carta si accende in Personalizza.
// Vale solo per chi non ha mai salvato una disposizione.
export const DEFAULT_HOME = ['balance', 'review', 'hero', 'budget', 'accounts', 'cashflow', 'alerts', 'recurring', 'forecast', 'week', 'top', 'recent'];
/** Le prime schede del mockup: chi aveva una disposizione salvata le riceve una volta in cima (layoutV3). */
const MOCKUP_TOP = ['balance', 'hero', 'accounts', 'cashflow', 'forecast'];

/** Titolo di un riquadro: icona, nome e (a destra) un dato o un link. */
function CardTitle({ icon, title, right }: { icon: string; title: ReactNode; right?: ReactNode }) {
  return (
    <div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}>
      <div className="ctitle"><Icon name={icon} size={23} /><h2 className="h2">{title}</h2></div>
      {right}
    </div>
  );
}

const CURRENT_LABEL: Record<string, string> = {
  day: 'Speso oggi', week: 'Speso questa settimana', month: 'Speso questo mese', year: 'Speso quest’anno', ytd: 'Speso da inizio anno', since: 'Speso nel periodo', custom: 'Speso nel periodo',
};

export function Home() {
  const homeRef = useRef<HTMLDivElement>(null);
  // Il fondo Navy segue il bordo effettivo del saldo, anche con testi più grandi.
  useEffect(() => {
    const home = homeRef.current;
    if (!home) return;
    const measure = () => {
      const edge = home.querySelector('[data-widget="balance"]') ?? home.querySelector('.home-head');
      if (edge) document.documentElement.style.setProperty('--home-sky-height', `${edge.getBoundingClientRect().bottom + window.scrollY + 5}px`);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(home);
    window.addEventListener('resize', measure);
    measure();
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); document.documentElement.style.removeProperty('--home-sky-height'); };
  }, []);
  const store = useStore();
  const spec = usePeriodSpec();
  const [picker, setPicker] = useState(false);
  const [customize, setCustomize] = useState(false);
  const [showAlerts, setShowAlerts] = useState(false);
  const known = new Set(HOME_WIDGETS.map(([k]) => k));
  const layout = (store.settings.home_layout ?? DEFAULT_HOME).filter((k) => known.has(k));
  const on = (k: string) => layout.includes(k);
  const period = periodOf(spec);
  const today = localDay();
  const stats = useApi<Stats>(`/stats?from=${period.from}&to=${period.to}&today=${today}`, [store.review_count]);
  const balance = useApi<{ series: Array<{ day: string; balance: number }> }>(on('balance') ? `/stats/balance?days=30&scope=active&today=${today}` : null, [store.review_count]);
  // Una volta sola per account: chi aveva una disposizione salvata prima delle schede del mockup le riceve in cima.
  // La versione è nell'account (`home_layout_v`, caso 145): un telefono nuovo non rimette il saldo a chi l'ha nascosto altrove.
  useEffect(() => {
    let done = false;
    try { done = localStorage.getItem('ledgy-home-v3') === '1'; } catch { /* niente */ }
    const saved = store.settings.home_layout;
    if (done || !store.loaded || !saved || (store.settings.home_layout_v ?? 0) >= 3) return;
    try { localStorage.setItem('ledgy-home-v3', '1'); } catch { /* niente */ }
    // Il server segna la versione 3 a ogni disposizione salvata, anche quando non cambia niente qui.
    const present = MOCKUP_TOP.filter((k) => saved.includes(k));
    const next = present.every((k, i) => saved[i] === k) ? saved : [...MOCKUP_TOP, ...saved.filter((k) => !MOCKUP_TOP.includes(k))];
    api('/settings', { method: 'PUT', json: { home_layout: next } }).then(() => store.refresh()).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.loaded]);
  // Saldo di tutti i conti: la somma dei saldi mostrati in "Conti", ciascuno al cambio di oggi.
  const total = store.accounts.reduce((sum, a) => sum + (a.balance_eur ?? 0), 0);
  const budget = useApi<BudgetView>(on('budget') || on('hero') ? `/budgets?today=${today}` : null, [store.review_count]);
  const recurring = useRecurring(on('recurring'));
  const insights = useApi<Insights>(`/insights?today=${today}`, [store.review_count]);
  // Avvisi chiusi con la X: nell'account (`dismissed_alerts`, il server non li manda più a nessun telefono). Il browser
  // tiene una copia per profilo (caso 143) solo finché il server non li ha: senza rete, o chiusi prima di questa versione,
  // partono alla prossima apertura. Prima stavano solo qui e tornavano (app sulla Home e Safari separati, memoria piena).
  const dismissKey = `ledgy-dismissed:${outboxOwner() ?? 'ospite'}`;
  const [localDismissed, setLocalDismissed] = useState<string[]>(() => readStored<string[]>('local', dismissKey, []));
  const serverDismissed = store.settings.dismissed_alerts;
  const dismissed = new Set([...(serverDismissed ?? []), ...localDismissed]);
  const sendDismissed = (ids: string[]) =>
    api('/settings', { method: 'PUT', json: { dismiss_alerts: ids } }).then(() => store.refresh()).catch(() => { /* resta nel browser e riparte */ });
  const dismiss = (id: string) => {
    const next = [...localDismissed.filter((k) => k !== id), id].slice(-200);
    setLocalDismissed(next);
    try { localStorage.setItem(dismissKey, JSON.stringify(next)); } catch { /* ignora: c'è il server */ }
  };
  // Chiusi qui ma non ancora nell'account (appena toccata la X, o senza rete): si mandano subito, altrimenti alla prossima apertura.
  const unsent = serverDismissed ? localDismissed.filter((k) => !serverDismissed.includes(k)).slice(-50) : [];
  const unsentKey = unsent.join('|');
  useEffect(() => {
    if (unsent.length) void sendDismissed(unsent);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unsentKey]);
  // Già nell'account: la copia del browser non serve più. Se restasse, dopo un ripristino del backup la Home la
  // rimanderebbe e l'avviso del file sparirebbe di nuovo (caso 323).
  const serverKey = serverDismissed ? serverDismissed.join('|') : null;
  useEffect(() => {
    if (!serverDismissed) return;
    const left = localDismissed.filter((k) => !serverDismissed.includes(k));
    if (left.length === localDismissed.length) return;
    setLocalDismissed(left);
    try { if (left.length) localStorage.setItem(dismissKey, JSON.stringify(left)); else localStorage.removeItem(dismissKey); } catch { /* ignora */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverKey, localDismissed.join('|')]);
  const alertList = insights.data?.alerts.filter((a) => !dismissed.has(a.id)) ?? [];
  const alertCount = alertList.length;
  const recent = useApi<{ items: Tx[] }>('/transactions?limit=3', [store.review_count]);

  const s = stats.data?.from === period.from && stats.data.to === period.to ? stats.data : null;
  // Percentuale solo se il periodo prima non era quasi vuoto e la differenza non è assurda (+56279% non dice niente).
  // Con il periodo in corso si confrontano gli stessi giorni (F1): 22 giorni contro 22, non contro un mese intero.
  const cmp = s ? comparison(s, today) : null;
  const diff = cmp ? periodChange(cmp.now.spent, cmp.before.spent) : null;
  const ongoing = s != null && period.from <= today && today < period.to;
  const daysLeft = ongoing ? s.days.total - s.days.elapsed + 1 : 0;
  const current = spec.offset === 0 && spec.kind !== 'custom';
  const spentLabel = current ? CURRENT_LABEL[spec.kind] : 'Speso nel periodo';
  const endWord = spec.kind === 'month' ? 'mese' : spec.kind === 'year' || spec.kind === 'ytd' ? 'anno' : spec.kind === 'week' ? 'settimana' : 'periodo';
  const sub = !s || spec.kind === 'day' ? '' : today < period.from ? 'Deve ancora iniziare'
    : spec.kind === 'ytd' || spec.kind === 'since' ? countOf(s.days.elapsed, 'giorno', 'giorni') : ongoing ? (daysLeft === 1 ? 'Ultimo giorno' : `Mancano ${daysLeft} giorni`) : `${countOf(s.days.total, 'giorno', 'giorni')} · concluso`;
  // Nome concreto del periodo (la scheda sotto dice già "questo mese").
  const year = Number(period.from.slice(0, 4));
  const title = spec.kind === 'month' ? monthPeriod(spec.offset).label : spec.kind === 'year' ? String(year) : spec.kind === 'ytd' ? `Da inizio ${year}` : period.label;

  const widgets: Record<string, ReactNode> = {
    hero: (() => {
      const monthNow = spec.kind === 'month' && spec.offset === 0;
      const bud = monthNow ? budget.data?.total ?? null : null;
      // Nel periodo in corso «speso finora» è fino a oggi: le spese con data futura non sono ancora fatte (caso 28).
      const spent = (ongoing ? s?.spent_to_date : s?.spent) ?? 0;
      const perDay = s && s.days.elapsed ? Math.round(spent / s.days.elapsed) : 0;
      const dayPct = s && ongoing ? (s.days.elapsed / s.days.total) * 100 : undefined;
      const C = 2 * Math.PI * 42;
      const ring = (pct: number, color: string, big: string, small: string) => (
        <svg className="budget-ring" width="100" height="100" viewBox="0 0 100 100" aria-hidden="true" style={{ flexShrink: 0 }}>
          <circle cx="50" cy="50" r="42" fill="none" stroke="var(--ring-track)" strokeWidth="9" />
          <circle cx="50" cy="50" r="42" fill="none" stroke={color} strokeWidth="9" strokeLinecap="round"
            strokeDasharray={C} strokeDashoffset={C * (1 - Math.max(0, Math.min(pct, 100)) / 100)} transform="rotate(-90 50 50)" />
          <text x="50" y="52" textAnchor="middle" style={{ fontFamily: 'var(--f-display)' }} fontWeight="700" fontSize="22" fill="var(--ink)">{big}</text>
          <text x="50" y="68" textAnchor="middle" style={{ fontFamily: 'var(--f-body)' }} fontSize="10.5" fill="var(--muted)">{small}</text>
        </svg>
      );
      const stat = (label: string, value: string, color?: string) => (
        <div><span>{label}</span><b className="money" style={{ color, fontSize: fitSize(value, 17) }}>{value}</b></div>
      );
      if (bud) {
        const pct = Math.round((bud.spent / Math.max(bud.amount, 1)) * 100);
        const spentToday = s?.daily.find((d) => d.day === localDay())?.spent ?? 0;
        const today = s && dayPct != null && bud.left > 0 ? todayBudget(bud.left, spentToday, s.days.elapsed, s.days.total) : null;
        return (
          <a href="#/budget" className="card hero-card" style={{ textDecoration: 'none', color: 'inherit', gap: 12 }}>
            <div className="bud-top" style={{ flexWrap: 'wrap' }}>
              <div className="ctitle"><BudgetWallet /><h2 className="h2">Budget mensile</h2></div>
              <Icon name="next" size={18} />
            </div>
            <div className="ld-budget">
              {today && <div className="hero-today">
                <span>{today.left < 0 ? 'Oggi sei oltre di' : 'Oggi puoi ancora spendere'}</span>
                <b className="money" style={{ color: today.left < 0 ? 'var(--neg)' : 'var(--pos)', fontSize: fitSize(eur(Math.abs(today.left)), 26) }}>{eur(Math.abs(today.left))}</b>
                <small className="muted money">speso oggi {eur(spentToday)} su {eur(today.quota)}</small>
              </div>}
              {stat(bud.left<0?'Oltre il budget':'Restano nel mese',eur(Math.abs(bud.left)),bud.left<0?'var(--neg)':undefined)}
            </div>
            <div className="ld-pace">
              <div className="row between"><span>Spesi <b className="money">{eur(bud.spent)}</b> su <b className="money">{eur(bud.amount)}</b></span>
                {bud.amount>0 && !store.discreet && <b>{pct}%</b>}</div>
              {bud.amount>0 && !store.discreet && <BudgetBar spent={Math.max(0, bud.spent)} amount={bud.amount} dayPct={dayPct} />}
              {s && dayPct != null && <small className="muted">{bud.amount > 0 && !store.discreet && dayPct < 100 ? 'Il segno è oggi: giorno' : 'Giorno'} {s.days.elapsed} di {s.days.total}</small>}
            </div>
            {!!bud.rollover?.carried && <small className="muted money">Base {eur(bud.rollover.base)} · Riporto {eur(bud.rollover.carried,true)}</small>}
            {!!(budget.data?.missing_fx || bud.base_missing || bud.rollover?.missing_before) && <small className="neg">Residuo parziale · cambi mancanti</small>}
          </a>
        );
      }
      // Senza budget (o per un periodo diverso dal mese in corso): la spesa del periodo, con gli stessi elementi.
      return (
        <section className="card hero-card" style={{ gap: 12 }}>
          <CardTitle icon="wallet" title={monthNow ? 'Spesa del mese' : spentLabel}
            right={diff != null ? <span className={`chip ${diff > 0 ? 'warn' : 'ok'}`} title={`Prima: ${eur(cmp!.before.spent)}`}>{signedPercent(diff)} su {cmp!.span}</span> : undefined} />
          <div className="bud-body">
            {ring(dayPct ?? 100, 'var(--accent)', s ? `${s.days.elapsed}/${s.days.total}` : '…', 'giorni')}
            <div className="grow stack" style={{ gap: 10, minWidth: 0 }}>
              <div className="bstats">
                {stat(ongoing ? 'Speso finora' : 'Speso', s ? eur(spent) : '…')}
                {stat('Al giorno', s ? eur(perDay) : '…')}
              </div>
              {s && ongoing && daysLeft > 1 && <span className="muted" style={{ fontSize: 13 }}>Previsti <b className="num money" style={{ color: 'var(--ink)' }}>{eur(s.forecast)}</b> a fine {endWord}</span>}
              {monthNow && budget.data && <a href="#/budget" style={{ fontSize: 14, fontWeight: 600, textDecoration: 'none' }}>Imposta un budget mensile<Icon name="next" size={13} /></a>}
            </div>
          </div>
        </section>
      );
    })(),
    // Solo sul mese in corso: i budget sono mensili e sotto l'intestazione di un altro periodo («Agosto 2026») si
    // leggevano come i suoi, mentre sono sempre quelli di questo mese (audit del 12 dic 2026, secondo giro).
    budget: !budget.data || !(spec.kind === 'month' && spec.offset === 0) ? null : on('hero') ? (budget.data.total && budget.data.categories.length ? (
      <a href="#/budget" className="card" style={{ textDecoration: 'none', color: 'inherit', gap: 10 }}>
        <CardTitle icon="piggy" title="Budget per categoria" right={<Icon name="next" size={18} />} />
        {(() => {
          // Solo la categoria più avanti: le altre sono una riga di testo, il dettaglio sta in Budget (G5).
          const rest = budget.data.rest;
          const list = [...budget.data.categories.map((x) => ({ ...x, name: store.catName(x.category_id) })),
            ...(rest && rest.amount > 0 ? [{ name: 'Tutto il resto', amount: rest.amount, spent: rest.amount - rest.left, left: rest.left }] : [])]
            .sort((x, y) => share(y.spent, y.amount) - share(x.spent, x.amount));
          const c = list[0];
          const pace = (budget.data.days.elapsed / budget.data.days.total) * 100;
          const fast = list.slice(1).filter((x) => runsFast(x, pace)).length;
          const calm = list.length - 1 - fast;
          return (
            <>
              <div className="stack" style={{ gap: 4 }}>
                <span className="row between" style={{ fontSize: 14.5, gap: 10 }}>
                  <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.name}</span>
                  <b className="num money" style={{ color: c.left < 0 ? 'var(--neg)' : undefined, flex: '0 0 auto' }}>
                    {c.left < 0 ? `oltre di ${eur(-c.left)}` : `restano ${eur(c.left)}`}
                  </b>
                </span>
                <BudgetBar spent={c.spent} amount={c.amount} dayPct={pace} height={6} />
                <span className="muted num money" style={{ fontSize: 12.5 }}>{eur(c.spent)} di {eur(c.amount)}</span>
              </div>
              {list.length > 1 && <span className="muted" style={{ fontSize: 13 }}>
                {fast > 0 && <b style={{ color: 'var(--warn)' }}>{fast === 1 ? 'Un’altra corre più del mese' : `Altre ${fast} corrono più del mese`}</b>}
                {fast > 0 && calm > 0 && ' · '}
                {calm > 0 && (fast > 0 ? `${calm} in linea` : calm === 1 ? 'L’altra è in linea con il mese' : `Le altre ${calm} sono in linea con il mese`)}
              </span>}
            </>
          );
        })()}
      </a>
    ) : null) : !budget.data.total ? (
      <a href="#/budget" className="card" style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: '14px 16px', textDecoration: 'none', color: 'inherit' }}>
        <RowIcon name="wallet" />
        <span className="grow stack" style={{ gap: 2 }}><b>Imposta un budget mensile</b><span className="muted" style={{ fontSize: 13 }}>Un tetto per il mese e, se vuoi, per alcune categorie</span></span>
        <Icon name="next" size={18} />
      </a>
    ) : (
      <a href="#/budget" className="card" style={{ textDecoration: 'none', color: 'inherit', gap: 10 }}>
        <div className="row between">
          <div className="ctitle"><Icon name="piggy" size={23} /><h2 className="h2">Budget del mese</h2></div>
          <span className="num money" style={{ fontWeight: 700, color: budget.data.total.left < 0 ? 'var(--neg)' : 'var(--accent)' }}>
            {budget.data.total.left < 0 ? `${eur(-budget.data.total.left)} oltre` : `${eur(budget.data.total.left)} liberi`}
          </span>
        </div>
        <BudgetBar spent={budget.data.total.spent} amount={budget.data.total.amount} dayPct={(budget.data.days.elapsed / budget.data.days.total) * 100} />
        <span className="muted" style={{ fontSize: 13 }}>
          {eur(budget.data.total.spent)} di {eur(budget.data.total.amount)}{budget.data.total.left > 0 ? ` · ${eur(budget.data.total.per_day)} al giorno` : ''}
        </span>
        {budget.data.categories.slice(0, 3).map((c) => (
          <div key={c.category_id} className="stack" style={{ gap: 5 }}>
            <span className="row between" style={{ fontSize: 14 }}><span>{store.catName(c.category_id)}</span><span className="num money" style={{ fontSize: fitSize(`${eur(c.spent)} di ${eur(c.amount)}`, 14) }}><b style={{ color: c.left < 0 ? 'var(--neg)' : undefined }}>{eur(c.spent)}</b> <span className="muted">di {eur(c.amount)}</span></span></span>
            <BudgetBar spent={c.spent} amount={c.amount} height={6} />
          </div>
        ))}
      </a>
    ),
    alerts: (() => {
      // Il budget superato è già scritto nella sua scheda: qui resta solo ciò che non si vede altrove. Nella campanella ci
      // sono tutti (quarto giro, proposta 27).
      const thisMonth = spec.kind === 'month' && spec.offset === 0;
      const list = alertList.filter((a) => !(a.kind === 'budget' && !a.yearly && thisMonth && on(a.category_id === '*' ? 'hero' : 'budget')));
      if (!list.length) return null;
      return (
        <section className="card warn" style={{ gap: 10 }}>
          <CardTitle icon="bell" title="Avvisi" />
          {list.slice(0, 4).map((a) => {
            const t = alertText(a, store.catName);
            return (
              <div key={a.id} className="row" style={{ alignItems: 'flex-start', gap: 10 }}>
                <span className="lrow-ic" style={{ background: 'var(--warn-soft)', color: 'var(--warn)', flexShrink: 0 }}><Icon name="warn" size={18} /></span>
                <a href={t.href} className="grow stack" style={{ gap: 2, textDecoration: 'none', color: 'inherit', minWidth: 0 }}>
                  <b style={{ fontSize: 15 }}>{t.title}</b><span className="muted" style={{ fontSize: 13 }}>{t.text}</span>
                </a>
                <button className="iconbtn" style={{ width: 32, height: 32 }} aria-label={`Nascondi: ${t.title}`} onClick={() => dismiss(a.id)}><Icon name="close" size={14} /></button>
              </div>
            );
          })}
        </section>
      );
    })(),
    week: insights.data?.week ? (() => {
      const w = insights.data.week;
      // Confronto solo se ha senso: settimana prima non quasi vuota e differenza non assurda. Con spese senza cambio
      // i totali sono incompleti: niente percentuale (audit del 10 dic, D30: «−100%» con una spesa in dollari).
      const missing = (w.missing_fx ?? 0) + (w.previous_missing_fx ?? 0);
      const raw = !missing && w.previous >= 10_000 ? Math.round(((w.spent - w.previous) / w.previous) * 100) : null;
      const d = raw != null && Math.abs(raw) <= 300 ? raw : null;
      return (
        <section className="card">
          <CardTitle icon="calendar" title="La tua settimana" right={<span className="muted" style={{ fontSize: 13 }}>{formatDayShort(w.from)} – {formatDayShort(w.to)}</span>} />
          <div className="row between" style={{ alignItems: 'flex-end' }}>
            <span className="num money" style={{ font: `700 ${fitSize(eur(w.spent), 26)}px var(--f-display)` }}>{eur(w.spent)}</span>
            {d != null && <span className={`chip ${d > 0 ? 'warn' : 'ok'}`}>{signedPercent(d)} sulla settimana prima</span>}
          </div>
          {w.missing_fx ? <span className="muted" style={{ fontSize: 12.5 }}>{countOf(w.missing_fx, 'spesa senza cambio non contata', 'spese senza cambio non contate')}</span> : null}
          {w.top.map((c) => <div key={c.category_id ?? 'none'} className="row between" style={{ fontSize: 14 }}><span>{store.catName(c.category_id)}</span><b className="num money">{eur(c.total)}</b></div>)}
        </section>
      );
    })() : null,
    // Senza i conti il saldo a fine mese sarebbe un altro numero: la scheda li aspetta.
    forecast: store.loaded && insights.data?.forecast && insights.data.forecast.spent != null ? (() => {
      const f = insights.data.forecast as { months: number; spent: number; expected_spend: number; income: number; expected_income: number; after_today?: number };
      // Dal saldo di oggi: i movimenti con una data dopo oggi (anche del mese prossimo) sono nei saldi dei conti ma non
      // nella previsione, che conta solo fino a oggi (audit del 10 dic, D29).
      const end = total - (f.after_today ?? 0) + (f.expected_income - f.income) - (f.expected_spend - f.spent);
      const month = monthPeriod(0).label.split(' ')[0].toLowerCase();
      return (
        <section className="card" style={{ gap: 6 }}>
          <CardTitle icon="days" title={`Come finirà ${month}`} />
          <div>
            <div className="frow"><Icon name="moneybag" size={21} /><span>Spese previste</span><b className="num money" style={{ fontSize: fitSize(eur(f.expected_spend), 16) }}>{eur(f.expected_spend)}</b></div>
            <div className="frow"><Icon name="income" size={21} /><span>Entrate previste</span><b className="num money pos" style={{ fontSize: fitSize(eur(f.expected_income), 16) }}>{eur(f.expected_income)}</b></div>
            <div className="frow"><Icon name="growth" size={21} /><b style={{ fontSize: 15 }}>Saldo a fine mese</b><b className={`num money ${end < 0 ? 'neg' : ''}`} style={{ fontSize: fitSize(eur(end), 16) }}>{eur(end)}</b></div>
          </div>
          <span className="muted" style={{ fontSize: 12.5 }}>{f.months === 1 ? 'Dalla media dell’ultimo mese' : `Dalla media degli ultimi ${f.months} mesi`} · finora <span className="money">{eur(f.spent)}</span> di spese e <span className="money">{eur(f.income)}</span> di entrate</span>
        </section>
      );
    })() : null,
    recurring: (() => {
      const r = recurring.data;
      if (!r) return null;
      const week = localDay(new Date(Date.now() + 7 * 86400_000));
      const soon = r.confirmed.filter((c) => c.next_date && c.next_date <= week);
      const s = r.suggestions[0];
      const checks = r.checks ?? [];
      if (!s && !soon.length && !checks.length) return null;
      return (
        <section className="card">
          <CardTitle icon="repeat" title="Abbonamenti" right={<a href="#/ricorrenti" style={{ fontSize: 14, fontWeight: 600, textDecoration: 'none' }}>Tutti</a>} />
          {checks.length > 0 && (
            <a href="#/ricorrenti" className="chip warn" style={{ textDecoration: 'none' }}>
              {checks.length === 1 ? `È il rinnovo di ${checks[0].merchant}?` : `${checks.length} pagamenti da controllare`}
            </a>
          )}
          {soon.map((c) => (
            <div key={c.id} className="row between" style={{ fontSize: 14 }}>
              <span>{c.merchant} <span className="muted">· {c.state === 'late' || (!c.state && c.next_date! < localDay()) ? 'in ritardo' : c.next_date! <= localDay() ? 'da pagare' : formatDayShort(c.next_date!)}</span></span>
              <b className="num money">{eur(-c.amount_eur)}</b>
            </div>
          ))}
          {s && <a href="#/ricorrenti" className="muted" style={{ fontSize: 13.5 }}>{r.suggestions.length === 1 ? `${s.merchant} sembra un abbonamento` : `${r.suggestions.length} spese sembrano abbonamenti`}<Icon name="next" size={13} /></a>}
        </section>
      );
    })(),
    // Una riga sola: le scelte rapide stanno in Da rivedere (F2) e qui la scheda mangiava mezza schermata (G5).
    review: store.review_count > 0 ? (
      <a href="#/rivedere" className="card warn review-line">
        <Icon name="inbox" size={20} /><b className="grow">{store.review_count === 1 ? '1 movimento da rivedere' : `${store.review_count} movimenti da rivedere`}</b><Icon name="next" size={16} />
      </a>
    ) : null,
    // Saldo nativo accanto al controvalore. Il totale resta disponibile anche con il grafico nascosto.
    accounts: store.accounts.length > 0 ? (
      <div className="card ld-accounts">
        <div className="row between" >
          <h2 className="h2" style={{ margin: 0 }}>Conti</h2>
          <a href="#/altro/conti" className="row" style={{ gap: 4, textDecoration: 'none', color: 'var(--muted)', fontSize: 14 }}>
            {!on('balance') && <>Totale <b className={`num money ${total < 0 ? 'neg' : ''}`} style={{ color: total < 0 ? undefined : 'var(--ink)', fontSize: fitSize(eur(total), 16) }}>{eur(total)}</b></>}{on('balance') && 'Vedi tutti'}<Icon name="next" size={16} />
          </a>
        </div>
        {!on('balance') && partialTotalNote(store.accounts) && <small className="muted">{partialTotalNote(store.accounts)}</small>}
        <div className="accounts ld-account-list">
          {store.accounts.map((a) => (
            <a key={a.id} href={`#/conto/${encodeURIComponent(a.id)}`} className="tile" style={a.color ? { '--tile-tint': `${a.color}1f`, '--tile-ink': a.color } as CSSProperties : undefined}>
              <Icon name={accountIcon(a)} size={22} />
              <span className="grow">{a.name}</span>
              {a.currency!==displayCurrency() && <small className="money">{formatMoney(a.balance,a.currency)}</small>}
              <b className="money">{a.currency===displayCurrency()?formatMoney(a.balance,a.currency):a.balance_eur==null?'Senza cambio':eur(a.balance_eur)}</b>
            </a>
          ))}
        </div>
      </div>
    ) : null,
    cashflow: s ? (
      <a href="#/statistiche/flusso" className="card" style={{ textDecoration: 'none', color: 'inherit' }}>
        <CardTitle icon="inout" title="Entrate e uscite"
          right={<span className={`chip ${s.income - s.spent >= 0 ? 'pos' : 'neg'}`}>Netto <span className="num money">{eur(s.income - s.spent, true)}</span></span>} />
        {([['Entrate', s.income, 'var(--income-bar)'], ['Uscite', s.spent, 'var(--out)']] as Array<[string, number, string]>).map(([label, v, color]) => (
          <div key={label} className="iorow">
            <span>{label}</span>
            <div className="bar" style={{visibility:store.discreet?'hidden':undefined}}><div style={{ width: `${Math.max(0, (v / Math.max(s.income, s.spent, 1)) * 100)}%`, background: color }} /></div>
            <b className="num money" style={{ fontSize: fitSize(eur(v), 15) }}>{eur(v)}</b>
          </div>
        ))}
      </a>
    ) : null,
    balance: store.accounts.length > 0 ? <BalanceCard series={balance.data?.series ?? []} total={total} note={partialTotalNote(store.accounts)} /> : null,
    top: s && s.by_category.length > 0 ? (
      <section className="card">
        <a href="#/statistiche/spese" className="row between" style={{ textDecoration: 'none', color: 'inherit' }} aria-label="Apri tutte le spese per categoria">
          <div className="ctitle"><Icon name="stats" size={23} /><h2 className="h2">Spese principali</h2></div>
          <span className="row" style={{ gap: 2, color: 'var(--accent-deep)', fontSize: 14, fontWeight: 600 }}>Tutte <Icon name="next" size={16} /></span>
        </a>
        {s.by_category.slice(0, 4).map((c) => (
          <a key={c.category_id ?? 'none'} href={`#${catLink(c.category_id, period.from, period.to, 'expense')}`} className="stack" style={{ gap: 6, textDecoration: 'none', color: 'inherit' }}>
            <div className="row between" style={{ fontSize: 14 }}>
              <span className="row" style={{ gap: 9 }}><CategoryIcon id={c.category_id} size={28} />{store.catName(c.category_id)}</span>
              <span className="num money" style={{ fontWeight: 600 }}>{eur(c.total)}</span>
            </div>
            <div className="bar"><div style={{ width: `${pct(c.total, s.by_category[0].total)}%`, background: store.cat(c.category_id)?.color ?? 'var(--muted)' }} /></div>
          </a>
        ))}
      </section>
    ) : null,
    cards: s && s.by_card.some((x) => x.card) ? (
      <a href="#/carte" className="card" style={{ textDecoration: 'none', color: 'inherit' }}>
        <CardTitle icon="card" title="Spesa per carta" right={<Icon name="next" size={18} />} />
        <span className="muted" style={{ fontSize: 13, marginTop: -6 }}>Le stesse spese del totale, divise per carta.</span>
        {s.by_card.slice(0, 5).map((x) => (
          <div key={x.card ?? 'none'} className="stack" style={{ gap: 6 }}>
            <span className="row between" style={{ fontSize: 14 }}>
              <span>{x.card ?? <span className="muted">Senza carta</span>}</span>
              <span className="num money" style={{ fontWeight: 600 }}>{eur(x.total)} <span className="muted" style={{ fontWeight: 400 }}>· {pct(x.total, s.spent)}%</span></span>
            </span>
            <div className="bar"><div style={{ width: `${pct(x.total, s.spent)}%`, background: x.card ? 'var(--accent)' : 'var(--line)' }} /></div>
          </div>
        ))}
      </a>
    ) : null,
    recent: (
      <section className="card">
        <CardTitle icon="list" title="Ultimi movimenti" right={<a href="#/movimenti" style={{ fontSize: 14, fontWeight: 600, textDecoration: 'none' }}>Tutti</a>} />
        {!recent.data ? <Loading error={recent.error} /> : recent.data.items.length ? <div className="movement-list home-recent">{recent.data.items.map((t) => <TxRow key={t.id} t={t} inMovements day />)}</div> : (
          <p className="empty" style={{ padding: 8 }}>Nessun movimento. Aggiungine uno con + oppure collega un telefono.</p>
        )}
      </section>
    ),
  };

  return (
    <div ref={homeRef} className={`home stack ${store.discreet ? 'discreet' : ''}`}>
      <div className="home-head">
        <span className="logo" aria-hidden="true"><BrandMark /></span>
        <span className="vdiv" aria-hidden="true" />
        <div className="periodpill">
          <button className="iconbtn" aria-label="Periodo precedente" disabled={!periodArrows(spec.kind)} onClick={() => setPeriod({ ...spec, offset: spec.offset - 1 })}><Icon name="back" size={18} /></button>
          <button className="periodpill-label" onClick={() => setPicker(true)} aria-haspopup="dialog" aria-label={`Periodo: ${title}. Tocca per scegliere mese, anno o date`}>
            <span className="periodpill-title">{title}<Icon name="down" size={13} /></span>
            {sub && <span className="periodpill-sub">{sub}</span>}
          </button>
          <button className="iconbtn" aria-label="Periodo successivo" onClick={() => setPeriod({ ...spec, offset: spec.offset + 1 })} disabled={!periodArrows(spec.kind) || spec.offset >= 0}><Icon name="next" size={18} /></button>
        </div>
        <button className="head-btn" aria-label={alertCount ? `Avvisi: ${alertCount}` : 'Avvisi'} onClick={() => setShowAlerts(true)}><Icon name="bell" size={20} />{alertCount > 0 && <span className="ping">{alertCount > 99 ? '99+' : alertCount}</span>}</button>
        <a className="head-btn opt" href="#/altro" aria-label="Account e impostazioni"><Icon name="user" size={20} /></a>
        <button className="head-btn" aria-label="Personalizza la Home" onClick={() => setCustomize(true)}><Icon name="rules" size={20} /></button>
      </div>

      {!store.account.email && (
        <a href="#/account/crea" className="card" style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: '12px 14px', textDecoration: 'none', color: 'inherit' }}>
          <span className="grow" style={{ fontSize: 14 }}>Stai usando Ledgy senza account. <b>Crea un account</b> per non perdere i dati.</span>
          <Icon name="next" size={18} />
        </a>
      )}

      {spec.offset === 0 && spec.kind !== 'custom' && store.settings.features?.trip_home !== false && <TripNow />}

      {layout.map((k) => widgets[k] ? <div key={k} className="widget stack" data-widget={k}>{widgets[k]}</div> : null)}

      {picker && <PeriodSheet onClose={() => setPicker(false)} />}
      {customize && <CustomizeHome layout={layout} onClose={() => setCustomize(false)} />}
      {showAlerts && (
        <Sheet title="Avvisi" onClose={() => setShowAlerts(false)}>
            {!alertList.length ? <p className="muted" style={{ margin: 0 }}>Nessun avviso. Spese insolite, doppioni, commissioni e budget quasi finito compaiono qui.</p> : alertList.map((a) => {
              const t = alertText(a, store.catName);
              return (
                <div key={a.id} className="row" style={{ alignItems: 'flex-start', gap: 10 }}>
                  <span className="lrow-ic" style={{ background: 'var(--warn-soft)', color: 'var(--warn)', flexShrink: 0 }}><Icon name="warn" size={18} /></span>
                  <a href={t.href} onClick={() => setShowAlerts(false)} className="grow stack" style={{ gap: 2, textDecoration: 'none', color: 'inherit', minWidth: 0 }}>
                    <b style={{ fontSize: 15 }}>{t.title}</b><span className="muted" style={{ fontSize: 13 }}>{t.text}</span>
                  </a>
                  <button className="iconbtn" style={{ width: 32, height: 32 }} aria-label={`Nascondi: ${t.title}`} onClick={() => dismiss(a.id)}><Icon name="close" size={14} /></button>
                </div>
              );
            })}
        </Sheet>
      )}
    </div>
  );
}

/** Pannello "Personalizza": accendi, spegni e sposta le schede della Home. Si salva nell'account. */
function CustomizeHome({ layout, onClose }: { layout: string[]; onClose: () => void }) {
  const store = useStore();
  const [order, setOrder] = useState<string[]>(() => [...layout, ...HOME_WIDGETS.map(([k]) => k).filter((k) => !layout.includes(k))]);
  const [enabled, setEnabled] = useState<Set<string>>(() => new Set(layout));
  const label = Object.fromEntries(HOME_WIDGETS);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trip = store.settings.features?.trip_home !== false;
  const toggleTrip = async () => {
    try {
      await api('/settings', { method: 'PUT', json: { features: { trip_home: !trip } } });
      await store.refresh();
    } catch (err) { setError((err as Error).message); }
  };
  const save = async (nextOrder: string[], nextOn: Set<string>) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await store.saveAppearance({ home_layout: nextOrder.filter((k) => nextOn.has(k)) });
      try { localStorage.setItem('ledgy-home-v3', '1'); } catch { /* niente */ }
      setOrder(nextOrder);
      setEnabled(nextOn);
    } catch (err) {
      setError((err as Error).message);
      // Anche a pannello chiuso il messaggio si vede (caso 146).
      store.toast(`Preferenza non salvata, riprova: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  };
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= order.length) return;
    const next = [...order];
    [next[i], next[j]] = [next[j], next[i]];
    save(next, enabled);
  };
  return (
    <Sheet title="Personalizza la Home" onClose={onClose} className="customize-panel">
          <h3>Tema</h3>
          <ThemePicker />
          <div className="privacy-row">
            <strong>Nascondi gli importi</strong>
            <button className="customize-switch" role="switch" aria-checked={store.discreet} aria-label="Nascondi gli importi"
              onClick={() => store.setDiscreet(!store.discreet)}><span /></button>
          </div>
          <div className="privacy-row">
            <span className="stack" style={{ gap: 0 }}><strong>Viaggio in corso</strong><small className="muted">In cima alla Home, solo nei suoi giorni</small></span>
            <button className="customize-switch" role="switch" aria-checked={trip} aria-label="Viaggio in corso nella Home"
              onClick={() => void toggleTrip()}><span /></button>
          </div>
          <h3>Schede della Home</h3>
          {error && <p className="error" role="alert">{error}</p>}
          <div className="widget-options">
            {order.map((k, i) => (
              <div key={k} className="widget-option">
                <button className="customize-switch" role="switch" aria-checked={enabled.has(k)} disabled={saving}
                  aria-label={`${enabled.has(k) ? 'Nascondi' : 'Mostra'} ${label[k]}`}
                  onClick={() => { const next = new Set(enabled); if (next.has(k)) next.delete(k); else next.add(k); save(order, next); }}>
                  <span />
                </button>
                <span className="widget-option-label">{label[k]}</span>
                <button className="iconbtn" aria-label={`Sposta su ${label[k]}`} disabled={saving || i === 0}
                  onClick={() => move(i, -1)}><Icon name="up-arrow" size={19} /></button>
                <button className="iconbtn" aria-label={`Sposta giù ${label[k]}`} disabled={saving || i === order.length - 1}
                  onClick={() => move(i, 1)}><Icon name="down-arrow" size={19} /></button>
              </div>
            ))}
          </div>
        <button className="btn customize-reset" disabled={saving}
          onClick={() => save([...DEFAULT_HOME, ...HOME_WIDGETS.map(([k]) => k).filter((k) => !DEFAULT_HOME.includes(k))], new Set(DEFAULT_HOME))}>
          Ripristina la disposizione iniziale
        </button>
    </Sheet>
  );
}

/** "Saldo totale dei conti": il totale di oggi, la variazione sui 30 giorni e l'andamento. */
function BalanceCard({ series, total, note }: { series: Array<{ day: string; balance: number }>; total: number; note?: string | null }) {
  const w = 320;
  const h = 44;
  const values = series.map((p) => p.balance);
  const first = values[0];
  const last = values[values.length - 1];
  // Variazione solo se il saldo di partenza non è quasi zero e il numero ha senso.
  const raw = values.length > 1 && Math.abs(first) >= 10_000 ? Math.round(((last - first) / Math.abs(first)) * 100) : null;
  const pct = raw != null && Math.abs(raw) <= 300 ? raw : null;
  let chart: ReactNode = null;
  if (values.length > 1) {
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || 1;
    const pts = series.map((p, i) => [(i / (series.length - 1)) * (w - 10) + 4, h - 6 - ((p.balance - min) / span) * (h - 16)]);
    const line = svgPath(pts);
    const end = pts[pts.length - 1];
    chart = (
      <svg viewBox={`0 0 ${w} ${h}`} width="100%" height={h} role="img" aria-label="Andamento del saldo negli ultimi 30 giorni" preserveAspectRatio="none" style={{ display: 'block' }}>
        <defs>
          <linearGradient id="saldo-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--hero-line)" stopOpacity="0.35" />
            <stop offset="100%" stopColor="var(--hero-line)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={`${line} L${end[0]} ${h} L4 ${h} Z`} fill="url(#saldo-fill)" />
        <path d={line} fill="none" stroke="var(--hero-line)" strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        <circle cx={end[0]} cy={end[1]} r={4} fill="var(--hero-line)" />
      </svg>
    );
  }
  // Il totale nelle altre valute dei conti, solo per guardare: la valuta dell'app resta quella scelta (quarto giro, proposta 9).
  const store = useStore();
  const units = [...new Set([displayCurrency(), ...store.accounts.map((x) => x.currency)])];
  const [picked, setPicked] = useState<string | null>(null);
  const unit = picked && units.includes(picked) ? picked : units[0];
  const fx = useApi<{ eurPerUnit: number | null }>(unit === units[0] || unit === 'EUR' ? null : `/fx?currency=${unit}`).data;
  const rate = unit === 'EUR' ? 1 : fx?.eurPerUnit;
  const text = unit === units[0] || !rate ? eur(total) : formatMoney(roundMilli(total / rate, unit), unit);
  const cents = /^(.*\d)(,\d+)(.*)$/.exec(text);
  return (
    <div className="saldo-card">
    <span className="saldo-tools">
      {units.length > 1 && !store.discreet && (
        <button type="button" aria-label={`Totale in ${unit}: vedilo in ${units[(units.indexOf(unit) + 1) % units.length]}`} onClick={() => setPicked(units[(units.indexOf(unit) + 1) % units.length])}>{unit}<Icon name="transfer" size={13} /></button>
      )}
      <button type="button" aria-pressed={store.discreet} aria-label="Nascondi gli importi" onClick={() => store.setDiscreet(!store.discreet)}><Icon name="eye" size={17} /></button>
    </span>
    <a href="#/statistiche/saldo" className="card saldo" style={{ textDecoration: 'none' }}>
      <h2 className="saldo-title">Saldo totale dei conti</h2>
      {/* Saldo a sinistra e andamento a destra nella stessa scheda (tavola 01, approvata l'11 dic 2026). */}
      <div className="home-balance">
        <div className="fig stack" style={{ gap: 4 }}>
          <span className="saldo-amount money" style={{ fontSize: text.length <= 11 ? 28 : fitSize(text, 28) }}>{cents ? <>{cents[1]}<small>{cents[2]}{cents[3]}</small></> : text}</span>
          {pct != null && (
            <span className="row" style={{ gap: 6, fontSize: 14 }}>
              <b style={{ color: pct >= 0 ? 'var(--pos)' : 'var(--neg)' }}>{signedPercent(pct)}</b>
              <span className="saldo-sub" style={{ padding: 0 }}>in {countOf(values.length - 1, 'giorno', 'giorni')}</span>
            </span>
          )}
          {note && <span className="saldo-sub" style={{ padding: 0 }}>{note}</span>}
        </div>
        {chart && (
          <div className="spark stack" style={{ gap: 2 }}>
            {chart}
            <div className="row between saldo-sub"><span>{formatDayShort(series[0].day)}</span><span>{formatDayShort(series[series.length - 1].day)}</span></div>
          </div>
        )}
      </div>
    </a>
    </div>
  );
}
