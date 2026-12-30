import { VisualReader } from './VisualReader';
import { useEffect, useMemo, useRef, useState } from 'react';
import { COUNTED_ONCE, noticeText } from '../../shared/dedupe';
import { suggestPattern } from '../../shared/notification';
import { api } from '../api';
import { Icon } from '../icons';
import { buildMacros } from '../../shared/macrodroid';
import { useApi, useList, useStore } from '../store';
import { CardSheet, ConfirmButton, ErrorBox, Loading, TopBar } from '../ui';
import { countOf, deviceSignal, formatMoney, maskAmount, relativeTime } from '../util';

interface Device { id: string; name: string; platform: string; method: string; token_hint: string; created_at?: string | null; last_seen_at: string | null; last_capture_at: string | null; client_version: string | null }

/** Versione del comando iPhone servito a /ledgy.shortcut (uguale a VERSION in tools/shortcut/build_shortcut.py). */
const SHORTCUT_VERSION = 7;
interface Capture { id: string; device_id?: string | null; received_at: string; app: string | null; title: string | null; text: string; status: string; detail: string | null; transaction_id: string | null; card?: string | null; tx_merchant?: string | null; tx_amount?: number | null; tx_currency?: string | null }
interface Parser { id: string; name: string; app: string; pattern: string; default_currency: string | null; sample: string | null; enabled: number }

const STATUS: Record<string, string> = { created: 'Salvata', review: 'Da rivedere', duplicate: 'Doppione', ignored: 'Ignorata', unrecognized: 'Non riconosciuta' };

