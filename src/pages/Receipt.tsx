import { useState } from 'react';
import { currencyDecimals, parseTypedAmount, toMilli } from '../../shared/money';
import { api, type Tx } from '../api';
import { shrink } from '../assistantMedia';
import { receiptShares } from '../reviewMath';
import { useStore } from '../store';
import { CategorySelect, ErrorBox } from '../ui';
import { countOf, formatMoney } from '../util';

type Item = { label: string; amount: string; category_id: string | null; eligible: boolean };
type Scan = {
  lines: { merchant?: string; note?: string; amount: number | null; currency: string; category_id?: string; eligible: boolean }[];
  discount: number | null;
};
const empty = (): Item => ({ label: '', amount: '', category_id: null, eligible: true });
const numberText = (v: number | null) => (v == null ? '' : String(v).replace('.', ','));

export function Receipt({ t, apply }: { t: Tx; apply: (rows: Array<{ amount: number; category_id: string }>) => void }) {
  const store = useStore();
  const [items, setItems] = useState<Item[]>([empty(), empty()]);
  const [discount, setDiscount] = useState('0');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const currency = t.currency;
  const step = 10 ** (3 - currencyDecimals(currency));
  const milli = (s: string) => toMilli(parseTypedAmount(s, currency) ?? 0);
  const scan = async (file?: File) => {
    if (!file || busy) return;
    if (items.some((i) => i.label || i.amount || i.category_id) && !confirm('Sostituire gli articoli scritti con quelli della foto?'))
      return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<Scan>('/assistant', { method: 'POST', json: { mode: 'receipt', currency, image: await shrink(file) } });
      if (!r.lines.length) throw new Error('Non ho letto nessun articolo: prova con una foto più nitida o scrivili a mano.');
      setItems(
        r.lines.map((a) => ({
          label: [a.merchant, a.note].filter(Boolean).join(' · '),
          amount: a.currency === currency ? numberText(a.amount) : '',
          eligible: a.eligible,
          category_id: a.category_id ?? null,
        }))
      );
      setDiscount(numberText(r.discount));
      if (r.lines.some((a) => a.amount != null && a.currency !== currency)) setError(`Alcuni prezzi sono in un’altra valuta: scrivili in ${currency}.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const rows = items.map((i) => ({ ...i, amount: milli(i.amount) }));
  const coupon = milli(discount);
  const validCoupon = !!coupon || /^0([.,]0+)?$/.test(discount.trim());
  const parts = validCoupon ? receiptShares(rows, coupon, step) : null;
  const rest = Math.abs(t.amount) - rows.reduce((sum, i) => sum + i.amount, 0) + coupon;
  return (
    <fieldset className="ld-form stack" disabled={busy}>
      <section className="card stack">
        <h2>Dividi per articoli · {currency}</h2>
        <small className="muted">
          Puoi scrivere a mano. Solo scegliendo una foto la invii al tuo servizio AI. Verifica prezzi e traduzioni prima di continuare.
        </small>
        <label className="btn">
          {busy ? 'Lettura…' : 'Leggi foto dello scontrino'}
          <input
            type="file"
            hidden
            accept="image/*"
            onChange={(e) => {
              scan(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </label>
        <ErrorBox error={error} />
        {items.map((i, k) => {
          const change = (a: Partial<Item>) => setItems(items.map((v, j) => (k === j ? { ...v, ...a } : v)));
          return (
            <div key={k} className="ld-edit">
              <input
                aria-label={`Articolo ${k + 1}`}
                className="input"
                placeholder={`Articolo ${k + 1}`}
                value={i.label}
                onChange={(e) => change({ label: e.target.value })}
              />
              <input
                aria-label={`Prezzo ${k + 1}`}
                className="input"
                inputMode="decimal"
                placeholder="Prima dello sconto"
                value={i.amount}
                onChange={(e) => change({ amount: e.target.value })}
              />
              <div style={{ gridColumn: '1 / -1' }}>
                <CategorySelect value={i.category_id} placeholder="Scegli categoria" onChange={(category_id) => change({ category_id })} />
              </div>
              <label>
                <input type="checkbox" checked={i.eligible} onChange={(e) => change({ eligible: e.target.checked })} /> Scontabile
              </label>
              <button className="btn small" disabled={items.length <= 2} onClick={() => setItems(items.filter((_, j) => j !== k))}>
                Rimuovi
              </button>
            </div>
          );
        })}
        <button className="btn" disabled={items.length >= 60} onClick={() => setItems([...items, empty()])}>
          Aggiungi articolo
        </button>
        <label>
          Sconto da ripartire ({currency})
          <input className="input" value={discount} inputMode="decimal" onChange={(e) => setDiscount(e.target.value)} />
        </label>
        <small>
          Lo sconto si divide in proporzione: vale per {countOf(items.filter((i) => i.eligible).length, 'articolo', 'articoli')} su {items.length}.
        </small>
        {parts?.map((p) => (
          <div key={p.category_id} className="row between">
            <span>{store.catName(p.category_id)}</span>
            <b className="money">{formatMoney(p.amount, currency)}</b>
          </div>
        ))}
        <b className="money">
          {!parts
            ? 'Verifica categorie, prezzi e sconto'
            : rest
              ? `Differenza da correggere · ${formatMoney(rest, currency)}`
              : parts.length < 2 || parts.length > 10
                ? 'Servono da 2 a 10 categorie'
                : `Totale corretto · ${formatMoney(Math.abs(t.amount), currency)}`}
        </b>
        <button
          className="btn primary"
          disabled={!parts || !!rest || parts.length < 2 || parts.length > 10}
          onClick={() => parts && apply(parts)}
        >
          Usa le quote e verifica
        </button>
        <small>La spesa sarà divisa alla conferma successiva. Foto e articoli non entrano nel registro.</small>
      </section>
    </fieldset>
  );
}
