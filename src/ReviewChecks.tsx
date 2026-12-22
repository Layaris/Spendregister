import type { ReactNode } from 'react';
import { AMBIGUOUS, ARCHIVED_TARGET, PICK_SOURCE, reasonList } from '../shared/review';
import type { Tx } from './api';
import { AccountOptions } from './ui';
import { formatMoney } from './util';

/** Dubbi che una categoria non chiude: importo letto in modo ambiguo e conto da scegliere. */
export const openChecks = (t: Pick<Tx, 'review_reason'>) => reasonList(t.review_reason).filter((r) => r === AMBIGUOUS || r === ARCHIVED_TARGET || r === PICK_SOURCE);

/**
 * Di un prelievo da un conto sconosciuto restano da rivedere i due lati, ma il conto si sceglie su quello che esce: in
 * elenco basta lui, e scegliendo il conto si chiudono tutti e due.
 */
export const withoutArrivals = <T extends Pick<Tx, 'type' | 'amount' | 'transfer_group' | 'review_reason'>>(items: T[]): T[] =>
  items.filter((t) => !(t.type === 'transfer' && t.amount > 0 && openChecks(t).includes(PICK_SOURCE)
    && items.some((o) => o.amount < 0 && !!o.transfer_group && o.transfer_group === t.transfer_group)));

/**
 * Risposte ai dubbi che la categoria non chiude (audit del 22 dic 2026). Prima un prelievo chiedeva una categoria che non
 * serviva, e un importo dubbio letto bene (o il conto principale al posto di uno archiviato) restava da rivedere per
 * sempre: riscrivere lo stesso valore non salvava niente.
 */
export function ReviewChecks({ t, save, children, className = 'ux-options' }: { t: Tx; save: (json: Record<string, unknown>, msg: string) => void; children?: ReactNode; className?: string }) {
  const why = openChecks(t);
  const source = why.includes(PICK_SOURCE) && t.amount < 0;
  if (!why.includes(AMBIGUOUS) && !why.includes(ARCHIVED_TARGET) && !source) return children ? <div className={className}>{children}</div> : null;
  return (
    <div className={className}>
      {why.includes(AMBIGUOUS) && (
        <button className="btn grow" onClick={() => save({ amount: Math.abs(t.amount) / 1000 }, 'Importo confermato')}>
          {formatMoney(Math.abs(t.amount), t.currency)} è giusto
        </button>
      )}
      {(source || why.includes(ARCHIVED_TARGET)) && (
        <select className="input grow" aria-label={source ? 'Conto da cui hai prelevato' : 'Conto del movimento'} value=""
          onChange={(e) => save({ account_id: e.target.value }, 'Conto salvato')}>
          <option value="" disabled>{source ? 'Da quale conto?' : 'Quale conto?'}</option>
          <AccountOptions />
        </select>
      )}
      {children}
    </div>
  );
}
