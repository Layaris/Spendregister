// Impostazioni › Carte e banche: le carte con cui paghi, da quali notifiche arrivano, quanto hai speso con
// ciascuna questo mese; rinomina o togli una carta ovunque. La carta divide il totale delle spese, non si somma.
import { Fragment, useEffect, useState } from 'react';
import { api } from '../api';
import { Icon } from '../icons';
import { useApi, useStore } from '../store';
import { HowItWorks, ErrorBox, Loading, TopBar, type CardInfo } from '../ui';
import { parseTypedAmount, roundMilli } from '../../shared/money';
import { CURRENCIES, displayCurrency, formatMoney, eur, formatPercent, localDay, countOf, MONTH_NAMES } from '../util';

export function Cards() {
  const store = useStore();
  const month = localDay().slice(0, 7);
  const { data, error, reload } = useApi<{ items: CardInfo[] }>(`/cards?month=${month}`);
  const [open, setOpen] = useState<string | null>(null);
  const [desktop, setDesktop] = useState(() => matchMedia('(min-width: 1024px)').matches);
  const [help, setHelp] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const media = matchMedia('(min-width: 1024px)');
    const update = () => setDesktop(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const [err, setErr] = useState<string | null>(null);

  const rename = async (from: string, to: string | null) => {
    setErr(null);
    setSaving(true);
    try {
      const r = await api<{ changed: number }>('/cards/rename', { method: 'POST', json: { from, to } });
      store.toast(to ? `${from} ora si chiama ${to} (${countOf(r.changed, 'spesa', 'spese')})` : `Carta ${from} tolta da ${countOf(r.changed, 'spesa', 'spese')}`);
      setOpen(null);
      reload();
      await store.refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally { setSaving(false); }
  };

  const cards = data?.items ?? [];
  const total = cards.reduce((sum, c) => sum + c.month_spent, 0);
  const selected = cards.find((c) => c.name === open) ?? (desktop ? cards[0] : undefined);
  const monthName = MONTH_NAMES[Number(month.slice(5)) - 1];
  const share = (c: CardInfo) => total > 0 && !store.discreet
    ? `${(c.month_spent * 100 / total).toLocaleString('it-IT', { maximumFractionDigits: 1 })}%` : null;

  const explanation = 'Ogni spesa può indicare la carta usata. Le carte dividono il totale delle spese. Un caffè da 1 € pagato con Revolut conta una sola volta.';
  return (
    <div className="ux finance-page stack">
      <TopBar heading title="Carte e banche" backTo="/altro" right={desktop
        ? <HowItWorks>{explanation}</HowItWorks>
        : <button className="iconbtn" aria-label="Come funziona" aria-expanded={help} onClick={() => setHelp(!help)}><Icon name="info" /></button>} />
      {!desktop && help && <p className="lead">{explanation}</p>}
      <ErrorBox error={error ?? err} />
      {cards.length > 0 && <CompareCards cards={cards} />}
      {!data ? !error && <Loading /> : !cards.length ? (
        <div className="card">
          <b>Nessuna carta ancora</b>
          <span className="muted">In <a href="#/cattura">Cattura automatica</a> tocca “Scegli la carta” su una notifica arrivata per associare anche le prossime con lo stesso titolo.</span>
        </div>
      ) : (
        <div className="ux-grid ux-cardgrid">
          <div className="ux-col">
            <section className="card finance-card ux-wallet">
              <div className="ux-banktotal">
                <div><span className="ux-overline">Spese con carta</span><strong className="ux-metric">{eur(total)}</strong></div>
                <span className="ux-month"><Icon name="calendar" size={17} />{monthName[0].toUpperCase() + monthName.slice(1)} {month.slice(0, 4)}</span>
              </div>
              <div className="ux-bankhead"><b>Carta</b><b>Totale del mese</b></div>
              <div className="ux-banks">
                {cards.map((c, i) => {
                  const active = selected === c;
                  const quota = share(c);
                  return (
                    <Fragment key={c.name}>
                      <button type="button" aria-expanded={active} disabled={saving} className="ux-bankrow"
                        onClick={() => { setOpen(!desktop && active ? null : c.name); setErr(null); }}>
                        <span className="ux-bank" data-bank={i % 5}><Waves /><i /></span>
                        <span><b>{c.name}</b><small>{countOf(c.count, 'spesa', 'spese')} nello storico</small></span>
                        <span className="ux-money"><strong>{eur(c.month_spent)}</strong>{quota && <small>{quota}</small>}</span>
                        <Icon name={active ? (desktop ? 'check' : 'down') : 'next'} size={18} />
                      </button>
                      {active && !desktop && <div className="ux-inlineinfo"><CardDetails card={c} saving={saving} rename={rename} /></div>}
                    </Fragment>
                  );
                })}
              </div>
            </section>
            <div className="ux-banklinks">
              <a href="#/statistiche/spese"><Icon name="stats" size={18} />Spese per periodo<Icon name="next" size={15} /></a>
              <a href="#/cattura"><Icon name="bolt" size={18} />Collega una notifica<Icon name="next" size={15} /></a>
            </div>
          </div>
          {desktop && selected && (
            <section className="card finance-card ux-carddetail">
              <div className="ux-plastic">
                <Waves />
                <div><h2>{selected.name}</h2><Icon name="card" size={26} /></div>
                <div><span>Spese di {monthName}<b>{eur(selected.month_spent)}</b></span>
                  {share(selected) && <span className="ux-quota">{share(selected)} del totale</span>}
                </div>
              </div>
              <CardDetails key={selected.name} card={selected} desktop saving={saving} rename={rename} />
            </section>
          )}
        </div>
      )}
    </div>
  );
}

function Waves() {
  return (
    <svg className="ux-flow" aria-hidden="true" viewBox="0 0 390 180" preserveAspectRatio="none" fill="none" stroke="currentColor">
      <path d={Array.from({ length: 23 }, (_, i) => `M${-70 + i * 5} ${218 + i * 6} C${218 + i * 4} ${121 + i * 5} ${172 + i * 5} ${4 + i * 5} 427 ${-9 + i * 4}`).join(' ')} />
    </svg>
  );
}

function CardDetails({ card, desktop, rename, saving }: {
  card: CardInfo; desktop?: boolean; rename: (from: string, to: string | null) => Promise<void>; saving: boolean;
}) {
  const [manage, setManage] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [name, setName] = useState(card.name);
  const { discreet } = useStore();
  const { fx } = card;
  return (
    <>
      <div className="ux-prefs">
        {card.sources.length > 0 && <div><span><Icon name="bolt" size={18} />Notifiche da</span><b>{discreet ? '••••' : card.sources.join(', ')}</b></div>}
        {desktop && <div><span><Icon name="list" size={18} />In tutto lo storico</span><b>{countOf(card.count, 'spesa', 'spese')}</b></div>}
      </div>
      <div className="ux-fx">
        <div><b>Ricarico sul cambio</b>
          {fx?.markup_bp != null && <strong>{discreet ? '••••' : `${formatPercent(fx.markup_bp / 100)}%`}</strong>}
        </div>
        {fx?.markup_bp != null ? <>
          <p>{fx.sample_tx_id ? 'Stima da una spesa in valuta estera.' : 'Si corregge in Statistiche, Costi bancari.'}{fx.currency && ` Carta in ${fx.currency}.`}</p>
          {fx.sample_tx_id && <a href={`#/m/${fx.sample_tx_id}`}>Vedi la spesa di riferimento<Icon name="next" size={15} /></a>}
        </> : <p>Per stimarlo, apri una spesa in valuta estera pagata con {card.name} e inserisci l’addebito effettivo della carta.</p>}
      </div>
      <button className="ux-action" aria-expanded={manage} onClick={() => { setManage(!manage); setConfirm(false); }}>
        <Icon name="gear" size={18} />Gestisci carta<Icon name={manage ? 'up-arrow' : 'down'} size={18} />
      </button>
      {manage && <div className="stack ux-cardedit">
        <input className="input" aria-label={`Nuovo nome per ${card.name}`} value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn finance-action" disabled={saving || !name.trim() || name.trim() === card.name} onClick={() => rename(card.name, name.trim())}>Rinomina</button>
        {confirm ? <div className="row">
          <button className="btn grow" disabled={saving} onClick={() => setConfirm(false)}>Annulla</button>
          <button className="btn grow" disabled={saving} style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }} onClick={() => rename(card.name, null)}>
            Togli da {countOf(card.count, 'spesa', 'spese')}
          </button>
        </div> : <button className="btn ghost" style={{ color: 'var(--danger)' }} onClick={() => setConfirm(true)}>Togli questa carta</button>}
      </div>}
    </>
  );
}

