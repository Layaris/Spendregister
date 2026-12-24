// La barra in basso del telefono e ciò che si apre tenendo premuto + (quarto giro, proposte 13 e 21).
import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { photoFor } from './assistantMedia';
import { Icon } from './icons';
import type { Favorite } from './pages/Add';
import { go } from './router';
import { useList, useStore } from './store';
import { CategoryIcon, Sheet } from './ui';
import { formatMoney } from './util';

/** Quanto va tenuto premuto il +. */
const HOLD_MS = 420;

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Il dito è ancora giù quando il pannello sale: il tocco che arriva alzandolo finirebbe su ciò che ora sta lì sotto (un preferito). */
function ignoreLift() {
  const ignore = (e: Event) => { e.preventDefault(); e.stopPropagation(); };
  const done = () => { setTimeout(() => document.removeEventListener('click', ignore, true), 80); };
  document.addEventListener('click', ignore, true);
  for (const up of ['pointerup', 'pointercancel', 'touchend']) window.addEventListener(up, done, { once: true, capture: true });
  // Dopo tanto il telefono non lo conta più come un tocco.
  setTimeout(done, 3000);
}

/** La sezione in cui sei già: un tocco riporta in cima; in Movimenti, già in cima, apre la ricerca. */
function again(e: MouseEvent<HTMLAnchorElement>) {
  if (e.currentTarget.hash !== (location.hash || '#/')) return;
  e.preventDefault();
  if (window.scrollY > 4) window.scrollTo({ top: 0, behavior: calm() ? 'auto' : 'smooth' });
  else document.querySelector<HTMLInputElement>('.movement-search input')?.focus();
}

export function TabBar({ current }: { current: (section: string) => boolean }) {
  const { review_count } = useStore();
  const [quick, setQuick] = useState(false);
  const hold = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  const stop = () => { if (hold.current) clearTimeout(hold.current.timer); hold.current = null; };
  useEffect(() => stop, []);
  const press = {
    onPointerDown: (e: PointerEvent) => {
      stop();
      if (e.button) return;
      hold.current = { x: e.clientX, y: e.clientY, timer: setTimeout(() => { hold.current = null; ignoreLift(); setQuick(true); }, HOLD_MS) };
    },
    // Il dito che scivola via non sta tenendo premuto.
    onPointerMove: (e: PointerEvent) => { if (hold.current && Math.hypot(e.clientX - hold.current.x, e.clientY - hold.current.y) > 12) stop(); },
    onPointerUp: stop, onPointerCancel: stop, onPointerLeave: stop,
    // Il menu del telefono per i collegamenti.
    onContextMenu: (e: MouseEvent) => e.preventDefault(),
  };
  const tab = (section: string, icon: string, name: string, badge = 0) => (
    <a href={`#/${section}`} className="tab" onClick={again} aria-current={current(section) ? 'page' : undefined}>
      <Icon name={icon} size={24} />{name}{badge > 0 && <span className="badge">{badge}</span>}
    </a>
  );
  return (
    <>
      <nav className="tabbar" aria-label="Sezioni">
        {tab('', 'home', 'Home')}
        {tab('movimenti', 'list', 'Movimenti', review_count)}
        <a href="#/aggiungi" className="fab" draggable={false} aria-label="Aggiungi spesa" aria-description="Tieni premuto per entrata, giroconto, scontrino e preferiti" {...press}><Icon name="plus" size={26} /></a>
        {tab('statistiche', 'chart', 'Statistiche')}
        {tab('altro', 'more', 'Altro')}
      </nav>
      {quick && <QuickAdd onClose={() => setQuick(false)} />}
    </>
  );
}

/** Tenendo premuto +: gli altri modi di aggiungere, e i preferiti già compilati. */
function QuickAdd({ onClose }: { onClose: () => void }) {
  const store = useStore();
  const favs = useList<{ items: Favorite[] }>('/favorites').data?.items ?? [];
  const camera = useRef<HTMLInputElement>(null);
  const open = (path: string) => { onClose(); go(path); };
  const ways: Array<[string, string, () => void]> = [
    ['cash', 'Spesa', () => open('/aggiungi')], ['income', 'Entrata', () => open('/aggiungi/entrata')],
    ['transfer', 'Giroconto', () => open('/aggiungi/giroconto')], ['camera', 'Scontrino', () => camera.current?.click()],
  ];
  return (
    <Sheet title="Aggiungi" onClose={onClose}>
      <div className="quick-ways">
        {ways.map(([icon, name, run]) => <button key={name} type="button" onClick={run}><span><Icon name={icon} size={26} /></span>{name}</button>)}
      </div>
      {/* La foto la legge l'Assistente: arriva lì già scelta. */}
      <input ref={camera} type="file" accept="image/*" hidden onChange={(e) => { photoFor.assistant = e.target.files?.[0] ?? null; if (photoFor.assistant) open('/assistente'); }} />
      {favs.length > 0 && (
        <>
          <h3 className="h2">Preferiti</h3>
          <div className="list">
            {favs.map((f) => (
              <button key={f.id} type="button" className="lrow" onClick={() => open(`/aggiungi/preferito-${encodeURIComponent(f.id)}`)}>
                <CategoryIcon id={f.category_id} size={32} />
                <span className="grow" style={{ fontWeight: 600, minWidth: 0, overflowWrap: 'anywhere' }}>{f.name}</span>
                <span className={`num ${f.type === 'income' ? 'pos' : ''}`}>{f.amount ? formatMoney(Math.round(f.amount * 1000), f.currency) : <span className="muted">{store.catName(f.category_id)}</span>}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </Sheet>
  );
}
