// L'andamento di un saldo, in Statistiche e nella scheda di un conto. Facendoci scorrere il dito si legge un giorno: quando era
// e quanto c'era (quarto giro, proposta 25). Con il mouse basta passarci sopra, da tastiera ci sono le frecce.
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { formatDayShort, localDay, svgPath, yearOf } from './util';

const W = 340;
/** Il giorno sotto il dito: `x` da 0 a 1 sulla larghezza del grafico. */
export const pointAt = (x: number, count: number) => Math.max(0, Math.min(count - 1, Math.round(x * (count - 1))));

/** `span`: quanto tempo mostra, scritto fra le due date al posto di minimo e massimo (scheda di un conto). */
export function BalanceLine({ points, money, label, height = 170, span: during }: { points: Array<{ day: string; balance: number }>; money: (milli: number) => string; label: string; height?: number; span?: string }) {
  const [at, setAt] = useState<number | null>(null);
  // Alzato il dito il valore resta il tempo di leggerlo.
  const later = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(later.current), []);
  const values = points.map((p) => p.balance);
  const min = Math.min(...values), max = Math.max(...values), span = max - min || 1;
  const xy = values.map((v, i) => [(i / (values.length - 1)) * (W - 8) + 4, height - 12 - ((v - min) / span) * (height - 24)]);
  const line = svgPath(xy);
  const end = xy[xy.length - 1];
  const dayText = (day: string) => (day === localDay() ? 'oggi' : formatDayShort(day) + yearOf(day));
  const show = (e: PointerEvent<HTMLElement>) => {
    clearTimeout(later.current);
    const r = e.currentTarget.getBoundingClientRect();
    setAt(pointAt((e.clientX - r.left) / r.width, values.length));
  };
  const keys = (e: KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, Home: -values.length, End: values.length }[e.key];
    if (!step) return;
    e.preventDefault();
    setAt(Math.max(0, Math.min(values.length - 1, (at ?? values.length - 1) + step)));
  };
  const here = at != null && at < points.length ? points[at] : null;
  const left = here ? (xy[at!][0] / W) * 100 : 0;
  return (
    <div className={`balance-line ${during ? 'small' : ''}`}>
      <div className="balance-head">
        {here
          ? <span className="balance-bubble" style={{ left: `${left}%`, transform: `translateX(-${left}%)` }}><b className="num money">{money(here.balance)}</b><small>{dayText(here.day)}</small></span>
          // Una riga sola: «max» a sinistra e «min» a destra sembravano riferiti ai due estremi del grafico.
          : !during && <span className="muted"><span className="num money">min {money(min)}</span> · <span className="num money">max {money(max)}</span></span>}
      </div>
      <div className="balance-area" tabIndex={0} role="slider" aria-label={label} aria-valuemin={0} aria-valuemax={values.length - 1} aria-valuenow={at ?? values.length - 1}
        aria-valuetext={`${dayText(points[at ?? values.length - 1].day)}: ${money(values[at ?? values.length - 1])}`}
        onKeyDown={keys} onBlur={() => setAt(null)}
        onPointerDown={(e) => { if (e.pointerType !== 'mouse') e.currentTarget.setPointerCapture(e.pointerId); show(e); }}
        onPointerMove={(e) => { if (e.pointerType === 'mouse' || e.buttons) show(e); }}
        onPointerUp={(e) => { if (e.pointerType !== 'mouse') later.current = setTimeout(() => setAt(null), 2500); }}
        // Il dito è diventato uno scorrimento della pagina.
        onPointerCancel={() => setAt(null)} onPointerLeave={(e) => { if (e.pointerType === 'mouse') setAt(null); }}>
        <svg viewBox={`0 0 ${W} ${height}`} width="100%" height={height} preserveAspectRatio="none" aria-hidden="true">
          <path d={`${line} L${end[0]} ${height} L4 ${height} Z`} fill="var(--accent-soft)" />
          <path d={line} fill="none" stroke="var(--accent)" strokeWidth={2.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </svg>
        {here
          ? <i className="balance-cursor" style={{ left: `${left}%` }}><i style={{ top: xy[at!][1] }} /></i>
          : <i className="balance-end" style={{ left: `${(end[0] / W) * 100}%`, top: end[1] }} />}
      </div>
      <div className="row between muted balance-ends"><span>{dayText(points[0].day)}</span>{during && <span>{during}</span>}<span>{dayText(points[points.length - 1].day)}</span></div>
    </div>
  );
}
