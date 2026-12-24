import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { api, type Tx } from './api';
import { categoryIcon } from './categoryIcons';
import { Icon } from './icons';
import { navigate, openPanel } from './panels';
import { back } from './router';
import { useApi, useStore } from './store';
import { countOf, displayCurrency, formatDayShort, formatMoney, formatWhen, localDay, missingExchangeRate, movementAmount, addDays, yearOf } from './util';
import { stripMarks } from '../shared/text';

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

/** «oggi», «ieri», «23 dic». */
export const dayName = (day: string, today = localDay()) => (day === today ? 'oggi' : day === addDays(today, -1) ? 'ieri' : formatDayShort(day) + yearOf(day, today));

/**
 * `sub`: pagamento di un abbonamento (pagina Abbonamenti): un'icona accanto al nome. Le rate registrate da Ledgy lo sono sempre.
 * `pick`: la riga si sceglie invece di aprirsi (Movimenti › Seleziona); `locked` se non si può scegliere.
 * `day`: anche il giorno, dove le righe non stanno sotto l'intestazione di un giorno. `fresh`: arrivato da solo dall'ultima volta.
 */
export function TxRow({ t, inMovements = false, detailed = false, sub = false, current = false, fresh = false, day = false, pick }: { t: Tx; current?: boolean; fresh?: boolean; day?: boolean; detailed?: boolean; inMovements?: boolean; sub?: boolean; pick?: { on: boolean; locked?: boolean; toggle: () => void } }) {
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
        <span className="muted ld-cat" style={{ fontSize: 13 }}>{account && <b>{account} · </b>}{day && `${dayName(t.occurred_at.slice(0, 10))} · `}{inMovements && review ? <span className="tx-review">Da rivedere</span> : kind}</span>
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
  if (!pick) return <a href={`#/m/${t.id}`} className="txrow" data-expense={spent} data-fresh={fresh || undefined} aria-current={current || undefined}>{row}</a>;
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
        {c && <CategoryIcon id={c.id} size={26} />}
        <span className="grow catbtn-name">
          {parent && <span className="muted group">{parent.name} › </span>}
          {c ? <span>{c.name}</span> : <span className="muted">{placeholder}</span>}
        </span>
        <Icon name="down" size={16} />
      </button>
      {open && <CategorySheet value={value} kind={kind} onPick={(v) => { onChange(v); setOpen(false); }} onClose={() => setOpen(false)} />}
    </>
  );
}

/**
 * Il browser contiene il focus nel pannello in primo piano, anche se si apre una seconda scheda sopra la prima. «Indietro»
 * chiude il pannello, non la pagina (src/panels.ts).
 */
