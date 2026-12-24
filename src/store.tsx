import { isTheme } from '../shared/themes';
import { themeNow } from './evening';
import { THEME_ICON, THEME_NAMES } from '../shared/themes';
import { localSession, onLocalChange, rememberHomeAppearance } from './localcopy';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, isUnreachable, lastSeen, localDetail, localNow, retryWhenOnline, unhandledMessage, type Bootstrap, type Category, type HomeAppearance, type Theme } from './api';
import { setDisplayCurrency, setHiddenAmounts } from './util';
import { DEFAULT_TIMEZONE } from '../shared/time';
import { UNDO_MS } from './deletions';

interface Store extends Bootstrap {
  loaded: boolean;
  refresh: () => Promise<void>;
  saveAppearance: (patch: HomeAppearance) => Promise<void>;
  cat: (id: string | null | undefined) => Category | undefined;
  parentOf: (id: string | null | undefined) => Category | undefined;
  catName: (id: string | null | undefined) => string;
  discreet: boolean;
  setDiscreet: (v: boolean) => void;
  /** `action`: un pulsante nell'avviso (per esempio «Annulla»), che allora resta più a lungo. Restituisce come chiuderlo. */
  toast: (msg: string, action?: ToastAction) => () => void;
}

export interface ToastAction { label: string; run: () => void }
/** Quanto resta un avviso; con un pulsante quanto l'eliminazione che si può annullare. */
const TOAST_MS = 2_600;

const Ctx = createContext<Store | null>(null);

const EMPTY: Bootstrap = { accounts: [], categories: [], labels: [], review_count: 0, settings: { timezone: DEFAULT_TIMEZONE, recovery_created_at: null, display_currency: 'EUR', theme: 'light', home_layout: null }, account: { email: null } };
/** Tema e valuta di visualizzazione valgono anche fuori da React: si impostano insieme ai dati. */
function applySettings(b: Bootstrap, rate: number | null) {
  applyTheme(b.settings.theme);
  setDisplayCurrency(rate ? b.settings.display_currency || 'EUR' : 'EUR', rate ? 1 / rate : 1);
}
/**
 * I dati iniziali dalla copia sul telefono, se c'è: il primo disegno è già quello giusto. Prima l'app disegnava una
 * schermata vuota, poi rileggeva e ridisegnava tutto (23 dic 2026: un terzo del tempo di apertura).
 */