export function Capture() {
  const store = useStore();
  const devices = useList<{ items: Device[] }>('/capture/devices');
  const captures = useList<{ items: Capture[] }>('/capture/captures?limit=30');
  // Il riepilogo delle ultime 24 ore si conta sul server: l'elenco qui sotto mostra solo le ultime 30 (caso 324). Si chiede
  // a ogni lettura dell'elenco, una volta sola e con l'inizio delle 24 ore ricalcolato: con l'inizio fissato all'apertura
  // la pagina lasciata aperta contava ancora le notifiche più vecchie (audit del 10 dic, D17), e la lettura legata anche
  // ai cambi della copia partiva due volte uguale (P04). `fresh`: l'indirizzo cambia a ogni lettura (l'ora al millisecondo)
  // e la copia di ogni risposta restava in localStorage sotto una chiave mai più riletta (audit del 10 dic, secondo giro);
  // se il server non risponde valgono i conteggi dell'elenco.
  const [summary, setSummary] = useState<{ total: number; created: number; review: number } | null>(null);
  useEffect(() => {
    if (!captures.data) return;
    let alive = true;
    const since = new Date(Date.now() - 86400_000).toISOString();
    api<{ total: number; created: number; review: number }>(`/capture/summary?since=${encodeURIComponent(since)}`, { fresh: true }).then((d) => alive && setSummary(d)).catch(() => {});
    return () => { alive = false; };
  }, [captures.data]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [cardFor, setCardFor] = useState<Capture | null>(null);
  const parsers = useList<{ items: Parser[] }>('/capture/parsers');
  const [connect, setConnect] = useState<{ platform: 'ios' | 'android'; url?: string } | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [hasShortcut, setHasShortcut] = useState(false);
  const [renew, setRenew] = useState<string | null>(null);
  const [linking, setLinking] = useState(false);

  useEffect(() => {
    fetch('/ledgy.shortcut', { method: 'HEAD' }).then((r) => setHasShortcut(r.ok && !r.headers.get('content-type')?.includes('html'))).catch(() => {});
  }, []);

  // Un tocco solo: due di fila collegavano due telefoni uguali, e uno restava «in attesa» per sempre (22 dic 2026).
  const [creating, setCreating] = useState(false);
  const create = async () => {
    if (!connect || creating) return;
    setCreating(true);
    setError(null);
    try {
      const r = await api<{ url: string }>('/capture/devices', { method: 'POST', json: { name: name || (connect.platform === 'ios' ? 'iPhone' : 'Android'), platform: connect.platform, method: connect.platform === 'ios' ? 'shortcut' : 'macrodroid' } });
      setConnect({ ...connect, url: r.url });
      devices.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCreating(false);
    }
  };

  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); store.toast('Indirizzo copiato'); } catch { store.toast('Copia non riuscita: selezionalo a mano'); }
  };

  /** Nuovo indirizzo per un telefono già collegato (es. comando perso): il vecchio smette di funzionare. */
  const newAddress = async (d: Device) => {
    if (renew !== d.id) { setRenew(d.id); return; }
    setRenew(null);
    try {
      const r = await api<{ url: string }>(`/capture/devices/${d.id}/token`, { method: 'POST' });
      setConnect({ platform: d.platform === 'android' ? 'android' : 'ios', url: r.url });
      devices.reload();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const revoke = async (d: Device) => {
    await api(`/capture/devices/${d.id}`, { method: 'DELETE' });
    store.toast(`${d.name} scollegato`);
    devices.reload();
  };

  const retry = async (c: Capture, separate = false) => {
    try {
      const r = await api<{ status: string }>(`/capture/captures/${c.id}/retry${separate ? '?separate=1' : ''}`, { method: 'POST' });
      store.toast(STATUS[r.status] ?? r.status);
      captures.reload();
      await store.refresh();
    } catch (e) {
      store.toast((e as Error).message);
    }
  };

  const dayAgo = new Date(Date.now() - 86400_000).toISOString();
  const todayCaptures = captures.data?.items.filter((c) => c.received_at >= dayAgo) ?? [];

  const notices = withoutTwins(captures.data?.items ?? []).slice(0, 12);

  const configured = !!devices.data?.items.length;
  // Finché l'elenco dei telefoni non è arrivato non si sa se ce n'è uno: le guide per collegarlo comparivano e sparivano
  // un attimo dopo, con tutta la pagina che saltava (24 dic 2026).
  const none = !configured && !!(devices.data || devices.error);
  const showSetup = none || linking || !!connect;
  return (
    <div className="stack finance-page capture-page">
      <TopBar backTo="/altro" title="Cattura automatica" heading right={configured && !showSetup &&
        <button className="btn primary finance-action" aria-label="Collega un telefono" aria-controls="capture-setup" onClick={() => setLinking(true)}>
          <span className="connect-full"><Icon name="plus" size={17} />Collega un telefono</span><span className="connect-short">Collega</span>
        </button>} />
      <ErrorBox error={error ?? devices.error} />
      <section className="card finance-card capture-totals" aria-label="Ultime 24 ore">
        <h2 className="h2">Ultime 24 ore</h2>
        <div><b>{summary?.total ?? todayCaptures.length}</b><span>Notifiche</span></div>
        <div><b>{summary?.created ?? todayCaptures.filter((c) => c.status === 'created').length}</b><span>Salvate da sole</span></div>
        <div><b className="capture-review-count">{summary?.review ?? todayCaptures.filter((c) => c.status === 'review').length}</b><span>Da rivedere</span></div>
      </section>
      {showSetup && <section className="card finance-card" id="capture-setup">
        <div className="row between"><h2 className="h2">Collega un telefono</h2>
          {configured && !connect && <button className="btn small" onClick={() => setLinking(false)}>Chiudi</button>}
        </div>
        {!connect ? (
          <div className="stack" style={{ gap: 10 }}>
            <SetupButton icon="phone" dark title="iPhone: comando e automazione" text="Il comando legge la notifica della banca e la manda a Ledgy, come fa oggi con Wallet." onClick={() => setConnect({ platform: 'ios' })} />
            <SetupButton icon="download" title="Android: MacroDroid" text="MacroDroid inoltra a Ledgy le notifiche delle app di banca che scegli." onClick={() => setConnect({ platform: 'android' })} />
          </div>
        ) : !connect.url ? (
          <div className="stack" style={{ gap: 10 }}>
            <label className="field"><span>Nome del telefono</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={connect.platform === 'ios' ? 'Es. iPhone 16 Pro' : 'Es. Galaxy S25'} /></label>
            <div className="row" style={{ gap: 8 }}>
              <button className="btn primary grow" disabled={creating} onClick={create}>Crea l'indirizzo privato</button>
              <button className="btn" onClick={() => setConnect(null)}>Annulla</button>
            </div>
          </div>
        ) : (
          <div className="stack" style={{ gap: 10 }}>
            <span className="muted" style={{ fontSize: 13 }}>Indirizzo privato di questo telefono. Chi lo conosce può aggiungere spese: non condividerlo.</span>
            <div className="raw">{connect.url}</div>
            <button className="btn" onClick={() => copy(connect.url!)}><Icon name="copy" size={18} />Copia l'indirizzo</button>
            {connect.platform === 'ios' ? <IosSteps url={connect.url} hasShortcut={hasShortcut} /> : <AndroidSteps url={connect.url} />}
            <button className="btn" onClick={() => { setConnect(null); setLinking(false); setName(''); }}>Fatto</button>
          </div>
        )}
      </section>}

      <div className="capture-columns">
        <section className="card finance-card">
          <h2 className="h2">Dispositivi</h2>
          {!devices.data ? <Loading error={devices.error} /> : !configured ? <p className="muted">Nessun telefono collegato.</p> :
            <div>{[...devices.data.items].sort((a, b) => signalRank[deviceSignal(a)] - signalRank[deviceSignal(b)]).map((d) => <DeviceEntry key={d.id} device={d} hasShortcut={hasShortcut} renewing={renew === d.id}
              onRenew={() => newAddress(d)} onRevoke={() => revoke(d)} />)}</div>}
        </section>
        <section className="card finance-card">
          <h2 className="h2">Ultime notifiche ricevute</h2>
          {!captures.data ? <Loading error={captures.error} /> : !captures.data.items.length ? <p className="muted">Ancora nessuna notifica.</p> :
            <div>{notices.map((c) => <NotificationEntry key={c.id} capture={c} discreet={store.discreet}
              onCard={() => setCardFor(c)} onRetry={() => retry(c)} onSeparate={() => retry(c, true)} />)}</div>}
        </section>
      </div>
      {hasShortcut && (
        <details className="card finance-card shortcut-download" open={none}>
          <summary>Comando iPhone · versione {SHORTCUT_VERSION}<span className="disclosure-chevron" aria-hidden="true" /></summary>
          <div className="stack">
            <span className="muted" style={{ fontSize: 14 }}>Manda subito la spesa a Ledgy; chiede la categoria ad Apple Intelligence solo se Ledgy non la trova. Nessuna notifica. La versione 7 manda la spesa subito come la 6; solo quando il telefono non ha nessuna rete la tiene nel file Ledgy-coda.txt e la manda con la spesa successiva o col segnale del mattino.</span>
            <a className="btn primary" href="/ledgy.shortcut" download="Ledgy.shortcut"><Icon name="download" size={18} />Scarica il comando</a>
            <details>
              <summary className="muted" style={{ fontSize: 14, cursor: 'pointer' }}>Come aggiornarlo o reinstallarlo</summary>
              <ol style={{ margin: '8px 0 0', paddingLeft: 20, display: 'grid', gap: 6, fontSize: 14 }}>
                <li><b>Se avevi la versione 4 o 5</b>: prima di sostituirla, con la rete attiva avvia una volta a mano il comando vecchio, così partono le spese rimaste nel file della coda. Se l’hai già sostituita, le spese rimaste non partono più da sole: carica il file <b>Ledgy-coda.txt</b> (app File → iCloud Drive → Comandi) da «Gestisci dispositivo» sul telefono interessato. Ogni spesa entra una volta sola.</li>
                <li>Ti serve l’indirizzo privato del telefono. Se hai ancora il comando vecchio: Comandi → tieni premuto Ledgy → Modifica → copia il testo del primo riquadro (inizia con https://). Se l’hai perso: apri <b>Gestisci dispositivo</b> sul telefono e tocca <b>Nuovo indirizzo</b>.</li>
                <li>Scarica il comando, aprilo dai download di Safari, scegli <b>Sostituisci</b> e incolla l’indirizzo quando lo chiede.</li>
                <li><b>Avvialo una volta a mano</b> (Comandi → tocca Ledgy) e rispondi <b>Consenti sempre</b> alla richiesta di mandare dati al tuo indirizzo Ledgy. Le automazioni non possono mostrare queste richieste: senza questo passaggio il comando si ferma senza dire niente e le spese non arrivano. In Dispositivi il segnale diventa «adesso».</li>
                <li>Le automazioni restano: usano il comando con lo stesso nome (se avevi cancellato il vecchio comando, rimetti <b>Esegui comando: Ledgy</b> nelle automazioni). Controlla che “Notifica all’esecuzione” sia spenta.</li>
              </ol>
            </details>
          </div>
        </details>
      )}

      {cardFor && (
        <CardSheet value={cardFor.card ?? null} onClose={() => setCardFor(null)}
          onPick={async (card) => {
            const r = await api<{ applied: number }>(`/capture/captures/${cardFor.id}/card`, { method: 'POST', json: { card } });
            setCardFor(null);
            captures.reload();
            await store.refresh();
            store.toast(card ? `${card}: ${countOf(r.applied, 'spesa', 'spese')}, e d'ora in poi le prossime` : 'Carta tolta');
          }}
          extra={<button className="btn ghost" style={{ alignSelf: 'center' }} onClick={() => {
            const c = cardFor;
            setCardFor(null);
            setDraft({ app: (c.app || c.title || '').trim(), sample: c.text, pattern: suggestPattern(c.text) ?? '', key: Date.now() });
          }}>Formato strano? Crea un lettore per questa notifica</button>} />
      )}

      <Parsers list={parsers.data?.items ?? null} reload={() => { parsers.reload(); captures.reload(); }} draft={draft} />
    </div>
  );
}

const signalRank = { stale: 0, waiting: 1, ok: 2 };

function DeviceEntry({ device: d, hasShortcut, renewing, onRenew, onRevoke }: {
  device: Device; hasShortcut: boolean; renewing: boolean; onRenew: () => void; onRevoke: () => void;
}) {
  const ios = d.method === 'shortcut';
  const signal = deviceSignal(d);
  const waiting = signal === 'waiting';
  const stale = signal === 'stale';
  return <div className="capture-device">
    <div className="device-heading"><span className="device-icon"><Icon name="phone" size={20} /></span>
      <span><b>{d.name}</b><small>{ios ? `Comandi${d.client_version ? ` v${d.client_version}` : ''}` : 'MacroDroid'}</small></span>
      <span className={`chip ${signal === 'ok' ? 'pos' : 'warn'}`}>{stale ? 'Da controllare' : waiting ? 'In attesa' : 'Attivo'}</span>
    </div>
    <div className="device-body">
      {waiting ? <><b>In attesa del primo segnale</b><span>{ios ? 'Avvia il comando Ledgy una volta a mano e rispondi «Consenti sempre».' : 'Importa la macro in MacroDroid e attivala.'}</span></>
        : <div className="signal-times"><span>Ultimo segnale<b>{relativeTime(d.last_seen_at)}</b></span><span>Ultima spesa<b>{relativeTime(d.last_capture_at)}</b></span></div>}
      {stale && <strong className="finance-warning">{ios
        ? 'Nessun segnale da oltre un giorno: avvia il comando Ledgy una volta a mano e rispondi «Consenti sempre» (internet e file della coda); controlla che le automazioni eseguano ancora «Ledgy».'
        : 'Nessun segnale da oltre un giorno. Verifica che MacroDroid possa funzionare in background anche con il risparmio energetico.'}</strong>}
      {ios && d.client_version && Number(d.client_version) < SHORTCUT_VERSION && hasShortcut &&
        <span className="finance-warning">C’è la versione {SHORTCUT_VERSION} del comando: <a href="/ledgy.shortcut" download="Ledgy.shortcut">riscaricalo</a>, poi avvialo una volta a mano e rispondi «Consenti sempre».</span>}
      <details className="device-manage"><summary>{stale ? ios ? 'Controlla Comandi' : 'Controlla MacroDroid' : 'Gestisci dispositivo'}<span className="disclosure-chevron" aria-hidden="true" /></summary>
        <div className="stack">{ios && <QueueFileUpload id={d.id} />}<DeviceLog id={d.id} />
          {renewing && <span className="finance-warning">Il vecchio indirizzo smetterà di funzionare: tocca di nuovo per confermare.</span>}
          <div className="row wrap"><button className="btn small" onClick={onRenew}>{renewing ? 'Conferma' : 'Nuovo indirizzo'}</button>
            <ConfirmButton className="btn small" ask="Scollegare?" onConfirm={onRevoke}>Scollega</ConfirmButton></div>
        </div>
      </details>
    </div>
  </div>;
}

/**
 * Una notifica non riconosciuta arrivata anche da un altro telefono si mostra una volta sola (30 dic 2026): fra le ultime
 * dodici ogni avviso della banca che non è un pagamento occupava due righe. Gli stessi due minuti delle spese.
 */
export function withoutTwins<T extends Pick<Capture, 'device_id' | 'received_at' | 'title' | 'text' | 'status'>>(items: T[]): T[] {
  const twin = (a: T, b: T) => !!a.device_id && !!b.device_id && a.device_id !== b.device_id
    && Math.abs(Date.parse(a.received_at) - Date.parse(b.received_at)) <= 120_000 && noticeText(a.title, a.text).body === noticeText(b.title, b.text).body;
  // Il confronto è solo con quelle che restano: due avvisi uguali dallo stesso telefono continuano a essere due.
  const kept = items.filter((c) => c.status !== 'unrecognized');
  for (const c of items) if (c.status === 'unrecognized' && !kept.some((o) => twin(c, o))) kept.push(c);
  return items.filter((c) => kept.includes(c));
}

function NotificationEntry({ capture: c, discreet, onCard, onRetry, onSeparate }: { capture: Capture; discreet: boolean; onCard: () => void; onRetry: () => void; onSeparate: () => void }) {
  const source = maskAmount(c.title || c.app || 'App sconosciuta');
  const name = c.tx_merchant ? maskAmount(c.tx_merchant) : source;
  return <details className="capture-notification">
    <summary>
      <span className="notification-name"><b>{name}</b><small>{c.tx_merchant ? `${source} · ricevuta ` : 'Ricevuta '}{relativeTime(c.received_at)}</small></span>
      <span className="notification-result">
        {c.tx_amount != null && c.tx_currency && <b className="num">{formatMoney(c.tx_amount, c.tx_currency)}</b>}
        <span className="capture-status" data-status={c.status}>{STATUS[c.status] ?? c.status}</span>
      </span>
      <span className="disclosure-chevron" aria-hidden="true" />
    </summary>
    <div className="notification-info">
      <small>{maskAmount(c.app || 'App sconosciuta')}</small>
      <div className="raw">{discreet ? 'Contenuto nascosto' : [c.title, c.text].filter(Boolean).join(' · ')}</div>
      {c.detail && <small>{maskAmount(c.detail)}</small>}
      <div className="row wrap">
        <button className="btn small" aria-label={`Carta della notifica: ${c.card ?? 'nessuna'}`} onClick={onCard}>
          <Icon name="card" size={16} />{c.card || 'Scegli la carta'}
        </button>
        {c.transaction_id ? <a className="btn small" href={`#/m/${c.transaction_id}`}>Apri</a> : c.status === 'unrecognized' && <button className="btn small" onClick={onRetry}>Riprova</button>}
        {c.status === 'duplicate' && c.detail?.startsWith(COUNTED_ONCE) && <button className="btn small" onClick={onSeparate}>È un’altra spesa</button>}
      </div>
    </div>
  </details>;
}

function SetupButton({ icon, title, text, onClick, dark }: { icon: string; title: string; text: string; onClick: () => void; dark?: boolean }) {
  return (
    <button onClick={onClick} className="row" style={{ background: 'var(--sunken)', borderRadius: 16, padding: 12, border: 0, textAlign: 'left', cursor: 'pointer', width: '100%' }}>
      <span className="ic" style={{ background: dark ? 'var(--ink)' : 'var(--accent)', color: dark ? 'var(--bg)' : 'var(--accent-ink)' }}><Icon name={icon} size={20} /></span>
      <span className="grow stack" style={{ gap: 2 }}><b>{title}</b><span className="muted" style={{ fontSize: 13 }}>{text}</span></span>
    </button>
  );
}

function IosSteps({ url, hasShortcut }: { url: string; hasShortcut: boolean }) {
  return (
    <ol style={{ margin: 0, paddingLeft: 20, display: 'grid', gap: 8, fontSize: 14 }}>
      <li>{hasShortcut ? <><a href="/ledgy.shortcut" download="Ledgy.shortcut">Scarica il comando Ledgy</a>, poi aprilo dai download di Safari: si apre Comandi. Quando chiede l'indirizzo, incolla quello copiato. Poi <b>avvialo una volta a mano</b> (Comandi → tocca Ledgy) e rispondi <b>Consenti sempre</b> alla richiesta di mandare dati al tuo indirizzo Ledgy. Le automazioni non possono mostrare queste richieste: senza questo passaggio il comando si ferma senza dire niente e le spese non arrivano.</> : <>Il comando Ledgy firmato non è ancora caricato sul server. Nel frattempo puoi usare il tuo comando attuale sostituendo l'ultima azione (quella di Wallet) con “Ottieni contenuto URL”: metodo POST, corpo JSON con il campo <code>text</code> (il testo della notifica), indirizzo <code>{url.slice(0, 40)}…</code></>}</li>
      <li>Apri Comandi → Automazione → + → <b>Notifica</b>. Scegli l'app della banca (Revolut, Wise, Jago…), scegli <b>Esegui subito</b>, spegni <b>Notifica all'esecuzione</b> e come azione <b>Esegui comando: Ledgy</b>. Ripeti per ogni app.</li>
      <li>Per il segnale giornaliero: Automazione → + → <b>Ora del giorno</b> 09:00 → Esegui subito, senza notifica all'esecuzione → <b>Esegui comando: Ledgy</b>. Senza notifica il comando manda solo il segnale.</li>
    </ol>
  );
}

function downloadFile(name: string, text: string) {
  const blob = new Blob([text], { type: 'application/octet-stream' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/** Le due macro MD2 (shared/macrodroid.ts): prima l'invio, con l'indirizzo dentro, poi il salvataggio che lo richiama per nome. */
function AndroidSteps({ url }: { url: string }) {
  const files = useMemo(() => buildMacros(url), [url]);
  return (
    <div className="stack" style={{ gap: 10 }}>
      <ol style={{ margin: 0, paddingLeft: 20, display: 'grid', gap: 10, fontSize: 14 }}>
        <li>Installa <b>MacroDroid</b> dal Play Store e concedigli l'<b>accesso alle notifiche</b>. Basta la versione gratuita (fino a 5 macro).</li>
        <li>
          <button className="btn primary" onClick={() => downloadFile('02 - Ledgy invia coda MD2.macro', files.send)}><Icon name="download" size={18} />Scarica «Invia coda»</button>
          <div className="muted" style={{ fontSize: 13, marginTop: 4 }}>Aprila con MacroDroid (oppure Esporta/Importa › Importa) e salvala <b>per prima</b>. Ha già dentro l'indirizzo di questo telefono: non cambiarle il nome.</div>
        </li>
        <li>
          <button className="btn primary" onClick={() => downloadFile('01 - Ledgy salva spese MD2.macro', files.save)}><Icon name="download" size={18} />Scarica «Salva spese»</button>
          <div className="muted" style={{ fontSize: 13, marginTop: 4 }}>Aprila e salvala, accettando anche il blocco «Ledgy · Conserva una notifica MD2» quando MacroDroid lo propone. Ascolta Revolut, Wise, Jago, SeaBank, BCA, Grab, Gojek e Google Wallet: tieni solo le app che usi (tocca il trigger).</div>
        </li>
        <li>Controlla che le due macro siano attive e senza triangoli gialli, poi fai un pagamento o aspetta una notifica: deve comparire qui sotto in «Ultime richieste dal telefono».</li>
      </ol>
      <span className="muted" style={{ fontSize: 13 }}>
        Ogni notifica si salva prima nel telefono e parte subito; senza rete resta lì e parte da sola quando la rete torna (o entro 15 minuti), con la sua ora.
        Non usare «Cancella dati» di MacroDroid mentre ci sono spese in attesa.
      </span>
      <span className="muted" style={{ fontSize: 13 }}>Batteria: togli MacroDroid dall'ottimizzazione batteria (Xiaomi: Avvio automatico e «Nessuna restrizione»; Samsung: «App mai in sospensione»). Se Android chiude MacroDroid, le notifiche arrivate in quel momento non si possono recuperare.</span>
      <details>
        <summary className="muted" style={{ fontSize: 14, cursor: 'pointer' }}>Il blocco non compare o la macro segna un errore</summary>
        <ol style={{ margin: '8px 0 0', paddingLeft: 20, display: 'grid', gap: 8, fontSize: 14 }}>
          <li>Guarda in MacroDroid › Blocchi di azioni se c'è «Ledgy · Conserva una notifica MD2». Se manca, <a href="#" onClick={(e) => { e.preventDefault(); downloadFile('Ledgy - Conserva una notifica MD2.ablock', files.block); }}>scarica il blocco</a>, aprilo con MacroDroid, controlla i quattro ingressi (pacchetto, titolo, testo, istante) e salvalo.</li>
          <li>Poi <a href="#" onClick={(e) => { e.preventDefault(); downloadFile('01b - Ledgy salva spese MD2 (blocco separato).macro', files.saveSeparate); }}>scarica «Salva spese» senza blocco incluso</a> e importala al posto dell'altra. Tieni attiva una sola «Ledgy • Salva spese MD2».</li>
          <li>Nella macro apri le due azioni: in «Blocco di azioni» scegli «Ledgy · Conserva una notifica MD2», in «Esegui macro» scegli «Ledgy • Invia coda MD2», e salva.</li>
        </ol>
      </details>
    </div>
  );
}

interface Draft { app: string; sample: string; pattern: string; key: number }

function Parsers({ list, reload, draft }: { list: Parser[] | null; reload: () => void; draft: Draft | null }) {
  const store = useStore();
  const [guided,setGuided] = useState(true);
  const [saving,setSaving] = useState(false);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: '', app: '', pattern: '', default_currency: '', sample: '' });
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const formRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  // "Crea lettore" da una notifica: modulo già compilato, si scrive solo il nome della carta.
  useEffect(() => {
    if (!draft) return;
    setForm({ name: '', app: draft.app, pattern: draft.pattern, default_currency: '', sample: draft.sample });
    setResult(null);
    setGuided(true);
    setError(null);
    setOpen(true);
    setTimeout(() => { formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); nameRef.current?.focus(); }, 50);
  }, [draft]);
  const rename = async (p: Parser) => {
    const name = names[p.id]?.trim();
    if (!name || name === p.name) return;
    await api(`/capture/parsers/${p.id}`, { method: 'PUT', json: { name } });
    store.toast(`Ora la carta si chiama ${name}`);
    reload();
    await store.refresh();
  };

  const test = async () => {
    setError(null);
    try {
      const r = await api<{ parsed: { amount: number; currency: string; merchant: string | null } | null }>('/capture/parsers/test', { method: 'POST', json: { ...form, text: form.sample } });
      setResult(r.parsed ? `Importo ${r.parsed.amount} ${r.parsed.currency} · negozio “${r.parsed.merchant ?? '—'}”${form.name ? ` · carta ${form.name}` : ''}` : 'Il modello non trova nulla in questo testo.');
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const save = async (pattern = form.pattern) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const r = await api<{ applied: number }>('/capture/parsers', { method: 'POST', json: { ...form, pattern, default_currency: form.default_currency || null } });
      store.toast(r.applied ? `Lettore salvato: ${r.applied} ${r.applied === 1 ? 'spesa già arrivata ora porta' : 'spese già arrivate ora portano'} ${form.name}` : 'Lettore salvato');
      await store.refresh();
      setOpen(false);
      setResult(null);
      setForm({ name: '', app: '', pattern: '', default_currency: '', sample: '' });
      reload();
    } catch (e) {
      setError((e as Error).message);
    } finally { setSaving(false); }
  };
  const remove = async (p: Parser) => {
    await api(`/capture/parsers/${p.id}`, { method: 'DELETE' });
    reload();
  };

  return (
    <section className="card">
      <div className="row between"><h2 className="h2">Lettori per banca</h2>{!open && <button className="btn small" onClick={() => setOpen(true)}>Nuovo</button>}</div>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>Senza lettore Ledgy usa una lettura generica, che riconosce la maggior parte delle notifiche. Un lettore serve per le banche con un formato insolito, e il suo nome compare come carta su ogni spesa che legge.</p>
      {list?.map((p) => (
        <div key={p.id} className="row" style={{ gap: 6 }}>
          <input className="input grow" aria-label={`Nome della carta per ${p.app}`} value={names[p.id] ?? p.name} onChange={(e) => setNames({ ...names, [p.id]: e.target.value })} />
          {names[p.id] !== undefined && names[p.id].trim() && names[p.id].trim() !== p.name
            ? <button className="btn small primary" onClick={() => rename(p)}>Rinomina</button>
            : <span className="muted" style={{ fontSize: 13, maxWidth: 110, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.app}</span>}
          <ConfirmButton className="btn small" onConfirm={() => remove(p)}>Elimina</ConfirmButton>
        </div>
      ))}
      {open && (
        <div className="stack" style={{ gap: 8 }} ref={formRef}>
          <label className="field"><span>Nome della carta o banca</span><input ref={nameRef} className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Es. Xplace, Jago" /></label>
          <label className="field"><span>Titolo della notifica (iPhone) o app (Android)</span><input className="input" value={form.app} onChange={(e) => setForm({ ...form, app: e.target.value })} placeholder="com.jago.digitalBanking" /></label>
          <label className="field"><span>Notifica di esempio</span><textarea className="input" value={form.sample} onChange={(e) => setForm({ ...form, sample: e.target.value })} /></label>
          <button className="btn small" onClick={()=>{setGuided(!guided);setResult(null);setError(null);}}>{guided?'Usa modello manuale':'Usa lettore guidato'}</button>
          {guided ? <VisualReader key={form.sample} app={form.app.trim()} sample={form.sample.trim()} disabled={!form.app.trim() || !form.name.trim() || saving} onSave={save}/> : <>
          <label className="field"><span>Modello (regex con i gruppi amount, currency, merchant)</span><input className="input mono" value={form.pattern} onChange={(e) => setForm({ ...form, pattern: e.target.value })} placeholder="Pembayaran (?<amount>[\d.]+) ke (?<merchant>.+?) berhasil" /></label>
          <label className="field"><span>Valuta se non indicata (facoltativa)</span><input className="input" value={form.default_currency} placeholder="Es. IDR" onChange={(e) => setForm({ ...form, default_currency: e.target.value.toUpperCase() })} /></label>
          {result && <div className="raw">{result}</div>}
          </>}
          <ErrorBox error={error} />
          <div className="row" style={{ gap: 8 }}>
            {!guided && <><button className="btn" onClick={test} disabled={!form.pattern || !form.sample}>Prova</button>
            <button className="btn primary grow" onClick={()=>save()} disabled={saving || !form.name || !form.app || !form.pattern}>Salva lettore</button></>}
            <button className="btn" onClick={() => setOpen(false)}>Annulla</button>
          </div>
        </div>
      )}
    </section>
  );
}

interface LogRow { at: string; path: string; version: string | null; content_type: string | null; bytes: number; sample: string | null; status: number; result: string | null }
const PATH_LABEL: Record<string, string> = { notifica: 'Notifica', batch: 'Coda (v4/v5)', hint: 'Categoria da Apple Intelligence', ping: 'Segnale' };

/**
 * Ultime richieste arrivate da questo telefono (diagnosi): se un'automazione non registra le spese si vede se arriva
 * al server, cosa manda e cosa risponde il server. Si apre a richiesta, così non legge niente se non serve.
 */
function DeviceLog({ id }: { id: string }) {
  const { discreet } = useStore();
  const [open, setOpen] = useState(false);
  const log = useApi<{ items: LogRow[] }>(open ? `/capture/devices/${encodeURIComponent(id)}/log` : null);
  return (
    <details onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary className="muted" style={{ cursor: 'pointer' }}>Ultime richieste dal telefono</summary>
      {open && (!log.data ? <Loading error={log.error} /> : !log.data.items.length
        ? <p className="muted" style={{ margin: '6px 0 0' }}>Nessuna richiesta negli ultimi 7 giorni: l’automazione non arriva fino a Ledgy.</p>
        : (
          <div className="stack" style={{ gap: 6, marginTop: 6 }}>
            {log.data.items.map((r, i) => (
              <div key={i} className="stack" style={{ gap: 2, padding: '6px 8px', borderRadius: 10, background: 'var(--sunken)' }}>
                <span><b>{PATH_LABEL[r.path] ?? r.path}</b>{r.version ? ` · v${r.version}` : ''} · {relativeTime(r.at)} · <span style={{ color: r.status < 300 ? 'var(--pos)' : 'var(--neg)' }}>{r.status}</span>{r.result ? ` · ${r.result}` : ''}</span>
                <span className="muted" style={{ fontSize: 12 }}>{r.bytes} caratteri{r.content_type ? ` · ${r.content_type}` : ''}</span>
                {r.sample && <code style={{ fontSize: 11, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{discreet ? 'Contenuto nascosto' : r.sample}</code>}
              </div>
            ))}
          </div>
        ))}
    </details>
  );
}

/**
 * Spese rimaste nel file della coda di un comando v4/v5 dopo il passaggio alla v6 (caso 229): si carica Ledgy-coda.txt
 * e il server le registra come le avrebbe mandate il telefono, ognuna una volta sola.
 */
function QueueFileUpload({ id }: { id: string }) {
  const store = useStore();
  const [busy, setBusy] = useState(false);
  const send = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      const r = await api<{ count?: number; queued?: number; status?: string }>(`/capture/devices/${encodeURIComponent(id)}/queue-file`, {
        method: 'POST', body: await file.text(), headers: { 'content-type': 'text/plain' },
      });
      store.toast(r.count ? `File letto: ${countOf(r.count, 'spesa', 'spese')}, quelle già arrivate non si ripetono` : 'Nel file non ci sono spese da mandare');
      await store.refresh();
    } catch (e) {
      store.toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <label className="muted" style={{ fontSize: 13, cursor: 'pointer' }}>
      {busy ? 'Invio del file…' : 'Carica il file della coda (Ledgy-coda.txt) del comando v4/v5'}
      <input type="file" accept=".txt,text/plain" style={{ display: 'none' }} disabled={busy} onChange={(e) => { void send(e.target.files?.[0]); e.target.value = ''; }} />
    </label>
  );
}
