// Il tastierino di Aggiungi: lo stesso per spesa, entrata e giroconto, con il + che somma (quarto giro, proposte 4 e 20).
import { useEffect, useState } from 'react';
import { currencyDecimals, fromMilli, MAX_MILLI, roundMilli, toMilli } from '../shared/money';
import { Icon } from './icons';

/** Importi già sommati con «+» e quello che si sta scrivendo. Cifre senza punti, virgola decimale. */
export interface Typed { parts: string[]; digits: string }

const milliOf = (digits: string) => toMilli(Number(digits.replace(',', '.')) || 0);
export const totalMilli = (t: Typed) => t.parts.reduce((sum, d) => sum + milliOf(d), milliOf(t.digits));

/** «45.000», «12,5»: i punti delle migliaia esistono solo a video. */
export function grouped(digits: string): string {
  if (!digits) return '0';
  const [whole, dec] = digits.split(',');
  return `${(whole || '0').replace(/\B(?=(\d{3})+(?!\d))/g, '.')}${dec !== undefined ? `,${dec}` : ''}`;
}

/** Un tasto: una cifra, «000», la virgola, «+» o «del». Un tasto che darebbe un importo troppo grande non fa niente. */
export function pressKey(t: Typed, key: string, precision: number): Typed {
  const { parts, digits } = t;
  if (key === '+') return milliOf(digits) ? { parts: [...parts, digits.replace(/,$/, '')], digits: '' } : t;
  if (key === 'del') return !digits && parts.length ? { parts: parts.slice(0, -1), digits: parts[parts.length - 1] } : { parts, digits: digits.slice(0, -1) };
  if (key === ',') return !precision || digits.includes(',') ? t : { parts, digits: `${digits || '0'},` };
  if ((!digits || digits === '0') && (key === '0' || key === '000')) return t;
  const [, dec] = digits.split(',');
  if (dec !== undefined && dec.length + key.length > precision) return t;
  const next = { parts, digits: digits === '0' ? key : digits + key };
  return next.digits.length <= 13 && totalMilli(next) <= MAX_MILLI ? next : t;
}

/** Gli stessi importi in una valuta con meno decimali: «1,9» in rupie è «2». */
export function toPrecision(t: Typed, currency: string): Typed {
  const precision = currencyDecimals(currency);
  const fit = (digits: string) => {
    const dec = digits.split(',')[1];
    return dec === undefined || (precision && dec.length <= precision) ? digits : String(fromMilli(roundMilli(milliOf(digits), currency))).replace('.', ',');
  };
  return { parts: t.parts.map(fit), digits: fit(t.digits) };
}

/** Dal numero salvato alle cifre del tastierino. */
export const digitsOf = (amount: unknown): string => (Number(amount) ? String(amount).replace('.', ',') : '');

/**
 * Lo stato del tastierino. `listening`: anche i tasti veri scrivono l'importo, come al computer (caso 152), tranne quando si
 * sta scrivendo in un campo di testo o c'è un pannello aperto.
 */
export function useKeypad(currency: string, start: Typed, listening = true) {
  const [typed, setTyped] = useState<Typed>(start);
  const precision = currencyDecimals(currency);
  const press = (key: string) => setTyped((t) => pressKey(t, key, precision));
  useEffect(() => {
    if (!listening) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement | null)?.closest('input, textarea, select, dialog')) return;
      const key = /^\d$/.test(e.key) || e.key === '+' ? e.key : e.key === ',' || e.key === '.' ? ',' : e.key === 'Backspace' ? 'del' : null;
      if (!key) return;
      press(key);
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const milli = totalMilli(typed);
  const amount = fromMilli(milli);
  return {
    typed, setTyped, press, precision, amount,
    /** L'importo in grande: quello che si scrive, o la somma. */
    shown: grouped(typed.parts.length ? String(amount).replace('.', ',') : typed.digits),
    /** «45.000 + 18.000 + …», se si sta sommando. */
    sum: typed.parts.length ? [...typed.parts.map(grouped), typed.digits ? grouped(typed.digits) : '…'].join(' + ') : null,
  };
}

/** «000» dove non ci sono decimali (rupie), la virgola dove ci sono: il posto liberato è del +. */
export function Keypad({ press, precision, label, disabled, onSave }: { press: (key: string) => void; precision: number; label: string; disabled: boolean; onSave: () => void }) {
  const digit = (k: string) => <button key={k} type="button" onClick={() => press(k)}>{k}</button>;
  return (
    <div className="pad">
      {['1', '2', '3'].map(digit)}
      <button type="button" className="fn" aria-label="Cancella cifra" onClick={() => press('del')}><Icon name="backspace" size={22} /></button>
      {['4', '5', '6'].map(digit)}
      {precision
        ? <button type="button" aria-label="Virgola dei decimali" onClick={() => press(',')}>,</button>
        : <button type="button" className="fn" onClick={() => press('000')}>000</button>}
      {['7', '8', '9'].map(digit)}
      <button type="button" className="fn plus" aria-label="Somma un altro importo" onClick={() => press('+')}>+</button>
      <button type="button" style={{ gridColumn: 'span 2' }} onClick={() => press('0')}>0</button>
      <button type="button" className="save" disabled={disabled} onClick={onSave}>{label}</button>
    </div>
  );
}
