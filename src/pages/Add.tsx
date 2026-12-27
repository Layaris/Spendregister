import { localStage } from '../localcopy';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { fromMilli, roundMilli, toMilli } from '../../shared/money';
import { movedOccurredAt } from '../../shared/time';
import { api, ApiError, getOffline, isUnreachable, onOffline, type Tx } from '../api';
import { dropPending, newClientId, pending, saveNow } from '../outbox';
import { accountFor, afterSave, hintAccount, merchantHints, type MerchantHint, type SaveResult } from '../txForm';
import { accountIcon } from '../categoryIcons';
import { Icon } from '../icons';
import { digitsOf, Keypad, toPrecision, useKeypad, type Typed } from '../Keypad';
import { redirect } from '../panels';
import { back, go, whenDone } from '../router';
import { useApi, useList, useStore } from '../store';
import { AccountOptions, CategoryIcon, CategorySheet, ErrorBox, Sheet } from '../ui';
import { CURRENCIES, displayCurrency, eur, formatMoney, formatWhen, localDay, localIso, growText } from '../util';

type Kind = 'expense' | 'income';
export interface Favorite { id: string; name: string; type: Kind; amount: number | null; currency: string; merchant: string | null; category_id: string | null; account_id: string | null; note: string | null }

/** `transferFirst`: si apre sul giroconto; `favorite`: già compilata da un preferito (tenendo premuto +). */
export function Add({ initialKind = 'expense', draft, transferFirst = false, favorite: wanted }: { initialKind?: Kind; draft?: string; transferFirst?: boolean; favorite?: string }) {
  const store = useStore();
  // Una spesa in attesa rifiutata dal server si corregge qui con lo stesso codice (caso 02): niente doppioni.
  const [held] = useState(() => (draft ? pending().find((p) => p.client_id === draft) : undefined));
  const hj = (held?.json ?? {}) as Record<string, string | number | null | undefined>;
  const [transfer, setTransfer] = useState(transferFirst);
  const [kind, setKind] = useState<Kind>(hj.type === 'income' ? 'income' : held ? 'expense' : initialKind);
  const [note, setNote] = useState(String(hj.note ?? ''));
  const [star, setStar] = useState(false);
  const [editFav, setEditFav] = useState(false);
  const [showFavs, setShowFavs] = useState(false);
  const [pad, setPad] = useState(true);
  const favs = useList<{ items: Favorite[] }>('/favorites');
  // Foto dei suggerimenti all'apertura. Non sostituire mai un conto scelto o una bozza durante la sincronizzazione.
  const [stage] = useState(() => {
    if (held || initialKind !== 'expense') return;
    const found = localStage(localDay());
    return found && (!found.account_id || store.accounts.some(a=>a.id===found.account_id)) ? found : undefined;
  });
  const [currency, setCurrency] = useState(() => {
    if (stage) return stage.currency;
    if (held && hj.currency) return String(hj.currency);
    try { return localStorage.getItem('ledgy-currency') ?? 'IDR'; } catch { return 'IDR'; }
  });
  const { typed, setTyped, press, precision, amount, shown: display, sum } = useKeypad(currency, { parts: [], digits: held ? digitsOf(hj.amount) : '' }, !transfer);
  const [merchant, setMerchant] = useState(String(hj.merchant ?? ''));
  // Una categoria tolta nel frattempo non si ripropone: va scelta di nuovo.
  const [category, setCategory] = useState<string | null>(() => (hj.category_id && store.cat(String(hj.category_id)) ? String(hj.category_id) : null));
  const [account, setAccount] = useState<string>(hj.account_id && store.accounts.some((a) => a.id === hj.account_id) ? String(hj.account_id) : stage?.account_id ?? '');
  const [more, setMore] = useState(false);
  const [rate, setRate] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [clientId] = useState(() => held?.client_id ?? newClientId());
  useEffect(() => { if (held?.rejected) setError(`Il server non l’aveva accettata: ${held.rejected}. Correggi e salva.`); }, [held]);
  const recent = useApi<{ items: Tx[] }>('/transactions?limit=80');
  const [when, setWhen] = useWhen(!typed.digits && !typed.parts.length && !merchant && !note, hj.occurred_at);

  useEffect(() => {
    let active = true;
    setRate(null);
    api<{ eurPerUnit: number | null }>(`/fx?currency=${currency}`)
      .then((r) => { if (active) setRate(r.eurPerUnit); })
      .catch(() => {});
    if (!stage) try { localStorage.setItem('ledgy-currency', currency); } catch { /* ignora */ }
    return () => { active = false; };
  }, [currency]);

  // Il conto segue la valuta (F5) finché non lo scegli tu, un preferito, la tappa di un viaggio o la bozza da correggere.
  const chosenAccount = useRef(!!held || !!stage?.account_id);
  // Si propone una volta per valuta: una sincronizzazione arrivata mentre scrivi non cambia il conto già mostrato.
  const proposedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!chosenAccount.current && recent.data && store.accounts.length && proposedFor.current !== currency) {
      proposedFor.current = currency;
      const id = accountFor(currency, recent.data.items, store.accounts);
      if (id) { setAccount(id); return; }
    }
    if (!account && store.accounts[0]) setAccount(store.accounts[0].id);
  }, [store.accounts, account, currency, recent.data]);

  // Negozi già usati mentre scrivi (F6): si cercano nella copia sul telefono, poco dopo l'ultima lettera.
  const [query, setQuery] = useState('');
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    const text = typing ? merchant.trim() : '';
    if (text.length < 2) { setQuery(''); return; }
    const t = setTimeout(() => setQuery(text), 150);
    return () => clearTimeout(t);
  }, [merchant, typing]);
  const found = useApi<{ items: Tx[] }>(query ? `/transactions?q=${encodeURIComponent(query)}&type=${kind}&limit=60` : null);
  const hints = useMemo(() => (typing && query ? merchantHints(merchant, found.data?.items ?? []) : []), [typing, query, merchant, found.data]);
  const pickHint = (h: MerchantHint) => {
    setMerchant(h.merchant);
    setTyping(false);
    if (h.category_id && !category && store.categories.some((c) => c.id === h.category_id && c.kind === kind)) setCategory(h.category_id);
    // Resta una proposta: cambiando valuta il conto la segue ancora.
    const last = chosenAccount.current ? null : hintAccount(h, currency, store.accounts);
    if (last) setAccount(last);
  };

  // Categorie usate di recente, in ordine di frequenza.
  const quickCats = useMemo(() => {
    const count = new Map<string, number>();
    for (const t of recent.data?.items ?? []) {
      if (t.type === kind && t.category_id) count.set(t.category_id, (count.get(t.category_id) ?? 0) + 1);
    }
    const ids = [...count.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
    // Categorie iniziali più comuni: ogni account le ha con il proprio suffisso (cat_food~usr_…).
    const bases = kind === 'expense' ? ['cat_food_restaurant', 'cat_food_groceries', 'cat_transport_taxi', 'cat_food_bar', 'cat_shop'] : ['cat_income_salary', 'cat_income_refund'];
    const fallback = bases.map((b) => store.categories.find((c) => c.id.split('~')[0] === b)?.id).filter((x): x is string => !!x);
    return [...new Set([...ids, ...fallback])].filter((id) => store.cat(id)?.kind === kind).slice(0, 6);
  }, [recent.data, kind, store]);

  const changeCurrency = (next: string) => {
    setTyped((t) => toPrecision(t, next));
    setCurrency(next);
  };
  const preview = rate && amount ? eur(Math.round(amount * rate * 1000)) : null;

  /** Un preferito compila tutto: si cambia solo importo o descrizione, se serve. */
  const useFav = (f: Favorite) => {
    setKind(f.type);
    setCurrency(f.currency);
    // Il nome del preferito non è un negozio: senza negozio il campo resta vuoto (caso 120).
    setMerchant(f.merchant ?? '');
    // Una categoria tolta nel frattempo non si ripropone (caso 123).
    setCategory(f.category_id && store.cat(f.category_id) ? f.category_id : null);
    // Solo un conto attivo: con il conto del preferito archiviato resta quello scelto e lo si dice (caso 119).
    if (f.account_id && store.accounts.some((a) => a.id === f.account_id)) { chosenAccount.current = true; setAccount(f.account_id); }
    else if (f.account_id) store.toast('Il conto di questo preferito è archiviato: uso il conto mostrato qui');
    setNote(f.note ?? '');
    setTyped({ parts: [], digits: f.amount ? digitsOf(fromMilli(roundMilli(toMilli(Math.abs(f.amount)), f.currency))) : '' });
    closeFavs();
    setPad(true);
  };
  const openFavs = () => { setEditFav(false); setShowFavs(true); };
  const closeFavs = () => { setShowFavs(false); setEditFav(false); };
  // Il preferito toccato tenendo premuto +: si compila una volta sola, appena ci sono i preferiti e i conti.
  const filled = useRef(!wanted);
  useLayoutEffect(() => {
    if (filled.current || !favs.data || !store.loaded) return;
    filled.current = true;
    const f = favs.data.items.find((x) => x.id === wanted);
    if (f) useFav(f); else store.toast('Questo preferito non c’è più');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [favs.data, store.loaded]);
  const removeFav = async (f: Favorite) => {
    await api(`/favorites/${f.id}`, { method: 'DELETE' });
    favs.reload();
  };

  const save = async () => {
    if (!amount || busy) return;
    setBusy(true);
    setError(null);
    const json = { type: kind, amount, currency, merchant: merchant.trim() || null, category_id: category, account_id: account || null, note: note.trim() || null };
    // Correggendo una spesa in attesa senza toccare la data resta l'istante originale col suo fuso (caso 250: dopo un
    // viaggio le 00:30 di Guangzhou diventavano le 00:30 di Londra, otto ore dopo).
    const keepWhen = held && typeof hj.occurred_at === 'string' && when === hj.occurred_at.slice(0, 16);
    // Cambiati solo i minuti di una spesa in attesa nata in un altro fuso: resta nel suo fuso (caso 351: le 00:35 di
    // Guangzhou corrette da Londra diventavano le 00:35 di Londra). Nel fuso del telefono vale l'ora legale del giorno.
    const deviceZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const heldWhen = held && typeof hj.occurred_at === 'string' && /[+-]\d{2}:\d{2}$|Z$/.test(hj.occurred_at) ? movedOccurredAt(hj.occurred_at, when, deviceZone) : null;
    const movement = { ...json, occurred_at: keepWhen ? String(hj.occurred_at) : heldWhen ?? localIso(new Date(when)) };
    const favorite = star ? { ...json, name: merchant.trim() || note.trim() || store.catName(category) } : null;
    const saved = kind === 'expense' ? 'Spesa salvata' : 'Entrata salvata';
    const detail = `#/m/attesa-${clientId}`;
    // La schermata successiva compare subito (8 dic 2026: si aspettava la risposta del server, poi il dettaglio lo
    // richiedeva). La spesa entra nella coda del telefono, si vede come riga provvisoria e parte in sottofondo; quando la
    // copia ha la riga del server il dettaglio passa a quella (TxDetail). Il seguito si dice con un avviso.
    const shown = await saveNow({ client_id: clientId, json: movement, at: new Date().toISOString(), rate: rate ?? null }, {
      saved: (result) => {
        const outcome = afterSave(result, kind);
        if (held) void store.refresh().catch(() => {});
        // Scartata dallo svuotamento del bilancio: niente preferito, e il dettaglio provvisorio non c'è più (U36).
        if (!outcome.saved) {
          store.toast(outcome.message);
          if (location.hash === detail) redirect('#/');
          return;
        }
        // Già registrata o al posto della rata di un abbonamento: lo si dice adesso, la riga vera è nella copia.
        if (result.repeated || result.replaced_auto) store.toast(outcome.message);
        // Il preferito non fa aspettare niente: si salva dopo la spesa, come prima, e senza attendere la sincronizzazione.
        if (favorite) {
          api('/favorites', { method: 'POST', json: favorite, background: true })
            .then(() => store.toast(result.repeated ? 'Movimento già registrato e preferito salvato.' : `${outcome.message} e aggiunta ai preferiti.`))
            .catch(() => store.toast(`${outcome.message.replace(/\.$/, '')}. Verifica il preferito nell’elenco.`));
        }
      },
      // Rifiutata: resta sul telefono con l'errore; se il dettaglio provvisorio è ancora aperto si torna a correggerla.
      rejected: (message) => {
        if (location.hash === detail) redirect(`#/aggiungi/attesa-${clientId}`);
        else store.toast(`Movimento non accettato: ${message}. Correggilo dall’avviso in alto.`);
      },
      // Sessione scaduta (401): la spesa resta sul telefono a nome di questo account e parte quando si rientra, una volta
      // sola con lo stesso codice (caso 11). Server non raggiungibile: parte da sola al ritorno della connessione.
      waiting: (expired) => store.toast(expired ? 'Sessione scaduta: il movimento è sul telefono e parte quando rientri nel tuo account.'
        : `Movimento in attesa sul telefono. Verrà inviato al ritorno della connessione.${favorite ? ' Il preferito richiede la connessione.' : ''}`),
    });
    if (shown) {
      store.toast(saved);
      go(detail.slice(1));
      setBusy(false);
      return;
    }

    // Il telefono non riesce a conservare la spesa (spazio pieno): si manda e si aspetta la risposta, come prima.
    const leave = whenDone();
    let result: SaveResult;
    try {
      result = await api('/transactions', { method: 'POST', json: { ...movement, client_id: clientId }, background: !held });
    } catch (error) {
      if (isUnreachable(error) || (error instanceof ApiError && error.status === 401)) {
        setError('Salvataggio da verificare. Il telefono non riesce a conservare una copia. Lascia aperta questa schermata e riprova quando torna la connessione.');
      } else setError((error as Error).message);
      setBusy(false);
      return;
    }

    if (held) await dropPending(clientId);
    const outcome = afterSave(result, kind);
    // Scartata dallo svuotamento del bilancio: niente preferito né dettaglio, si torna alla Home (U36).
    if (!outcome.saved) {
      if (held) await store.refresh().catch(() => {});
      store.toast(outcome.message);
      leave(outcome.path);
      setBusy(false);
      return;
    }
    let message = outcome.message;
    if (favorite) {
      try {
        await api('/favorites', { method: 'POST', json: favorite, background: true });
        message = result.repeated ? 'Movimento già registrato e preferito salvato.' : `${message} e aggiunta ai preferiti.`;
      } catch {
        message = `${message.replace(/\.$/, '')}. Verifica il preferito nell’elenco.`;
      }
    }
    if (held) await store.refresh().catch(() => {});
    store.toast(message);
    leave(outcome.path);
    setBusy(false);
  };

  const acc = store.accounts.find((a) => a.id === account);
  const cat = store.cat(category);
  const hidePad = () => setPad(false);
  if (transfer) return <TransferForm start={account} typed={typed} currency={currency} close={(k) => { setTransfer(false); if (k !== kind) { setKind(k); setCategory(null); } }} />;
  const saveLabel = busy ? 'Salvataggio…' : kind === 'expense' ? 'Salva spesa' : 'Salva entrata';

  return (
    <div className={`add-page ${pad ? '' : 'pad-hidden'}`}>
      <header className="row between add-header">
        <button className="iconbtn" aria-label="Chiudi" onClick={() => back('/')}><Icon name="close" /></button>
        <h1>{kind === 'expense' ? 'Nuova spesa' : 'Nuova entrata'}</h1>
        {/* Si apre sempre per usare i preferiti, non nella modalità cancellazione lasciata aperta (caso 122). */}
        <button className="btn small ld-favs" aria-label="Preferiti" onClick={openFavs}><Icon name="star" size={17} />Preferiti</button>
      </header>

      <div className="seg movement-kind" role="group" aria-label="Tipo di movimento">
        {/* Toccare il tipo già scelto non toglie la categoria (caso 121). */}
        <button aria-pressed={kind === 'expense'} onClick={() => { if (kind !== 'expense') { setKind('expense'); setCategory(null); } }}>Spesa</button>
        <button aria-pressed={kind === 'income'} onClick={() => { if (kind !== 'income') { setKind('income'); setCategory(null); } }}>Entrata</button>
        {!held && <button aria-pressed="false" onClick={() => setTransfer(true)}>Giroconto</button>}
      </div>

      <div className="amount-card" role="group" aria-label="Importo">
        <span className={`amount-label ${sum ? 'sum' : ''}`}>{sum ?? 'Importo'}</span>
        <label className="cur-chip">
          {currency}<Icon name="down" size={14} />
          <select aria-label="Valuta" value={currency} onChange={(e) => changeCurrency(e.target.value)}>
            {/* Anche la valuta di un preferito o di un conto fuori elenco: il menu mostra quella usata davvero (caso 147). */}
            {[...new Set([...CURRENCIES, currency, ...store.accounts.map((a) => a.currency)])].map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <button className="amount-edit" onClick={() => setPad(true)} aria-label="Scrivi l'importo">
          <span className={`amount hero-amount ${amount ? (kind === 'expense' ? 'neg' : 'pos') : ''}`} style={{'--digits':display.length+1} as React.CSSProperties} aria-live="polite">{amount ? (kind === 'expense' ? '−' : '+') : ''}{display}</span>
        </button>
        {currency !== displayCurrency() && preview && <span className="amount-preview num">≈ {preview} al tasso di oggi</span>}
        <label className="lrow ld-account">
          <span className="lrow-ic"><Icon name="bank" size={18} /></span>
          {/* Il nome della tappa finché il conto è il suo e si scrive una spesa: con un altro conto diceva ancora «Bangkok». */}
          <span className="lrow-label">{stage && kind === 'expense' && (!stage.account_id || stage.account_id === account) ? stage.name : 'Conto'}</span>
          <span className="lrow-value set">{acc ? `${acc.name} · ${acc.currency}` : 'Nessuno'}</span>
          <Icon name="next" size={18} />
          <select className="overlay" aria-label="Conto" value={account} onChange={(e) => { chosenAccount.current = true; setAccount(e.target.value); }}>
            <AccountOptions />
          </select>
        </label>
      </div>

      <div className="list add-fields">
        <button className="lrow" onClick={() => setMore(true)}>
          {cat ? <CategoryIcon id={category} size={32} /> : <span className="lrow-ic"><Icon name="stats" size={18} /></span>}
          <span className="lrow-label">Categoria</span>
          <span className={`lrow-value ${cat ? 'set' : 'accent'}`}>{cat ? cat.name : 'Scegli'}</span>
          <Icon name="next" size={18} />
        </button>
      </div>
      {quickCats.length > 0 && (
        <div className="pills">
          {quickCats.map((id) => (
            <button key={id} className="pill small" aria-pressed={category === id} onClick={() => setCategory(category === id ? null : id)}><CategoryIcon id={id} size={24} />{store.catName(id)}</button>
          ))}
        </div>
      )}
      {more && <CategorySheet value={category} kind={kind} onPick={(v) => { setCategory(v); setMore(false); }} onClose={() => setMore(false)} />}

      <div className="list add-fields">
        <label className="lrow">
          <span className="lrow-ic"><Icon name="store" size={18} /></span>
          <span className="lrow-label">Negozio</span>
          <input className="lrow-input" placeholder="Negozio o persona" value={merchant} autoComplete="off" onChange={(e) => { setMerchant(e.target.value); setTyping(true); }} onFocus={hidePad} />
        </label>
        {hints.length > 0 && (
          <div className="merchant-hints" role="group" aria-label="Negozi già usati">
            {hints.map((h) => (
              <button key={h.merchant} type="button" className="lrow" onClick={() => pickHint(h)}>
                <CategoryIcon id={h.category_id} size={28} />
                <span className="grow stack" style={{ gap: 0, minWidth: 0 }}><b>{h.merchant}</b><small className="muted">{store.catName(h.category_id)}</small></span>
                <small className="muted money">ultima {formatMoney(Math.abs(h.amount), h.currency)}</small>
              </button>
            ))}
          </div>
        )}
        <label className="lrow note">
          <span className="lrow-ic"><Icon name="note" size={18} /></span>
          <span className="lrow-label">Descrizione</span>
          <textarea className="lrow-input" rows={1} ref={(el) => growText(el)} placeholder="Aggiungi una nota" aria-label="Descrizione" value={note}
            onChange={(e) => setNote(e.target.value)} onFocus={hidePad} />
        </label>
        <label className="lrow">
          <span className="lrow-ic"><Icon name="calendar" size={18} /></span>
          <span className="lrow-label">Data e ora</span>
          <span className="lrow-value set">{whenText(when)}</span>
          <Icon name="next" size={18} />
          <input className="overlay" type="datetime-local" aria-label="Data e ora" value={when} onChange={(e) => { if (e.target.value) setWhen(e.target.value); }} />
        </label>
      </div>

      <ErrorBox error={error} />

      {pad ? (
        <div className="padsheet">
          <div className="padsheet-inner">
            <button className="grip" aria-label="Nascondi il tastierino" onClick={() => setPad(false)} />
            <Keypad press={press} precision={precision} label={saveLabel} disabled={!amount || busy} onSave={save} />
            <button className="ld-check" aria-label="Salva anche nei preferiti" aria-pressed={star} onClick={()=>setStar(!star)}><span>{star && <Icon name="check" size={14}/>}</span>Salva anche nei preferiti</button>
          </div>
        </div>
      ) : (
        <div className="padsheet">
          <div className="padsheet-inner row" style={{ gap: 8 }}>
            <button className="btn" style={{ minHeight: 50 }} onClick={() => setPad(true)}>Importo</button>
            <button className="btn primary grow" style={{ minHeight: 50, fontSize: 17 }} disabled={!amount || busy} onClick={save}>{saveLabel}</button>
          </div>
        </div>
      )}

      {showFavs && (
        <Sheet title="Preferiti" onClose={closeFavs}
          extra={(favs.data?.items.length ?? 0) > 0 && <button className="btn ghost" onClick={() => setEditFav(!editFav)}>{editFav ? 'Fatto' : 'Modifica'}</button>}>
          {!favs.data?.items.length && <p className="muted" style={{ margin: 0 }}>Nessun preferito. Quando salvi un movimento spunta «Salva anche nei preferiti» e lo ritrovi qui, pronto con un tap.</p>}
          {!!favs.data?.items.length && <div className="list">
            {favs.data.items.map((f) => (
              <button key={f.id} className="lrow" aria-label={editFav ? `Togli ${f.name}` : undefined} onClick={() => (editFav ? removeFav(f) : useFav(f))}>
                {editFav ? <span className="lrow-ic" style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}><Icon name="trash" size={18} /></span> : <CategoryIcon id={f.category_id} size={32} />}
                <span className="grow stack" style={{ gap: 0, minWidth: 0 }}>
                  <span style={{ fontWeight: 600 }}>{f.name}</span>
                  <span className="muted" style={{ fontSize: 13 }}>{store.catName(f.category_id)}{f.note ? ` · ${f.note}` : ''}</span>
                </span>
                <span className={`num ${f.type === 'income' ? 'pos' : ''}`} style={{ fontWeight: 600 }}>{f.amount ? formatMoney(Math.round(f.amount * 1000), f.currency) : ''}</span>
              </button>
            ))}
          </div>}
        </Sheet>
      )}
    </div>
  );
}

/**
 * Data e ora di un movimento nuovo. Aggiungi lasciato aperto e ripreso ore dopo: finché non scegli la data e non hai scritto
 * niente vale l'ora di adesso (la spesa di stamattina finiva a ieri sera).
 */
function useWhen(untouched: boolean, start?: unknown): [string, (value: string) => void] {
  const [when, setWhen] = useState(() => (start ? String(start) : localIso()).slice(0, 16));
  const chosen = useRef(!!start);
  useEffect(() => {
    if (!untouched) return;
    const resume = () => { if (document.visibilityState === 'visible' && !chosen.current) setWhen(localIso().slice(0, 16)); };
    document.addEventListener('visibilitychange', resume);
    return () => document.removeEventListener('visibilitychange', resume);
  }, [untouched]);
  return [when, (value) => { chosen.current = true; setWhen(value); }];
}

/** Come si legge una data scritta qui: «oggi, 14:32» o «mer 23 dic, 14:32». */
const whenText = (when: string) => (when.slice(0, 10) === localDay() ? `oggi, ${when.slice(11, 16)}` : formatWhen(when));

/**
 * Giroconto nella stessa schermata di Spesa ed Entrata (quarto giro, proposta 4): l'importo grande, il tastierino e i due conti
 * con il saldo prima e dopo. Le regole sono quelle di sempre: stessa valuta e conferma del server.
 */
function TransferForm({ start, typed: before, currency, close }: { start: string; typed: Typed; currency: string; close: (kind: Kind) => void }) {
  const store = useStore();
  const accounts = store.accounts;
  const find = (id: string) => accounts.find((x) => x.id === id);
  /** I conti fra cui i soldi si possono spostare: tutti e due nella stessa valuta. */
  const mates = (id: string | undefined) => accounts.filter((x) => x.id !== id && x.currency === find(id ?? '')?.currency);
  // Finché non si sceglie valgono i conti proposti: quello di Spesa, se ha un altro conto nella sua valuta.
  const [picked, setPicked] = useState<{ from?: string; to?: string }>({});
  const a = find(picked.from ?? '') ?? [find(start), ...accounts].find((x) => x && mates(x.id).length) ?? accounts[0];
  const b = mates(a?.id).find((x) => x.id === picked.to) ?? mates(a?.id)[0];
  const [locked, setLocked] = useState(false);
  const [busy, setBusy] = useState(false);
  // Partito (o senza risposta): importo, conti e data restano quelli mandati, anche dai tasti del computer.
  const still = busy || locked;
  // L'importo già scritto resta, se la valuta è la stessa.
  const { typed, press, precision, amount, shown, sum, setTyped } = useKeypad(a?.currency ?? 'EUR', a?.currency === currency ? before : { parts: [], digits: '' }, !still);
  useEffect(() => { if (a) setTyped((t) => toPrecision(t, a.currency)); }, [a?.currency]);
  const [date, setDate] = useWhen(!typed.digits && !typed.parts.length);
  const [client] = useState(newClientId);
  const [error, setError] = useState('');
  const [offline, setOffline] = useState(getOffline().offline);
  useEffect(() => onOffline((o) => setOffline(o.offline)), []);
  const submit = async () => {
    if (!a || !b || !amount || !date || busy) return;
    setBusy(true); setError('');
    const leave = whenDone();
    try {
      const result = await api<{ id: string }>('/transactions/transfer', { method: 'POST',
        json: { from: a.id, to: b.id, amount, currency: a.currency, occurred_at: localIso(new Date(date)), client_id: client } });
      await store.refresh().catch(() => {});
      store.toast('Giroconto registrato');
      leave('/m/' + result.id);
    } catch (err) {
      if (isUnreachable(err)) setLocked(true);
      setError((err as Error).message);
    } finally { setBusy(false); }
  };
  const row = (label: string, x: typeof a, sign: 1 | -1, options: typeof accounts, onPick: (id: string) => void) => {
    const after = x ? x.balance + sign * toMilli(amount) : 0;
    return (
      <label className="lrow transfer-account">
        <span className="lrow-ic" style={x?.color ? { background: `${x.color}1f`, color: x.color } : undefined}><Icon name={x ? accountIcon(x) : 'bank'} size={18} /></span>
        <span className="grow"><small>{label}</small><b>{x?.name ?? (store.loaded ? 'Nessun conto' : '…')}</b></span>
        {x && <span className="num money after"><small>{amount ? formatMoney(x.balance, x.currency) : 'saldo'}</small><b className={after < 0 ? 'neg' : undefined}>{formatMoney(after, x.currency)}</b></span>}
        <Icon name="down" size={14} />
        <select className="overlay" aria-label={label} disabled={still} value={x?.id ?? ''} onChange={(e) => onPick(e.target.value)}>
          {options.map((o) => <option key={o.id} value={o.id}>{o.name} · {o.currency}</option>)}
        </select>
      </label>
    );
  };
  return (
    <div className={`add-page ${store.discreet ? 'discreet' : ''}`}>
      <header className="row between add-header">
        <button className="iconbtn" aria-label="Chiudi" onClick={() => back('/')}><Icon name="close" /></button>
        <h1>Giroconto</h1>
        <span />
      </header>
      <div className="seg movement-kind" role="group" aria-label="Tipo di movimento">
        <button aria-pressed="false" disabled={still} onClick={() => close('expense')}>Spesa</button>
        <button aria-pressed="false" disabled={still} onClick={() => close('income')}>Entrata</button>
        <button aria-pressed="true">Giroconto</button>
      </div>
      <div className="amount-card" role="group" aria-label="Importo">
        <span className={`amount-label ${sum ? 'sum' : ''}`}>{sum ?? 'Importo'}</span>
        <span className="cur-chip">{a?.currency ?? 'EUR'}</span>
        <span className="amount-edit"><span className="amount hero-amount" style={{ '--digits': shown.length + 1 } as CSSProperties} aria-live="polite">{shown}</span></span>
      </div>
      <div className="list transfer-accounts">
        {row('Da', a, -1, accounts, (from) => setPicked({ from, to: b && b.id !== from ? b.id : a?.id }))}
        <button type="button" className="transfer-swap" aria-label="Scambia i due conti" disabled={!b || still} onClick={() => setPicked({ from: b?.id, to: a?.id })}><Icon name="transfer" size={18} /></button>
        {row('A', b, 1, mates(a?.id), (to) => setPicked({ from: a?.id, to }))}
      </div>
      {!b && store.loaded && <span className="muted">Servono due conti attivi nella stessa valuta. <a href="#/altro/conti">Gestisci conti</a></span>}
      <div className="list add-fields">
        <label className="lrow">
          <span className="lrow-ic"><Icon name="calendar" size={18} /></span>
          <span className="lrow-label">Data e ora</span>
          <span className="lrow-value set">{whenText(date)}</span>
          <Icon name="next" size={18} />
          <input className="overlay" type="datetime-local" aria-label="Data e ora" disabled={still} value={date} onChange={(e) => { if (e.target.value) setDate(e.target.value); }} />
        </label>
      </div>
      <small className="muted transfer-note">Non conta come spesa né come entrata.{offline && ' Per confermare serve la rete.'}</small>
      <ErrorBox error={error} />
      {locked && <span>Risposta non ricevuta. Riprova da qui: non si registra due volte.</span>}
      <div className="padsheet">
        <div className="padsheet-inner">
          <Keypad press={(k) => { if (!still) press(k); }} precision={precision} label={busy ? 'Invio…' : locked ? 'Riprova' : 'Sposta'} disabled={!a || !b || !amount || busy} onSave={submit} />
        </div>
      </div>
    </div>
  );
}
