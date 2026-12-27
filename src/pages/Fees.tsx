// Statistiche › Costi bancari: il totale del periodo, che si apre carta per carta e poi sui movimenti che lo fanno, da
// correggere lì (richiesta del proprietario del 27 dic 2026: si vedeva solo la somma).
import { useState } from 'react';
import type { feesView } from '../../shared/cardfx';
import { shiftDay } from '../../shared/time';
import { api, type Tx } from '../api';
import { Icon } from '../icons';
import { setOrder } from '../listOrder';
import { useRecategorize } from '../recategorize';
import { useRows } from '../rows';
import { useApi, useStore } from '../store';
import { ErrorBox, Loading, RowIcon, TxRow } from '../ui';
import { countOf, eur, formatPercent } from '../util';

type FeesData = ReturnType<typeof feesView>;
type Card = FeesData['cards'][number];
type Kind = 'fees' | 'fx' | 'cash';

const OPEN = 'ledgyFees';
/** Le parti aperte stanno nella voce della cronologia: tornando da un movimento si ritrovano com'erano. */
const opened = (): string[] => {
  const v = (history.state as Record<string, unknown> | null)?.[OPEN];
  return Array.isArray(v) ? v : [];
};

/** I movimenti contati in una riga: le stesse condizioni di `/stats/fees`. */
export function feeRows(rows: Tx[], card: string, kind: 'fees' | 'cash'): Tx[] {
  return rows.filter((t) => (t.card ?? '') === card && t.duplicate_of == null
    && (t.type === 'expense' || (kind === 'cash' && t.type === 'transfer' && t.transfer_group != null && t.source === 'capture' && t.amount < 0)));
}

/** Le righe di una carta: una sola resta aperta da sé, non c'è altro da scegliere. */
export const feeLines = (c: Card): Kind[] => (['fees', 'fx', 'cash'] as const).filter((k) => (k === 'fx' ? c.fx > 0 || c.fx_pct != null : c[`${k}_n`] > 0));