function CompareCards({ cards }: { cards: CardInfo[] }) {
  const { discreet } = useStore();
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState('IDR');
  const [compare, setCompare] = useState(displayCurrency);
  const [show, setShow] = useState(false);
  const value = parseTypedAmount(amount, currency);
  const choices = [...new Set([...CURRENCIES, compare, ...cards.flatMap(c => c.fx?.currency ? [c.fx.currency] : [])])];
  return <details className="card device-queue" onToggle={e => { if (!e.currentTarget.open) setShow(false); }}>
    <summary>Confronta le carte</summary>
    <div className="stack">
      <label>Importo nel negozio<input type={discreet ? 'password' : 'text'} autoComplete="off" className="input" inputMode="decimal" value={amount} onChange={e => { setAmount(e.target.value); setShow(false); }} /></label>
      <div className="row wrap">
        <label className="grow">Valuta<select className="input" value={currency} onChange={e => { setCurrency(e.target.value); setShow(false); }}>
          {choices.map(c => <option key={c}>{c}</option>)}</select></label>
        <label className="grow">Confronta in<select className="input" value={compare} onChange={e => { setCompare(e.target.value); setShow(false); }}>
          {choices.map(c => <option key={c}>{c}</option>)}</select></label>
      </div>
      <button className="btn" disabled={!value || value <= 0} onClick={() => setShow(true)}>Calcola le stime</button>
      {show && !!value && <Estimates key={currency + compare} cards={cards} value={value} currency={currency} compare={compare} />}
    </div>
  </details>;
}

