import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, clearCache, getOffline, knownAccount, onOffline, setUnauthorizedHandler } from './api';
import { clearLocal, realigned, sync } from './localcopy';
import { flushChoices } from './choices';
import { flushDeletions } from './deletions';
import { adoptPending, dropPending, flushEdits, flushOutbox, editsHere, pendingEdits, onOutbox, outboxState, pending, setOutboxOwner, waitingLabel } from './outbox';
import { onUpdate } from './update';
import { lazyPage, preloadPages } from './lazyPage';
import { showBadge, useShortcuts } from './shortcuts';
import { TabBar } from './TabBar';
import { Loading, useWide } from './ui';
import { Icon } from './icons';
import { BrandMark } from './Brand';
import { Add } from './pages/Add';
// Pagine caricate a parte (ottimizzazione 5 dell'audit del 13 dic 2026): l'avvio scarica e analizza 142 kB compressi
// invece di 262. Appena l'app è in piedi i pezzi si scaricano lo stesso (`preloadPages`), così chi apre Statistiche o
// Altro li trova già pronti e l'uso senza rete resta come prima; il service worker li precarica comunque tutti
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
const Capture = lazyPage(() => import('./pages/Capture').then((m) => m.Capture), Stale);
const Merchants = lazyPage(() => import('./pages/Merchants').then((m) => m.Merchants), Stale);
const Cards = lazyPage(() => import('./pages/Cards').then((m) => m.Cards), Stale);
const Categories = lazyPage(() => import('./pages/Categories').then((m) => m.Categories), Stale);
import { Home } from './pages/Home';
const Login = lazyPage(() => import('./pages/Login').then((m) => m.Login), Stale);
const More = lazyPage(() => import('./pages/More').then((m) => m.More), Stale);
import { Movements } from './pages/Movements';
const Review = lazyPage(() => import('./pages/Review').then((m) => m.Review), Stale);
const RuleEditor = lazyPage(() => import('./pages/Rules').then((m) => m.RuleEditor), Stale);
const RulesList = lazyPage(() => import('./pages/Rules').then((m) => m.RulesList), Stale);
const Stats = lazyPage(() => import('./pages/Stats').then((m) => m.Stats), Stale);
const TxDetail = lazyPage(() => import('./pages/TxDetail').then((m) => m.TxDetail), Stale);
const WalletImport = lazyPage(() => import('./pages/WalletImport').then((m) => m.WalletImport), Stale);
const Budget = lazyPage(() => import('./pages/Budget').then((m) => m.Budget), Stale);
const Assistant = lazyPage(() => import('./pages/Assistant').then((m) => m.Assistant), Stale);
const Recurring = lazyPage(() => import('./pages/Recurring').then((m) => m.Recurring), Stale);
const Trips = lazyPage(() => import('./pages/Trips').then((m) => m.Trips), Stale);
const TripDetail = lazyPage(() => import('./pages/Trips').then((m) => m.TripDetail), Stale);
const AccountPage = lazyPage(() => import('./pages/Account').then((m) => m.AccountPage), Stale);
const MerchantPage = lazyPage(() => import('./pages/Merchant').then((m) => m.MerchantPage), Stale);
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

  // Lo stesso logo che index.html mostra prima che l'app parta (quarto giro, proposta 10).
  if (state === 'checking') return <main className="splash" aria-label="Apertura di Ledgy"><BrandMark /></main>;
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
      // Un telefono rimasto spento a lungo prima si riallinea, poi manda (src/localcopy.ts).
      if (!await realigned()) return;
      // Categorie scelte ed eliminazioni rimaste indietro (app chiusa prima del tempo, o senza rete): src/choices.ts e src/deletions.ts.
      await flushChoices(false, store.toast);
      await flushDeletions(false, store.toast);
      if (pendingEdits().length && await flushEdits((msg) => store.toast(msg))) await store.refresh().catch(() => {});
      if (!outboxState().waiting.length && !outboxState().dropping.length) return;
      const sent = await flushOutbox((msg) => store.toast(msg));
      if (sent) { store.toast(sent === 1 ? 'Inviato il movimento in attesa' : `Inviati ${sent} movimenti in attesa`); await store.refresh().catch(() => {}); }
    };
    send();
    const t = setInterval(send, 30_000);
    window.addEventListener('online', send);
    // Uscendo dall'app partono subito: il telefono potrebbe chiuderla prima dei secondi di «Annulla».
    const leave = () => { if (document.visibilityState === 'hidden') { void flushChoices(true); void flushDeletions(true); } };
    document.addEventListener('visibilitychange', leave);
    return () => { clearInterval(t); window.removeEventListener('online', send); document.removeEventListener('visibilitychange', leave); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const { waiting, rejected, others, dropping } = outboxState();
  const here = editsHere();
  const gone = here.filter(e => e.gone).length;
  const edits = here.filter(e => !e.conflicts && !e.gone).length;
  const conflicts = here.length - edits - gone;
  if (!conn.offline && !waiting.length && !rejected.length && !others.length && !edits && !conflicts && !gone && !dropping.length) return null;
  const time = conn.since ? new Date(conn.since).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : null;
  return (
    <div className="conn" role="status">
      <Icon name="offline" size={18} />
      <span>
        {conn.offline ? <>Server non raggiungibile{time ? <>: dati del {time}</> : null}.</> : null}
        {waiting.length ? <> {waitingLabel(waiting)}: parte da sola appena il server risponde.</> : conn.offline ? ' Le spese che aggiungi restano sul telefono e partono da sole.' : null}
        {conflicts > 0 && <a href="#/altro"> Modifiche da confrontare in Questo dispositivo · {conflicts}</a>}
        {gone > 0 && <a href="#/altro"> {gone === 1 ? 'Una tua modifica riguarda un movimento eliminato' : `${gone} tue modifiche riguardano movimenti eliminati`} da un altro dispositivo</a>}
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

/** Il nome o il codice scritto nell'indirizzo; uno scritto a mano e illeggibile resta com'è. */
const named = (part = '') => { try { return decodeURIComponent(part); } catch { return part; } };

function Shell({ onAuthChange }: { onAuthChange: () => void }) {
  const { parts: [page, a], hash } = useRoute();
  const { review_count, loaded, toast } = useStore();
  const wide = useWide();
  useShortcuts(wide);
  useEffect(() => { if (loaded) showBadge(review_count); }, [review_count, loaded]);
  useEffect(() => onUpdate((reload) => toast('C’è una versione nuova di Ledgy', { label: 'Aggiorna', run: reload })), [toast]);
  useEffect(() => { const t = setTimeout(preloadPages, 1200); return () => clearTimeout(t); }, []);

  let content;
  switch (page ?? '') {
    case '': content = <Home />; break;
    // La chiave separa la pagina di una categoria dalla scheda generale: i filtri di quest'ultima restano (caso 21).
    case 'movimenti': content = <Movements key={hash} hash={hash} category={a} Detail={TxDetail} />; break;
    case 'rivedere': content = <Review />; break;
    case 'm': content = a ? <TxDetail id={a} /> : <Movements hash={hash} Detail={TxDetail} />; break;
    case 'aggiungi': content = <Add key={a ?? ''} initialKind={a === 'entrata' ? 'income' : 'expense'} transferFirst={a === 'giroconto'}
      draft={a?.startsWith('attesa-') ? a.slice(7) : undefined} favorite={a?.startsWith('preferito-') ? named(a.slice(10)) : undefined} />; break;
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
    case 'conto': content = <AccountPage id={named(a)} />; break;
    case 'negozio': content = <MerchantPage key={a} name={named(a)} />; break;
    case 'altro': content = <More section={a} onAuthChange={onAuthChange} />; break;
    case 'account': content = <Login key={a ?? ''} initial={a === 'crea' ? 'register' : 'login'} onDone={onAuthChange} />; break;
    default: content = <Home />;
  }
  const hideTabs = page === 'aggiungi' || page === 'account';
  const current = (p: string) => (page ?? '') === p || (p === 'movimenti' && (page === 'm' || page === 'rivedere')) || (p === 'altro' && ['regole', 'cattura', 'assistente', 'categorie', 'carte', 'budget', 'ricorrenti', 'viaggi', 'negozi', 'negozio', 'conto', 'importa-wallet'].includes(page ?? ''));

  return (
    <>
      {wide && <SideNav page={page ?? ''} />}
      <main className="app"><ConnectionBanner /><Suspense fallback={<Loading />}>{content}</Suspense></main>
      {!hideTabs && <TabBar current={current} />}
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
  ['negozi', 'store', 'Negozi', ['negozi', 'negozio']],
  ['categorie', 'tag', 'Categorie', ['categorie']],
  ['regole', 'rules', 'Regole', ['regole']],
  ['altro', 'gear', 'Altro e impostazioni', ['altro', 'account', 'conto', 'importa-wallet']],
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
        <a href="#/aggiungi" className="btn primary" aria-label="Nuova spesa" title="Tasto N"><Icon name="plus" size={18} />Spesa<kbd aria-hidden="true">N</kbd></a>
        <a href="#/aggiungi/entrata" className="btn" aria-label="Nuova entrata"><Icon name="plus" size={18} />Entrata</a>
      </div>
      <div className="side-group">{SIDE_MAIN.map(item)}</div>
      <span className="side-label">Strumenti</span>
      <div className="side-group">{SIDE_TOOLS.map(item)}</div>
    </nav>
  );
}
