// La barra del budget e le sue soglie, usate anche da Home e Ripartizione del reddito: stanno qui e non nella pagina
// Budget, che si carica a parte (src/App.tsx).

/** Colore della barra: verde, arancio dall'80%, rosso oltre il 100%. */
export const budgetTone = (pct: number) => (pct > 100 ? 'var(--neg)' : pct >= 80 ? 'var(--budget-warning)' : 'var(--pos)');

/** Barra con la tacca di "oggi": a sinistra della tacca sei nel ritmo, a destra lo stai superando. */
export function BudgetBar({ spent, amount, dayPct, height = 10 }: { spent: number; amount: number; dayPct?: number; height?: number }) {
  // Senza tetto (0 €: percentuale delle entrate su un mese senza entrate) qualunque spesa è già oltre. Con 0 la barra
  // restava vuota e verde accanto a «Hai superato di …» (audit del 12 dic 2026, secondo giro).
  const pct = amount > 0 ? (spent / amount) * 100 : spent > 0 ? 999 : 0;
  return (
    <span style={{ display: 'block', position: 'relative', height, borderRadius: height / 2, background: 'var(--sunken)' }}>
      <span style={{ position: 'absolute', inset: 0, width: `${Math.min(pct, 100)}%`, borderRadius: height / 2, background: budgetTone(pct) }} />
      {dayPct != null && dayPct > 0 && dayPct < 100 && <span aria-hidden="true" style={{ position: 'absolute', left: `${dayPct}%`, top: -3, width: 2, height: height + 6, borderRadius: 1, background: 'var(--ink)', opacity: 0.35 }} />}
    </span>
  );
}

/** Quota spesa di una riga, per il colore della barra: senza tetto qualunque spesa è già oltre. */
export const share = (spent: number, amount: number) => (amount > 0 ? Math.min(999, (spent / amount) * 100) : spent > 0 ? 999 : 0);
/** Corre più del mese: la quota spesa supera di oltre 5 punti la parte di mese già passata. */
export const runsFast = (c: { spent: number; amount: number }, dayPct: number) => share(c.spent, c.amount) > dayPct + 5;
