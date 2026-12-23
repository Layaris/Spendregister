import { useEffect, useRef, useState, type FormEvent } from 'react';
import { parseSignedAmount } from '../../shared/money';
import { TIMEZONES } from '../../shared/time';
import { api, clearCache, pushEndpoint } from '../api';
import { editsHere, flushEdits, isSending, onOutbox, recentReceipts, resolveField, dropMany, heldHere, newClientId, outboxState, settleSending } from '../outbox';
import { PreviewChanged, previewRestore, backupToCsv, downloadFile, exportBackup, importBackup, parseBackup, summarize, type Backup } from '../backup';
import { Icon } from '../icons';
import { useApi, useList, useStore, THEMES, resolvedTheme } from '../store';
import { AiSettings } from './AiSettings';
import { ThemePicker } from '../ThemePicker';
import { go } from '../router';
import { accountIcon } from '../categoryIcons';
import { ErrorBox, Loading, RowIcon, Toggle, TopBar, useWide } from '../ui';
import { CURRENCIES, deviceSignal, displayCurrency, eur, fitSize, formatMoney, localDay, partialTotalNote, relativeTime, countOf } from '../util';

const DISPLAY_CURRENCIES: Array<[string, string]> = [
  ['EUR', 'Euro'], ['USD', 'Dollaro USA'], ['AED', 'Dirham emiratino'], ['PHP', 'Peso filippino'], ['IDR', 'Rupia indonesiana'],
  ['SGD', 'Dollaro di Singapore'], ['CNY', 'Yuan cinese'], ['THB', 'Baht thailandese'],
];

/** Una voce dell'indice: porta a una pagina (`href`) oppure a una sezione di Altro (`panel`). */
interface Entry {
  name: string; icon: string; tags: string; href?: string; panel?: string; value?: string; note?: string; badge?: number;
  /** Sul computer è già nella barra laterale: qui si trova solo cercando. */
  side?: boolean;
  /** Vive dentro un'altra voce: nell'indice non c'è, cercandola si trova. */
  inside?: boolean;
}
/** Indirizzi di sezioni che ora stanno dentro un'altra (`#/altro/functions`): continuano ad aprirsi. */
const MOVED: Record<string, string> = { functions: 'alerts', wipe: 'backup' };

interface Device { name: string; created_at?: string | null; last_seen_at: string | null; last_capture_at: string | null }

/** Stato della cattura (era nella Home): telefoni collegati, segnale, ultima spesa. */
function useCaptureStatus(): { text: string; warn: boolean } | null {
  const devices = useList<{ items: Device[] }>('/capture/devices');
  const items = devices.data?.items;
  if (!items) return null;
  if (!items.length) return { text: 'Nessun telefono collegato: collegane uno per registrare le spese da sole', warn: true };
  const names = (state: ReturnType<typeof deviceSignal>) => items.filter((d) => deviceSignal(d) === state).map((d) => d.name).join(', ');
  if (names('stale')) return { text: `${names('stale')}: nessun segnale da oltre un giorno`, warn: true };
  // Appena collegato: si aspetta il primo segnale, come in Cattura, invece di darlo già per fermo.
  if (names('waiting')) return { text: `${names('waiting')}: in attesa del primo segnale`, warn: false };
  const last = items.map((d) => d.last_capture_at).filter(Boolean).sort().pop() ?? null;
  return { text: `Attiva su ${countOf(items.length, 'dispositivo', 'dispositivi')} · ultima spesa ${relativeTime(last)}`, warn: false };
}

/** Sul telefono si vede l'elenco oppure una sezione sola, con il suo indirizzo (`#/altro/backup`): prima erano tutte in fila
 * e la pagina era lunga dodici schermi (G7). Sul computer elenco e sezione stanno affiancati. */
