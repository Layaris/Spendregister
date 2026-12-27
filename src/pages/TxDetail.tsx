import { Receipt } from './Receipt';
import { ReviewChecks, openChecks } from '../ReviewChecks';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { TripRowForTx } from './Trips';
import { RecurringRowForTx } from './Recurring';
import { api, isUnreachable, type TxDetail as Detail } from '../api';
import { dropEditField, dropPending, editFor, flushOutbox, isSending, markDropped, pending, queueEdit, serverId, whenSent } from '../outbox';
import { localChanged } from '../localcopy';
import { confirmTx, deleteTx, editTx } from '../optimistic';
import { removeLater } from '../deletions';
import { fetchNext, placeOf } from '../listOrder';
import { grouped } from '../Keypad';
import { redirect } from '../panels';
import { back, cameFrom, go, swap } from '../router';
import { useApi, useStore } from '../store';
import { Icon } from '../icons';
import { accountIcon } from '../categoryIcons';
import { CategoryIcon, CategorySheet, ErrorBox, Loading, RowIcon, TopBar, type CardInfo, AccountOptions } from '../ui';
import { currencyDecimals, parseTypedAmount } from '../../shared/money';
import { percentageShares, points, splitByPercent } from '../shares';
import { detailForm } from '../txForm';
import { movedOccurredAt } from '../../shared/time';
import { countryChoices, countryInfo, type PlaceHow } from '../../shared/countries';
import { countOf, displayCurrency, eur, fitSize, formatMoney, formatPercent, formatWhen, missingExchangeRate, movementAmount, NATURE_LABEL, withArticle, growText } from '../util';

