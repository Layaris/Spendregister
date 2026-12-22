import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { api, type Tx } from './api';
import { Icon } from './icons';
import { back } from './router';
import { useApi, useStore } from './store';
import { countOf, displayCurrency, formatMoney, missingExchangeRate, movementAmount } from './util';
import { stripMarks } from '../shared/text';

const foodIcons = new Map([['cat_food_groceries', 'basket'], ['cat_food_bar', 'coffee']]);

/** L'icona di una categoria: due sottotipi di Cibo hanno la loro. */
export const categoryIcon = (id: string | null | undefined, icon: string) => (icon === 'food' && id ? foodIcons.get(id.split('~')[0]) ?? icon : icon);

export function CategoryIcon({ id, size = 40 }: { id: string | null | undefined; size?: number }) {
  const { cat, parentOf } = useStore();
  const c = cat(id);
  const p = parentOf(id);
  const color = c?.color ?? p?.color ?? '#7D8790';
  const icon = c?.icon ?? p?.icon ?? (id ? 'dots' : 'question');
  const name = categoryIcon(id, icon);
  return (
    <div className="ic category-icon" style={{ width: size, height: size, '--category-color': color, background: `${color}22` } as CSSProperties}>
      <Icon name={name} size={Math.round(size * 0.55)} />
    </div>
  );
}

/**
 * `sub`: pagamento di un abbonamento (pagina Abbonamenti): un'icona accanto al nome. Le rate registrate da Ledgy lo sono sempre.
 * `pick`: la riga si sceglie invece di aprirsi (Movimenti › Seleziona); `locked` se non si può scegliere.
 */
export function TxRow({ t, inMovements = false, detailed = false, sub = false, current = false, pick }: { t: Tx; current?: boolean; detailed?: boolean; inMovements?: boolean; sub?: boolean; pick?: { on: boolean; locked?: boolean; toggle: () => void } }) {
  const {catName,accounts,archived_accounts} = useStore();
  const account = detailed && (accounts.find(a=>a.id===t.account_id) ?? archived_accounts?.find(a=>a.id===t.account_id))?.name;
  const time = t.occurred_at.slice(11,16);
  // Nella valuta di visualizzazione si mostra l'importo originale (niente cambio avanti e indietro); le altre valute sotto.
  const size = inMovements ? 38 : 40;
  const foreign = t.currency !== displayCurrency();
  const missingRate = missingExchangeRate(t);
  // In Movimenti la riga sta su due linee (22 dic 2026): chi l'ha registrata è un'icona accanto al nome e «Da rivedere»
  // prende il posto della categoria, che manca o va confermata. Altrove restano le etichette.
  const review = t.status === 'review';
  const auto = t.source === 'capture' && !review;
  const kind = t.source === 'adjustment' ? (inMovements ? 'Solo saldo' : 'Non conta come spesa né come entrata')
    : t.type === 'transfer' ? 'Trasferimento tra conti' : catName(t.category_id);
  const row = (
    <>
      {detailed && <time className="ld-time">{time}</time>}
      {t.type === 'transfer'
        ? <div className="ic" style={{ width: size, height: size, background: 'var(--blue-soft)', color: 'var(--blue-ink)' }}><Icon name={t.source === 'adjustment' ? 'wallet' : 'transfer'} size={22} /></div>
        : <CategoryIcon id={t.category_id} size={size} />}
      <div className="grow stack tx-description" style={{ gap: 3 }}>
        <span className="ld-title" style={{ fontWeight: 600 }}>
          <span>{t.merchant ?? t.note ?? (t.type === 'transfer' ? (t.amount > 0 ? 'Trasferimento in entrata' : 'Trasferimento in uscita') : catName(t.category_id))}</span>
          {detailed && <time>{time}</time>}
          {inMovements && auto && <span className="tx-auto"><Icon name="bolt" size={12} label={`Letta da sola${t.card ? ` · ${t.card}` : ''}`} /></span>}
          {(sub || t.source === 'recurring') && t.type === 'expense' && (
            <span style={{ display: 'inline-flex', marginLeft: 5, verticalAlign: '-2px', color: 'var(--muted)' }}>
              <Icon name="repeat" size={14} label={t.source === 'recurring' ? 'Abbonamento registrato da Ledgy' : 'Abbonamento'} />
            </span>
          )}
        </span>
        <span className="muted ld-cat" style={{ fontSize: 13 }}>{account && <b>{account} · </b>}{inMovements && review ? <span className="tx-review">Da rivedere</span> : kind}</span>
        {!inMovements && (review
          ? <span className="chip warn">Da rivedere</span>
          : auto && <span className="chip ok"><Icon name="bolt" size={12} />Auto{t.card ? ` · ${t.card}` : ''}</span>)}
      </div>
      {detailed && <><span className="ld-acc">{account || '—'}</span>
        <span className="ld-native money">{foreign ? formatMoney(t.amount,t.currency) : '—'}</span></>}
      <div className="amt">
        <span className="num money" style={{ fontWeight: 600, color: t.amount > 0 ? 'var(--pos)' : undefined }}>{movementAmount(t)}</span>
        {missingRate && <span className="muted" style={{ fontSize: 12 }}>Cambio assente</span>}
        {foreign && !missingRate && <span className="muted num money" style={{ fontSize: 12 }}>{formatMoney(Math.abs(t.amount), t.currency)}</span>}
      </div>
    </>
  );
  const spent = t.type === 'expense' && t.amount < 0;
  if (!pick) return <a href={`#/m/${t.id}`} className="txrow" data-expense={spent} aria-current={current || undefined}>{row}</a>;
  return (
    <button type="button" role="checkbox" aria-checked={pick.on} disabled={pick.locked} className="txrow tx-pick" data-expense={spent} onClick={pick.toggle}>
      <i aria-hidden="true">{pick.on && <Icon name="check" size={14} />}</i>{row}
    </button>
  );
}