function firstData(): Bootstrap | null {
  const b = localNow('/bootstrap') as Bootstrap | undefined;
  if (!b) return null;
  const cur = b.settings.display_currency || 'EUR';
  const fx = cur === 'EUR' ? { eurPerUnit: 1 } : localNow(`/fx?currency=${cur}`) as { eurPerUnit: number | null } | undefined;
  if (!fx) return null;
  applySettings(b, fx.eurPerUnit);
  return b;
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [first] = useState(firstData);
  const [data, setData] = useState<Bootstrap>(first ?? EMPTY);
  const [loaded, setLoaded] = useState(!!first);
  const [discreet, setDiscreetState] = useState(() => {
    let v = false;
    try { v = localStorage.getItem('ledgy-discreet') === '1'; } catch { /* niente */ }
    setHiddenAmounts(v);
    return v;
  });
  const [message, setMessage] = useState<{ text: string; action?: ToastAction } | null>(null);
  const toast = useCallback((text: string, action?: ToastAction) => {
    const mine = { text, action };
    setMessage(mine);
    return () => setMessage((now) => (now === mine ? null : now));
  }, []);

  const refreshVersion = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++refreshVersion.current;
    const b = await api<Bootstrap>('/bootstrap');
    const cur = b.settings.display_currency || 'EUR';
    const rate = cur === 'EUR' ? 1 : (await api<{ eurPerUnit: number | null }>(`/fx?currency=${cur}`).catch(() => ({ eurPerUnit: null }))).eurPerUnit;
    if (request !== refreshVersion.current) return;
    applySettings(b, rate);
    setData(b);
    setLoaded(true);
  }, []);

  const saveAppearance = useCallback(async (patch: HomeAppearance) => {
    const session = localSession();
    await api('/settings', { method: 'PUT', json: patch });
    ++refreshVersion.current;
    if (!rememberHomeAppearance(session, patch)) return;
    if (patch.theme) applyTheme(patch.theme);
    setData((previous) => ({ ...previous, settings: { ...previous.settings, ...patch } }));
  }, []);

  useEffect(() => { refresh().catch(() => setLoaded(true)); }, [refresh]);
  // La copia sul telefono è cambiata (dati nuovi dal server): conti, categorie e impostazioni si rileggono.
  useEffect(() => onLocalChange(() => { refresh().catch(() => {}); }), [refresh]);

  // Una modifica rifiutata dal server e non gestita dalla schermata si dice comunque (vedi `unhandledMessage`).
  useEffect(() => {
    const onRejection = (e: PromiseRejectionEvent) => {
      const text = unhandledMessage(e.reason);
      if (!text) return;
      e.preventDefault();
      setMessage({ text });
    };
    window.addEventListener('unhandledrejection', onRejection);
    return () => window.removeEventListener('unhandledrejection', onRejection);
  }, []);

  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => setMessage(null), message.action ? UNDO_MS : TOAST_MS);
    return () => clearTimeout(t);
  }, [message]);

  const value = useMemo<Store>(() => {
    const byId = new Map(data.categories.map((c) => [c.id, c]));
    const cat = (id: string | null | undefined) => (id ? byId.get(id) : undefined);
    // Una categoria spenta non si sceglie più, ma lo storico ne mostra ancora il nome (caso 124).
    const off = new Map((data.archived_categories ?? []).map((c) => [c.id, c]));
    return {
      ...data,
      loaded,
      refresh,
      saveAppearance,
      cat,
      parentOf: (id) => { const c = cat(id); return c?.parent_id ? cat(c.parent_id) : c; },
      // Finché le categorie non sono arrivate (primo avvio su un telefono nuovo) il nome non si sa: non è «Senza categoria».
      catName: (id) => cat(id)?.name ?? (id ? off.get(id)?.name : undefined) ?? (id && !loaded ? '…' : 'Senza categoria'),
      discreet,
      setDiscreet: (v) => { setHiddenAmounts(v); setDiscreetState(v); try { localStorage.setItem('ledgy-discreet', v ? '1' : '0'); } catch { /* ignora */ } },
      toast,
    };
  }, [data, loaded, refresh, saveAppearance, discreet, toast]);

  return (
    <Ctx.Provider value={value}>
      {children}
      {message && (
        <div className={`toast${message.action ? ' with-action' : ''}`} role="status">
          <span>{message.text}</span>
          {message.action && <button type="button" onClick={() => { const { action } = message; setMessage(null); action!.run(); }}>{message.action.label}</button>}
        </div>
      )}
    </Ctx.Provider>
  );
}

/** Temi tra cui scegliere (Personalizza e Altro › Aspetto e valuta): Acqua 1 è la prima versione, Acqua 2 quella della tavola. */
export const THEMES = Object.entries(THEME_NAMES) as Array<[keyof typeof THEME_NAMES, string]>;

/** Colore della fascia della barra di stato (iPhone, Android): uguale alla parte alta della pagina di ogni tema. */
const TOP_COLOR: Record<string, string> = { light: '#e7eee3', aqua1: '#ebf2f7', blue: '#dceef7', navy: '#182b4d', minimal: '#eceef2', sakura: '#fff1f6', ossidiana: '#152223', yuhi: '#ffefec', dark: '#111816' };
export function setThemeColor(theme: Theme) {
  const dark = theme === 'system' && window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  const color = TOP_COLOR[theme === 'system' ? (dark ? 'dark' : 'light') : theme] ?? TOP_COLOR.light;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
  document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')?.setAttribute('content', theme === 'navy' || theme === 'ossidiana' || theme === 'dark' || dark ? 'black-translucent' : 'default');
}

