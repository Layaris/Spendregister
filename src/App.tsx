import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, clearCache, getOffline, knownAccount, onOffline, setUnauthorizedHandler } from './api';
import { clearLocal, sync } from './localcopy';
import { flushDeletions } from './deletions';
import { adoptPending, dropPending, flushEdits, flushOutbox, editsHere, pendingEdits, onOutbox, outboxState, pending, setOutboxOwner, waitingLabel } from './outbox';
import { Loading, useWide } from './ui';
import { Icon } from './icons';
import { BrandMark } from './Brand';
import { Add } from './pages/Add';
// Pagine caricate a parte (ottimizzazione 5 dell'audit del 13 dic 2026): l'avvio scarica e analizza 158 kB gzip
// invece di 262 (dal 22 dic 2026 anche Budget, Abbonamenti, Viaggi e accesso). Appena l'app è in piedi i pezzi si scaricano lo stesso (`prefetchPages`), così chi apre Statistiche
// o Altro li trova già pronti e l'uso senza rete resta come prima; il service worker li precarica comunque tutti
// (`assets/` in vite.config.ts). Le pagine della barra in basso (Home, Movimenti, Aggiungi) restano nell'avvio.
// Un pezzo che non si scarica (scheda rimasta aperta mentre usciva una versione nuova: il suo file non c'è più; o
// rete assente prima che fosse arrivato) lasciava la pagina bianca, senza barra (audit del 19 dic 2026, C7). Al suo
// posto una schermata con «Ricarica»: la coda delle spese e le bozze stanno nella memoria del browser e restano.
// Niente ricarica automatica: senza rete girerebbe in tondo.
function Stale() {
  return <div className="empty stack" role="alert" style={{ gap: 12 }}>
    <span>Questa pagina non si è caricata: Ledgy è stato aggiornato, oppure manca la rete. Le spese in attesa restano salvate.</span>
    <button className="btn primary" onClick={() => location.reload()}>Ricarica</button>
  </div>;
}
const stale = () => ({ default: Stale as never });
const Capture = lazy(() => import('./pages/Capture').then((m) => ({ default: m.Capture })).catch(stale));
const Merchants = lazy(() => import('./pages/Merchants').then((m) => ({ default: m.Merchants })).catch(stale));
const Cards = lazy(() => import('./pages/Cards').then((m) => ({ default: m.Cards })).catch(stale));
const Categories = lazy(() => import('./pages/Categories').then((m) => ({ default: m.Categories })).catch(stale));
import { Home } from './pages/Home';
const Login = lazy(() => import('./pages/Login').then((m) => ({ default: m.Login })).catch(stale));
const More = lazy(() => import('./pages/More').then((m) => ({ default: m.More })).catch(stale));
import { Movements } from './pages/Movements';
const Review = lazy(() => import('./pages/Review').then((m) => ({ default: m.Review })).catch(stale));
const RuleEditor = lazy(() => import('./pages/Rules').then((m) => ({ default: m.RuleEditor })).catch(stale));
const RulesList = lazy(() => import('./pages/Rules').then((m) => ({ default: m.RulesList })).catch(stale));
const Stats = lazy(() => import('./pages/Stats').then((m) => ({ default: m.Stats })).catch(stale));
const TxDetail = lazy(() => import('./pages/TxDetail').then((m) => ({ default: m.TxDetail })).catch(stale));
const WalletImport = lazy(() => import('./pages/WalletImport').then((m) => ({ default: m.WalletImport })).catch(stale));
const Budget = lazy(() => import('./pages/Budget').then((m) => ({ default: m.Budget })).catch(stale));
const Assistant = lazy(() => import('./pages/Assistant').then((m) => ({ default: m.Assistant })).catch(stale));
const Recurring = lazy(() => import('./pages/Recurring').then((m) => ({ default: m.Recurring })).catch(stale));
const Trips = lazy(() => import('./pages/Trips').then((m) => ({ default: m.Trips })).catch(stale));
const TripDetail = lazy(() => import('./pages/Trips').then((m) => ({ default: m.TripDetail })).catch(stale));
import { go, useRoute } from './router';
import { StoreProvider, useStore } from './store';