export function More({ section: opened, onAuthChange }: { section?: string; onAuthChange: () => void }) {
  const store = useStore();
  const guest = !store.account.email;
  const capture = useCaptureStatus();
  const logout = async () => {
    // Le spese in attesa di questo account: non si esce finché non sono partite. Quelle di un altro profilo restano sue e
    // qui non partono: contandole, non si poteva più uscire (22 dic 2026).
    if (heldHere().length) { store.toast('Ci sono spese in attesa di invio: esci quando il server risponde'); return; }
    // Questo telefono smette di ricevere gli avvisi dell'account da cui esce (audit Fable del 9 dic).
    const endpoint = await pushEndpoint();
    if (endpoint) await api('/push/unsubscribe', { method: 'POST', json: { endpoint } }).catch(() => {});
    await api('/logout', { method: 'POST' });
    clearCache();
    onAuthChange();
  };
  const [query, setQuery] = useState('');
  const wide = useWide();
  const target = opened && (MOVED[opened] ?? opened);
  const [section, setSection] = useState(target ?? 'settings');
  useEffect(() => {
    if (!opened || !target) return;
    setSection(target);
    // Sul telefono la sezione è la pagina: portarla in cima nascondeva titolo e freccia indietro.
    if (wide || target !== opened) document.getElementById('ld-' + opened)?.scrollIntoView({ block: 'start' });
  }, [opened, target, wide]);
  const { settings } = store;
  const theme = THEMES.find(([k]) => k === resolvedTheme(settings.theme))?.[1];
  const zone = TIMEZONES.find(([id]) => id === settings.timezone)?.[1] ?? settings.timezone;
  const controls = [
    { id: 'settings', name: 'Aspetto e valuta', body: <SettingsSection /> },
    { id: 'conti', name: 'Conti', body: <Accounts /> },
    { id: 'alerts', name: 'Avvisi e notifiche', body: <><NotificationsSection /><FeaturesSection /></> },
    { id: 'backup', name: 'Backup e importazioni', body: <><BackupSection /><ImportWallet /><div id="ld-wipe"><WipeBalance /></div></> },
    { id: 'ai', name: 'Configura AI', body: <AiSettings /> },
    {
      id: 'access',
      name: 'Account',
      body: guest ? (
        <section className="card">
          <h2 className="h2">Stai usando Ledgy senza account</h2>
          <p className="muted">I dati restano legati a questo browser. Crea un account per ritrovarli su ogni dispositivo.</p>
          <div className="row wrap">
            <a className="btn primary grow" href="#/account/crea">
              Crea account
            </a>
            <a className="btn grow" href="#/account">
              Entra
            </a>
          </div>
        </section>
      ) : (
        <>
          <section className="card">
            <h2 className="h2" style={{ overflowWrap: 'anywhere' }}>{store.account.email}</h2>
            <button className="btn" onClick={logout}>
              Esci
            </button>
          </section>
          <section className="card"><PasswordForm /></section>
          <section className="card"><RecoveryCode /></section>
          <DeleteAccount onDone={onAuthChange} />
        </>
      ),
    },
  ];
  const groups: Array<[string, Entry[]]> = [
    ['I tuoi soldi', [
      { name: 'Conti', icon: 'wallet', panel: 'conti', value: String(store.accounts.length), tags: 'saldo correggi banca portafoglio ' + store.accounts.map((a) => a.name).join(' ') },
      { name: 'Budget', icon: 'piggy', href: '#/budget', side: true, tags: 'tetto del mese e per categoria' },
      { name: 'Abbonamenti', icon: 'repeat', href: '#/ricorrenti', side: true, tags: 'spese fisse ricorrenti pagati da pagare quanto costano' },
      { name: 'Viaggi', icon: 'plane', href: '#/viaggi', side: true, tags: 'quanto spendi in ogni viaggio' },
      { name: 'Carte e banche', icon: 'card', href: '#/carte', side: true, tags: 'con quale carta paghi quanto per carta costo del cambio' },
    ]],
    ['Registrazione', [
      { name: 'Da rivedere', icon: 'inbox', href: '#/rivedere', side: true, badge: store.review_count, tags: 'movimenti catturati che aspettano una scelta' },
      { name: 'Cattura automatica', icon: 'bolt', href: '#/cattura', side: true, note: capture?.text, tags: 'telefoni collegati notifiche ricevute lettori' },
      { name: 'Regole', icon: 'rules', href: '#/regole', side: true, tags: 'categoria in base a negozio importo ora' },
      { name: 'Categorie', icon: 'tag', href: '#/categorie', side: true, tags: 'crea rinomina sposta elimina gruppi' },
      { name: 'Negozi', icon: 'store', href: '#/negozi', side: true, tags: 'unisci lo stesso negozio scritto in modi diversi' },
      { name: 'Assistente AI', icon: 'sparkle', href: '#/assistente', side: true, tags: 'domande sulle spese scontrini screenshot' },
      { name: 'Configura AI', icon: 'sparkle', panel: 'ai', inside: true, tags: 'chiavi gemini nanogpt assistente intelligenza artificiale' },
    ]],
    ['App', [
      { name: 'Aspetto e valuta', icon: 'palette', panel: 'settings', value: wide ? undefined : theme, tags: `impostazioni tema colore sera fuso orario ${theme} ${zone} ${settings.display_currency}` },
      { name: 'Avvisi e notifiche', icon: 'bell', panel: 'alerts', tags: 'push funzioni opzioni previsione riepilogo prelievi promemoria' },
      { name: 'Backup e importazioni', icon: 'download', panel: 'backup', tags: 'dati importa esporta ripristino ripristina csv json' },
      { name: 'Importa da Wallet', icon: 'download', href: '#/importa-wallet', inside: true, tags: 'movimenti conti categorie etichette budgetbakers' },
      { name: 'Svuota il bilancio', icon: 'trash', panel: 'wipe', inside: true, tags: 'elimina movimenti' },
      { name: 'Account', icon: 'user', panel: 'access', value: store.account.email ?? 'Ospite', tags: 'profilo entra esci registrati elimina account password codice di recupero' },
    ]],
  ];
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const shown = groups.map(([title, entries]) => [title, entries.filter((x) => words.length
    ? words.every((w) => `${x.name} ${x.tags}`.toLowerCase().includes(w))
    : !x.inside && !(wide && x.side))] as const).filter(([, entries]) => entries.length > 0);
  const show = (id: string) => {
    if (!wide) { go(`/altro/${id}`); return; }
    setSection(MOVED[id] ?? id);
    setQuery('');
    requestAnimationFrame(() => document.getElementById('ld-' + id)?.scrollIntoView({ block: 'start' }));
  };
  const single = wide ? undefined : controls.find((x) => x.id === target);
  if (single) return (
    <div className="ld-more ld-single stack">
      <TopBar heading title={single.name} backTo={single.id === 'ai' ? '/assistente' : '/altro'} />
      <div className="ld-panes"><div className="stack ld-panels"><div id={'ld-' + single.id} className="stack">{single.body}</div></div></div>
    </div>
  );
  const row = (x: Entry) => {
    const inner = <>
      <RowIcon name={x.icon} />
      <span className="lrow-label">{x.name}{x.note && <small className="muted">{x.note}</small>}</span>
      {x.badge ? <span className="menu-badge">{x.badge}</span> : <span className="lrow-value">{x.value}</span>}
      <span className="lrow-chev"><Icon name="next" size={16} /></span>
    </>;
    return x.href ? <a key={x.name} className="lrow" href={x.href}>{inner}</a>
      : <button key={x.name} className="lrow" data-panel={x.panel} aria-pressed={wide ? (MOVED[x.panel!] ?? x.panel) === section : undefined} onClick={() => show(x.panel!)}>{inner}</button>;
  };
  return (
    <div className="ld-more stack">
      <div className="ld-search row between">
        <h1 className="page-title">Altro</h1>
        <input
          type="search"
          className="input"
          aria-label="Cerca tra strumenti e impostazioni"
          placeholder="Cerca tra strumenti e impostazioni"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="ld-panes">
        <div className="stack ld-directory">
          <DeviceQueue pending />
          {!guest && !settings.recovery_created_at && (
            <button className="btn" onClick={() => show('access')}>
              Codice di recupero da creare<Icon name="next" size={13} />
            </button>
          )}
          {shown.map(([title, entries]) => (
            <section key={title} className="ld-menu">
              <h2 className="section-title">{title}</h2>
              <div className="list">{entries.map(row)}</div>
            </section>
          ))}
          {!shown.length && <p className="muted">Nessuna voce trovata.</p>}
          {!words.length && <DeviceQueue />}
        </div>
        {/* Sul computer una sezione per volta. Le altre restano montate: un modulo a metà o un ripristino in corso non si perdono. */}
        {wide && <div className="stack ld-panels">
          {controls.map((x) => (
            <div key={x.id} id={'ld-' + x.id} className="stack" style={x.id === section ? undefined : { display: 'none' }}>
              {x.body}
            </div>
          ))}
        </div>}
      </div>
    </div>
  );
}