/** Icona dell'app nel colore del tema scelto: vale quando si aggiunge Ledgy alla schermata Home. */
export function setAppIcon(theme: keyof typeof THEME_ICON) {
  const icon = THEME_ICON[theme];
  document.querySelector('link[rel="apple-touch-icon"]')?.setAttribute('href', `/brand/apple-touch-icon-${icon}.png`);
  document.querySelector('link[rel="manifest"]')?.setAttribute('href', icon === 'acqua' ? '/manifest.webmanifest' : `/manifest-${icon}.webmanifest`);
}

/** Le vecchie preferenze Scuro e Auto mostrano Salvia anche nel selettore. */
export function resolvedTheme(chosen: Theme): keyof typeof THEME_NAMES {
  return chosen === 'dark' || chosen === 'system' ? 'light' : chosen;
}

/** Applica il tema e lo ricorda per il prossimo avvio (public/theme.js lo legge prima del primo disegno). */
export function applyTheme(chosen: Theme) {
  const day = resolvedTheme(chosen);
  try { localStorage.setItem('ledgy-theme', day); } catch { /* ignora */ }
  setAppIcon(day);
  // Di sera vale il tema della sera, se acceso (src/evening.ts): quello scelto resta salvato per il giorno.
  const theme = themeNow(day);
  if (document.documentElement.dataset.theme === theme) return;
  document.documentElement.dataset.theme = theme;
  setThemeColor(theme);
}

/** Tema giusto per quest'ora: lo richiama `watchEvening` mentre l'app è aperta. */
export function refreshTheme() {
  let day: string | null = null;
  try { day = localStorage.getItem('ledgy-theme'); } catch { /* niente */ }
  applyTheme(isTheme(day) ? day : 'light');
}

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error('StoreProvider mancante');
  return s;
}

/** Un elenco che sa solo il server: si apre con l'ultima risposta vista e si aggiorna appena arriva quella nuova. */
export const useList = <T,>(path: string) => useApi<T>(path, [], lastSeen);

/** Carica dati dall'API e permette di ricaricarli. */
export function useApi<T>(path: string | null, deps: unknown[] = [], first: (path: string) => unknown = localNow) {
  // Il primo disegno ha già i dati, se la copia sul telefono li ha: prima ogni pagina si disegnava vuota e poi di nuovo.
  const [data, setData] = useState<T | null>(() => ((path ? first(path) : null) ?? null) as T | null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  // Cambiato l'indirizzo (il movimento dopo, un altro periodo): se la copia sa già rispondere si passa subito a quello, senza
  // un fotogramma con i dati di prima o con la pagina vuota, che riportava anche lo scorrimento in cima.
  const [asked, setAsked] = useState(path);
  if (asked !== path) {
    setAsked(path);
    const now = path ? first(path) : undefined;
    if (now != null) setData(now as T);
  }
  // Lettura fallita perché il server non rispondeva: si rifà da sola quando torna (audit del 13 dic, blocco 15).
  const failed = useRef(false);
  // Dati cambiati nella copia sul telefono (sincronizzazione): si rilegge.
  useEffect(() => onLocalChange(() => setTick((t) => t + 1)), []);
  useEffect(() => retryWhenOnline(() => failed.current, () => { failed.current = false; setTick((t) => t + 1); }), []);
  useEffect(() => {
    if (!path) return;
    let alive = true;
    setError(null);
    // Il dettaglio di un movimento si apre subito dalla copia sul telefono; quello del server arriva dopo e lo sostituisce.
    const quick = localDetail(path);
    if (quick !== undefined) setData(quick as T);
    api<T>(path).then((d) => { if (alive) { failed.current = false; setData(d); } })
      .catch((e: Error) => { if (alive) { failed.current = isUnreachable(e); setError(e.message); } });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, tick, ...deps]);
  return { data, error, reload: () => setTick((t) => t + 1), setData };
}
