import { useEffect, useRef, useState } from 'react';
import { SpeechCtor, type Recognition } from '../assistantMedia';
import { api, type Tx } from '../api';
import { newClientId } from '../outbox';
import { dayMatches } from '../reviewMath';
import { useStore } from '../store';
import { CategorySelect, ErrorBox, SheetDialog, AccountOptions } from '../ui';
import { defaultTime, formatDayShort, formatMoney, localDay, readStored, typedAt } from '../util';
import { toMilli } from '../../shared/money';
import { Icon } from '../icons';

type Suggestion = {
  amount: number;
  currency: string;
  add: boolean;
  time: string | null;
  category_id: string | null;
  merchant: string | null;
};
type Choice = Suggestion & { target: string; account: string; cid: string; done?: boolean };
const label = (t: Tx) => [t.occurred_at.slice(11, 16), t.merchant, t.card].filter(Boolean).join(' · ');
const draftKey = 'ledgy-review-text';

export function DayReview({ items, reload }: { items: Tx[]; reload: () => void }) {
  const store = useStore();
  const [open, setOpen] = useState(false);
  const [phrase, setPhrase] = useState(() => readStored('session', draftKey, ''));
  const [rows, setRows] = useState<Tx[]>([]);
  const [lines, setLines] = useState<Choice[]>([]);
  const [day, setDay] = useState('');
  const [busy, setBusy] = useState(false);
  const [locked, setLocked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const mic = useRef<Recognition | null>(null);
  const eligible = items.filter((t) => !t.duplicate_of && t.type === 'expense' && !t.category_id && !t.split_group);
  const dates = [...new Set(eligible.map((t) => t.occurred_at.slice(0, 10)))];
  const update = (v: string) => {
    setPhrase(v);
    try {
      if (v) sessionStorage.setItem(draftKey, JSON.stringify(v));
      else sessionStorage.removeItem(draftKey);
    } catch {
      /* memoria non disponibile */
    }
  };
  const stop = () => {
    const rec = mic.current;
    mic.current = null;
    try {
      rec?.stop();
    } catch {
      /* già fermo */
    }
  };
  useEffect(() => stop, []);
  const record = () => {
    if (listening) {
      mic.current?.stop();
      return;
    }
    const Ctor = SpeechCtor();
    if (!Ctor) {
      setError('Usa la dettatura della tastiera oppure scrivi la frase.');
      return;
    }
    try {
      const r = new Ctor();
      mic.current = r;
      r.lang = 'it-IT';
      r.interimResults = false;
      r.onresult = (e) => {
        if (mic.current === r)
          update(
            (
              phrase +
              ' ' +
              Array.from(e.results)
                .map((x) => x[0].transcript)
                .join(' ')
            )
              .trim()
              .slice(0, 1000)
          );
      };
      r.onend = () => {
        if (mic.current === r) setListening(false);
      };
      r.onerror = () => {
        if (mic.current === r) {
          setError('Dettatura non disponibile. Puoi scrivere la frase.');
          setListening(false);
        }
      };
      r.start();
      setListening(true);
    } catch {
      setError('Puoi usare la dettatura della tastiera.');
    }
  };
  const start = (voice: boolean) => {
    setDay(dates[0] ?? localDay());
    setOpen(true);
    setError(null);
    setLines([]);
    if (voice) record();
  };
  const propose = async () => {
    setBusy(true);
    setError(null);
    const selected = eligible.filter((t) => t.occurred_at.startsWith(day));
    const currency = selected[0]?.currency;
    try {
      const r = await api<{ lines: Suggestion[] }>('/assistant', {
        method: 'POST',
        json: { mode: 'day', text: phrase, today: day, currency },
      });
      if (!r.lines.length || r.lines.some((x) => !(x.amount > 0)))
        throw new Error('Qualche cifra non è chiara. Specifica gli importi e riprova.');
      const matches = r.lines.map((x) => dayMatches(selected, x.amount, x.currency, x.time));
      const group = (i: number) => matches.flatMap((ids, j) => (!r.lines[j].add && ids.join() === matches[i].join() ? [j] : []));
      setRows(selected);
      setLines(
        r.lines.map((x, i) => {
          const ids = matches[i],
            peers = group(i);
          // Due importi identici sono assegnabili insieme solo con la stessa categoria e altrettante richieste.
          const certain = ids.length === peers.length && peers.every((j) => r.lines[j].category_id === x.category_id);
          const target = x.add
            ? dayMatches(selected, x.amount, x.currency, null).length
              ? ''
              : 'new'
            : certain && ids.length
              ? selected[ids[peers.indexOf(i)]].id
              : '';
          return { ...x, target, cid: newClientId(), account: '' };
        })
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const change = (i: number, patch: Partial<Choice>) => setLines((prev) => prev.map((l, j) => (i === j ? { ...l, ...patch } : l)));
  const existing = lines.filter((l) => l.target && l.target !== 'new');
  const added = lines.filter((l) => l.target === 'new');
  const repeated = new Set(existing.map((l) => l.target)).size !== existing.length;
  const valid = !repeated && lines.every((l) => l.target && l.category_id && (l.target !== 'new' || l.account));
  const totals = new Map<string, number>();
  for (const row of rows)
    if (existing.some((x) => x.target === row.id)) totals.set(row.currency, (totals.get(row.currency) ?? 0) - row.amount);
  for (const x of added) totals.set(x.currency, (totals.get(x.currency) ?? 0) + toMilli(x.amount));
  const save = async () => {
    if (!valid || busy) return;
    setError(null);
    setBusy(true);
    setLocked(true);
    try {
      for (const [i, x] of lines.entries()) {
        if (x.done) continue;
        if (x.target === 'new') {
          await api('/transactions', {
            method: 'POST',
            json: {
              client_id: x.cid,
              account_id: x.account,
              category_id: x.category_id,
              type: 'expense',
              amount: x.amount,
              currency: x.currency,
              merchant: x.merchant,
              occurred_at: typedAt(day, x.time),
            },
          });
        } else {
          const t = rows.find((r) => r.id === x.target)!;
          await api(`/transactions/${x.target}/confirm`, {
            method: 'POST',
            json: { category_id: x.category_id, review: { amount: t.amount, currency: t.currency, occurred_at: t.occurred_at } },
          });
        }
        change(i, { done: true });
      }
      setLocked(false);
      setOpen(false);
      update('');
      setLines([]);
      store.toast('Giornata aggiornata');
    } catch (e) {
      setError((e as Error).message.replace(/\.?$/, '.') + ' Le righe completate sono segnate. Controlla il registro se chiudi.');
    } finally {
      setBusy(false);
      reload();
      void store.refresh();
    }
  };
  const close = () => {
    if (busy || (locked && !confirm('Chiudere? Le righe già salvate resteranno nel registro. Controlla gli invii prima di ricominciare.')))
      return;
    if (locked) update('');
    stop();
    setOpen(false);
    setListening(false);
    setLocked(false);
  };
  if (!open && !eligible.length) return null;
  return (
    <>
      <div className="row wrap ld-actions">
        <button className="btn grow" onClick={() => start(true)}>
          <Icon name="mic" size={17} />
          Racconta a voce
        </button>
        <button className="btn grow" onClick={() => start(false)}>
          Scrivi una frase
        </button>
      </div>
      {open && (
        <SheetDialog label="Racconta la giornata" onClose={close}>
          <div className="modal card sheet stack ld-day">
            <div className="row between">
              <h2 className="h2">{lines.length ? 'Controlla le categorie' : 'Racconta la giornata'}</h2>
              <button className="btn small" disabled={busy} onClick={close}>
                Chiudi
              </button>
            </div>
            <ErrorBox error={error} />
            {!lines.length ? (
              <>
                <select className="input" aria-label="Giornata" disabled={busy} value={day} onChange={(e) => setDay(e.target.value)}>
                  {dates.map((d) => (
                    <option key={d} value={d}>
                      {formatDayShort(d)}
                    </option>
                  ))}
                </select>
                <textarea
                  rows={3}
                  className="input"
                  maxLength={1000}
                  disabled={busy || listening}
                  placeholder="I due da 18 erano taxi, i 32 il pranzo. Aggiungi 6 yuan per l’acqua."
                  value={phrase}
                  onChange={(e) => update(e.target.value)}
                />
                <small className="muted">
                  L’AI riceve la frase, la valuta e le categorie. Gli abbinamenti avvengono sul dispositivo. Puoi sempre scegliere a mano.
                </small>
                <div className="row">
                  <button className="btn" disabled={busy} onClick={record}>
                    {listening ? 'Ferma' : 'Detta'}
                  </button>
                  <button className="btn primary grow" disabled={busy || listening || !phrase.trim()} onClick={propose}>
                    {busy ? 'Analizzo…' : 'Proponi categorie'}
                  </button>
                </div>
                {eligible
                  .filter((t) => t.occurred_at.startsWith(day))
                  .map((t) => (
                    <div className="row between" key={t.id}>
                      <span>{label(t)}</span>
                      <b className="money">{formatMoney(t.amount, t.currency)}</b>
                    </div>
                  ))}
              </>
            ) : (
              <>
                <div className="ld-hero">
                  {formatDayShort(day)} · {phrase}
                </div>
                {lines.map((x, i) => {
                  const candidates = dayMatches(rows, x.amount, x.currency, null);
                  return (
                    <fieldset className="ld-form ld-line stack" disabled={locked} key={x.cid}>
                      <div className="row between">
                        <b>{x.done ? '✓ Salvata' : x.target === 'new' ? 'Da aggiungere' : x.target ? 'Già in Ledgy' : 'Da abbinare'}</b>
                        <b className="money">{formatMoney(-toMilli(x.amount), x.currency)}</b>
                      </div>
                      <select
                        aria-label={`Abbina ${i + 1}`}
                        className="input"
                        value={x.target}
                        onChange={(e) => change(i, { target: e.target.value })}
                      >
                        <option value="">Scegli il pagamento</option>
                        {candidates.map((k) => (
                          <option key={k} value={rows[k].id}>
                            {label(rows[k])}
                          </option>
                        ))}
                        <option value="new">Nuova spesa separata</option>
                      </select>
                      {x.target === 'new' && (
                        <>
                          {!!candidates.length && (
                            <small className="neg">Esiste già un importo uguale. Verifica che sia un’altra spesa.</small>
                          )}
                          <input
                            aria-label="Negozio"
                            className="input"
                            value={x.merchant ?? ''}
                            onChange={(e) => change(i, { merchant: e.target.value })}
                          />
                          <select
                            className="input"
                            aria-label="Conto della nuova spesa"
                            value={x.account}
                            onChange={(e) => change(i, { account: e.target.value })}
                          >
                            <option value="">Scegli conto</option>
                            <AccountOptions />
                          </select>
                          <input
                            type="time"
                            className="input"
                            aria-label="Ora della nuova spesa"
                            value={x.time ?? defaultTime(day)}
                            onChange={(e) => change(i, { time: e.target.value || null })}
                          />
                        </>
                      )}
                      <CategorySelect
                        placeholder="Scegli categoria"
                        value={x.category_id}
                        onChange={(category_id) => change(i, { category_id })}
                      />
                      {!locked && (
                        <button className="btn small" onClick={() => setLines(lines.filter((_, j) => i !== j))}>
                          Escludi
                        </button>
                      )}
                    </fieldset>
                  );
                })}
                <small>{repeated ? 'Scegli movimenti diversi per ogni riga.' : 'Totale delle righe abbinate e delle aggiunte'}</small>
                {!repeated && <b className="money">{[...totals].map(([cur, v]) => formatMoney(v, cur)).join(' + ')}</b>}
                {!locked && (
                  <button className="btn" onClick={() => setLines([])}>
                    Modifica la frase
                  </button>
                )}
                <button className="btn primary" disabled={!valid || busy} onClick={save}>
                  {busy ? 'Salvo…' : locked ? 'Riprova le righe rimaste' : `Classifica ${existing.length} e aggiungi ${added.length}`}
                </button>
              </>
            )}
          </div>
        </SheetDialog>
      )}
    </>
  );
}