/** Niente schermata di accesso: senza sessione l'app crea un ospite e si usa subito. */
export function App() {
  const [state, setState] = useState<'checking' | 'ready' | 'error' | 'login'>('checking');
  const [error, setError] = useState('');
  const [generation, setGeneration] = useState(0);
  const entering = useRef(false);

  const enter = useCallback(async () => {
    if (entering.current) return;
    entering.current = true;
    const open = (id: string | null) => { setOutboxOwner(id); setGeneration((g) => g + 1); setState('ready'); };
    // La copia completa è già sul telefono: si apre da lì e la sessione si controlla intanto. Prima ogni apertura restava
    // su «Caricamento…» fino alla risposta di `/me`, e con la rete bloccata anche per un minuto (22 dic 2026).
    const known = knownAccount();
    if (known) open(known); else setState('checking');
    try {
      const who = await api<{ id: string | null }>('/me').catch(async (e) => {
        if (!(e instanceof ApiError) || e.status !== 401) throw e;
        // Sessione scaduta con spese in attesa: niente ospite nuovo, si rientra nel proprio account e partono lì
        // (casi 01 e 11: prima la coda finiva all'ospite o si perdeva).
        if (pending().length) throw new ApiError(401, `${waitingLabel(pending())} sul telefono: entra nel tuo account per inviarle.`);
        await api('/guest', { method: 'POST' });
        // Anche al primo avvio da ospite serve una lettura riuscita per il prossimo ingresso offline.
        return api<{ id: string | null }>('/me');
      });
      const id = who?.id ?? null;
      if (!known || id !== known) open(id);
    } catch (e) {
      setError((e as Error).message);
      // Accesso senza account rifiutato (limite di ospiti nuovi): si può sempre entrare nel proprio account.
      if (e instanceof ApiError && (e.status === 429 || e.status === 401)) setState('login');
      else if (!known) setState('error');
    } finally {
      entering.current = false;
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => { enter(); });
    enter();
  }, [enter]);

  if (state === 'checking') return <main className="app"><div className="empty">Caricamento…</div></main>;
  if (state === 'login') {
    return (
      <main className="app">
        <div className="card"><p className="muted" style={{ margin: 0 }}>{error}</p></div>
        <Suspense fallback={<Loading />}><Login initial="login" onDone={() => { clearCache(); void clearLocal().then(() => sync()); enter(); }} /></Suspense>
      </main>
    );
  }
  if (state === 'error') {
    return (
      <main className="app" style={{ justifyContent: 'center', minHeight: '100vh' }}>
        <div className="card"><p className="error" style={{ margin: 0 }}>{error}</p><button className="btn" onClick={enter}>Riprova</button></div>
      </main>
    );
  }
  // Dopo accesso, registrazione o uscita si ricarica tutto da capo.
  const changed = () => { clearCache(); void clearLocal().then(() => sync()); go('/'); enter(); };
  return (
    <StoreProvider key={generation}>
      <Shell onAuthChange={changed} />
    </StoreProvider>
  );
}