/** `side`: aperto accanto ai Movimenti sul computer. Chiudere o cambiare movimento lo decide l'elenco, non l'indirizzo. */
export function TxDetail({ id, side }: { id: string; side?: { close: () => void; move: (id: string) => void } }) {
  const store = useStore();
  const { data: t, error, reload } = useApi<Detail>(`/transactions/${id}`);
  const [err, setErr] = useState<string | null>(null);
  // Un movimento registrato si elimina con un tocco e «Annulla». Una spesa ancora solo sul telefono no: tolta dalla coda
  // non si può rimettere, quindi chiede conferma, e la conferma vale solo per lei (caso 340).
  const [confirmFor, setConfirmFor] = useState<string | null>(null);
  const confirmDelete = confirmFor === id;
  const setConfirmDelete = (on: boolean) => setConfirmFor(on ? id : null);
  // «Nascondi gli importi»: il campo dell'importo e il testo della notifica restano coperti finché non li si tocca
  // (audit del 19 dic 2026: l'importo si leggeva in tutti e due appena aperto il dettaglio). Vale per questo movimento.
  const [amountOpen, setAmountOpen] = useState(false);
  const [rawFor, setRawFor] = useState<string | null>(null);
  const hideAmount = store.discreet && !amountOpen;
  const hideRaw = store.discreet && rawFor !== id;
  const [form, setForm] = useState({ merchant: '', note: '', amount: '', labels: '', when: '', card: '' });
  const [picking, setPicking] = useState(false);
  const [asking, setAsking] = useState(false);
  const cards = useApi<{ items: CardInfo[] }>('/cards');
  const [suggest, setSuggest] = useState<{ merchant: string; others: number; category: string } | null>(null);

  // La spesa in attesa è stata registrata: si passa al movimento vero (stesso schermo, indirizzo nuovo).
  useEffect(() => {
    if (!t || t.id === id || !id.startsWith('attesa-')) return;
    // Toccando «+» o «indietro» proprio mentre arriva la riga vera, l'indirizzo è già di un'altra pagina e questa è ancora
    // qui: senza guardarlo si veniva riportati indietro (27 dic 2026).
    if (side) side.move(t.id); else if (location.hash === `#/m/${encodeURIComponent(id)}`) redirect(`#/m/${encodeURIComponent(t.id)}`);
  }, [t, id]);
  // Nel pannello si passa a un altro movimento mentre il salvataggio è ancora in viaggio: un rifiuto non avrebbe più dove
  // comparire e la modifica sembrerebbe salvata.
  const gone = useRef(false);
  useEffect(() => { gone.current = false; return () => { gone.current = true; }; }, []);
  // Campi toccati e non ancora salvati: un salvataggio di un altro campo che ricarica il movimento non li svuota (caso 14).
  const dirty = useRef(new Set<keyof typeof form>());
  // I campi di testo si salvano quando li lasci. Con il gesto «indietro», o con un tocco che su iPhone non toglie il
  // fuoco, il campo spariva senza averlo lasciato e il testo si perdeva (22 dic 2026): cambiando schermata o movimento si
  // salva quello che c'è scritto; mandando l'app in secondo piano la descrizione, perché iOS può chiuderla.
  const leave = useRef<(onlyNote?: boolean) => void>(() => {});
  useEffect(() => {
    const hidden = () => { if (document.visibilityState === 'hidden') leave.current(true); };
    document.addEventListener('visibilitychange', hidden);
    return () => { document.removeEventListener('visibilitychange', hidden); leave.current(); };
  }, []);
  const edit = (key: keyof typeof form, value: string) => { dirty.current.add(key); setForm((f) => ({ ...f, [key]: value })); };
  useEffect(() => {
    if (!t) return;
    // Modifiche fatte senza rete e non ancora partite: si vedono riaprendo il movimento, etichette comprese (casi 96, 194).
    const fresh = detailForm(t, editFor(t.id));
    setForm((prev) => {
      const next = { ...fresh };
      for (const k of dirty.current) next[k] = prev[k];
      return next;
    });
  }, [t]);

  // Passando a un altro movimento (es. la seconda quota) i dati mostrati sono ancora quelli di prima finché il nuovo non
  // arriva: niente campi né salvataggi su quelli, e le modifiche non salvate non passano all'altro (caso 307: 35 € finivano
  // sulla prima quota). La spesa in attesa che diventa vera è lo stesso movimento.
  const lastId = useRef(id);
  // Lo stesso movimento prima e dopo l'arrivo del suo id vero: la divisione aperta subito dopo «Salva spesa» non si chiude
  // perdendo le quote scritte (24 dic 2026).
  const same = useRef(id);
  if (lastId.current !== id) {
    if (!lastId.current.startsWith('attesa-')) {
      same.current = id;
      const saveBefore = leave.current;
      queueMicrotask(() => saveBefore());
      leave.current = () => {};
      dirty.current = new Set();
    }
    lastId.current = id;
  }
  const stale = !!t && t.id !== id && !id.startsWith('attesa-');
  if (!t || stale) return <div className="stack">{!side && <TopBar />}<ErrorBox error={error} />{!error && <Loading />}</div>;

  const sendingId = t.id.startsWith('attesa-') && isSending(t.id.slice('attesa-'.length)) ? t.id.slice('attesa-'.length) : null;
  const save = async (patch: Record<string, unknown>, msg = 'Salvato') => {
    setErr(null);
    for (const k of Object.keys(patch)) dirty.current.delete((k === 'occurred_at' ? 'when' : k) as keyof typeof form);
    try {
      // Spesa appena salvata da Aggiungi e ancora in viaggio: la modifica parte dopo di lei, per il movimento registrato.
      const target = sendingId ? (await whenSent(sendingId)) ?? t.id : t.id;
      // La modifica si vede subito (src/optimistic.ts); la schermata si ridisegna da sola quando cambia la copia, senza
      // aspettare qui il server né rileggere il movimento (prima: richiesta, sincronizzazione e rilettura, 1-2 secondi).
      const confirm = t.status === 'review' && !!patch.category_id;
      const category = patch.category_id as string | undefined;
      const shown = editTx(target, patch, confirm);
      const r = await api<{ others?: number; merchant?: string }>(`/transactions/${target}`, { method: 'PUT', json: patch, optimistic: shown, background: confirm });
      if (confirm) await api(`/transactions/${target}/confirm`, { method: 'POST', json: { category_id: category }, optimistic: confirmTx(target, category) });
      if (patch.category_id && r.others && r.merchant) setSuggest({ merchant: r.merchant, others: r.others, category: patch.category_id as string });
      // Il server ha risposto: si rilegge comunque il movimento (campi che calcola lui, o niente mostrato in anticipo).
      reload();
      store.toast(msg);
    } catch (e) {
      // Senza rete le modifiche di testo restano sul telefono e partono da sole (caso 96).
      // Con il valore che il telefono aveva sotto gli occhi: il server non riscrive un campo cambiato altrove nel
      // frattempo, e per le etichette riporta solo le aggiunte e le rimozioni fatte qui.
      const base = Object.fromEntries(Object.keys(patch).filter((k) => ['note', 'merchant', 'card', 'labels'].includes(k))
        .map((k) => [k, (t as unknown as Record<string, unknown>)[k] ?? null]));
      if (isUnreachable(e) && Object.keys(patch).every((k) => ['note', 'merchant', 'card', 'labels'].includes(k)) && await queueEdit(t.id, patch, base)) {
        store.toast('Modifica salvata sul telefono: parte appena il server risponde');
        return;
      }
      if (gone.current) store.toast(`Non riuscito: ${(e as Error).message}`);
      else setErr((e as Error).message);
    }
  };
  const applyAll = async () => {
    if (!suggest) return;
    const r = await api<{ changed: number }>('/transactions/recategorize', { method: 'POST', json: { merchant: suggest.merchant, category_id: suggest.category } });
    setSuggest(null);
    await store.refresh();
    store.toast(`${r.changed} ${r.changed === 1 ? 'spesa spostata' : 'spese spostate'} in ${store.catName(suggest.category)}`);
  };
  /** Campo di testo che si salva quando lo lasci, solo se è cambiato. */
  const onBlur = (key: 'merchant' | 'note' | 'card', current: string | null) => () => {
    const v = form[key].trim();
    // Una modifica fatta senza rete e non ancora partita: si confronta con quella. Tornare al testo del server la
    // toglie dalla coda (caso 350: ripristinata «Nota originale», alla riconnessione partiva il testo temporaneo; la
    // carta seguiva un altro percorso fino all'audit del 10 dic, D11).
    const queued = editFor(t.id);
    if (queued && key in queued) {
      dirty.current.delete(key);
      if (v === (current ?? '')) { void dropEditField(t.id, key).then((done) => done && store.toast('Modifica annullata')); return; }
      if (v !== String(queued[key] ?? '')) save({ [key]: v || null }, key === 'note' ? 'Nota salvata' : 'Salvato');
      return;
    }
    if (v !== (current ?? '')) save({ [key]: v || null }, key === 'note' ? 'Nota salvata' : 'Salvato');
  };

  const saveAmount = () => {
    // Solo se l'utente ha scritto qualcosa: entrare e uscire dal campo non salva (caso 12).
    if (!dirty.current.has('amount')) return;
    const v = parseTypedAmount(form.amount, t.currency);
    if (v == null) { store.toast(`«${form.amount}» non è un importo in ${t.currency}`); return; }
    if (v && Math.round(v * 1000) !== Math.abs(t.amount)) save({ amount: v }, 'Importo salvato');
    // Riscritto lo stesso importo: niente da salvare, e il campo torna a seguire il movimento.
    else { dirty.current.delete('amount'); setForm((f) => ({ ...f, amount: detailForm(t, null).amount })); }
  };
  const saveLabels = (value: string) => {
    if (value !== detailForm(t, editFor(t.id)).labels) save({ labels: value.split(',').map((x) => x.trim()).filter(Boolean) });
  };
  const touched = dirty.current;
  leave.current = (onlyNote) => {
    if (touched.has('note')) onBlur('note', t.note)();
    if (onlyNote) return;
    if (touched.has('merchant')) onBlur('merchant', t.merchant)();
    if (touched.has('card')) onBlur('card', t.card)();
    if (touched.has('labels')) saveLabels(form.labels);
    const amount = touched.has('amount') ? parseTypedAmount(form.amount, t.currency) : null;
    if (amount && Math.round(amount * 1000) !== Math.abs(t.amount)) void save({ amount }, 'Importo salvato');
  };

  const confirm = async () => {
    try {
      const target = await serverId(t.id);
      await api(`/transactions/${target}/confirm`, { method: 'POST', json: {}, optimistic: confirmTx(target) });
      reload();
    } catch (e) { setErr((e as Error).message); }
  };

  /** Categoria dall'AI (Gemini, poi NanoGPT), che cerca il negozio sul web. */
  const askAi = async () => {
    setAsking(true);
    setErr(null);
    try {
      const r = await api<{ category_id: string; reason: string; provider: string }>(`/transactions/${await serverId(t.id)}/ai`, { method: 'POST' });
      await save({ category_id: r.category_id }, `${store.catName(r.category_id)}: ${r.reason}`);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setAsking(false);
    }
  };

  const remove = () => {
    dirty.current.clear(); // quello che stavi scrivendo non serve più
    // Riga provvisoria: si elimina il movimento registrato, aspettando la risposta se la spesa è in viaggio (`whenSent`;
    // vale anche nell'attimo in cui il server l'ha già registrata e il dettaglio non è ancora passato alla riga vera).
    // Senza conferma del server (rifiutata, scartata o risposta persa) si toglie dal telefono; se il server può averla
    // registrata senza che la risposta arrivasse, parte anche una DELETE appena risponde (audit del 10 dic, D03).
    const held = t.id.startsWith('attesa-') ? t.id.slice('attesa-'.length) : null;
    const dropHeld = async (cid: string) => {
      // Il segno «da eliminare» si scrive subito, prima di aspettare la risposta del server: chiudendo la scheda (o se
      // un'altra la elimina nel frattempo) l'intenzione resta e la DELETE parte al prossimo invio della coda (S8, audit
      // del 12 dic di Codex: la spesa da 42 € restava registrata).
      await markDropped(cid);
      localChanged();
      const id = await whenSent(cid);
      if (id) {
        await api(`/transactions/${id}`, { method: 'DELETE', optimistic: deleteTx(id) });
        await dropPending(cid);
        store.toast('Movimento eliminato');
        return;
      }
      if (pending().some((p) => p.client_id === cid)) await flushOutbox().catch(() => 0);
      store.toast(pending().some((p) => p.client_id === cid) ? 'Eliminato sul telefono: lo tolgo anche dal server appena risponde' : 'Movimento eliminato');
    };
    // Sparisce subito dall'elenco e dai saldi, si torna indietro e per qualche secondo c'è «Annulla» (src/deletions.ts).
    const done = held ? dropHeld(held) : undefined;
    if (!held) removeLater([t.id], store.toast);
    if (side) side.close(); else back('/movimenti');
    return done;
  };

  const hasNature = t.type === 'expense';
  const income = t.amount > 0;
  const primaryAmount = movementAmount(t);
  const acc = store.accounts.find((x) => x.id === t.account_id);
  // Conto archiviato: si mostra il suo nome, non «Nessuno» (caso 124).
  const offAcc = !acc && t.account_id ? store.archived_accounts?.find((x) => x.id === t.account_id) : undefined;
  const cat = store.cat(t.category_id);

  return (
    <div className={`stack tx-detail ${store.discreet ? 'discreet' : ''}`} style={{ gap: 12 }}>
      {!side && <TopBar backTo="/movimenti" right={<Steps id={t.id} />} />}

      <section className="card tx-head">
        <CategoryIcon id={t.category_id} size={52} />
        <span className="tx-name">{t.merchant ?? (income ? 'Entrata' : 'Spesa')}</span>
        <span className="hero-amount num money" style={{ fontSize: fitSize(primaryAmount, 30), color: income ? 'var(--pos)' : 'var(--neg)' }}>{primaryAmount}</span>
        {missingExchangeRate(t) && <span className="muted">Cambio non disponibile. Importo nella valuta originale.</span>}
        {t.currency !== 'EUR' && t.fx_rate && (
          <span className="muted num" style={{ fontSize: 14 }}>
            {formatMoney(Math.abs(t.amount), t.currency)} · 1 € = {new Intl.NumberFormat('it-IT', { maximumFractionDigits: 2 }).format(1 / t.fx_rate)} {t.currency}
          </span>
        )}
        {(t.source === 'capture' || t.status === 'review') && <div className="row wrap" style={{ gap: 6 }}>
          {t.source === 'capture' && <span className="chip ok"><Icon name="bolt" size={12} />Automatica{t.card ? ` · ${t.card}` : ''}</span>}
          {t.status === 'review' && <span className="chip warn">{t.review_reason ?? 'Da rivedere'}</span>}
        </div>}
      </section>

      <ErrorBox error={err} />

      {t.status === 'review' && openChecks(t).length > 0 && (
        <section className="card" style={{ gap: 8 }}>
          <span style={{ fontWeight: 600 }}>{openChecks(t).join(' · ')}</span>
          <ReviewChecks t={t} save={(json, msg) => void save(json, msg)} className="row" />
        </section>
      )}

      {suggest && (
        <section className="card" style={{ boxShadow: 'inset 0 0 0 1.5px var(--accent-soft)' }}>
          <span>Metto <b>{store.catName(suggest.category)}</b> anche {suggest.others === 1 ? 'all’altra spesa' : `alle altre ${suggest.others} spese`} di <b>{suggest.merchant}</b>?</span>
          <div className="row" style={{ gap: 8 }}>
            <button className="btn primary grow" onClick={applyAll}>{suggest.others === 1 ? 'Sì, anche a quella' : 'Sì, a tutte'}</button>
            <button className="btn grow" onClick={() => setSuggest(null)}>No, solo questa</button>
          </div>
        </section>
      )}

      {t.status === 'review' && t.review_choices.length > 0 && (
        <section className="card" style={{ gap: 8 }}>
          <span style={{ fontWeight: 600 }}>Che cos’era?</span>
          <div className="row" style={{ gap: 8 }}>
            {t.review_choices.map((c) => <button key={c} className="btn grow" onClick={() => save({ category_id: c }, 'Categoria salvata')}>{store.catName(c)}</button>)}
          </div>
        </section>
      )}

      {t.type === 'transfer' && (
        <section className="card" style={{ gap: 4 }}>
          <b>{t.source === 'adjustment' ? 'Correzione del saldo' : 'Trasferimento tra conti'}</b>
          <span className="muted" style={{ fontSize: 14 }}>{t.source === 'adjustment'
            ? 'Cambia solo il saldo del conto: non è una spesa né un’entrata, quindi non conta in statistiche, budget e avvisi.'
            : 'Soldi spostati tra i tuoi conti: non contano come spesa né come entrata.'}</span>
        </section>
      )}

      {t.card && t.amount < 0 && <FxCard t={t} onSaved={reload} />}

      <span className="section-title">Essenziale</span>
      <div className="list">
        {t.type !== 'transfer' && <button className="lrow" onClick={() => setPicking(true)}>
          {cat ? <CategoryIcon id={t.category_id} size={32} /> : <span className="lrow-ic"><Icon name="question" size={18} /></span>}
          <span className="lrow-label">Categoria</span>
          <span className={`lrow-value ${cat ? 'set' : 'accent'}`}>{cat ? cat.name : 'Scegli'}</span>
          <Icon name="next" size={18} />
        </button>}
        <label className="lrow">
          <span className="lrow-ic"><Icon name="store" size={18} /></span>
          <span className="lrow-label">Dove</span>
          <input className="lrow-input" placeholder="Negozio o persona" value={form.merchant} onChange={(e) => edit('merchant', e.target.value)} onBlur={onBlur('merchant', t.merchant)} />
        </label>
        <label className="lrow">
          <span className="lrow-ic"><Icon name={acc ? accountIcon(acc) : 'wallet'} size={18} /></span>
          <span className="lrow-label">Conto</span>
          <span className="lrow-value set">{acc ? `${acc.name} · ${acc.currency}` : offAcc ? `${offAcc.name} · archiviato` : 'Nessuno'}</span>
          <Icon name="next" size={18} />
          <select className="overlay" aria-label="Conto" value={t.account_id ?? ''} onChange={(e) => save({ account_id: e.target.value || null }, 'Conto salvato')}>
            <option value="">Nessuno</option>
            <AccountOptions />
          </select>
        </label>
        <label className="lrow">
          <span className="lrow-ic"><Icon name="calendar" size={18} /></span>
          <span className="lrow-label">Data</span>
          <span className="lrow-value set">{formatWhen(form.when ? `${form.when}:00` : t.occurred_at)}</span>
          <Icon name="next" size={18} />
          <input className="overlay" type="datetime-local" aria-label="Data e ora" value={form.when}
            onChange={(e) => { if (!e.target.value) return; setForm((f) => ({ ...f, when: e.target.value })); save({ occurred_at: movedOccurredAt(t.occurred_at, e.target.value, store.settings.timezone) }, 'Data salvata'); }} />
        </label>
        <div className="lrow note">
          <span className="lrow-ic"><Icon name="note" size={18} /></span>
          <textarea className="lrow-input" rows={1} ref={(el) => growText(el)} placeholder="Aggiungi una descrizione" aria-label="Descrizione" value={form.note}
            onChange={(e) => edit('note', e.target.value)} onBlur={onBlur('note', t.note)} />
        </div>
      </div>
      {/* Con la categoria già scelta il pulsante era solo un’altra riga da saltare: per cambiarla si tocca la categoria. */}
      {t.type !== 'transfer' && !cat && <button className="btn" style={{ background: 'var(--card)', alignSelf: 'flex-start' }} disabled={asking} onClick={askAi}>
        <Icon name="sparkle" size={18} />{asking ? 'L’AI sta cercando…' : 'Chiedi la categoria all’AI'}
      </button>}
      {picking && <CategorySheet value={t.category_id} kind={income ? 'income' : 'expense'} onPick={(v) => { setPicking(false); save({ category_id: v }, 'Categoria salvata'); }} onClose={() => setPicking(false)} />}

      {t.type !== 'transfer' && <SplitCard key={same.current} t={t} onSaved={reload} onMove={side?.move} />}

      <span className="section-title">Dettagli</span>
      <div className="list">
        {t.type !== 'transfer' && <div className="lrow" style={{ cursor: 'default', padding: '10px 12px' }}>
          <div className="seg grow" role="group" aria-label="Spesa o entrata">
            {(['expense', 'income'] as const).map((k) => (
              <button key={k} aria-pressed={(k === 'income') === income}
                onClick={() => {
                  if ((k === 'income') === income) return;
                  // Una categoria di spesa non vale per un'entrata (e viceversa): si toglie e Ledgy la ripropone.
                  const keep = cat && cat.kind === k;
                  save({ type: k, ...(keep ? {} : { category_id: null }) }, k === 'income' ? 'Ora è un’entrata' : 'Ora è una spesa');
                }}>{k === 'income' ? 'Entrata' : 'Spesa'}</button>
            ))}
          </div>
        </div>}
        <label className="lrow">
          <span className="lrow-ic"><Icon name="income" size={18} /></span>
          <span className="lrow-label">Importo</span>
          <input className="lrow-input num" inputMode="decimal" aria-label={`Importo in ${t.currency}`} autoComplete="off"
            value={hideAmount ? HIDDEN_AMOUNT : amountOpen ? form.amount : amountText(form.amount)} onChange={(e) => edit('amount', e.target.value)}
            onFocus={() => setAmountOpen(true)}
            onBlur={() => { setAmountOpen(false); saveAmount(); }} />
          <span className="muted" style={{ fontWeight: 600 }}>{t.currency}</span>
        </label>
        <label className="lrow">
          <span className="lrow-ic"><Icon name="card" size={18} /></span>
          <span className="lrow-label">Carta o banca</span>
          <input className="lrow-input" list="known-cards" placeholder={t.source === 'capture' ? 'Es. Revolut' : 'Facoltativa'} value={form.card}
            onChange={(e) => edit('card', e.target.value)} onBlur={onBlur('card', t.card)} />
        </label>
        {hasNature && (
          <div className="lrow" style={{ cursor: 'default', padding: '10px 12px' }}>
            <div className="seg grow nature" role="group" aria-label="Natura della spesa">
              {(['must', 'need', 'want'] as const).map((n) => (
                <button key={n} aria-pressed={t.nature === n} onClick={() => save({ nature: n })}>{NATURE_LABEL[n]}</button>
              ))}
            </div>
          </div>
        )}
      </div>
      {t.source === 'capture' && <span className="muted" style={{ fontSize: 13, padding: '0 6px' }}>La carta e il conto che scegli qui valgono anche per le prossime notifiche con lo stesso titolo; la carta anche per quelle già arrivate.</span>}

      <datalist id="known-cards">{cards.data?.items.map((c) => <option key={c.name} value={c.name} />)}</datalist>
      <span className="section-title">Altro</span>
      <div className="list">
        <LabelInput value={form.labels} change={value => edit('labels', value)} commit={saveLabels} />
        {/* Riga provvisoria (spesa appena salvata o in attesa): il viaggio si sceglie sul movimento registrato. */}
        {t.type !== 'transfer' && !t.id.startsWith('attesa-') && <TripRowForTx txId={t.id} />}
        {t.type === 'expense' && <CountryRowForTx t={t} onChange={(country) => save({ country },
          country ? `${countryInfo(country).name}: vale per tutte le spese di quel giorno` : 'Paese automatico: dove eri quel giorno')} />}
        {t.type === 'expense' && <RecurringRowForTx t={{ ...t, merchant: t.merchant ?? '' }} />}
        <a className="lrow" href={`#/regole/nuova?da=${t.id}`}>
          <span className="lrow-ic"><Icon name="rules" size={18} /></span>
          <span className="lrow-label grow" style={{ overflowWrap: 'anywhere' }}>Crea una regola{t.merchant ? ` per ${t.merchant}` : ''}</span>
          <Icon name="next" size={18} />
        </a>
      </div>

      {t.status === 'review' && (t.type === 'transfer' ? !openChecks(t).length : t.category_id) && (
        <button className="btn primary block" onClick={confirm}>Conferma</button>
      )}

      {(t.capture || t.rules.length > 0) && (
        <section className="card">
          <h2 className="h2">Come è stato registrato</h2>
          {t.capture && (hideRaw
            ? <div className="raw row between"><span>Contenuto nascosto</span><button className="btn small" onClick={() => setRawFor(id)}>Mostra</button></div>
            : <div className="raw">{[t.capture.title, t.capture.text].filter(Boolean).join('\n')}</div>)}
          <ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 6, fontSize: 14 }}>
            {t.capture && <li>Notifica {t.card ? `di ${t.card} ` : ''}ricevuta il {new Intl.DateTimeFormat('it-IT', { timeZone: store.settings.timezone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(t.capture.received_at))}</li>}
            {t.capture?.detail && <li>Letta con: {t.capture.detail}</li>}
            {t.merchant_raw && t.merchant_raw !== t.merchant && <li>Nome pulito: “{t.merchant_raw}” → {t.merchant}</li>}
            {t.rules.map((r) => <li key={r.id}>Regola applicata: <a href={`#/regole/${r.id}`}>{r.name}</a></li>)}
          </ul>
        </section>
      )}

      {confirmDelete ? (
        <div className="row" style={{ gap: 8 }}>
          <button className="btn grow" style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }} onClick={remove}>Elimina davvero</button>
          <button className="btn" onClick={() => setConfirmDelete(false)}>Annulla</button>
        </div>
      ) : (
        <button className="btn ghost" style={{ color: 'var(--danger)', alignSelf: 'center' }} onClick={() => { if (t.id.startsWith('attesa-')) setConfirmDelete(true); else void remove(); }}>Elimina movimento</button>
      )}
    </div>
  );
}

