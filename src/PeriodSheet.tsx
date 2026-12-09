// Scelta del periodo (mese, anno, da inizio anno, date a scelta…): la stessa per Home e Statistiche.
import { useState } from 'react';
import { setPeriod, usePeriodSpec } from './period';
import { localDay, MONTH_NAMES, PERIOD_KINDS, type PeriodKind } from './util';

export function PeriodSheet({ onClose }: { onClose: () => void }) {
  const spec = usePeriodSpec();
  const [range, setRange] = useState({ from: spec.from ?? localDay(new Date(new Date().getFullYear(), new Date().getMonth(), 1)), to: spec.to ?? localDay() });
  // «Da un mese a oggi»: mese e anno di partenza, mai dopo il mese di oggi.
  const now = localDay();
  const [since, setSince] = useState(spec.kind === 'since' && spec.from ? spec.from.slice(0, 7) : `${now.slice(0, 4)}-01`);
  const years = Array.from({ length: 6 }, (_, i) => String(Number(now.slice(0, 4)) - 5 + i));
  const sinceOk = /^\d{4}-\d{2}$/.test(since) && since <= now.slice(0, 7);
  const pick = (kind: PeriodKind) => {
    setPeriod({ kind, offset: 0 });
    onClose();
  };
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal card" role="dialog" aria-modal="true" aria-label="Seleziona periodo" onClick={(e) => e.stopPropagation()} style={{ gap: 4 }}>
        <div className="row between"><h2 className="h2">Seleziona periodo</h2><button className="btn ghost" onClick={onClose}>Annulla</button></div>
        {PERIOD_KINDS.filter(([k]) => k !== 'custom').map(([k, label]) => (
          <button key={k} className="sheet-option" aria-pressed={spec.kind === k} onClick={() => pick(k)}>{label}</button>
        ))}
        <div className="stack" style={{ gap: 8, padding: '10px 0', borderBottom: '1px solid var(--line)' }}>
          <span className="label">Da un mese a oggi</span>
          <div className="row" style={{ gap: 8 }}>
            <select className="input" style={{ flex: '1 1 0', minWidth: 0, width: 'auto' }} aria-label="Mese di partenza" value={since.slice(5, 7)} onChange={(e) => setSince(`${since.slice(0, 4)}-${e.target.value}`)}>
              {MONTH_NAMES.map((m, i) => <option key={m} value={String(i + 1).padStart(2, '0')}>{m}</option>)}
            </select>
            <select className="input" style={{ flex: '0 0 96px', width: 96 }} aria-label="Anno di partenza" value={since.slice(0, 4)} onChange={(e) => setSince(`${e.target.value}-${since.slice(5, 7)}`)}>
              {years.map((y) => <option key={y} value={y}>{y}</option>)}
            </select>
          </div>
          <button className="btn primary" aria-pressed={spec.kind === 'since'} disabled={!sinceOk}
            onClick={() => { setPeriod({ kind: 'since', offset: 0, from: `${since}-01` }); onClose(); }}>
            {sinceOk ? `Da ${MONTH_NAMES[Number(since.slice(5, 7)) - 1]} ${since.slice(0, 4)} a oggi` : 'Scegli un mese passato'}
          </button>
        </div>
        <div className="stack" style={{ gap: 8, paddingTop: 8 }}>
          <span className="label">Dal … al …</span>
          <div className="row" style={{ gap: 8 }}>
            <input className="input grow" type="date" aria-label="Dal" value={range.from} max={range.to} onChange={(e) => setRange({ ...range, from: e.target.value })} />
            <input className="input grow" type="date" aria-label="Al" value={range.to} min={range.from} onChange={(e) => setRange({ ...range, to: e.target.value })} />
          </div>
          <button className="btn primary" disabled={!range.from || !range.to || range.from > range.to}
            onClick={() => { setPeriod({ kind: 'custom', offset: 0, from: range.from, to: range.to }); onClose(); }}>Mostra queste date</button>
        </div>
      </div>
    </div>
  );
}

/** Le frecce scorrono il periodo; non per "da inizio anno" e date a scelta. */
export const periodArrows = (kind: PeriodKind) => kind !== 'ytd' && kind !== 'custom' && kind !== 'since';
