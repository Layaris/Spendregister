// Gli ultimi mesi a colpo d'occhio: una colonna per mese con il suo importo (quarto giro, proposte 8 e 18).
import { eurRound, eurShort, MONTH_NAMES } from './util';

export interface MonthBar { month: string; value: number; /** Quante volte, sotto il nome del mese. */ count?: number }
/** `partial`: il mese in corso non è finito, la sua colonna è più chiara. */
export function MonthBars({ months, color = 'var(--accent)', partial }: { months: MonthBar[]; color?: string; partial?: string }) {
  const top = Math.max(1, ...months.map((m) => m.value));
  return (
    <div className="month-bars" style={{ gridTemplateColumns: `repeat(${months.length}, minmax(0, 1fr))` }}>
      {months.map((m) => (
        <div key={m.month}>
          <small className="num money" title={eurRound(m.value)}>{m.value ? eurShort(m.value) : '–'}</small>
          <i style={{ height: `${Math.max(2, (m.value / top) * 100)}%`, background: m.value > 0 ? color : 'var(--line)', opacity: m.month === partial && m.value > 0 ? 0.55 : undefined }} />
          <span>{MONTH_NAMES[Number(m.month.slice(5, 7)) - 1].slice(0, 3)}</span>
          {m.count !== undefined && <em>{m.count ? `${m.count}×` : ''}</em>}
        </div>
      ))}
    </div>
  );
}