/** Dentro «Backup e importazioni»: la pagina dell'importazione resta la sua. */
function ImportWallet() {
  return (
    <div className="list">
      <a className="lrow" href="#/importa-wallet">
        <RowIcon name="download" />
        <span className="lrow-label" style={{ flexShrink: 1 }}>Importa da Wallet<small className="muted" style={{ display: 'block' }}>Movimenti, conti, categorie ed etichette da BudgetBakers</small></span>
        <span className="lrow-value" /><span className="lrow-chev"><Icon name="next" size={16} /></span>
      </a>
    </div>
  );
}

/** Elimina l'account e tutti i suoi dati, con la password come conferma. */
function DeleteAccount({ onDone }: { onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const remove = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api('/account/delete', { method: 'POST', json: { password } });
      onDone();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  if (!open) return <button className="btn ghost" style={{ color: 'var(--danger)', alignSelf: 'center' }} onClick={() => setOpen(true)}>Elimina account</button>;
  return (
    <form className="card" onSubmit={remove}>
      <h2 className="h2">Elimina account</h2>
      <p className="error" style={{ margin: 0 }}>Cancella per sempre l'account e tutti i suoi dati: movimenti, conti, regole, telefoni collegati. Se vuoi conservarli, prima esporta un backup.</p>
      <input className="input" type="password" autoComplete="current-password" placeholder="Password" aria-label="Password per eliminare l'account" value={password} onChange={(e) => setPassword(e.target.value)} />
      <ErrorBox error={error} />
      <div className="row" style={{ gap: 8 }}>
        <button className="btn grow" style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }} disabled={!password}>Elimina per sempre</button>
        <button type="button" className="btn" onClick={() => setOpen(false)}>Annulla</button>
      </div>
    </form>
  );
}

