// Valuta, saldo e nome di un conto: stavano nel modulo di Altro › Conti, ora sono in vista nella scheda del conto (quarto giro,
// proposta 17: «lascia in vista la valuta conto e correzione saldo»).
import { useEffect, useState } from 'react';
import { parseSignedAmount } from '../shared/money';
import { api, type Account } from './api';
import { heldHere, outboxState, settleSending } from './outbox';
import { useStore } from './store';
import { ErrorBox, Sheet } from './ui';
import { CURRENCIES, formatMoney } from './util';

/** Una modifica del conto: l'errore resta nel modulo, il resto lo dice un avviso. */
function useRun() {
  const store = useStore();
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>, msg: string) => {
    setError(null);
    try {
      await fn();
      await store.refresh();
      store.toast(msg);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  };
  return { run, error, setError };
}

export function AccountMoney({ account: a }: { account: Account }) {
  const { run, error, setError } = useRun();
  const [currency, setCurrency] = useState(a.currency);
  const [target, setTarget] = useState({ text: '', currency: a.currency });
  const [busy, setBusy] = useState(false);
  // Il conto ha cambiato valuta (qui o da un altro dispositivo) mentre nel campo c'era un saldo scritto in quella di prima:
  // il campo si svuota, così 1.800.000 Rp non restano lì pronti a partire come euro (R7).
  useEffect(() => {
    setCurrency(a.currency);
    setTarget((t) => (t.currency === a.currency ? t : { text: '', currency: a.currency }));
  }, [a.currency]);

  /** Saldo vero → correzione del saldo per la differenza (non è una spesa né un'entrata: non tocca statistiche e budget). */
  const correct = async () => {
    // Il saldo scritto vale nella valuta che il conto aveva mentre lo si scriveva: dopo un cambio di valuta (qui o da un
    // altro dispositivo) 1.800.000 Rp partivano come 1.800.000 € (R7). Si svuota e si chiede di riscriverlo.
    if (target.currency !== a.currency) {
      setTarget({ text: '', currency: a.currency });
      setError(`Il conto ora è in ${a.currency}: riscrivi il saldo in ${a.currency}`);
      return;
    }
    const balance = parseSignedAmount(target.text, a.currency);
    if (balance == null) { setError('Importo non valido'); return; }
    // Una spesa appena salvata e ancora in viaggio: si aspetta la risposta. Registrata, il saldo del server la conta.
    // Senza risposta dopo 4 secondi decide il server: se l'ha già registrata (risposta solo in ritardo) corregge, se non
    // è ancora arrivata rifiuta. Prima la correzione partiva subito e, arrivata la spesa, la differenza contava due volte
    // (audit del 10 dic, D26). Una spesa senza conto scelto va dove dice una regola o sul conto principale: può essere questo.
    const here = (p: { json: Record<string, unknown> }) => !p.json.account_id || p.json.account_id === a.id;
    if (outboxState().sending.some(here)) await settleSending();
    const inFlight = outboxState().sending.filter(here).map((p) => p.client_id);
    // Spese di questo conto ancora sul telefono, anche quelle rifiutate da correggere: la correzione si farebbe su un
    // saldo che non le conta e, recuperate, conterebbero due volte (casi 45, 182).
    const held = heldHere().filter((p) => here(p) && !inFlight.includes(p.client_id));
    if (held.length) { setError(`${held.length === 1 ? 'C’è 1 movimento' : `Ci sono ${held.length} movimenti`} di questo conto ancora sul telefono (in attesa, in invio o da correggere): correggi il saldo quando sono partiti.`); return; }
    // Il confronto col saldo lo fa il server, con il saldo di adesso: quello mostrato conta anche le spese future e
    // uguale non vuol dire già giusto (caso 173: 70 € con una spesa di 30 € domani).
    const ok = await run(() => api(`/accounts/${a.id}/adjust`, { method: 'POST', json: { balance, currency: a.currency, in_flight: inFlight } }), 'Saldo corretto: non conta come spesa né come entrata');
    if (ok) setTarget({ text: '', currency: a.currency });
  };
  /**
   * Il tocco su «Correggi». La correzione può aspettare fino a 4 secondi una spesa in viaggio: intanto il pulsante è
   * spento (un secondo tocco mandava due correzioni) e l'errore di prima non resta a schermo (audit del 10 dic, secondo giro).
   */
  const correctOnce = () => {
    setError(null);
    setBusy(true);
    void correct().finally(() => setBusy(false));
  };
  return (
    <section className="card account-money">
      <label className="field"><span>Valuta del conto</span>
        <select className="input" value={currency} onChange={(e) => setCurrency(e.target.value)}>
          {[...new Set([a.currency, ...CURRENCIES])].map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </label>
      {currency !== a.currency && (
        <div className="context-banner stack">
          <span>Il conto passa da {a.currency} a <b>{currency}</b>. Il saldo iniziale si converte al cambio di oggi; i movimenti restano nella loro valuta.</span>
          <div className="row" style={{ gap: 8 }}>
            <button className="btn grow" onClick={() => setCurrency(a.currency)}>Annulla</button>
            <button className="btn primary grow" onClick={() => void run(() => api(`/accounts/${a.id}`, { method: 'PUT', json: { currency } }), `Conto in ${currency}`)}>Cambia valuta</button>
          </div>
        </div>
      )}
      <label className="field"><span>Saldo vero oggi, in {a.currency}</span>
        <div className="row" style={{ gap: 6 }}>
          <input className="input grow num" inputMode="decimal" placeholder={formatMoney(a.balance, a.currency)} value={target.text} onChange={(e) => setTarget({ text: e.target.value, currency: a.currency })} />
          <button className="btn primary" disabled={busy || !target.text.trim()} onClick={correctOnce}>{busy ? 'Un momento…' : 'Correggi'}</button>
        </div>
        <small className="muted">La differenza diventa una correzione del saldo: non conta come spesa né come entrata.</small>
      </label>
      <ErrorBox error={error} />
    </section>
  );
}

export function AccountNameSheet({ account: a, onClose }: { account: Account; onClose: () => void }) {
  const { run, error } = useRun();
  const [name, setName] = useState(a.name);
  const same = !name.trim() || name.trim() === a.name;
  const save = () => { if (!same) void run(() => api(`/accounts/${a.id}`, { method: 'PUT', json: { name: name.trim() } }), 'Nome salvato').then((ok) => { if (ok) onClose(); }); };
  return (
    <Sheet title="Modifica il conto" onClose={onClose} footer={<button className="btn primary grow" disabled={same} onClick={save}>Salva</button>}>
      <label className="field"><span>Nome del conto</span>
        <input className="input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') save(); }} />
      </label>
      <ErrorBox error={error} />
    </Sheet>
  );
}