function SheetDialog({ label, role, onClose, children }: { label: string; role?: 'alertdialog'; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const panel = ref.current!;
    const trigger = document.activeElement;
    panel.showModal();
    document.documentElement.toggleAttribute('data-panel', true);
    const gone = openPanel(() => close.current());
    return () => {
      gone();
      panel.close();
      document.documentElement.toggleAttribute('data-panel', !!document.querySelector('dialog[open]'));
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);
  // Il tocco fuori vale se è anche cominciato fuori: il dito che si alza dopo aver tenuto premuto +, o un testo
  // selezionato trascinando oltre il bordo, non chiudono niente.
  const outside = useRef(false);
  const follow = (e: MouseEvent) => {
    const a = (e.target as Element).closest?.<HTMLAnchorElement>('a[href^="#"]');
    if (!a || e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(a.getAttribute('href')!);
  };
  return (
    <dialog ref={ref} role={role} className="modal-backdrop native-sheet" aria-label={label}
      onCancel={(e) => { e.preventDefault(); e.stopPropagation(); onClose(); }}
      // Al secondo Esc (o «indietro») di fila il browser chiude da sé, anche se il pannello non doveva ancora chiudersi:
      // con «Svuota il bilancio» in corso spariva, l'errore non si vedeva e il pulsante non lo riapriva più (24 dic 2026).
      onClose={(e) => { if (e.target === e.currentTarget) { onClose(); setTimeout(() => { if (ref.current && !ref.current.open) ref.current.showModal(); }); } }}
      onPointerDown={(e) => { outside.current = e.target === e.currentTarget; }}
      onClick={(e) => { if (e.target !== e.currentTarget) follow(e); else if (outside.current) onClose(); }}>
      {children}
    </dialog>
  );
}

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Trascinato giù di tanto, o con un colpo veloce, il pannello si chiude. */
export const flungDown = (px: number, ms: number) => px > 110 || (px > 30 && px / Math.max(1, ms) > 0.55);

/**
 * L'unico tipo di pannello (quarto giro, proposta 1): sale dal basso a tutta larghezza, la X sta sempre nello stesso
 * posto, il contenuto scorre e i pulsanti di `footer` restano in vista. Si chiude anche trascinandolo giù, toccando fuori e
 * tornando indietro. Sugli schermi larghi è un riquadro al centro. `onClose` può rifiutare: con un'operazione in corso resta.
 */
export function Sheet({ title, sub, label, role, onClose, footer, extra, children, className = '' }: {
  title: string; /** Sotto il titolo. */ sub?: ReactNode; /** Nome per chi non vede, se diverso dal titolo. */ label?: string; role?: 'alertdialog';
  onClose: () => void; footer?: ReactNode; /** Accanto alla X. */ extra?: ReactNode; children?: ReactNode; className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const from = useRef<{ y: number; at: number } | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const settle = (e: PointerEvent) => {
    const start = from.current;
    if (!start) return;
    from.current = null;
    const el = box.current!;
    el.style.transition = '';
    if (e.type !== 'pointerup' || !flungDown(e.clientY - start.y, Date.now() - start.at)) { el.style.transform = ''; return; }
    // Scende fino in fondo e poi si chiude; se non può chiudersi torna su.
    el.style.transform = 'translateY(100%)';
    setTimeout(() => {
      close.current();
      setTimeout(() => { if (box.current) box.current.style.transform = ''; }, 80);
    }, calm() ? 0 : 170);
  };
  const drag = {
    onPointerDown: (e: PointerEvent) => {
      if (e.button || !matchMedia('(max-width: 599px)').matches) return;
      from.current = { y: e.clientY, at: Date.now() };
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    onPointerMove: (e: PointerEvent) => {
      if (!from.current) return;
      box.current!.style.transition = 'none';
      box.current!.style.transform = `translateY(${Math.max(0, e.clientY - from.current.y)}px)`;
    },
    onPointerUp: settle, onPointerCancel: settle,
  };
  return (
    <SheetDialog label={label ?? title} role={role} onClose={onClose}>
      <div ref={box} className={`panel ${className}`}>
        <div className="panel-grip" {...drag}><i /></div>
        <header>
          <div className="grow" {...drag}><h2>{title}</h2>{sub && <small className="muted">{sub}</small>}</div>
          {extra}
          <button type="button" className="panel-x" aria-label="Chiudi" onClick={onClose}><Icon name="close" size={18} /></button>
        </header>
        <div className="panel-body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </div>
    </SheetDialog>
  );
}

/** Le categorie più usate fra gli ultimi movimenti, dalla più frequente: di solito quella giusta è qui. */
export function usualCategories(items: Array<Pick<Tx, 'category_id'>>, fits: (id: string) => boolean, most = 8): string[] {
  const uses = new Map<string, number>();
  for (const { category_id: id } of items) if (id && fits(id)) uses.set(id, (uses.get(id) ?? 0) + 1);
  return [...uses].sort((a, b) => b[1] - a[1]).slice(0, most).map(([id]) => id);
}

/**
 * Scelta della categoria (quarto giro, proposta 3): le più usate in cima, una striscia per saltare al gruppo e ogni
 * categoria con la sua icona. `subject`: il movimento a cui si cambia, quando si sceglie dall'elenco.
 */
export function CategorySheet({ value, kind, onPick, onClose, subject }: { value: string | null; kind: 'expense' | 'income' | 'all'; onPick: (v: string | null) => void; onClose: () => void; subject?: Tx }) {
  const store = useStore();
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState<string | null>(null); // id del gruppo, oppure 'root' per un gruppo nuovo
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const norm = (s: string) => stripMarks(s).toLowerCase();
  const match = (s: string) => !q || norm(s).includes(norm(q));
  const groups = store.categories.filter((c) => !c.parent_id && (kind === 'all' || c.kind === kind));
  const recent = useApi<{ items: Tx[] }>(`/transactions?limit=120${kind === 'all' ? '' : `&type=${kind}`}`);
  const usual = useMemo(() => usualCategories(recent.data?.items ?? [], (id) => { const c = store.cat(id); return !!c && (kind === 'all' || c.kind === kind); }), [recent.data, store, kind]);
  const list = useRef<HTMLDivElement>(null);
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
  const start = (parent: string) => { setAdding(parent); setName(q); };
  const addForm = (
    <div className="row" style={{ gap: 6 }}>
      <input className="input grow" autoFocus placeholder={adding === 'root' ? 'Nome della nuova categoria' : 'Nome della sottocategoria'} value={name}
        onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') create(); }} />
      <button className="btn primary" disabled={!name.trim()} onClick={create}>Crea</button>
    </div>
  );
  const tile = (id: string, text = store.catName(id), whole?: string) => (
    <button key={id} type="button" className="cat-tile" aria-pressed={value === id} aria-label={whole} onClick={() => onPick(id)}>
      <CategoryIcon id={id} size={46} /><span>{text}</span>
    </button>
  );
  return (
    <Sheet title="Categoria" label="Scegli la categoria" onClose={onClose} className="panel-tall">
      {subject && (
        <div className="cat-subject">
          <span className="grow"><b>{subject.merchant ?? subject.note ?? 'Movimento'}</b><small>{formatWhen(subject.occurred_at)}</small></span>
          <b className="num money">{movementAmount(subject)}</b>
        </div>
      )}
      <label className="cat-find">
        <Icon name="search" size={17} />
        <input className="input" type="search" aria-label="Cerca una categoria" placeholder="Cerca fra le categorie" value={q} onChange={(e) => setQ(e.target.value)} />
      </label>
      {!q && groups.length > 2 && (
        <nav className="cat-jump" aria-label="Vai al gruppo">
          {groups.map((g) => (
            <button key={g.id} type="button" aria-label={`Vai a ${g.name}`} title={g.name}
              onClick={() => list.current?.querySelector(`[data-group="${CSS.escape(g.id)}"]`)?.scrollIntoView({ block: 'start', behavior: calm() ? 'auto' : 'smooth' })}>
              <CategoryIcon id={g.id} size={32} />
            </button>
          ))}
        </nav>
      )}
      <ErrorBox error={error} />
      <div ref={list} className="cat-groups">
        {!q && usual.length > 2 && <section><h3>Più usate</h3><div className="cat-tiles">{usual.map((id) => tile(id))}</div></section>}
        {groups.map((g) => {
          const kids = store.categories.filter((c) => c.parent_id === g.id);
          const shown = kids.filter((c) => match(c.name) || match(g.name));
          if (q && !shown.length && !match(g.name)) return null;
          return (
            <section key={g.id} data-group={g.id}>
              <h3>{g.name}</h3>
              <div className="cat-tiles">
                {match(g.name) && (kids.length ? tile(g.id, 'In generale', `${g.name}, in generale`) : tile(g.id))}
                {shown.map((c) => tile(c.id))}
                {adding !== g.id && (
                  <button type="button" className="cat-tile add" aria-label={`Nuova sottocategoria di ${g.name}`} onClick={() => start(g.id)}>
                    <span className="cat-plus"><Icon name="plus" size={20} /></span><span>Nuova</span>
                  </button>
                )}
              </div>
              {adding === g.id && addForm}
            </section>
          );
        })}
        {q && !groups.some((g) => match(g.name) || store.categories.some((c) => c.parent_id === g.id && match(c.name))) && <p className="muted" style={{ margin: 0 }}>Nessuna categoria con questo nome.</p>}
        {adding === 'root' && addForm}
        <div className="cat-last">
          <button type="button" className="btn ghost" aria-pressed={value == null} onClick={() => onPick(null)}>Senza categoria</button>
          {adding !== 'root' && <button type="button" className="btn ghost" onClick={() => start('root')}>Nuovo gruppo</button>}
          <a href="#/categorie" className="btn ghost" onClick={onClose}>Gestisci</a>
        </div>
      </div>
    </Sheet>
  );
}

export interface CardInfo { name: string; count: number; month_spent: number; sources: string[]; fx?: { currency: string | null; markup_bp: number | null; sample_tx_id: string | null; updated_at?: string } | null }

/** Scelta della carta o banca: quelle già conosciute con un tocco, oppure una nuova. */
export function CardSheet({ value, onPick, onClose, extra }: { value: string | null; onPick: (card: string | null) => void; onClose: () => void; extra?: ReactNode }) {
  const { data } = useApi<{ items: CardInfo[] }>('/cards');
  const [name, setName] = useState('');
  return (
    <Sheet title="Con quale carta?" label="Carta o banca" onClose={onClose}>
      <span className="muted" style={{ fontSize: 14 }}>Vale per questa notifica e per tutte quelle con lo stesso titolo, già arrivate e future.</span>
      <div className="list">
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
    </Sheet>
  );
}

export function ErrorBox({ error }: { error: string | null }) {
  return error ? <div className="error" role="alert">{error}</div> : null;
}

/**
 * Attesa di una lettura: righe grigie della forma di ciò che arriva, e solo se l'attesa si sente (quarto giro, proposta 10).
 * Se la lettura è fallita si vede l'errore invece di un'attesa senza fine.
 */
export function Loading({ error }: { error?: string | null }) {
  return error ? <ErrorBox error={error} /> : <div className="waiting" role="status" aria-label="Caricamento…"><i /><i /><i /><i /></div>;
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