function Accounts() {
  const store = useStore();
  const [adding, setAdding] = useState(false);
  const [acc, setAcc] = useState({ name: '', currency: 'EUR', initial_balance: '' });
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [edit, setEdit] = useState({ name: '', currency: 'EUR', target: '', targetCur: '' });
  const [confirmCur, setConfirmCur] = useState(false);
  const [busy, setBusy] = useState(false);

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
  // Il conto aperto ha cambiato valuta (qui o da un altro dispositivo) mentre nel campo c'era un saldo scritto in quella
  // di prima: il campo si svuota, così 1.800.000 Rp non restano lì pronti a partire come euro (R7).
  const openCurrency = store.accounts.find((x) => x.id === open)?.currency;
  useEffect(() => {
    if (openCurrency && edit.targetCur && edit.targetCur !== openCurrency) setEdit((e) => ({ ...e, target: '', targetCur: '' }));
  }, [openCurrency, edit.targetCur]);
  const toggle = (id: string) => {
    const a = store.accounts.find((x) => x.id === id)!;
    setOpen(open === id ? null : id);
    setEdit({ name: a.name, currency: a.currency, target: '', targetCur: '' });
    setConfirmCur(false);
    setError(null);
  };
  /** Saldo vero → correzione del saldo per la differenza (non è una spesa né un'entrata: non tocca statistiche e budget). */
  const correct = async (id: string, currency: string, balance: number) => {
    // Il saldo scritto vale nella valuta che il conto aveva mentre lo si scriveva: dopo un cambio di valuta (qui o da un
    // altro dispositivo) 1.800.000 Rp partivano come 1.800.000 € (R7). Si svuota e si chiede di riscriverlo.
    if (edit.targetCur && edit.targetCur !== currency) {
      setEdit((e) => ({ ...e, target: '', targetCur: '' }));
      setError(`Il conto ora è in ${currency}: riscrivi il saldo in ${currency}`);
      return;
    }
    const target = parseSignedAmount(edit.target, currency);
    if (target == null) { setError('Importo non valido'); return; }
    // Una spesa appena salvata e ancora in viaggio: si aspetta la risposta. Registrata, il saldo del server la conta.
    // Senza risposta dopo 4 secondi decide il server: se l'ha già registrata (risposta solo in ritardo) corregge, se non
    // è ancora arrivata rifiuta. Prima la correzione partiva subito e, arrivata la spesa, la differenza contava due volte
    // (audit del 10 dic, D26). Una spesa senza conto scelto va dove dice una regola o sul conto principale: può essere questo.
    const here = (p: { json: Record<string, unknown> }) => !p.json.account_id || p.json.account_id === id;
    if (outboxState().sending.some(here)) await settleSending();
    const inFlight = outboxState().sending.filter(here).map((p) => p.client_id);
    // Spese di questo conto ancora sul telefono, anche quelle rifiutate da correggere: la correzione si farebbe su un
    // saldo che non le conta e, recuperate, conterebbero due volte (casi 45, 182).
    const held = heldHere().filter((p) => here(p) && !inFlight.includes(p.client_id));
    if (held.length) { setError(`${held.length === 1 ? 'C’è 1 movimento' : `Ci sono ${held.length} movimenti`} di questo conto ancora sul telefono (in attesa, in invio o da correggere): correggi il saldo quando sono partiti.`); return; }
    // Il confronto col saldo lo fa il server, con il saldo di adesso: quello mostrato conta anche le spese future e
    // uguale non vuol dire già giusto (caso 173: 70 € con una spesa di 30 € domani).
    void balance;
    // Il modulo di adesso, non quello di quando è partita la richiesta: aprendo intanto un altro conto tornavano nome e
    // valuta di quello di prima (audit del 10 dic, secondo giro).
    await run(() => api('/accounts/' + id + '/adjust', { method: 'POST', json: { balance: target, currency, in_flight: inFlight } }), 'Saldo corretto: non conta come spesa né come entrata')
      .then((ok) => ok && setEdit((e) => ({ ...e, target: '', targetCur: '' })));
  };
  /**
   * Il tocco su «Correggi». La correzione può aspettare fino a 4 secondi una spesa in viaggio: intanto il pulsante è
   * spento (un secondo tocco mandava due correzioni) e l'errore di prima non resta a schermo (audit del 10 dic, secondo giro).
   */
  const correctOnce = (id: string, currency: string, balance: number) => {
    setError(null);
    setBusy(true);
    void correct(id, currency, balance).finally(() => setBusy(false));
  };
  // Stessa somma e stesso avviso del saldo in Home.
  const total = store.accounts.reduce((n, a) => n + (a.balance_eur ?? 0), 0);
  const accKey = useRef(newClientId());
  const add = async () => {
    // Stessa lettura degli importi del resto dell'app: «1.234,56» non diventa 0 e «abc» non passa (caso 46).
    const initial = acc.initial_balance.trim() ? parseSignedAmount(acc.initial_balance, acc.currency) : 0;
    if (initial == null) { setError(`«${acc.initial_balance}» non è un importo`); return; }
    // Lo stesso codice per ogni nuovo tocco dello stesso modulo: il server non crea un secondo conto (caso 290).
    const ok = await run(() => api('/accounts', { method: 'POST', json: { name: acc.name, currency: acc.currency, initial_balance: initial, client_id: accKey.current } }), 'Conto aggiunto');
    if (ok) { setAdding(false); setAcc({ name: '', currency: 'EUR', initial_balance: '' }); accKey.current = newClientId(); }
  };

  return (
    <section className="stack" style={{ gap: 8 }}>
      <div className="row between" style={{ padding: '0 6px' }}>
        <span className="section-title" style={{ margin: 0, padding: 0 }}>Conti</span>
        {!adding && <button className="btn ghost" style={{ minHeight: 30 }} onClick={() => setAdding(true)}>+ Nuovo conto</button>}
      </div>
      {store.accounts.length > 1 && <div className="card accounts-total">
        <span className="muted">In tutto</span><b className={`money ${total < 0 ? 'neg' : ''}`} style={{ fontSize: fitSize(eur(total), 26) }}>{eur(total)}</b>
        {partialTotalNote(store.accounts) && <small className="muted">{partialTotalNote(store.accounts)}</small>}
      </div>}
      <div className="list">
        {store.accounts.map((a) => (
          <div key={a.id}>
            <button className="lrow" onClick={() => toggle(a.id)} aria-expanded={open === a.id}>
              <span className="lrow-ic" style={a.color ? { background: `${a.color}1f`, color: a.color } : undefined}><Icon name={accountIcon(a)} size={18} /></span>
              <span className="lrow-label">{a.name}</span>
              {/* Prima il valore nella valuta in cui si legge l'app, sotto il saldo vero del conto. */}
              <span className="lrow-value set num money two-values">
                <b>{a.currency === displayCurrency() || a.balance_eur == null ? formatMoney(a.balance, a.currency) : eur(a.balance_eur)}</b>
                {a.currency !== displayCurrency() && <small className="muted">{a.balance_eur == null ? 'Senza cambio' : formatMoney(a.balance, a.currency)}</small>}
              </span>
              <Icon name={open === a.id ? 'down' : 'next'} size={18} />
            </button>
            {open === a.id && (
              <div className="stack" style={{ gap: 10, padding: '4px 16px 16px' }}>
                <a className="btn" href={`#/movimenti?account=${encodeURIComponent(a.id)}`}><Icon name="list" size={17} />Vedi i movimenti</a>
                <div className="row" style={{ gap: 6 }}>
                  <input className="input grow" aria-label="Nome del conto" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
                  {edit.name.trim() && edit.name.trim() !== a.name && <button className="btn primary" onClick={() => run(() => api(`/accounts/${a.id}`, { method: 'PUT', json: { name: edit.name } }), 'Nome salvato')}>Salva</button>}
                </div>
                <label className="field"><span>Valuta del conto</span>
                  <select className="input" value={edit.currency} onChange={(e) => { setEdit({ ...edit, currency: e.target.value }); setConfirmCur(e.target.value !== a.currency); }}>
                    {[...new Set([a.currency, ...CURRENCIES])].map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                </label>
                {confirmCur && (
                  <div className="card" style={{ background: 'var(--sunken)', gap: 8 }}>
                    <span style={{ fontSize: 15 }}>Il conto passa da {a.currency} a <b>{edit.currency}</b>. Il saldo iniziale si converte al cambio di oggi; i movimenti restano nella loro valuta.</span>
                    <div className="row" style={{ gap: 8 }}>
                      <button className="btn grow" onClick={() => { setEdit({ ...edit, currency: a.currency }); setConfirmCur(false); }}>Annulla</button>
                      <button className="btn primary grow" onClick={() => run(() => api(`/accounts/${a.id}`, { method: 'PUT', json: { currency: edit.currency } }), `Conto in ${edit.currency}`).then((ok) => { if (ok) { setConfirmCur(false); setEdit((e) => ({ ...e, target: '', targetCur: '' })); } })}>Cambia valuta</button>
                    </div>
                  </div>
                )}
                <label className="field"><span>Saldo vero oggi, in {a.currency}: la differenza diventa una correzione del saldo, che non conta come spesa né come entrata</span>
                  <div className="row" style={{ gap: 6 }}>
                    <input className="input grow num" inputMode="decimal" placeholder={formatMoney(a.balance, a.currency)} value={edit.target} onChange={(e) => setEdit({ ...edit, target: e.target.value, targetCur: a.currency })} />
                    <button className="btn primary" disabled={busy || !edit.target.trim()} onClick={() => correctOnce(a.id, a.currency, a.balance)}>{busy ? 'Un momento…' : 'Correggi'}</button>
                  </div>
                </label>
                <ErrorBox error={error} />
              </div>
            )}
          </div>
        ))}
      </div>
      {adding && (
        <div className="card">
          <label className="field"><span>Nome</span><input className="input" value={acc.name} onChange={(e) => setAcc({ ...acc, name: e.target.value })} placeholder="Es. Revolut" /></label>
          <div className="row" style={{ gap: 8 }}>
            <label className="field grow"><span>Valuta</span>
              <select className="input" value={acc.currency} onChange={(e) => setAcc({ ...acc, currency: e.target.value })}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select>
            </label>
            <label className="field grow"><span>Saldo iniziale</span><input className="input num" inputMode="decimal" value={acc.initial_balance} onChange={(e) => setAcc({ ...acc, initial_balance: e.target.value })} /></label>
          </div>
          <ErrorBox error={error} />
          <div className="row" style={{ gap: 8 }}>
            <button className="btn primary grow" disabled={!acc.name.trim()} onClick={add}>Aggiungi conto</button>
            <button className="btn" onClick={() => setAdding(false)}>Annulla</button>
          </div>
        </div>
      )}
    </section>
  );
}

/** Svuota il bilancio: via spese, entrate e notifiche ricevute; restano tutte le impostazioni. Con conferma. */
function WipeBalance() {
  const store = useStore();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const count = useApi<{ items: unknown[] }>(open ? '/transactions?limit=500' : null);
  const backupFirst = async () => {
    setBusy(true);
    try {
      const b = await exportBackup(() => {});
      downloadFile(`ledgy-backup-prima-di-svuotare-${localDay()}.json`, JSON.stringify(b), 'application/json');
      setSaved(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const wipe = async () => {
    setBusy(true);
    setError(null);
    try {
      // Anche quelle in viaggio adesso: il loro invio può arrivare dopo lo svuotamento (audit del 10 dic, D24).
      const held = heldHere();
      // Il server ricorda queste spese come scartate: un invio già partito e arrivato dopo non le rimette (caso 314).
      const r = await api<{ deleted: number }>('/account/wipe-transactions', { method: 'POST', json: { confirm: 'SVUOTA', discard: held.map((p) => p.client_id) } });
      // Le spese ancora sul telefono fanno parte del bilancio svuotato: non ripartono dopo (caso 05). Una scrittura sola (P06).
      await dropMany(held.map((p) => p.client_id));
      setOpen(false);
      await store.refresh();
      store.toast(`Bilancio svuotato: ${countOf(r.deleted, 'movimento cancellato', 'movimenti cancellati')}. Impostazioni intatte.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const n = count.data?.items.length;
  const waitingHere = open ? heldHere().length : 0;
  return (
    <>
      <button className="btn" style={{ color: 'var(--danger)' }} onClick={() => { setOpen(true); setSaved(false); setError(null); }}>
        <Icon name="trash" size={18} />Svuota il bilancio
      </button>
      {open && (
        <div className="modal-backdrop" onClick={() => !busy && setOpen(false)}>
          <div className="modal card" role="alertdialog" aria-modal="true" aria-labelledby="wipe-title" onClick={(e) => e.stopPropagation()}>
            <h2 className="h2" id="wipe-title">Sei sicuro di voler svuotare il bilancio?</h2>
            <p style={{ margin: 0 }}>
              Cancello per sempre <b>{n == null ? 'tutte le spese ed entrate' : n >= 500 ? 'oltre 500 spese ed entrate' : countOf(n, 'movimento', 'movimenti')}</b>, l’elenco delle notifiche ricevute
              e quelle ancora in coda sul server{waitingHere ? <>, più <b>{waitingHere} {waitingHere === 1 ? 'movimento in attesa' : 'movimenti in attesa'}</b> su questo telefono (non sono nel backup)</> : null}.
            </p>
            <p className="muted" style={{ margin: 0, fontSize: 14 }}>
              Restano: conti e saldi iniziali, categorie, regole, carte e banche, lettori, telefoni collegati, preferiti, impostazioni e chiavi dell’AI.
              Serve per ripartire pulito, per esempio prima di importare i dati di Wallet.
            </p>
            <button className="btn" disabled={busy} onClick={backupFirst}><Icon name="download" size={18} />{saved ? 'Backup scaricato ✓' : 'Esporta prima un backup'}</button>
            <ErrorBox error={error} />
            <div className="row" style={{ gap: 8 }}>
              <button className="btn grow" disabled={busy} onClick={() => setOpen(false)}>Annulla</button>
              <button className="btn grow" disabled={busy} style={{ background: 'var(--danger)', color: '#fff' }} onClick={wipe}>{busy ? 'Un momento…' : 'Sì, svuota'}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function BackupSection() {
  const store = useStore();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Backup | null>(null);
  const [preview, setPreview] = useState<ReturnType<typeof previewRestore> | null>(null);
  // Giorno del telefono, non di Londra: a Bali prima delle 8 il file portava la data di ieri.
  const day = localDay();

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); setProgress(''); }
  };

  const doExport = (kind: 'json' | 'csv') => run(async () => {
    const b = await exportBackup(setProgress);
    if (kind === 'json') downloadFile(`ledgy-backup-${day}.json`, JSON.stringify(b), 'application/json');
    else downloadFile(`ledgy-movimenti-${day}.csv`, `﻿${backupToCsv(b)}`, 'text/csv;charset=utf-8');
    store.toast(kind === 'json' ? 'Backup scaricato' : 'CSV scaricato');
  });

  // Vale solo l'ultimo file scelto: un file illeggibile toglie quello di prima e una lettura lenta di un file scelto prima
  // non lo sostituisce (caso 230: «Sostituisci» ripristinava il file A dopo aver scelto B).
  const picked = useRef(0);
  const pick = async (file: File | undefined) => {
    if (!file) return;
    const n = ++picked.current;
    setError(null);
    setPreview(null);
    setPending(null);
    if (fileRef.current) fileRef.current.value = '';
    try {
      const parsed = parseBackup(await file.text());
      if (n === picked.current) setPending(parsed);
    } catch (e) {
      if (n === picked.current) setError((e as Error).message);
    }
  };

  const doImport = (mode: 'merge' | 'replace') => run(async () => {
    if (!pending) return;
    // «Sostituisci» con movimenti ancora sul telefono: ripartirebbero dopo e il bilancio non sarebbe quello del file (caso 05).
    const held = heldHere().length;
    if (mode === 'replace' && held) {
      throw new Error(`${held === 1 ? 'C’è 1 movimento' : `Ci sono ${held} movimenti`} in attesa su questo telefono e non sono nel file: aspetta che partano (avviso in alto) o scartali, poi riprova.`);
    }
    if (mode === 'replace' && !preview) return;
    const r = await importBackup(pending, mode, setProgress, mode === 'replace' ? preview?.current : undefined).catch(e => {
      if (e instanceof PreviewChanged) setPreview(previewRestore(pending, e.current));
      throw e;
    });
    setPending(null);
    setPreview(null);
    await store.refresh();
    store.toast(mode === 'merge'
      ? `${r.inserted === 1 ? 'Aggiunto 1 elemento' : `Aggiunti ${r.inserted} elementi`}, ${r.skipped} già presenti`
      : `Backup ripristinato: ${r.inserted} aggiunti, ${r.updated ?? 0} aggiornati, ${r.removed ?? 0} tolti, ${r.unchanged ?? 0} erano già uguali`
        + (r.changed ? `. ${countOf(r.changed, 'riga cambiata', 'righe cambiate')} nel frattempo da un altro dispositivo (movimenti, regole, abbonamenti o budget): ${r.changed === 1 ? 'è rimasta com’era' : 'sono rimaste com’erano'}` : ''));
  });

  return (
    <section className="card">
      <h2 className="h2">Backup</h2>
      <p className="muted" style={{ margin: 0, fontSize: 14 }}>Il backup contiene i dati del tuo account: movimenti, conti, categorie, etichette, regole, lettori, telefoni collegati, notifiche ricevute, impostazioni e chiavi dell’AI. Non contiene la password né il codice di recupero.</p>
      <div className="row" style={{ gap: 8 }}>
        <button className="btn grow" disabled={busy} onClick={() => doExport('json')}><Icon name="download" size={18} />Esporta backup</button>
        <button className="btn grow" disabled={busy} onClick={() => doExport('csv')}>Esporta CSV</button>
      </div>
      <label className="btn" style={{ cursor: busy ? 'default' : 'pointer' }}>
        Importa un backup…
        <input ref={fileRef} type="file" accept=".json,application/json" disabled={busy} style={{ display: 'none' }} onChange={(e) => pick(e.target.files?.[0])} />
      </label>
      {pending && (
        <div className="stack" style={{ gap: 10, background: 'var(--sunken)', borderRadius: 14, padding: 12 }}>
          <span style={{ fontSize: 14 }}>Backup del {new Date(pending.exported_at).toLocaleDateString('it-IT')}: {summarize(pending)}.</span>
          <span style={{ fontSize: 14, fontWeight: 600 }}>Come vuoi importarlo?</span>
          <button className="btn primary" disabled={busy} onClick={() => doImport('merge')}>Aggiungi ai dati attuali</button>
          <span className="muted" style={{ fontSize: 13 }}>Tiene tutto quello che hai e aggiunge solo ciò che manca. Categorie, conti ed etichette con lo stesso nome vengono riconosciuti, non duplicati.</span>
          {!preview ? (
            <button className="btn" disabled={busy} onClick={() => run(async () => {
              const key = picked.current;
              const current = await exportBackup(setProgress);
              if (key === picked.current) setPreview(previewRestore(pending, current));
            })}>Sostituisci i dati attuali…</button>
          ) : (
            <div className="stack" style={{ gap: 8 }}>
              <RestoreComparison preview={preview} />
              <span className="error">Il tuo account diventa uguale al backup: tolgo ciò che nel backup non c’è e riscrivo solo ciò che è diverso. Quello che hai aggiunto dopo la data del backup sparisce e i telefoni collegati dopo andranno ricollegati. Se qualcosa va storto, i dati di prima vengono rimessi.</span>
              <div className="row" style={{ gap: 8 }}>
                <button className="btn grow" style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }} disabled={busy} onClick={() => doImport('replace')}>Sì, sostituisci tutto</button>
                <button className="btn" disabled={busy} onClick={() => setPreview(null)}>Annulla</button>
              </div>
            </div>
          )}
          {!busy && <button className="btn ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setPending(null)}>Lascia stare</button>}
        </div>
      )}
      {busy && progress && <span className="muted" style={{ fontSize: 13 }} role="status">{progress}</span>}
      <ErrorBox error={error} />
    </section>
  );
}

const FEATURES: Array<[string, string, string]> = [
  ['alerts', 'Avvisi', 'Spese insolite, possibili doppioni, commissioni bancarie, budget quasi finito'],
  ['forecast', 'Previsione di fine mese', 'Spese, entrate e saldo previsti, dalla media degli ultimi mesi'],
  ['weekly_summary', 'Riepilogo settimanale', 'Una scheda in Home con la tua settimana: speso, confronto, categorie principali'],
  ['atm_transfer', 'Prelievi verso i contanti', 'Un prelievo al bancomat sposta i soldi nel conto Contanti della sua valuta (es. Contanti IDR) e non conta come spesa: la spesa la registri quando paghi in contanti. Spento: il prelievo resta una spesa in Prelievi e cambio valuta'],
  ['sub_reminders', 'Promemoria degli abbonamenti', 'Il giorno prima di una spesa ricorrente confermata arriva una notifica, così puoi disdire in tempo (servono le notifiche attive)'],
];

const PUSH_KINDS: Array<[string, string, string]> = [
  ['push_budget', 'Budget', "Quando arrivi all'80% del budget del mese e quando lo superi"],
  ['push_capture', 'Cattura ferma', 'Se un telefono non manda spese da 2 giorni'],
  ['push_review', 'Da rivedere', 'Al mattino, se ci sono movimenti che aspettano una categoria'],
];

function FeatureRows({ items }: { items: Array<[string, string, string]> }) {
  const store = useStore();
  const on = store.settings.features ?? {};
  const toggle = async (k: string) => {
    await api('/settings', { method: 'PUT', json: { features: { [k]: !on[k] } } });
    await store.refresh();
  };
  return (
    <div className="list">
      {items.map(([k, title, text]) => (
        <div key={k} className="lrow" style={{ cursor: 'default' }}>
          <span className="grow stack" style={{ gap: 0, minWidth: 0 }}><span style={{ fontWeight: 600 }}>{title}</span><span className="muted" style={{ fontSize: 13 }}>{text}</span></span>
          <Toggle on={!!on[k]} onChange={() => toggle(k)} label={`${on[k] ? 'Spegni' : 'Accendi'} ${title}`} />
        </div>
      ))}
    </div>
  );
}

/** Altro › Avvisi e notifiche: le funzioni facoltative si accendono e si spengono qui (sincronizzate con l'account). */
function FeaturesSection() {
  return (
    <section className="stack" style={{ gap: 8 }}>
      <span className="section-title">Funzioni</span>
      <FeatureRows items={FEATURES} />
    </section>
  );
}

const pushSupported = () => typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function b64ToBytes(b64: string): Uint8Array {
  const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(s, (ch) => ch.charCodeAt(0));
}

/** Notifiche dell'app installata, attivate telefono per telefono. Cosa avvisa si sceglie per tutto l'account. */
function NotificationsSection() {
  const store = useStore();
  const [sub, setSub] = useState<PushSubscription | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const supported = pushSupported();
  const ios = /iPhone|iPad/.test(navigator.userAgent);
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

  useEffect(() => {
    if (!supported) { setSub(null); return; }
    navigator.serviceWorker.getRegistration().then((r) => r?.pushManager.getSubscription() ?? null).then((s) => setSub(s ?? null)).catch(() => setSub(null));
  }, [supported]);

  const enable = async () => {
    setError(null);
    setBusy(true);
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') throw new Error('Permesso negato: riattivalo nelle impostazioni del telefono per questa app');
      const reg = await navigator.serviceWorker.ready;
      const { key } = await api<{ key: string }>('/push/key');
      const s = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) as BufferSource });
      try {
        await api('/push/subscribe', { method: 'POST', json: { endpoint: s.endpoint } });
      } catch (e) {
        // Il server non la conosce: lasciata nel browser, alla riapertura la pagina diceva «Attive» e non arrivava niente.
        await s.unsubscribe().catch(() => false);
        throw e;
      }
      const t = await api<{ sent: number }>('/push/test', { method: 'POST' });
      setSub(s);
      store.toast(t.sent ? 'Notifiche attive su questo telefono' : 'Iscrizione fatta, ma il servizio di notifiche non ha accettato la prova: riprova tra poco');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const disable = async () => {
    if (!sub) return;
    setBusy(true);
    try {
      await api('/push/unsubscribe', { method: 'POST', json: { endpoint: sub.endpoint } }).catch(() => {});
      await sub.unsubscribe();
      setSub(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="stack" style={{ gap: 8 }}>
      <span className="section-title">Notifiche</span>
      <div className="card" style={{ gap: 8 }}>
        {!supported ? (
          <span className="muted" style={{ fontSize: 14 }}>{ios && !standalone
            ? 'Su iPhone le notifiche funzionano solo con Ledgy aggiunta alla schermata Home: Condividi › Aggiungi alla schermata Home, poi aprila da lì.'
            : 'Questo browser non riceve notifiche dalle app web.'}</span>
        ) : sub === undefined ? <Loading /> : sub ? (
          <>
            <span style={{ fontSize: 15 }}><b>Attive su questo telefono.</b> <span className="muted">Scegli qui sotto per cosa.</span></span>
            <div className="row" style={{ gap: 8 }}>
              <button className="btn" disabled={busy} onClick={() => api<{ sent: number; subscriptions: number }>('/push/test', { method: 'POST' }).then(async (t) => {
                if (t.sent) { store.toast('Notifica di prova mandata'); return; }
                // L'iscrizione di questo telefono è scaduta: la si toglie anche qui, così si può riattivare.
                if (!t.subscriptions) { await sub?.unsubscribe().catch(() => false); setSub(null); }
                store.toast(t.subscriptions ? 'Il servizio di notifiche non ha accettato la prova: riprova tra poco' : 'Le notifiche di questo telefono sono scadute: riattivale');
              }, (e: Error) => store.toast(e.message))}>Prova</button>
              <button className="btn ghost" disabled={busy} onClick={disable}>Disattiva qui</button>
            </div>
          </>
        ) : (
          <>
            <span className="muted" style={{ fontSize: 14 }}>Ledgy può avvisarti sul telefono: budget, cattura ferma, movimenti da rivedere e, se lo accendi qui sotto, abbonamenti in arrivo.</span>
            <button className="btn primary" style={{ alignSelf: 'flex-start' }} disabled={busy} onClick={enable}>Attiva le notifiche</button>
          </>
        )}
        <ErrorBox error={error} />
      </div>
      <FeatureRows items={PUSH_KINDS} />
    </section>
  );
}

function SettingsSection() {
  const store = useStore();
  const [tz, setTz] = useState(store.settings.timezone);
  const saveTz = async (value: string) => {
    const before = tz;
    setTz(value);
    try {
      await api('/settings', { method: 'PUT', json: { timezone: value } });
    } catch (e) {
      setTz(before); // non salvato: la tendina torna al fuso di prima
      store.toast(`Fuso orario non salvato: ${(e as Error).message}`);
      return;
    }
    await store.refresh();
    store.toast('Fuso orario salvato');
  };

  const zones = TIMEZONES.some(([z]) => z === tz) ? TIMEZONES : [[tz, tz] as [string, string], ...TIMEZONES];
  const saveSetting = async (patch: Record<string, string>, msg: string | (() => string)) => {
    await api('/settings', { method: 'PUT', json: patch });
    await store.refresh();
    store.toast(typeof msg === 'function' ? msg() : msg);
  };
  // Si annuncia la valuta davvero usata: senza il cambio di oggi l'app resta in euro e lo dice (caso 32).
  const currencyMessage = (cur: string) => () => (displayCurrency() === cur ? `Ora vedi tutto in ${cur}` : `Il cambio EUR→${cur} di oggi non è disponibile: per ora vedi tutto in euro`);
  return (
    <section className="card">
      <h2 className="h2">Aspetto e valuta</h2>
      <div className="field">
        <span>Tema</span>
        <ThemePicker />
      </div>
      <label className="field"><span>Valuta in cui vedere totali e saldi</span>
        <select className="input" value={store.settings.display_currency} onChange={(e) => saveSetting({ display_currency: e.target.value }, currencyMessage(e.target.value))}>
          {DISPLAY_CURRENCIES.map(([c, label]) => <option key={c} value={c}>{c} · {label}</option>)}
        </select>
        {displayCurrency() !== store.settings.display_currency && <span className="muted" style={{ fontSize: 13 }}>Cambio di oggi per {store.settings.display_currency} non disponibile: per ora gli importi sono in euro.</span>}
      </label>
      <label className="field"><span>Fuso orario delle spese catturate</span>
        <select className="input" value={tz} onChange={(e) => saveTz(e.target.value)}>
          {zones.map(([z, label]) => <option key={z} value={z}>{label}</option>)}
        </select>
      </label>
    </section>
  );
}

function PasswordForm() {
  const store = useStore();
  const [pw, setPw] = useState({ current: '', next: '', repeat: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const changePw = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (pw.next !== pw.repeat) { setError('Le due nuove password non coincidono'); return; }
    setBusy(true);
    try {
      await api('/password', { method: 'PUT', json: { current: pw.current, next: pw.next } });
      setPw({ current: '', next: '', repeat: '' });
      store.toast('Password cambiata. Gli altri dispositivi dovranno rientrare.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="stack" style={{ gap: 8 }} onSubmit={changePw}>
      <span className="label">Cambia password</span>
      <input className="input" type="password" autoComplete="current-password" placeholder="Password attuale" aria-label="Password attuale" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
      <input className="input" type="password" autoComplete="new-password" placeholder="Nuova password (almeno 10 caratteri)" aria-label="Nuova password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
      <input className="input" type="password" autoComplete="new-password" placeholder="Ripeti la nuova password" aria-label="Ripeti la nuova password" value={pw.repeat} onChange={(e) => setPw({ ...pw, repeat: e.target.value })} />
      <ErrorBox error={error} />
      <button className="btn" disabled={busy || !pw.current || !pw.next}>Cambia password</button>
    </form>
  );
}

/** Codice di recupero, come in Multifolio: serve se dimentichi la password. Si vede una volta sola. */
function RecoveryCode() {
  const store = useStore();
  const [asking, setAsking] = useState(false);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const exists = !!store.settings.recovery_created_at;

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const r = await api<{ code: string }>('/recovery-code', { method: 'POST', json: { password } });
      setCode(r.code);
      setPassword('');
      setAsking(false);
      await store.refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const copy = async () => {
    try { await navigator.clipboard.writeText(code ?? ''); store.toast('Codice copiato'); } catch { store.toast('Copia non riuscita: selezionalo a mano'); }
  };

  return (
    <div className="stack" style={{ gap: 8 }}>
      <span className="label">Codice di recupero</span>
      {code ? (
        <div className="stack" style={{ gap: 8, background: 'var(--warn-soft)', borderRadius: 14, padding: 12 }}>
          <span style={{ fontSize: 14, fontWeight: 600 }}>Salvalo adesso nel portachiavi o scrivilo su carta: non lo vedrai più.</span>
          <div className="raw" style={{ fontSize: 17, textAlign: 'center', letterSpacing: '0.06em', background: 'var(--card)' }}>{code}</div>
          <div className="row" style={{ gap: 8 }}>
            <button className="btn grow" onClick={copy}>Copia</button>
            <button className="btn primary grow" onClick={() => setCode(null)}>L'ho salvato</button>
          </div>
        </div>
      ) : (
        <span className="muted" style={{ fontSize: 13 }}>
          {exists
            ? `Attivo dal ${new Date(store.settings.recovery_created_at!).toLocaleDateString('it-IT')}. Se dimentichi la password, nella schermata di accesso premi "Password dimenticata?" e inserisci il codice.`
            : 'Non ancora creato. Crealo subito: senza codice, se dimentichi la password non potrai più entrare nel tuo account.'}
        </span>
      )}
      {!code && (asking ? (
        <form className="stack" style={{ gap: 8 }} onSubmit={create}>
          <input className="input" type="password" autoComplete="current-password" placeholder="Password attuale" aria-label="Password attuale per creare il codice" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
          {exists && <span className="muted" style={{ fontSize: 13 }}>Il codice vecchio smetterà di valere.</span>}
          <ErrorBox error={error} />
          <div className="row" style={{ gap: 8 }}>
            <button className="btn primary grow" disabled={!password}>Crea il codice</button>
            <button type="button" className="btn" onClick={() => { setAsking(false); setError(null); }}>Annulla</button>
          </div>
        </form>
      ) : (
        <button className="btn" onClick={() => setAsking(true)}>{exists ? 'Crea un nuovo codice di recupero' : 'Crea il codice di recupero'}</button>
      ))}
    </div>
  );
}

function RestoreComparison({ preview }: { preview: ReturnType<typeof previewRestore> }) {
  const [visible, setVisible] = useState(20);
  return <div className={`card stack ${useStore().discreet ? 'discreet' : ''}`}>
    <b>Movimenti prima di sostituire</b>
    <div>{preview.unchanged} invariati · {preview.modified} modificati · {preview.added} nuovi</div>
    {([['Rimossi', preview.removed], ['Modificati che escono dal saldo', preview.hidden]] as const).map(([label, rows]) =>
      (rows === preview.removed || rows.length > 0) && <details key={label} open={rows.length > 0}>
        <summary>{label} · {rows.length}</summary>
        {rows.slice(0, visible).map(r => <div className="row between wrap" key={String(r.id)}>
          <span>{String(r.merchant || r.note || 'Movimento')} · {String(r.occurred_at).slice(0, 10)}{r.deleted_at ? ' · già eliminato' : ''}</span>
          <b className="money">{formatMoney(Number(r.amount), String(r.currency))}</b>
        </div>)}
        {rows.length > visible && <button className="btn" onClick={() => setVisible(visible + 20)}>Mostra altri</button>}
      </details>)}
    {!!preview.other.length && <small>Altre rimozioni · {preview.other.map(([label, n]) => label + ' ' + n).join(' · ')}</small>}
  </div>;
}

const fieldNames: Record<string, string> = { note: 'Nota', merchant: 'Negozio', labels: 'Etichette', card: 'Carta' };

/** Code di questo telefono: in cima (`pending`) quando c'è qualcosa da verificare, in fondo quando è tutto partito. */
function DeviceQueue({ pending = false }: { pending?: boolean }) {
  const store = useStore();
  const [, refresh] = useState(0);
  useEffect(() => onOutbox(() => refresh(n => n + 1)), []);
  const held = heldHere(), edits = editsHere(), received = recentReceipts();
  const count = edits.length + held.length;
  if (pending !== count > 0) return null;
  return <details className="card device-queue" open={edits.some(e => e.conflicts) || undefined}>
    <summary>Questo dispositivo · {count ? count + ' da verificare' : 'Nessun invio in attesa'}</summary>
    <div className="stack">
      {held.map(p => <div key={p.client_id} className="row between wrap">
        <a href={p.rejected ? `#/aggiungi/attesa-${p.client_id}` : `#/m/attesa-${p.client_id}`}>{String(p.json.merchant || 'Movimento')}</a>
        <b>{p.drop ? 'Eliminazione' : p.rejected ? 'Da correggere' : isSending(p.client_id) ? 'Invio…' : 'In attesa'}</b>
      </div>)}
      {edits.map(e => <div key={e.id} className="stack">
        <a href={`#/m/${encodeURIComponent(e.id)}`}>{Object.keys(e.patch).map(k => fieldNames[k]).join(', ')} · {e.conflicts ? 'Da confrontare' : 'In attesa'}</a>
        {Object.entries(e.conflicts ?? {}).map(([key, server]) => <div key={key} className="stack">
          <b>{fieldNames[key]} · quale versione vuoi tenere?</b>
          {[true, false].map(local => <button key={String(local)} className="btn" onClick={async () => {
            if (!await resolveField(e, key, local)) { store.toast('La modifica è cambiata, ricontrolla'); return; }
            // L'ultima scelta può essere «Server» dopo aver tenuto un altro campo del telefono.
            if (await flushEdits(msg => store.toast(msg))) await store.refresh().catch(() => {});
          }}>{local ? 'Telefono' : 'Server'} · {String((local ? e.patch[key] : server) || 'Vuoto')}</button>)}
        </div>)}
      </div>)}
      {received.length > 0 && <><b>Ricevuti dal server in questa sessione</b>
        {received.map((r, i) => <span key={i}>{r.name} · {new Date(r.at).toLocaleTimeString('it-IT')}</span>)}</>}
      <small className="muted">Le code di Comandi e MacroDroid vanno controllate nelle rispettive app.</small>
    </div>
  </details>;
}
