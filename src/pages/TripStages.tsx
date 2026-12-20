import { useState } from 'react';
import { readStages, type Stage } from '../../shared/stages';
import { shiftDay } from '../../shared/time';
import { api } from '../api';
import { useStore } from '../store';
import { AccountOptions, ErrorBox } from '../ui';
import { CURRENCIES, formatDayShort, eur, formatMoney } from '../util';

export type StageTrip = {
  id: string;
  start_date: string;
  end_date: string;
  stages?: string | null;
  stage_days?: Array<{ day: string; currency: string; eur: number; amount: number; missing: number }>;
};

export function TripStages({ trip, reload }: { trip: StageTrip; reload: () => void }) {
  const store = useStore();
  const stages = readStages(trip.stages, trip.start_date, trip.end_date);
  const [draft, setDraft] = useState<Stage[] | null>(null);
  const [expected, setExpected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const add = (list: Stage[]) => {
    const last = list.at(-1)?.end;
    const start = last && last < trip.end_date ? shiftDay(last, 1) : trip.start_date;
    setDraft([...list, { name: '', currency: store.accounts[0]?.currency ?? 'EUR', account_id: null, start, end: start }]);
  };
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/trips/${trip.id}/stages`, { method: 'PUT', json: { stages: draft, expected } });
      setDraft(null);
      reload();
      store.toast('Tappe salvate');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const part = (stage?: Stage) => {
    const match = (s: Stage, day: string) => day >= s.start && day <= s.end;
    const days = trip.stage_days?.filter((d) => (stage ? match(stage, d.day) : !stages.some((s) => match(s, d.day)))) ?? [];
    if (!stage && !days.length) return null;
    const native = new Map<string, number>();
    for (const d of days) native.set(d.currency, (native.get(d.currency) ?? 0) + d.amount);
    const acc = store.accounts.find((a) => a.id === stage?.account_id);
    const missing = days.some((d) => d.missing);
    return (
      <div className="row between ld-stage" key={stage?.start ?? 'common'}>
        <span>
          <b>{stage?.name ?? 'Costi comuni'}</b>
          <small>
            {stage
              ? `${formatDayShort(stage.start)} – ${formatDayShort(stage.end)} · ${acc?.name ?? (stage.account_id ? 'Conto non disponibile' : 'Conto abituale')} · ${stage.currency}`
              : 'Fuori dalle tappe'}
          </small>
        </span>
        <span className="num money">
          <b>{missing ? 'Cambio mancante' : eur(days.reduce((v, d) => v + d.eur, 0))}</b>
          <small>{[...native].map(([cur, v]) => formatMoney(v, cur)).join(' + ')}</small>
        </span>
      </div>
    );
  };
  return (
    <section className="card finance-card stack">
      <div className="row between">
        <h2>Tappe del viaggio</h2>
        {!draft && (
          <button
            className="btn small"
            onClick={() => {
              setExpected(trip.stages ?? null);
              if (stages.length) setDraft(stages);
              else add([]);
            }}
          >
            {stages.length ? 'Modifica tappe' : 'Aggiungi tappa'}
          </button>
        )}
      </div>
      {!draft && stages.length > 0 && (
        <div>
          {stages.map((s) => part(s))}
          {part()}
        </div>
      )}
      <small className="muted">
        Conto e valuta sono suggeriti solo quando apri una nuova spesa nei giorni della tappa. Gli acquisti restano invariati.
      </small>
      {draft && (
        <fieldset disabled={busy} className="ld-form stack">
          {draft.map((s, i) => {
            const change = (patch: Partial<Stage>) => setDraft(draft.map((v, j) => (i === j ? { ...v, ...patch } : v)));
            return (
              <div className="ld-edit" key={i}>
                <label>
                  Tappa {i + 1}
                  <input
                    className="input"
                    placeholder="Luogo"
                    maxLength={80}
                    value={s.name}
                    onChange={(e) => change({ name: e.target.value })}
                  />
                </label>
                <button className="btn small" onClick={() => setDraft(draft.filter((_, j) => j !== i))}>
                  Rimuovi
                </button>
                <label>
                  Dal
                  <input
                    className="input"
                    type="date"
                    min={trip.start_date}
                    max={trip.end_date}
                    value={s.start}
                    onChange={(e) => change({ start: e.target.value, end: e.target.value > s.end ? e.target.value : s.end })}
                  />
                </label>
                <label>
                  Al
                  <input
                    className="input"
                    type="date"
                    min={s.start}
                    max={trip.end_date}
                    value={s.end}
                    onChange={(e) => change({ end: e.target.value })}
                  />
                </label>
                <label>
                  Conto
                  <select
                    className="input"
                    value={s.account_id ?? ''}
                    onChange={(e) => {
                      const acc = store.accounts.find((a) => a.id === e.target.value);
                      change({ account_id: acc?.id ?? null, currency: acc?.currency ?? s.currency });
                    }}
                  >
                    <option value="">Abituale</option>
                    <AccountOptions />
                    {s.account_id && !store.accounts.some((a) => a.id === s.account_id) && (
                      <option disabled value={s.account_id}>
                        Da cambiare
                      </option>
                    )}
                  </select>
                </label>
                <label>
                  Valuta
                  <select className="input" value={s.currency} onChange={(e) => change({ currency: e.target.value })}>
                    {[...new Set([...CURRENCIES, s.currency])].map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                </label>
              </div>
            );
          })}
          <ErrorBox error={error} />
          <div className="row wrap">
            <button className="btn" disabled={draft.length >= 40} onClick={() => add(draft)}>
              Altra tappa
            </button>
            <button
              className="btn"
              onClick={() => {
                setDraft(null);
                setError(null);
              }}
            >
              Annulla
            </button>
            <button className="btn primary" onClick={save}>
              Salva le tappe
            </button>
          </div>
        </fieldset>
      )}
    </section>
  );
}