/** L'importo quando non lo si sta scrivendo: «160.000», non «160000». Un testo che non è un importo resta com'è. */
export const amountText = (text: string) => (/^\d+(,\d+)?$/.test(text) ? grouped(text) : text);

/**
 * «12 di 340» e le due frecce, nell'ordine dell'elenco di Movimenti da cui si è arrivati (quarto giro, proposta 22). Da un'altra
 * pagina non c'è un elenco da seguire. «Indietro» torna sempre all'elenco.
 */
function Steps({ id }: { id: string }) {
  const place = cameFrom() === 'movimenti' ? placeOf(id) : null;
  const [, grown] = useState(0);
  const { query, more, ids } = place?.order ?? { query: '', more: false, ids: [] };
  const last = place ? place.index >= ids.length - 3 : false;
  useEffect(() => {
    if (!place || !more || !last) return;
    let here = true;
    fetchNext(place.order).then(() => { if (here) grown((n) => n + 1); }, () => { /* senza rete ci si ferma alle righe già viste */ });
    return () => { here = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, more, last]);
  const total = useApi<{ summary?: { count: number } }>(more ? `/transactions?${query}${/(^|&)sum=1/.test(query) ? '' : '&sum=1'}&limit=1` : null).data?.summary?.count;
  if (!place) return null;
  const to = (index: number) => swap(`/m/${encodeURIComponent(ids[index])}`);
  return (
    <span className="tx-steps">
      <small className="num">{place.index + 1} di {total ?? ids.length}</small>
      <button className="iconbtn" aria-label="Movimento prima" disabled={place.index === 0} onClick={() => to(place.index - 1)}><Icon name="down" size={18} /></button>
      <button className="iconbtn" aria-label="Movimento dopo" disabled={place.index === ids.length - 1} onClick={() => to(place.index + 1)}><Icon name="down" size={18} /></button>
    </span>
  );
}

interface PlaceInfo { day: string; country: string | null; name: string | null; flag: string | null; how: PlaceHow | null; trip: string | null }

/** Da dove viene il paese del giorno, detto in breve sotto la riga «Paese». */
function placeReason(p: PlaceInfo | null, own: boolean): string {
  if (own) return 'Scelto da te: vale per tutto il giorno';
  switch (p?.how) {
    case 'manual': return 'Scelto su un’altra spesa di quel giorno';
    case 'trip': return `Dal viaggio «${p.trip}»`;
    case 'spending': return 'Dalle spese di quel giorno';
    case 'neighbors': return 'Dai giorni vicini';
    case 'home': return 'Stimato: dove passi più giorni';
    case 'currency': return 'Stimato dalla valuta';
    default: return 'Dove eri quel giorno';
  }
}

/**
 * Paese della spesa (Statistiche › Paesi): dove eri quel giorno, non la valuta. Si corregge con un tocco; la scelta vale
 * per tutte le spese di quel giorno che non ne hanno una loro (shared/countries.ts).
 */
function CountryRowForTx({ t, onChange }: { t: Detail; onChange: (country: string | null) => void }) {
  const day = t.occurred_at.slice(0, 10);
  const place = useApi<PlaceInfo>(`/stats/place?day=${day}`, [t.country ?? null]);
  const own = t.country ? countryInfo(t.country) : null;
  const flag = own?.flag ?? place.data?.flag ?? null;
  const shown = own?.name ?? place.data?.name ?? (place.error ? 'Automatico' : '…');
  return (
    <label className="lrow">
      {/* La bandiera al posto dell'icona: si distingue dalla riga «Viaggio» lì sopra. */}
      <span className="lrow-ic" style={{ fontSize: 19 }} aria-hidden="true">{flag ?? <Icon name="plane" size={18} />}</span>
      <span className="lrow-label">Paese</span>
      <span className="lrow-value set" style={{ display: 'grid', gap: 0 }}>
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{shown}</span>
        <span className="muted" style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis' }}>{placeReason(place.data, !!own)}</span>
      </span>
      <Icon name="next" size={18} />
      <select className="overlay" aria-label="Paese" value={t.country ?? ''} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">Automatico: dove eri quel giorno</option>
        {countryChoices().map((c) => <option key={c.code} value={c.code}>{c.flag} {c.name}</option>)}
      </select>
    </label>
  );
}

/**
 * Costo del cambio di questa spesa. Se la carta ha già un ricarico calcolato si mostra la stima; altrimenti (o per
 * ricalcolarlo) si scrive quanto ha addebitato la carta nella sua valuta e Ledgy ricava il ricarico dal cambio ufficiale.
 */
function FxCard({ t, onSaved }: { t: Detail; onSaved: () => void }) {
  const store = useStore();
  const fx = t.card_fx;
  const [open, setOpen] = useState(false);
  const [charged, setCharged] = useState('');
  const [currency, setCurrency] = useState(fx?.currency ?? (t.currency === 'USD' ? 'EUR' : 'USD'));
  const [err, setErr] = useState<string | null>(null);
  const known = fx && fx.markup_bp != null;
  const same = known && fx!.currency === t.currency;
  const isSample = known && fx!.sample_tx_id === t.id;
  const pct = known ? formatPercent(fx!.markup_bp! / 100) : '';
  const send = async () => {
    setErr(null);
    const v = parseTypedAmount(charged, currency);
    if (!v) { setErr("Scrivi l'importo addebitato"); return; }
    try {
      const r = await api<{ markup_bp: number }>('/cards/calibrate', { method: 'POST', json: { tx_id: await serverId(t.id), charged: v, currency } });
      store.toast(`${t.card}: ricarico sul cambio ${formatPercent(r.markup_bp / 100)}%`);
      setOpen(false);
      onSaved();
    } catch (e) { setErr((e as Error).message); }
  };
  if (same && !open) return null; // spesa nella valuta della carta: niente cambio
  if (!known && !open) {
    return (
      <div className="list">
        <button className="lrow" onClick={() => setOpen(true)}>
          <RowIcon name="card" />
          <span className="grow stack" style={{ gap: 0, textAlign: 'left', minWidth: 0 }}>
            <span style={{ fontWeight: 600 }}>Costo del cambio di {t.card}</span>
            <span className="muted" style={{ fontSize: 13 }}>Scrivi quanto ha addebitato la carta nella sua valuta</span>
          </span>
          <Icon name="next" size={18} />
        </button>
      </div>
    );
  }
  return (
    <section className="card" style={{ gap: 8 }}>
      <div className="row between">
        <b>Costo del cambio</b>
        {known && !same && t.fx_fee != null && <b className="num money" style={{ color: 'var(--neg)' }}>{eur(t.fx_fee)}</b>}
      </div>
      {known && !same ? (
        <span className="muted" style={{ fontSize: 14 }}>
          {isSample
            ? <>Qui {t.card} ha addebitato <b style={{ color: 'var(--ink)' }}>{formatMoney(fx!.sample_charged ?? 0, fx!.currency!)}</b>: il suo ricarico sul cambio è {pct}%.</>
            : <>Stima: {t.card} ricarica circa {withArticle('il', `${pct}%`)} sul cambio ufficiale (in {fx!.currency}). {fx!.sample_tx_id ? 'Calcolato da una tua spesa.' : 'Si corregge in Statistiche, Costi bancari.'}</>}
        </span>
      ) : (
        <span className="muted" style={{ fontSize: 14 }}>Quanto ti ha addebitato {t.card} nella sua valuta? Scrivilo una volta: Ledgy calcola il ricarico della carta e lo stima su tutte le spese successive.</span>
      )}
      {open ? (
        <div className="stack" style={{ gap: 8 }}>
          <div className="row" style={{ gap: 8 }}>
            <input className="input grow num" inputMode="decimal" placeholder="Es. 12,47" aria-label="Importo addebitato dalla carta" value={charged} onChange={(e) => setCharged(e.target.value)} />
            <select className="input" style={{ width: 96 }} aria-label="Valuta della carta" value={currency} onChange={(e) => setCurrency(e.target.value)}>
              {['USD', 'EUR', 'IDR', 'SGD', 'AUD', 'GBP', 'THB', 'MYR', 'AED', 'CHF', 'JPY'].filter((c) => c !== t.currency).map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <ErrorBox error={err} />
          <div className="row" style={{ gap: 8 }}>
            <button className="btn primary grow" onClick={send}>Calcola il ricarico</button>
            <button className="btn" onClick={() => setOpen(false)}>Annulla</button>
          </div>
        </div>
      ) : (
        <button className="btn ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setOpen(true)}>{known ? 'Ricalcola con questa spesa' : `Scrivi quanto ha addebitato ${t.card}`}</button>
      )}
    </section>
  );
}

/** Quel che si legge nel campo dell'importo con «Nascondi gli importi», finché non ci si entra. */
export const HIDDEN_AMOUNT = '••••';

/** Spesa divisa in più categorie: elenco delle parti, oppure l'editor per dividerla. */
/**
 * Le parole della divisione: un movimento diviso puo' essere anche un'entrata, e il riquadro diceva «Spesa divisa» e
 * «Riunisci in una spesa» sopra un rimborso o uno stipendio (audit del 18 dic 2026).
 */
export const splitWords = (kind: 'expense' | 'income') => (kind === 'expense'
  ? { done: 'Spesa divisa', merge: 'Riunisci in una spesa', title: 'Dividi la spesa', parts: 'Parti della spesa', what: 'Spesa', joined: 'Parti riunite in una spesa' }
  : { done: 'Entrata divisa', merge: 'Riunisci in un\u2019entrata', title: 'Dividi l\u2019entrata', parts: 'Parti dell\u2019entrata', what: 'Entrata', joined: 'Parti riunite in un\u2019entrata' });

/** Importo scritto nel campo di una parte: dai millesimi a «432.000». */
export const splitAmountText = (milli: number) => new Intl.NumberFormat('it-IT', { maximumFractionDigits: 3 }).format(Math.abs(milli) / 1000);

/**
 * Prima parte di una divisione: prende quel che resta del totale dopo le altre, finche' non la si scrive a mano.
 * Vale quando si cambia l'importo di una parte e quando se ne toglie una (audit del 18 dic 2026: togliendo la terza
 * parte la prima restava com'era e la somma non tornava piu').
 */
export function withFirstShare<T extends { amount: string }>(rows: T[], total: number, currency: string): T[] {
  const others = rows.slice(1).reduce((a, r) => a + (parseTypedAmount(r.amount, currency) ?? 0), 0);
  const first = Math.round((total - others) * 1000);
  return first > 0 ? [{ ...rows[0], amount: splitAmountText(first) }, ...rows.slice(1)] : rows;
}

/**
 * Totale di un movimento diviso: nella valuta delle quote se e' la stessa per tutte, altrimenti il controvalore in
 * euro (24 € + 420.000 Rp sono 45 €, non «420.024»); null se una quota e' senza cambio e la somma non si puo' fare.
 */
export function splitTotal(parts: Array<{ amount: number; amount_eur: number; currency: string; fx_rate: number | null }>): { amount: number; currency: string } | null {
  if (!parts.length) return null;
  const cur = parts[0].currency;
  if (parts.every((p) => p.currency === cur)) return { amount: parts.reduce((a, p) => a + Math.abs(p.amount), 0), currency: cur };
  if (parts.some((p) => missingExchangeRate(p))) return null;
  return { amount: parts.reduce((a, p) => a + Math.abs(p.amount_eur), 0), currency: 'EUR' };
}

function SplitCard({ t, onSaved, onMove = (id) => go(`/m/${id}`) }: { t: Detail; onSaved: () => void; onMove?: (id: string) => void }) {
  const store = useStore();
  const kind = t.amount < 0 ? 'expense' : 'income';
  const words = splitWords(kind);
  const [receipt,setReceipt] = useState(false);
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Array<{ amount: string; category_id: string | null }>>([]);
  const [err, setErr] = useState<string | null>(null);
  const [pick, setPick] = useState<number | null>(null);
  const [percent, setPercent] = useState(false);
  const [manual, setManual] = useState(false);
  const [alternative, setAlternative] = useState<{ amounts: string[]; manual: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const scroll = useRef<number | null>(null);
  const parts = t.split ?? [];
  // Il dettaglio resta montato per conservare i campi in corso di modifica.
  useLayoutEffect(() => {
    if (open) {
      heading.current?.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    } else if (scroll.current !== null) {
      trigger.current?.focus({ preventScroll: true });
      window.scrollTo(0, scroll.current);
      scroll.current = null;
    }
  }, [open]);
  const start = () => {
    scroll.current = window.scrollY;
    setReceipt(false);
    setManual(false); setPercent(false); setAlternative(null);
    setPick(null);
    setRows([{ amount: splitAmountText(t.amount), category_id: t.category_id }, { amount: '', category_id: null }]);
    setErr(null);
    setOpen(true);
  };
  const rates = rows.map(r => points(r.amount) ?? 0);
  const totalPoints = rates.reduce((a, b) => a + b, 0);
  const calculated = percent ? splitByPercent(Math.abs(t.amount), 10 ** (3 - currencyDecimals(t.currency)), rates) : null;
  const values = rows.map((r, i) => percent ? (calculated?.[i] ?? 0) / 1000 : parseTypedAmount(r.amount, t.currency) ?? 0);
  const total = Math.abs(t.amount) / 1000;
  const used = values.reduce((a, v) => a + v, 0);
  const rest = Math.round((total - used) * 1000) / 1000;
  const setRow = (i: number, patch: Partial<{ amount: string; category_id: string | null }>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  // Scrivendo una parte nuova, la prima si riduce da sola finché la somma torna.
  const setAmount = (i: number, v: string) => {
    const next = rows.map((r, j) => (j === i ? { ...r, amount: v } : r));
    if (i === 0) setManual(true);
    if (i > 0 && !manual) recalculate(next);
    else setRows(next);
  };
  const recalculate = (next: typeof rows) => {
    if (!percent) return setRows(withFirstShare(next, total, t.currency));
    const diff = 10000 - next.slice(1).reduce((sum, r) => sum + (points(r.amount) ?? 0), 0);
    setRows([{ ...next[0], amount: diff > 0 ? String(diff / 100).replace('.', ',') : '' }, ...next.slice(1)]);
  };
  const switchMode = (next: boolean) => {
    if (next === percent) return;
    setAlternative({ amounts: rows.map(r => r.amount), manual });
    setRows(rows.map((r, i) => ({ ...r, amount: alternative?.amounts[i] ?? (i ? '' : next ? '100' : splitAmountText(t.amount)) })));
    setPercent(next); setManual(alternative?.manual ?? false); setErr(null);
  };
  // Togliendo una parte la prima si ricalcola come quando se ne cambia l'importo: senza, restava il valore di prima
  // (720.000 divisi in 432.000 + 180.000 + 108.000, tolta la terza restavano 612.000) e «Dividi» era bloccato
  // perche' la somma non tornava (audit del 18 dic 2026).
  const removeRow = (i: number) => {
    setAlternative(old => old && { ...old, amounts: old.amounts.filter((_, j) => j !== i) });
    const next = rows.filter((_, j) => j !== i);
    if (manual) setRows(next); else recalculate(next);
  };
  const save = async () => {
    setErr(null);
    const filled = rows.map((r, i) => ({ amount: values[i], category_id: r.category_id })).filter((r) => r.amount > 0);
    if (filled.length < 2) { setErr('Servono almeno due parti con un importo'); return; }
    if (Math.abs(rest) > 0.0005) { setErr(`Le parti devono fare ${formatMoney(Math.abs(t.amount), t.currency)}`); return; }
    setSaving(true);
    try {
      await api(`/transactions/${await serverId(t.id)}/split`, { method: 'POST', json: { parts: filled } });
      store.toast(`${words.what} divisa in ${filled.length} parti`);
      setOpen(false);
      onSaved();
      await store.refresh();
    } catch (e) { setErr((e as Error).message); }
    finally { setSaving(false); }
  };
  const unsplit = async () => {
    try {
      const r = await api<{ id: string }>(`/transactions/${t.id}/unsplit`, { method: 'POST' });
      store.toast(words.joined);
      if (r.id !== t.id) onMove(r.id);
      else onSaved();
      await store.refresh();
    } catch (e) { setErr((e as Error).message); }
  };

  if (parts.length > 1) {
    const tot = splitTotal(parts);
    // Ogni quota con la sua valuta: prima valevano tutte quella del movimento aperto, quindi 24 € + 420.000 Rp si
    // leggeva «420.024 EUR» o «420.024 Rp» secondo la quota aperta (audit del 18 dic 2026).
    const mixed = parts.some((p) => p.currency !== parts[0].currency);
    return (
      <section className="card" style={{ gap: 8 }}>
        <div className="row between">
          <b>{words.done} in {parts.length} parti</b>
          <span className="num money muted">{tot ? formatMoney(tot.amount, tot.currency) : 'Cambio non disponibile'}</span>
        </div>
        <div className="stack" style={{ gap: 6 }}>
          {parts.map((p) => (
            <a key={p.id} href={`#/m/${p.id}`} className="row" style={{ gap: 10, textDecoration: 'none', color: 'inherit', fontWeight: p.id === t.id ? 700 : 400 }}>
              <CategoryIcon id={p.category_id} size={28} />
              <span className="grow">{store.catName(p.category_id)}</span>
              <span className="stack" style={{ gap: 0, alignItems: 'flex-end' }}>
                <span className="num money">{formatMoney(Math.abs(p.amount), p.currency)}</span>
                {mixed && p.currency !== displayCurrency()
                  && <small className="muted money">{missingExchangeRate(p) ? 'Cambio non disponibile' : eur(Math.abs(p.amount_eur))}</small>}
              </span>
            </a>
          ))}
        </div>
        <ErrorBox error={err} />
        <button className="btn ghost" style={{ alignSelf: 'flex-start' }} onClick={unsplit}>{words.merge}</button>
      </section>
    );
  }
  if (!open) {
    return (
      <div className="list">
        <button ref={trigger} className="lrow" onClick={start}>
          <RowIcon name="split" />
          <span className="grow stack" style={{ gap: 0, textAlign: 'left', minWidth: 0 }}>
            <span style={{ fontWeight: 600 }}>Dividi in più categorie</span>
            <span className="muted" style={{ fontSize: 13 }}>Es. supermercato: una parte cibo, una parte casa</span>
          </span>
          <Icon name="next" size={18} />
        </button>
      </div>
    );
  }
  const filledCount = values.filter((value) => value > 0).length;
  const invalid = rows.some((r, i) => !!r.amount.trim() && (percent ? !rates[i] || (calculated && !calculated[i]) : values[i] <= 0));
  const balanced = !invalid && rest === 0 && filledCount >= 2;
  const shares = percentageShares(values.map((v) => Math.round(v * 1000)), Math.abs(t.amount));
  const account = store.accounts.find((a) => a.id === t.account_id)?.name ?? store.archived_accounts?.find((a) => a.id === t.account_id)?.name;
  const title = words.title;
  const status = invalid ? (percent ? 'Controlla le percentuali e le quote troppo piccole' : 'Controlla gli importi')
    : percent && !calculated ? totalPoints === 10000 ? 'Usa gli importi per questa valuta' : `Totale ${(totalPoints / 100).toLocaleString('it-IT')}% su 100%`
    : rest !== 0
    ? `${rest > 0 ? 'Mancano' : 'In eccesso'} ${formatMoney(Math.round(Math.abs(rest) * 1000), t.currency)}`
    : filledCount < 2 ? 'Inserisci la seconda parte' : 'Somma corretta';
  const cancel = () => setOpen(false);
  return (
    <div className="workbench stack finance-page ux-divisione">
      <div className="finance-heading">
        <button className="iconbtn" aria-label="Indietro" onClick={cancel} disabled={saving}><Icon name="back" /></button>
        <h1 ref={heading} tabIndex={-1}>{title}</h1>
      </div>
      {kind==='expense' && <button disabled={saving} className="btn" onClick={()=>setReceipt(!receipt)}><Icon name="camera" size={17}/>{receipt?'Torna alle quote':'Dividi per articoli'}</button>}
      {/* Nascosto, non smontato: tornando alle quote e poi agli articoli quelli scritti a mano ci sono ancora. */}
      {kind==='expense' && <div style={receipt?undefined:{display:'none'}}><Receipt t={t} apply={parts=>{
        setRows(parts.map(p=>({...p,amount:splitAmountText(p.amount)})));
        setPercent(false);setManual(true);setAlternative(null);setErr(null);setReceipt(false);
        window.scrollTo(0,0);
      }}/></div>}
      <div className="ux-grid ux-divide" style={receipt?{display:'none'}:undefined}>
        <section className="card finance-card ux-receipt">
          <div className="ux-shop">
            <span className="ux-cat"><Icon name="store" /></span>
            <div><h2>{t.merchant || words.what}</h2>
              <small>{[formatWhen(t.occurred_at, false), account, t.card !== account && t.card].filter(Boolean).join(' · ')}</small>
            </div>
          </div>
          <div className="ux-origin">
            <div><span>Importo originale</span>
              {t.currency !== displayCurrency() && <small className="money">{missingExchangeRate(t) ? 'Cambio non disponibile' : eur(Math.abs(t.amount_eur))}</small>}
            </div>
            <strong className="money">{formatMoney(Math.abs(t.amount), t.currency)}</strong>
          </div>
          {!store.discreet && used > 0 && <div className="ux-splitbar" aria-hidden="true">
            {rows.map((r, i) => values[i] > 0 && <span key={i} style={{ flex: values[i], background: store.cat(r.category_id)?.color ?? 'var(--muted)' }} />)}
            {rest > 0 && <span style={{ flex: rest, background: 'var(--sunken)' }} />}
          </div>}
          <div className="ux-proof" role="status">
            <span className={`ux-tile ${balanced ? 'ux-matched' : ''}`}>{balanced && <Icon name="check" size={15} />}{status}</span>
            <span>{countOf(filledCount, 'parte', 'parti')}</span>
          </div>
        </section>
        <section className="card finance-card ux-form">
          <div className="ux-subhead"><h2>{words.parts}</h2>
            <small>{percent ? 'Totale 100%' : 'Importi in ' + (t.currency === 'IDR' ? 'rupie' : t.currency)}</small>
          </div>
          <div className="seg">
            <button aria-pressed={!percent} disabled={saving} onClick={() => switchMode(false)}>Importi</button>
            <button aria-pressed={percent} disabled={saving} onClick={() => switchMode(true)}>Percentuali</button>
          </div>
          <div>{rows.map((r, i) => (
            <div key={i} className="ux-part">
              <button className="ux-pick" id={`split-cat-${i}`} aria-haspopup="dialog" aria-label={`Categoria della parte ${i + 1}, ${store.catName(r.category_id)}`} onClick={() => setPick(i)}>
                <CategoryIcon id={r.category_id} size={36} />
                <span><b>{r.category_id ? store.catName(r.category_id) : 'Scegli categoria'}</b>
                  {!store.discreet && values[i] > 0 && shares.length > 0 && <small>{percent ? formatMoney(calculated![i], t.currency) : formatPercent(shares[i]) + '%'}</small>}
                </span>
                <Icon name="down" size={16} />
              </button>
              <label className="ux-field">
                <input type={store.discreet ? 'password' : 'text'} autoComplete="off" inputMode="decimal" aria-label={`${percent ? 'Percentuale' : 'Importo'} della parte ${i + 1}`}
                  placeholder="0" value={r.amount} onChange={(e) => setAmount(i, e.target.value)} />
                <span>{percent ? '%' : t.currency === 'IDR' ? 'Rp' : t.currency}</span>
              </label>
              {i > 1 && <button className="ux-remove" aria-label={`Togli la parte ${i + 1}`} onClick={() => removeRow(i)}><Icon name="close" size={16} /></button>}
            </div>
          ))}</div>
          {manual ? <button className="ux-btn ux-dashed" onClick={() => { setManual(false); recalculate(rows); }}>Ricalcola la prima parte</button>
            : <small>La prima parte si ricalcola se cambi le altre.</small>}
          {rows.length < 10 && <button className="ux-btn ux-dashed" onClick={() => setRows([...rows, { amount: '', category_id: null }])}><Icon name="plus" size={17} />Aggiungi una parte</button>}
          {!balanced && (rest !== 0 || invalid) && <small className="finance-warning">{status}</small>}
          <ErrorBox error={err} />
          <div className="ux-foot">
            <button className="ux-btn ux-cancel" disabled={saving} onClick={cancel}>Annulla</button>
            <button className="ux-btn ux-strong" disabled={!balanced || saving} onClick={save}>{saving ? 'Divido…' : filledCount > 1 ? `Dividi in ${filledCount} parti` : 'Dividi'}</button>
          </div>
        </section>
      </div>
      {pick !== null && <CategorySheet value={rows[pick].category_id} kind={kind}
        onPick={(id) => { setRow(pick, { category_id: id }); setPick(null); }} onClose={() => setPick(null)} />}
    </div>
  );
}

function LabelInput({ value, change, commit }: { value: string; change: (s: string) => void; commit: (s: string) => void }) {
  const { labels } = useStore();
  const [active, setActive] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const names = value.split(',').map(s => s.trim());
  const q = names.pop()!.toLocaleLowerCase();
  const used = new Set(names.map(s => s.toLocaleLowerCase()));
  const suggestions = active && q ? labels.filter(l => {
    const name = l.name.toLocaleLowerCase();
    return name.startsWith(q) && name !== q && !used.has(name);
  }).slice(0, 6) : [];
  return <div onBlur={e => {
    if (!e.currentTarget.contains(e.relatedTarget)) { setActive(false); commit(value); }
  }}>
    <label className="lrow"><span className="lrow-ic"><Icon name="tag" size={18} /></span>
      <span className="lrow-label">Etichette</span>
      <input ref={field} className="lrow-input" placeholder="Es. Viaggio Bangkok" value={value}
        onChange={e => change(e.target.value)} onFocus={() => setActive(true)} />
    </label>
    {suggestions.length > 0 && <div className="row wrap" style={{ padding: 8 }}>
      {suggestions.map(l => <button className="btn small" key={l.id} onMouseDown={e => e.preventDefault()}
        onClick={() => { field.current?.focus(); change([...names, l.name].filter(Boolean).join(', ')); }}>Usa {l.name}</button>)}
    </div>}
  </div>;
}