/** Avviso in alto quando il server non risponde o ci sono spese in attesa di invio; invia la coda appena può. */
function ConnectionBanner() {
  const store = useStore();
  const [conn, setConn] = useState(getOffline());
  const [, setTick] = useState(0);
  useEffect(() => onOffline(setConn), []);
  useEffect(() => onOutbox(() => setTick((t) => t + 1)), []);
  useEffect(() => {
    const send = async () => {
      // Eliminazioni rimaste indietro (app chiusa prima del tempo, o senza rete): src/deletions.ts.
      await flushDeletions(false, store.toast);
      if (pendingEdits().length && await flushEdits((msg) => store.toast(msg))) await store.refresh().catch(() => {});
      if (!outboxState().waiting.length && !outboxState().dropping.length) return;
      const sent = await flushOutbox((msg) => store.toast(msg));
      if (sent) { store.toast(sent === 1 ? 'Inviato il movimento in attesa' : `Inviati ${sent} movimenti in attesa`); await store.refresh().catch(() => {}); }
    };
    send();
    const t = setInterval(send, 30_000);
    window.addEventListener('online', send);
    // Uscendo dall'app le eliminazioni partono subito: il telefono potrebbe chiuderla prima dei secondi di «Annulla».
    const leave = () => { if (document.visibilityState === 'hidden') void flushDeletions(true); };
    document.addEventListener('visibilitychange', leave);
    return () => { clearInterval(t); window.removeEventListener('online', send); document.removeEventListener('visibilitychange', leave); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const { waiting, rejected, others, dropping } = outboxState();
  const here = editsHere();
  const edits = here.filter(e => !e.conflicts).length;
  const conflicts = here.length - edits;
  if (!conn.offline && !waiting.length && !rejected.length && !others.length && !edits && !conflicts && !dropping.length) return null;
  const time = conn.since ? new Date(conn.since).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : null;
  return (
    <div className="conn" role="status">
      <Icon name="offline" size={18} />
      <span>
        {conn.offline ? <>Server non raggiungibile{time ? <>: dati del {time}</> : null}.</> : null}
        {waiting.length ? <> {waitingLabel(waiting)}: parte da sola appena il server risponde.</> : conn.offline ? ' Le spese che aggiungi restano sul telefono e partono da sole.' : null}
        {conflicts > 0 && <a href="#/altro"> Modifiche da confrontare in Questo dispositivo · {conflicts}</a>}
        {edits ? <> {edits === 1 ? '1 modifica in attesa' : `${edits} modifiche in attesa`} di invio.</> : null}
        {dropping.length ? <> {dropping.length === 1 ? '1 eliminazione in attesa' : `${dropping.length} eliminazioni in attesa`}: il server non ha ancora confermato.</> : null}
        {/* Rifiutate dal server (caso 02): restano qui finché non si correggono, con lo stesso codice. */}
        {rejected.map((p) => (
          <span key={p.client_id} style={{ display: 'block' }}>
            Non accettata: {String(p.json.merchant ?? p.json.note ?? 'movimento')} ({p.rejected}).{' '}
            <button className="btn small" onClick={() => go(`/aggiungi/attesa-${p.client_id}`)}>Correggi</button>{' '}
            <button className="btn small" onClick={() => { if (confirm('Scartare questo movimento? Non è sul server.')) void dropPending(p.client_id); }}>Scarta</button>
          </span>
        ))}
        {others.length ? (
          <span style={{ display: 'block' }}>
            {waitingLabel(others)} di un altro account: non le mando qui.{' '}
            <button className="btn small" onClick={() => { void adoptPending(others.map((p) => p.client_id)); }}>Invia a questo account</button>{' · '}
            <button className="btn small" onClick={() => { if (confirm('Scartare le spese in attesa dell’altro account?')) others.forEach((p) => void dropPending(p.client_id)); }}>Scarta</button>
          </span>
        ) : null}
      </span>
    </div>
  );
}

/** I pezzi delle pagine caricate a parte, scaricati appena l'app è in piedi: senza rete devono esserci già. */
function prefetchPages() {
  // Un pezzo che non arriva (senza rete) si richiede di nuovo quando la pagina si apre: qui l'errore non serve.
  for (const p of [import('./pages/Stats'), import('./pages/Review'), import('./pages/More'), import('./pages/Capture'), import('./pages/Categories'), import('./pages/Cards'), import('./pages/Merchants'), import('./pages/Rules'), import('./pages/Assistant'), import('./pages/WalletImport'), import('./pages/TxDetail'), import('./pages/Budget'), import('./pages/Recurring'), import('./pages/Trips'), import('./pages/Login')]) p.catch(() => {});
}

function Shell({ onAuthChange }: { onAuthChange: () => void }) {
  const [page, a] = useRoute();
  const { review_count } = useStore();
  const wide = useWide();
  useEffect(() => { const t = setTimeout(prefetchPages, 1200); return () => clearTimeout(t); }, []);

  let content;
  switch (page ?? '') {
    case '': content = <Home />; break;
    // La chiave separa la pagina di una categoria dalla scheda generale: i filtri di quest'ultima restano (caso 21).
    case 'movimenti': content = <Movements key={location.hash} category={a} Detail={TxDetail} />; break;
    case 'rivedere': content = <Review />; break;
    case 'm': content = a ? <TxDetail id={a} /> : <Movements Detail={TxDetail} />; break;
    case 'aggiungi': content = <Add key={a ?? ''} initialKind={a === 'entrata' ? 'income' : 'expense'} draft={a?.startsWith('attesa-') ? a.slice(7) : undefined} />; break;
    case 'statistiche': content = <Stats view={a} />; break;
    case 'regole': content = a ? <RuleEditor id={a} /> : <RulesList />; break;
    case 'cattura': content = <Capture />; break;
    case 'categorie': content = <Categories />; break;
    case 'carte': content = <Cards />; break;
    case 'negozi': content = <Merchants />; break;
    case 'importa-wallet': content = <WalletImport />; break;
    case 'budget': content = <Budget />; break;
    case 'ricorrenti': content = <Recurring />; break;
    case 'viaggi': content = a ? <TripDetail id={a} /> : <Trips />; break;
    case 'assistente': content = <Assistant />; break;
    case 'altro': content = <More section={a} onAuthChange={onAuthChange} />; break;
    case 'account': content = <Login key={a ?? ''} initial={a === 'crea' ? 'register' : 'login'} onDone={onAuthChange} />; break;
    default: content = <Home />;
  }
  const hideTabs = page === 'aggiungi' || page === 'account';
  const current = (p: string) => (page ?? '') === p || (p === 'movimenti' && (page === 'm' || page === 'rivedere')) || (p === 'altro' && ['regole', 'cattura', 'assistente', 'categorie', 'carte', 'budget', 'ricorrenti', 'viaggi', 'negozi', 'importa-wallet'].includes(page ?? ''));

  return (
    <>
      {wide && <SideNav page={page ?? ''} />}
      <main className="app"><ConnectionBanner /><Suspense fallback={<Loading />}>{content}</Suspense></main>
      {!hideTabs && (
        <nav className="tabbar" aria-label="Sezioni">
          <a href="#/" className="tab" aria-current={current('') ? 'page' : undefined}><Icon name="home" size={24} />Home</a>
          <a href="#/movimenti" className="tab" aria-current={current('movimenti') ? 'page' : undefined}>
            <Icon name="list" size={24} />Movimenti{review_count > 0 && <span className="badge">{review_count}</span>}
          </a>
          <a href="#/aggiungi" className="fab" aria-label="Aggiungi spesa"><Icon name="plus" size={26} /></a>
          <a href="#/statistiche" className="tab" aria-current={current('statistiche') ? 'page' : undefined}><Icon name="chart" size={24} />Statistiche</a>
          <a href="#/altro" className="tab" aria-current={current('altro') ? 'page' : undefined}><Icon name="more" size={24} />Altro</a>
        </nav>
      )}
    </>
  );
}

/** Pagine raggiungibili dalla barra laterale del computer: [indirizzo, icona, nome, pagine che la tengono accesa]. */
const SIDE_MAIN: Array<[string, string, string, string[]]> = [
  ['', 'home', 'Home', ['']],
  ['movimenti', 'list', 'Movimenti', ['movimenti', 'm']],
  ['statistiche', 'chart', 'Statistiche', ['statistiche']],
  ['budget', 'wallet', 'Budget', ['budget']],
  ['ricorrenti', 'repeat', 'Abbonamenti', ['ricorrenti']],
  ['viaggi', 'plane', 'Viaggi', ['viaggi']],
];
const SIDE_TOOLS: Array<[string, string, string, string[]]> = [
  ['rivedere', 'inbox', 'Da rivedere', ['rivedere']],
  ['assistente', 'sparkle', 'Assistente AI', ['assistente']],
  ['cattura', 'bolt', 'Cattura automatica', ['cattura']],
  ['carte', 'card', 'Carte e banche', ['carte']],
  ['negozi', 'store', 'Negozi', ['negozi']],
  ['categorie', 'tag', 'Categorie', ['categorie']],
  ['regole', 'rules', 'Regole', ['regole']],
  ['altro', 'gear', 'Altro e impostazioni', ['altro', 'account', 'importa-wallet']],
];

/**
 * Barra laterale per lo schermo del computer (dal 8 dic 2026). Sul telefono resta nascosta dal CSS e la barra in
 * basso è quella di sempre: sopra i 1024 px di larghezza succede il contrario (`.sidenav` in fondo a styles.css).
 */
function SideNav({ page }: { page: string }) {
  const { review_count } = useStore();
  const item = ([href, icon, label, pages]: [string, string, string, string[]]) => (
    <a key={href} href={`#/${href}`} className="side-item" aria-current={pages.includes(page) ? 'page' : undefined}>
      <Icon name={icon} size={20} /><span className="grow">{label}</span>
      {href === 'rivedere' && review_count > 0 && <span className="side-badge" aria-label={`${review_count} da rivedere`}>{review_count}</span>}
    </a>
  );
  return (
    <nav className="sidenav" aria-label="Sezioni">
      <a href="#/" className="side-brand"><span className="logo" aria-hidden="true"><BrandMark /></span><b>Ledgy</b></a>
      <div className="side-add">
        <a href="#/aggiungi" className="btn primary" aria-label="Nuova spesa"><Icon name="plus" size={18} />Spesa</a>
        <a href="#/aggiungi/entrata" className="btn" aria-label="Nuova entrata"><Icon name="plus" size={18} />Entrata</a>
      </div>
      <div className="side-group">{SIDE_MAIN.map(item)}</div>
      <span className="side-label">Strumenti</span>
      <div className="side-group">{SIDE_TOOLS.map(item)}</div>
    </nav>
  );
}
