// Altro › Negozi: l'elenco dei negozi, ognuno con la sua scheda (quarto giro, proposta 18). Lo stesso negozio arrivato con nomi
// diversi ("STARBUCKS SEMINYAK", "Starbucks Coffee") si unisce in un nome solo: le proposte vengono dal server, e si può anche
// scegliere a mano.
import { useMemo, useState } from 'react';
import { api } from '../api';
import { useList, useStore } from '../store';
import { Icon } from '../icons';
import { HowItWorks, ErrorBox, Loading, RowIcon, TopBar } from '../ui';
import { countOf, eur } from '../util';
import { MAX_MERGE } from '../../shared/merchants';
import { foldSearch } from '../../shared/text';

interface Data {
  items: { merchant: string; n: number; spent: number }[];
  suggestions: { into: string; names: string[]; n: number }[];
  aliases: { alias: string; merchant: string }[];
}

/** Quanti negozi si vedono prima di «Mostra tutti». */
const FEW = 12;
const HIDDEN_KEY = 'ledgy-merge-hidden';
function hiddenSet(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '[]') as string[]); } catch { return new Set(); }
}

export function Merchants() {
  const store = useStore();
  const { data, error, reload } = useList<Data>('/merchants');
  const [err, setErr] = useState<string | null>(null);
  const [hidden, setHidden] = useState(hiddenSet);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [into, setInto] = useState('');
  const [busy, setBusy] = useState(false);
  const [joining, setJoining] = useState(false);
  const [all, setAll] = useState(false);

  const merge = async (target: string, names: string[]) => {
    setErr(null);
    setBusy(true);
    try {
      const r = await api<{ changed: number }>('/merchants/merge', { method: 'POST', json: { into: target, names } });
      store.toast(`Uniti in “${target}” (${countOf(r.changed, 'movimento', 'movimenti')})`);
      setPicked([]);
      setInto('');
      setJoining(false);
      reload();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const hide = (key: string) => {
    const next = new Set(hidden).add(key);
    setHidden(next);
    try { localStorage.setItem(HIDDEN_KEY, JSON.stringify([...next])); } catch { /* solo su questo dispositivo */ }
  };
  const unalias = async (alias: string) => {
    await api(`/merchants/alias/${encodeURIComponent(alias)}`, { method: 'DELETE' });
    reload();
  };

  const suggestions = (data?.suggestions ?? []).filter((s) => !hidden.has(s.names.slice().sort().join('|')));
  const found = useMemo(() => {
    const s = foldSearch(q.trim());
    return (data?.items ?? []).filter((i) => !s || foldSearch(i.merchant).includes(s));
  }, [data, q]);
  const shown = all ? found : found.slice(0, FEW);
  // Il nome da tenere è sempre uno dei nomi scelti: togliendo quello mostrato si passa al primo rimasto (caso 130).
  const toggle = (name: string) => {
    const next = picked.includes(name) ? picked.filter((x) => x !== name) : [...picked, name];
    setPicked(next);
    if (!into || !next.includes(into)) setInto(next[0] ?? '');
  };

  return (
    <div className="stack" style={{ gap: 12 }}>
      <TopBar heading title="Negozi" backTo="/altro" />
      <HowItWorks>Lo stesso negozio può arrivare con nomi diversi. Uniscili: i movimenti passati prendono il nome scelto e quelli nuovi lo ricevono da soli, con la sua categoria.</HowItWorks>
      <ErrorBox error={error ?? err} />
      {!data ? !error && <Loading /> : (
        <>
          {suggestions.length > 0 && <>
            <span className="section-title">Da unire?</span>
            <div className="stack" style={{ gap: 8 }}>
              {suggestions.map((s) => (
                <SuggestionCard key={s.names.join('|')} s={s} busy={busy} onMerge={merge} onHide={() => hide(s.names.slice().sort().join('|'))} />
              ))}
            </div>
          </>}

          <div className="row between shops-head">
            <span className="section-title">I tuoi negozi</span>
            {data.items.length > 1 && <button className="btn small" aria-pressed={joining} onClick={() => { setJoining(!joining); setPicked([]); }}>{joining ? 'Fine' : 'Unisci nomi'}</button>}
          </div>
          <div className="card shops">
            <input className="input" type="search" placeholder="Cerca un negozio" aria-label="Cerca un negozio" value={q} onChange={(e) => setQ(e.target.value)} />
            {joining && <p className="muted" style={{ margin: 0, fontSize: 14 }}>Scegli i nomi che sono lo stesso negozio.</p>}
            {picked.length >= 2 && (
              <div className="context-banner stack">
                <label className="field"><span>Nome da tenere</span>
                  <select className="input" value={into} onChange={(e) => setInto(e.target.value)} aria-label="Nome da tenere">
                    {picked.map((p) => <option key={p} value={p}>{p}</option>)}
                  </select>
                </label>
                {/* Al massimo MAX_MERGE nomi per volta: prima quelli in più restavano fuori senza dirlo (audit del 10 dic, D19). */}
                {picked.length > MAX_MERGE && <span className="muted" role="status" style={{ fontSize: 13 }}>Al massimo {MAX_MERGE} nomi per volta: togline {picked.length - MAX_MERGE}.</span>}
                <button className="btn primary" disabled={busy || picked.length > MAX_MERGE} onClick={() => merge(picked.includes(into) ? into : picked[0], picked)}>Unisci {picked.length} nomi</button>
              </div>
            )}
            <div>
              {shown.map((i) => (joining ? (
                <label key={i.merchant} className="row shop">
                  <input type="checkbox" checked={picked.includes(i.merchant)} onChange={() => toggle(i.merchant)} />
                  <span className="grow">{i.merchant}</span>
                  <span className="muted" style={{ fontSize: 13 }}>{i.n}×</span>
                </label>
              ) : (
                <a key={i.merchant} className="row shop" href={`#/negozio/${encodeURIComponent(i.merchant)}`}>
                  <span className="grow"><b>{i.merchant}</b><small className="muted">{countOf(i.n, 'volta', 'volte')}</small></span>
                  {i.spent > 0 && <span className="num money">{eur(i.spent)}</span>}
                  <Icon name="next" size={15} />
                </a>
              )))}
            </div>
            {!found.length && <p className="muted" style={{ margin: 0 }}>{q.trim() ? 'Nessun negozio con questo nome.' : 'I negozi compaiono qui con le prime spese.'}</p>}
            {!all && found.length > FEW && <button className="btn ghost" onClick={() => setAll(true)}>Mostra tutti e {found.length}</button>}
          </div>

          {data.aliases.length > 0 && (
            <>
              <span className="section-title">Nomi già uniti</span>
              <div className="list">
                {data.aliases.map((a) => (
                  <div key={a.alias} className="lrow">
                    <span className="grow stack" style={{ gap: 0, minWidth: 0 }}>
                      <span style={{ fontWeight: 600 }}>{a.merchant}</span>
                      <span className="muted" style={{ fontSize: 13 }}>anche “{a.alias}”</span>
                    </span>
                    <button className="btn ghost" aria-label={`Separa ${a.alias}`} onClick={() => unalias(a.alias)}>Separa</button>
                  </div>
                ))}
              </div>
              <p className="muted" style={{ fontSize: 13 }}>Separare vale per i movimenti nuovi: quelli passati restano col nome scelto.</p>
            </>
          )}
        </>
      )}
    </div>
  );
}

function SuggestionCard({ s, busy, onMerge, onHide }: { s: Data['suggestions'][number]; busy: boolean; onMerge: (into: string, names: string[]) => void; onHide: () => void }) {
  const [into, setInto] = useState(s.into);
  return (
    <div className="card stack" style={{ gap: 8 }}>
      <div className="row" style={{ gap: 8, alignItems: 'flex-start' }}>
        <RowIcon name="store" />
        <span className="grow stack" style={{ gap: 2 }}>
          {s.names.map((n) => <span key={n} style={{ fontWeight: n === into ? 700 : 400 }}>{n}</span>)}
          <span className="muted" style={{ fontSize: 13 }}>{countOf(s.n, 'movimento', 'movimenti')}</span>
        </span>
      </div>
      <select className="input" value={into} onChange={(e) => setInto(e.target.value)} aria-label="Nome da tenere">
        {s.names.map((n) => <option key={n} value={n}>Tieni “{n}”</option>)}
      </select>
      <div className="row" style={{ gap: 8 }}>
        <button className="btn grow" onClick={onHide}>Sono diversi</button>
        <button className="btn primary grow" disabled={busy} onClick={() => onMerge(into, s.names)}>Unisci</button>
      </div>
    </div>
  );
}
