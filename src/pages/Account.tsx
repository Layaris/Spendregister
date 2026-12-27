// La scheda di un conto (quarto giro, proposta 17): saldo, ultimi 90 giorni, mese, ultimi movimenti, valuta e correzione. Tutto
// viene dai movimenti già sul telefono: si apre subito e anche senza rete.
import { useState, type CSSProperties } from 'react';
import { balanceBack } from '../../shared/balance';
import type { Account, Tx } from '../api';
import { AccountMoney, AccountNameSheet } from '../AccountForm';
import { BalanceLine } from '../BalanceLine';
import { accountIcon } from '../categoryIcons';
import { Icon } from '../icons';
import { useRows } from '../rows';
import { useApi, useStore } from '../store';
import { Loading, TopBar, TxRow } from '../ui';
import { addDays, countOf, displayCurrency, eur, fitSize, formatMoney, localDay, monthPeriod } from '../util';

const DAYS = 90;
const dayOf = (t: Tx) => t.occurred_at.slice(0, 10);

/**
 * I movimenti del conto nella sua valuta: quelli in un'altra valgono il loro controvalore (`rate`: euro per unità della valuta
 * del conto), come nel saldo. I doppioni non contano.
 */
export function accountFlows(rows: Tx[], account: Pick<Account, 'balance' | 'currency'>, rate: number | null, from: string, today: string) {
  const value = (t: Tx) => (t.currency === account.currency ? t.amount : rate ? t.amount_eur / rate : 0);
  const real = rows.filter((t) => t.duplicate_of == null);
  const sum = (list: Tx[], keep: (t: Tx) => boolean) => Math.round(list.filter(keep).reduce((n, t) => n + value(t), 0));
  const month = real.filter((t) => t.occurred_at.slice(0, 7) === today.slice(0, 7));
  const moves = month.filter((t) => t.type === 'transfer' && t.source !== 'adjustment');
  return {
    series: balanceBack(account.balance, real.map((t) => ({ day: dayOf(t), delta: value(t) })), from, today),
    income: sum(month, (t) => t.type === 'income'),
    spent: 0 - sum(month, (t) => t.type === 'expense'),
    movedIn: sum(moves, (t) => t.amount > 0),
    movedOut: 0 - sum(moves, (t) => t.amount < 0),
    /** Già nel saldo, ma con una data dopo oggi. */
    future: sum(real, (t) => dayOf(t) > today),
  };
}

export function AccountPage({ id }: { id: string }) {
  const store = useStore();
  const a = store.accounts.find((x) => x.id === id);
  if (!a) return (
    <div className="stack">
      <TopBar heading title="Conto" backTo="/altro/conti" />
      {store.loaded ? <p className="empty">Questo conto non c’è più.</p> : <Loading />}
    </div>
  );
  return <AccountCard key={a.id} a={a} />;
}

function AccountCard({ a }: { a: Account }) {
  const store = useStore();
  const [renaming, setRenaming] = useState(false);
  const today = localDay();
  const from = addDays(today, -DAYS);
  const { rows, error } = useRows(`account=${encodeURIComponent(a.id)}&from=${from}`);
  const fx = useApi<{ eurPerUnit: number | null }>(a.currency === 'EUR' ? null : `/fx?currency=${a.currency}`);
  const flows = rows && accountFlows(rows, a, a.currency === 'EUR' ? 1 : fx.data?.eurPerUnit ?? null, from, today);
  const last = rows?.filter((t) => dayOf(t) <= today).slice(0, 6);
  const money = (milli: number) => formatMoney(milli, a.currency);
  // Mezza riga ciascuno: a 320 px «98.765.432 Rp» a grandezza piena finiva tagliato.
  const half = (milli = 0) => ({ fontSize: Math.min(18, fitSize(money(milli), 21, 11)) });
  const month = monthPeriod(0);
  const name = month.label.split(' ')[0].toLowerCase();
  const inName = `${/^a/.test(name) ? 'ad' : 'a'} ${name}`;
  const list = `#/movimenti?account=${encodeURIComponent(a.id)}`;
  const inMonth = `${list}&from=${month.from}&to=${addDays(month.to, -1)}`;
  const moved = flows && [flows.movedIn && `+${money(flows.movedIn)}`, flows.movedOut && `−${money(flows.movedOut)}`].filter(Boolean).join(' e ');
  return (
    <div className={`stack place-page ${store.discreet ? 'discreet' : ''}`}>
      <TopBar heading title={a.name} backTo="/altro/conti" right={<button className="btn ghost" onClick={() => setRenaming(true)}>Modifica</button>} />
      <section className="card">
        <div className="row between" style={{ alignItems: 'flex-start' }}>
          <span className="stack" style={{ gap: 3, minWidth: 0 }}>
            <span className="muted">Saldo di oggi</span>
            <b className={`hero-amount money ${a.balance < 0 ? 'neg' : ''}`} style={{ fontSize: fitSize(money(a.balance), 32) }}>{money(a.balance)}</b>
            {a.currency !== displayCurrency() && <span className="muted money">{a.balance_eur == null ? 'Senza cambio' : eur(a.balance_eur)}</span>}
          </span>
          <span className="place-icon" style={a.color ? { '--tint': a.color } as CSSProperties : undefined}><Icon name={accountIcon(a)} size={24} /></span>
        </div>
        {flows && !store.discreet && <BalanceLine points={flows.series} money={money} label={`Saldo degli ultimi ${DAYS} giorni`} span={`ultimi ${DAYS} giorni`} height={96} />}
        {!!flows?.future && <small className="muted">Nel saldo ci sono già {money(flows.future)} di movimenti con una data dopo oggi.</small>}
      </section>
      <div className="place-two">
        <a className="card" href={`${inMonth}&type=income`}><span className="muted">Entrati {inName}</span><b className="num money pos" style={half(flows?.income)}>{flows ? money(flows.income) : '…'}</b></a>
        <a className="card" href={`${inMonth}&type=expense`}><span className="muted">Usciti {inName}</span><b className="num money" style={half(flows?.spent)}>{flows ? money(flows.spent) : '…'}</b></a>
        {moved && <a className="muted" href={`${inMonth}&type=transfer`}>Più giroconti e prelievi: <span className="num money">{moved}</span><Icon name="next" size={13} /></a>}
      </div>
      <AccountMoney account={a} />
      <section className="card">
        <div className="row between"><h2 className="h2">Ultimi movimenti</h2><a className="see-all" href={list}>Vedi tutti<Icon name="next" size={13} /></a></div>
        {!last ? <Loading error={error} /> : last.length
          ? <div className="movement-list home-recent">{last.map((t) => <TxRow key={t.id} t={t} inMovements day />)}</div>
          : <p className="empty" style={{ padding: 8 }}>Nessun movimento negli ultimi {countOf(DAYS, 'giorno', 'giorni')}.</p>}
      </section>
      {renaming && <AccountNameSheet account={a} onClose={() => setRenaming(false)} />}
    </div>
  );
}