/**
 * La spiegazione della pagina, chiusa di base: quattro pagine si aprivano su un paragrafo grigio invece che
 * sui dati (audit grafico del 12 dic 2026). Resta aperta quando non c'è ancora niente da mostrare.
 */
export function HowItWorks({ open = false, children }: { open?: boolean; children: ReactNode }) {
  return (
    <details className="howto" open={open}>
      <summary>Come funziona</summary>
      <p className="lead">{children}</p>
    </details>
  );
}

/** Schermo da computer: stessa soglia di `.sidenav` in styles.css. Sul telefono la barra laterale non esiste nemmeno nella pagina. */
const WIDE = '(min-width: 1024px)';
export function useWide(query = WIDE) {
  const [wide, setWide] = useState(() => typeof matchMedia === 'function' && matchMedia(query).matches);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const m = matchMedia(query);
    const on = () => setWide(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [query]);
  return wide;
}

export function TopBar({ title, right, backTo = '/', heading = false }: { title?: string; right?: ReactNode; backTo?: string; heading?: boolean }) {
  return (
    <div className={heading ? 'finance-heading' : 'row between'}>
      <button className="iconbtn" aria-label="Indietro" onClick={() => back(backTo)}><Icon name="back" /></button>
      {heading ? <h1>{title}</h1> : title && <span style={{ fontFamily: 'var(--f-display)', fontWeight: 600, fontSize: 17 }}>{title}</span>}
      <div style={{ minWidth: 44, display: 'flex', justifyContent: 'flex-end' }}>{right}</div>
    </div>
  );
}

/** Le voci «Nome · valuta» dei conti attivi, per un `<select>`. */
export function AccountOptions() {
  const store = useStore();
  return <>{store.accounts.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.currency}</option>)}</>;
}