function Estimates({ cards, value, currency, compare }: { cards: CardInfo[]; value: number; currency: string; compare: string }) {
  const store = useStore();
  type Rate = { eurPerUnit: number | null; date?: string };
  const source = useApi<Rate>(currency === compare ? null : '/fx?currency=' + currency);
  const target = useApi<Rate>(currency === compare || compare === 'EUR' ? null : '/fx?currency=' + compare);
  const from = currency === compare ? 1 : source.data?.eurPerUnit;
  const to = currency === compare || compare === 'EUR' ? 1 : target.data?.eurPerUnit;
  if (source.error || target.error || from === null || to === null) return <span>Cambio non disponibile. Riprova quando sei online.</span>;
  if (!from || !to) return <Loading />;
  const base = value * 1000 * from / to;
  const rates = currency !== compare ? [[currency, source.data?.date], [compare, target.data?.date]].filter(([cur]) => cur !== 'EUR') : [];
  const money = (n: number) => formatMoney(n, compare);
  const rows = cards.flatMap(c => {
    if (!c.fx?.currency || (c.fx.currency !== currency && c.fx.markup_bp == null)) return [];
    const bp = c.fx.currency === currency ? 0 : Math.max(0, c.fx.markup_bp!);
    return [{ name: c.name, bp, date: c.fx.updated_at, cost: roundMilli(base * (1 + bp / 10000), compare) }];
  }).sort((a, b) => a.cost - b.cost);
  return <div className={`stack ${store.discreet ? 'discreet' : ''}`}>
    {rates.map(([cur, date]) => <small key={cur}>Cambio {cur} · {date ? date.split('-').reverse().join('/') : 'data non disponibile'}</small>)}
    {rows.length >= 2 && <div className="context-banner">Differenza fra le stime <strong className="money">{money(rows[rows.length - 1].cost - rows[0].cost)}</strong></div>}
    {rows.map(row => <div key={row.name} className="row between wrap">
      <div className="stack" style={{ gap: 3 }}><b>{row.name}</b>
        <small>Ricarico {formatPercent(row.bp / 100)}%{row.date && ' · aggiornato il ' + new Date(row.date).toLocaleDateString('it-IT')}</small>
        <small className="money">{money(roundMilli(base, compare))} + {money(row.cost - roundMilli(base, compare))}</small>
      </div><b className="money">{money(row.cost)}</b>
    </div>)}
    {cards.length > rows.length && <small>{cards.length - rows.length} senza dati sufficienti. Imposta il cambio da una spesa di riferimento.</small>}
    <small>Stima al cambio disponibile con il ricarico registrato. Non include costi fissi e non registra spese.</small>
  </div>;
}
