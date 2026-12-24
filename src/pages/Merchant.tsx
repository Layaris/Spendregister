// La scheda di un negozio (quarto giro, proposta 18): quante volte, quanto in media, mese per mese e i pagamenti.
import type { Tx } from '../api';
import { MonthBars } from '../MonthBars';
import { Icon } from '../icons';
import { useRows } from '../rows';
import { useStore } from '../store';
import { CategoryIcon, dayName, Loading, TopBar } from '../ui';
import { countOf, displayCurrency, eur, formatMoney, localDay, missingExchangeRate, monthPeriod, MONTH_NAMES } from '../util';

/** Un pagamento: le quote di una spesa divisa sono una volta sola in quel negozio. */
interface Visit { t: Tx; eur: number; missing: boolean; parts: number }

export function merchantVisits(rows: Tx[], type: 'expense' | 'income'): Visit[] {
  const visits = new Map<string, Visit>();
  for (const t of rows) {
    if (t.type !== type || t.duplicate_of != null) continue;
    const key = t.split_group ?? t.id;
    const v = visits.get(key);
    if (v) { v.eur += Math.abs(t.amount_eur); v.missing ||= missingExchangeRate(t); v.parts++; } else visits.set(key, { t, eur: Math.abs(t.amount_eur), missing: missingExchangeRate(t), parts: 1 });
  }
  return [...visits.values()];
}

/** Il valore più frequente. */
function usual(list: Array<string | null>): string | null {
  const uses = new Map<string, number>();
  for (const x of list) if (x) uses.set(x, (uses.get(x) ?? 0) + 1);
  return [...uses].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

export function MerchantPage({ name }: { name: string }) {
  const store = useStore();
  const { rows, error } = useRows(`merchant=${encodeURIComponent(name)}`);
  const spent = merchantVisits(rows ?? [], 'expense');
  const got = merchantVisits(rows ?? [], 'income');
  // Chi paga soltanto te (lo stipendio, un cliente) ha solo entrate.
  const visits = spent.length ? spent : got;
  const known = visits.filter((v) => !v.missing);
  const sum = (list: Visit[]) => list.reduce((n, v) => n + v.eur, 0);
  const year = localDay().slice(0, 4);
  const months = Array.from({ length: 6 }, (_, i) => monthPeriod(i - 5).from.slice(0, 7)).map((month) => {
    const list = visits.filter((v) => v.t.occurred_at.startsWith(month));
    return { month, value: sum(list), count: list.length };
  });
  const first = visits.at(-1), last = visits[0];
  const category = usual(visits.map((v) => v.t.category_id));
  const account = store.accounts.find((x) => x.id === usual(visits.map((v) => v.t.account_id)));
  const since = first && `${MONTH_NAMES[Number(first.t.occurred_at.slice(5, 7)) - 1]}${first.t.occurred_at.startsWith(year) ? '' : ` ${first.t.occurred_at.slice(0, 4)}`}`;
  return (
    <div className={`stack place-page ${store.discreet ? 'discreet' : ''}`}>
      <TopBar heading title={visits[0]?.t.merchant ?? name} backTo="/negozi" />
      {!rows ? <Loading error={error} /> : !last ? <p className="empty">Nessun pagamento con questo nome.</p> : <>
        <section className="card">
          <div className="row" style={{ gap: 12 }}>
            <CategoryIcon id={category} size={46} />
            <span className="grow stack" style={{ gap: 2, minWidth: 0 }}>
              <b>{visits.length === 1 ? '1 volta' : `${visits.length} volte da ${since}`}</b>
              <span className="muted" style={{ fontSize: 14 }}>{store.catName(category)}{account ? ` · ${account.name}` : ''}</span>
            </span>
          </div>
          <div className="bstats place-three">
            <div><span>Quest’anno</span><b className="num money">{eur(sum(visits.filter((v) => v.t.occurred_at.startsWith(year))))}</b></div>
            <div><span>In media</span><b className="num money">{known.length ? eur(Math.round(sum(known) / known.length)) : '–'}</b></div>
            <div><span>Ultima volta</span><b>{dayName(last.t.occurred_at.slice(0, 10))}</b></div>
          </div>
          {visits.length > known.length && <small className="muted">{countOf(visits.length - known.length, 'pagamento senza cambio non è contato', 'pagamenti senza cambio non sono contati')} negli importi.</small>}
          {spent.length > 0 && got.length > 0 && <small className="muted">Ti ha anche restituito <span className="num money">{eur(sum(got))}</span>.</small>}
        </section>
        {!store.discreet && <section className="card"><h2 className="h2">Ultimi sei mesi</h2><MonthBars months={months} color={spent.length ? undefined : 'var(--pos)'} partial={localDay().slice(0, 7)} /></section>}
        <section className="card">
          <div className="row between"><h2 className="h2">Pagamenti</h2>
            <a className="see-all" href={`#/movimenti?merchant=${encodeURIComponent(name)}`}>{rows.length > 6 ? `Vedi tutti e ${rows.length}` : 'Apri in Movimenti'}<Icon name="next" size={13} /></a></div>
          <div className="payments">
            {visits.slice(0, 6).map(({ t, eur: value, missing, parts }) => (
              <a key={t.id} className="row between" href={`#/m/${encodeURIComponent(t.id)}`}>
                <span className="grow"><b>{dayName(t.occurred_at.slice(0, 10))}</b><small className="muted">{t.occurred_at.slice(11, 16)} · {parts > 1 ? `divisa in ${parts}` : store.catName(t.category_id)}</small></span>
                <span className="amt"><b className={`num money ${t.type === 'income' ? 'pos' : 'neg'}`}>{missing ? formatMoney(t.amount, t.currency) : eur(t.type === 'income' ? value : -value)}</b>
                  {!missing && parts === 1 && t.currency !== displayCurrency() && <small className="muted num money">{formatMoney(Math.abs(t.amount), t.currency)}</small>}</span>
              </a>
            ))}
          </div>
        </section>
      </>}
    </div>
  );
}