/** Scelta della categoria: un pannello dal basso con ricerca, gruppi, sottocategorie e "+ nuova" con un tap. */
export function CategorySelect({ value, onChange, kind = 'expense', id, placeholder = 'Senza categoria' }: { value: string | null; onChange: (v: string | null) => void; kind?: 'expense' | 'income' | 'all'; id?: string; placeholder?: string }) {
  const store = useStore();
  const [open, setOpen] = useState(false);
  const c = store.cat(value);
  const parent = c?.parent_id ? store.cat(c.parent_id) : null;
  return (
    <>
      <button type="button" id={id} className="input catbtn" onClick={() => setOpen(true)} aria-haspopup="dialog">
        <span className="dot" style={{ background: c?.color ?? parent?.color ?? 'var(--line)' }} />
        <span className="grow" style={{ textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {c ? (parent ? <><span className="muted">{parent.name} › </span>{c.name}</> : c.name) : <span className="muted">{placeholder}</span>}
        </span>
        <span aria-hidden="true" className="muted">▾</span>
      </button>
      {open && <CategorySheet value={value} kind={kind} onPick={(v) => { onChange(v); setOpen(false); }} onClose={() => setOpen(false)} />}
    </>
  );
}

/** Il browser contiene il focus nel pannello in primo piano, anche se si apre una seconda scheda sopra la prima. */
export function SheetDialog({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const panel = ref.current!;
    const trigger = document.activeElement;
    panel.showModal();
    return () => {
      panel.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog ref={ref} className="modal-backdrop native-sheet" aria-label={label}
      onCancel={(e) => { e.preventDefault(); e.stopPropagation(); onClose(); }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      {children}
    </dialog>
  );
}

export function CategorySheet({ value, kind, onPick, onClose }: { value: string | null; kind: 'expense' | 'income' | 'all'; onPick: (v: string | null) => void; onClose: () => void }) {
  const store = useStore();
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState<string | null>(null); // id del gruppo, oppure 'root' per un gruppo nuovo
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const norm = (s: string) => stripMarks(s).toLowerCase();
  const match = (s: string) => !q || norm(s).includes(norm(q));
  const groups = store.categories.filter((c) => !c.parent_id && (kind === 'all' || c.kind === kind));
  const creating = useRef(false);
  const create = async () => {
    if (!name.trim() || creating.current) return;
    creating.current = true;
    setError(null);
    try {
      const parent = adding === 'root' ? null : adding;
      const groupKind = parent ? store.cat(parent)?.kind : kind === 'income' ? 'income' : 'expense';
      const r = await api<{ id: string }>('/categories', { method: 'POST', json: { name: name.trim(), parent_id: parent, kind: groupKind } });
      await store.refresh();
      store.toast(`Categoria “${name.trim()}” creata`);
      onPick(r.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      creating.current = false;
    }
  };
  const addForm = (
    <div className="row" style={{ gap: 6 }}>
      <input className="input grow" autoFocus placeholder={adding === 'root' ? 'Nome della nuova categoria' : 'Nome della sottocategoria'} value={name}
        onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') create(); }} />
      <button className="btn primary" disabled={!name.trim()} onClick={create}>Crea</button>
    </div>
  );
  return (
    <SheetDialog label="Scegli la categoria" onClose={onClose}>
      <div className="modal card sheet">
        <div className="row between"><h2 className="h2">Categoria</h2><button className="btn ghost" onClick={onClose}>Chiudi</button></div>
        <input className="input" type="search" placeholder="Cerca" value={q} onChange={(e) => setQ(e.target.value)} />
        <ErrorBox error={error} />
        <div className="stack" style={{ gap: 14, overflowY: 'auto', paddingBottom: 4 }}>
          <button className="pill" aria-pressed={value == null} style={{ alignSelf: 'flex-start' }} onClick={() => onPick(null)}>Senza categoria</button>
          {groups.map((g) => {
            const kids = store.categories.filter((c) => c.parent_id === g.id);
            const shown = kids.filter((c) => match(c.name) || match(g.name));
            if (q && !shown.length && !match(g.name)) return null;
            return (
              <div key={g.id} className="stack" style={{ gap: 8 }}>
                <button className="row catgroup" aria-pressed={value === g.id} onClick={() => onPick(g.id)}>
                  <span className="dot" style={{ background: g.color ?? 'var(--line)', width: 10, height: 10 }} />{g.name}
                </button>
                <div className="row wrap" style={{ gap: 6 }}>
                  {shown.map((c) => <button key={c.id} className="pill small" aria-pressed={value === c.id} onClick={() => onPick(c.id)}>{c.name}</button>)}
                  {adding !== g.id && <button className="pill small add" onClick={() => { setAdding(g.id); setName(q); }}>+ Sottocategoria</button>}
                </div>
                {adding === g.id && addForm}
              </div>
            );
          })}
          {adding === 'root' ? addForm : <button className="btn" onClick={() => { setAdding('root'); setName(q); }}>+ Nuova categoria</button>}
          <a href="#/categorie" className="muted" style={{ fontSize: 14, alignSelf: 'center' }} onClick={onClose}>Gestisci le categorie</a>
        </div>
      </div>
    </SheetDialog>
  );
}

export interface CardInfo { name: string; count: number; month_spent: number; sources: string[]; fx?: { currency: string | null; markup_bp: number | null; sample_tx_id: string | null; updated_at?: string } | null }

/** Scelta della carta o banca: quelle già conosciute con un tocco, oppure una nuova. */
export function CardSheet({ value, onPick, onClose, extra }: { value: string | null; onPick: (card: string | null) => void; onClose: () => void; extra?: ReactNode }) {
  const { data } = useApi<{ items: CardInfo[] }>('/cards');
  const [name, setName] = useState('');
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal card sheet" role="dialog" aria-modal="true" aria-label="Carta o banca" onClick={(e) => e.stopPropagation()}>
        <div className="row between"><h2 className="h2">Con quale carta?</h2><button className="btn ghost" onClick={onClose}>Chiudi</button></div>
        <span className="muted" style={{ fontSize: 14 }}>Vale per questa notifica e per tutte quelle con lo stesso titolo, già arrivate e future.</span>
        <div className="list" style={{ overflowY: 'auto', flexShrink: 1 }}>
          {data?.items.map((c) => (
            <button key={c.name} className="lrow" onClick={() => onPick(c.name)}>
              <RowIcon name="card" />
              <span className="grow" style={{ fontWeight: 600 }}>{c.name}</span>
              {value === c.name ? <Icon name="check" size={20} /> : <span className="muted" style={{ fontSize: 13 }}>{countOf(c.count, 'spesa', 'spese')}</span>}
            </button>
          ))}
          {value && (
            <button className="lrow" onClick={() => onPick(null)}>
              <span className="lrow-ic"><Icon name="close" size={18} /></span>
              <span className="grow muted">Nessuna carta</span>
            </button>
          )}
        </div>
        <div className="row" style={{ gap: 6 }}>
          <input className="input grow" placeholder="Nuova carta, es. Xplace" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && name.trim()) onPick(name.trim()); }} />
          <button className="btn primary" disabled={!name.trim()} onClick={() => onPick(name.trim())}>Usa</button>
        </div>
        {extra}
      </div>
    </div>
  );
}

export function ErrorBox({ error }: { error: string | null }) {
  return error ? <div className="error" role="alert">{error}</div> : null;
}

/** Attesa di una lettura; se la lettura è fallita si vede l'errore invece di un «Caricamento…» senza fine. */
export function Loading({ error }: { error?: string | null }) {
  return error ? <ErrorBox error={error} /> : <div className="empty">Caricamento…</div>;
}

/**
 * Pulsante per ciò che non si può annullare (scollegare un telefono, togliere una chiave o un lettore): il primo tocco
 * chiede conferma nel pulsante stesso, il secondo esegue. Lasciandolo stare torna com'era.
 */
export function ConfirmButton({ onConfirm, ask = 'Confermi?', className = 'btn', style, label, children }: {
  onConfirm: () => void; ask?: string; className?: string; style?: CSSProperties; label?: string; children: ReactNode;
}) {
  const [asking, setAsking] = useState(false);
  const since = useRef(0);
  useEffect(() => {
    if (!asking) return;
    const timer = setTimeout(() => setAsking(false), 4000);
    return () => clearTimeout(timer);
  }, [asking]);
  return (
    <button type="button" className={className} style={asking ? { ...style, color: 'var(--danger)' } : style} aria-label={label && (asking ? `${ask} ${label}` : label)}
      onBlur={() => setAsking(false)} onClick={() => {
        if (!asking) { setAsking(true); since.current = Date.now(); return; }
        // Un doppio tocco veloce non è una conferma.
        if (Date.now() - since.current < 400) return;
        setAsking(false);
        onConfirm();
      }}>{asking ? ask : children}</button>
  );
}

/** Interruttore acceso/spento (regole, funzioni, notifiche). */
export function Toggle({ on, onChange, label }: { on: boolean; onChange: (next: boolean) => void; label: string }) {
  return (
    <button role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}
      style={{ width: 51, height: 31, borderRadius: 16, border: 0, position: 'relative', flexShrink: 0, cursor: 'pointer', background: on ? 'var(--accent)' : 'var(--line)' }}>
      <span style={{ position: 'absolute', top: 2, left: on ? 22 : 2, width: 27, height: 27, borderRadius: '50%', background: '#fff', boxShadow: '0 1px 3px rgba(0,0,0,.2)', transition: 'left .15s' }} />
    </button>
  );
}

/** Icona nel riquadro colorato all'inizio di una riga d'elenco. */
export function RowIcon({ name }: { name: string }) {
  return <span className="lrow-ic" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}><Icon name={name} size={18} /></span>;
}
