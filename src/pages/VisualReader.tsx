import { useState } from 'react';
import { parseNotification, paymentSpans, visualPattern } from '../../shared/notification';
import { formatMoney } from '../util';
import { toMilli } from '../../shared/money';

export function VisualReader({
  sample,
  app,
  onSave,
  disabled,
}: {
  sample: string;
  app: string;
  onSave: (pattern: string) => void;
  disabled: boolean;
}) {
  const [spend, setSpend] = useState(-1);
  const [other, setOther] = useState(-1);
  const [shop, setShop] = useState<[number, number] | null>(null);
  const [role, setRole] = useState<'Spesa' | 'Saldo' | 'Negozio'>('Spesa');
  const [test, setTest] = useState('');
  const spans = paymentSpans(sample);
  const pattern = spans[spend] && visualPattern(sample, spans[spend], spans[other], shop);
  const read = (text: string) =>
    pattern
      ? parseNotification({ app, text }, [
          {
            id: 'preview',
            name: 'Prova',
            direction: 'expense',
            app,
            flags: 'i',
            default_currency: null,
            pattern,
          },
        ])
      : null;
  const preview = (text: string) => {
    const p = read(text);
    return p ? (
      <div className="row between wrap">
        <b>{p.merchant ?? 'Senza negozio'}</b>
        <strong className="num money">{formatMoney(-toMilli(p.amount), p.currency)}</strong>
      </div>
    ) : (
      <span className="muted">Da verificare · nessun movimento</span>
    );
  };
  const tokens = [];
  let pos = 0;
  for (let i = 0; i <= spans.length; i++) {
    const h = spans[i];
    for (const m of sample.slice(pos, h?.start).matchAll(/\s+|[\p{L}\p{N}'’&-]+|./gu)) {
      const start = pos + m.index!,
        end = start + m[0].length;
      const marked = shop && start >= shop[0] && end <= shop[1];
      tokens.push(
        /\s/.test(m[0]) ? (
          m[0]
        ) : (
          <button
            key={start}
            type="button"
            data-role={marked ? 'Negozio' : ''}
            disabled={role !== 'Negozio'}
            onClick={() => {
              if (marked) return setShop(null);
              const next: [number, number] = shop ? [Math.min(start, shop[0]), Math.max(end, shop[1])] : [start, end];
              setShop(spans.some((x) => x.start < next[1] && x.end > next[0]) ? [start, end] : next);
            }}
          >
            {m[0]}
          </button>
        )
      );
    }
    if (!h) break;
    tokens.push(
      <button
        key={h.start}
        type="button"
        disabled={role === 'Negozio'}
        data-role={i === spend ? 'Spesa' : i === other ? 'Saldo' : 'Importo'}
        onClick={() => {
          if (role === 'Spesa') {
            setSpend(i);
            if (other === i) setOther(-1);
            setRole(spans.length > 1 ? 'Saldo' : 'Negozio');
          } else {
            setOther(i === other ? -1 : i);
            if (spend === i) setSpend(-1);
            setRole('Negozio');
          }
        }}
      >
        {sample.slice(h.start, h.end)}
      </button>
    );
    pos = h.end;
  }
  return (
    <div className="stack ld-reader">
      <div className="row wrap">
        {(['Spesa', 'Saldo', 'Negozio'] as const).map((r) => (
          <button key={r} className={'btn small ' + (role === r ? 'primary' : '')} aria-pressed={role === r} onClick={() => setRole(r)}>
            {r}
          </button>
        ))}
      </div>
      <small className="muted">
        {!spans.length
          ? 'Inserisci un esempio con importo e valuta. Per altri formati usa il modello manuale.'
          : role === 'Negozio'
            ? 'Tocca la prima e l’ultima parola del negozio. Tocca la selezione per toglierla.'
            : role === 'Saldo'
              ? 'Tocca il saldo da escludere, se presente.'
              : 'Tocca l’importo pagato nella notifica.'}
      </small>
      <div className="ld-message">{tokens}</div>
      {pattern && (
        <>
          <h3 className="h2">Cosa leggo</h3>
          {preview(sample)}
          {spans[other] && <small>Saldo escluso · {sample.slice(spans[other].start, spans[other].end)}</small>}
          <label className="field">
            <span>Prova un altro avviso della stessa fonte</span>
            <textarea className="input" maxLength={2000} value={test} onChange={(e) => setTest(e.target.value)} />
          </label>
          {test.trim() && preview(test)}
        </>
      )}
      {pattern && !read(sample) && (
        <small role="status" className="neg">
          Controlla l’importo selezionato. Un saldo o un avviso ambiguo non può diventare una spesa.
        </small>
      )}
      <small className="muted">
        Solo spese future di questa fonte. Formati diversi restano nelle notifiche da verificare. La prova non registra nulla.
      </small>
      <button className="btn primary" disabled={disabled || !read(sample)} onClick={() => onSave(pattern)}>
        Salva lettore guidato
      </button>
    </div>
  );
}