export function Fees({ from, to }: { from: string; to: string }) {
  const store = useStore();
  const [open, setOpen] = useState(opened);
  const { data } = useApi<FeesData>(`/stats/fees?from=${from}&to=${to}`, [store.review_count]);
  const toggle = (key: string) => {
    const next = open.includes(key) ? open.filter((k) => k !== key) : [...open, key];
    history.replaceState({ ...(history.state ?? {}), [OPEN]: next }, '');
    setOpen(next);
  };
  const some = !!data?.cards.length;
  const head = <><RowIcon name="card" /><span className="grow"><b>Costi bancari</b><small className="muted">{data && !some ? 'Nessuna commissione in questo periodo' : 'Commissioni, cambio stimato e prelievi, per carta'}</small></span></>;
  if (!some) return <div className="lrow" style={{ cursor: 'default' }}>{head}</div>;
  const lines = data.cards.flatMap((c) => feeLines(c).map((kind) => ({ c, kind, key: `${kind}|${c.card}` })));
  const all = open.includes('all');
  return (
    <>
      <button type="button" className="lrow" aria-expanded={all} onClick={() => toggle('all')}>{head}<span className="num money">{eur(data.fees + data.fx)}</span><Icon name={all ? 'down' : 'next'} size={16} /></button>
      {all && (
        <div className="fees">
          {!!data.fx_missing && <small className="muted">Costo del cambio parziale: {countOf(data.fx_missing, 'spesa', 'spese')} senza cambio non {data.fx_missing === 1 ? 'è contata' : 'sono contate'}.</small>}
          {lines.map(({ c, kind, key }) => {
            // Con una riga sola non c'è niente da scegliere: si apre da sé, e il tocco la chiude.
            const on = open.includes(key) !== (lines.length === 1);
            const name = c.card || 'Senza carta';
            const what = kind === 'fees' ? countOf(c.fees_n, 'commissione', 'commissioni') : kind === 'cash' ? countOf(c.cash_n, 'prelievo', 'prelievi') : `cambio, ricarico ${formatPercent(c.fx_pct ?? 0)}%`;
            return (
              <section key={key}>
                <button type="button" className="fee-line" aria-expanded={on} onClick={() => toggle(key)}>
                  <span className="grow"><b>{name}</b><small className="muted">{what}</small></span>
                  <span className={`num money ${kind === 'cash' ? 'muted' : ''}`}>{eur(c[kind])}</span><Icon name={on ? 'down' : 'next'} size={15} />
                </button>
                {on && (kind === 'fx' ? <FxEdit card={c} from={from} to={to} /> : <Rows card={c.card} kind={kind} category={data.categories?.[kind]} from={from} to={to} />)}
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}

function Rows({ card, kind, category, from, to }: { card: string; kind: 'fees' | 'cash'; category: string | undefined; from: string; to: string }) {
  const span = `from=${from}&to=${to}`;
  const query = `category=${encodeURIComponent(category ?? '')}&type=expense&${span}`;
  const spent = useRows(kind === 'cash' ? `${query}&exact=1` : query);
  // Un prelievo letto da una notifica è uno spostamento verso i contanti, non una spesa.
  const moved = useRows(kind === 'cash' ? `type=transfer&${span}` : query);
  const rows = spent.rows && moved.rows && feeRows(kind === 'cash' ? [...spent.rows, ...moved.rows].sort((a, b) => (a.occurred_at < b.occurred_at ? 1 : -1)) : spent.rows, card, kind);
  const pick = useRecategorize(rows);
  if (!category) return null;
  if (!rows) return <Loading error={spent.error ?? moved.error} />;
  return (
    <>
      <div className="movement-list fee-rows" onClickCapture={pick.onClickCapture} onClick={() => setOrder({ query, ids: rows.map((t) => t.id), more: false })}>
        {rows.map((t) => <TxRow key={t.id} t={t} inMovements day />)}
      </div>
      <small className="muted">{kind === 'fees' ? 'Tocca un movimento per modificarlo. Se non è una commissione, tocca la sua icona e scegli la categoria giusta.' : 'Tocca un movimento per modificarlo.'}</small>
      {pick.sheet}
    </>
  );
}

/** Il costo del cambio non è un movimento ma una stima: si corregge la percentuale della carta. */
function FxEdit({ card, from, to }: { card: Card; from: string; to: string }) {
  const store = useStore();
  const now = formatPercent(card.fx_pct ?? 0);
  const [text, setText] = useState(now);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    const pct = /^-?\d+([.,]\d+)?$/.test(text.trim()) ? Number(text.trim().replace(',', '.')) : NaN;
    if (!Number.isFinite(pct)) { setError('Scrivi una percentuale, per esempio 1,5'); return; }
    setBusy(true);
    setError(null);
    try {
      await api('/cards/fx', { method: 'PUT', json: { card: card.card, markup_bp: Math.round(pct * 100) } });
      store.toast(`${card.card}: ricarico sul cambio ${formatPercent(Math.round(pct * 100) / 100)}%`);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="stack fee-fx">
      <small className="muted">È una stima: il ricarico della carta applicato alle spese in un’altra valuta. Se la percentuale non è giusta, correggila qui.</small>
      <form className="row" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <label className="grow row"><input className="input num" inputMode="decimal" aria-label={`Ricarico sul cambio di ${card.card}, in percentuale`} value={text} onChange={(e) => setText(e.target.value)} />%</label>
        <button className="btn primary" disabled={busy || text.trim() === now}>Salva</button>
      </form>
      <ErrorBox error={error} />
      <a className="see-all" href={`#/movimenti?type=expense&card=${encodeURIComponent(card.card)}&from=${from}&to=${shiftDay(to, -1)}`}>Vedi le spese con {card.card}<Icon name="next" size={13} /></a>
    </div>
  );
}
