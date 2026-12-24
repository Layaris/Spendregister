import { DayReview } from './DayReview';
import { useEffect, useState } from 'react';
import { api, localDetail, type Tx } from '../api';
import { ReviewChecks, openChecks, withoutArrivals } from '../ReviewChecks';
import { chooseLater, flushChoices } from '../choices';
import { removeLater } from '../deletions';
import { confirmTx, keepTx, mergeTx } from '../optimistic';
import { Icon } from '../icons';
import { useApi, useStore } from '../store';
import { categoryIcon } from '../categoryIcons';
import { CategoryIcon, CategorySelect, ErrorBox, Loading, TopBar } from '../ui';
import { countOf, displayCurrency, eur, formatMoney, formatWhen, missingExchangeRate } from '../util';
import { ASK_CATEGORY, DUPLICATE, NO_CATEGORY, readyToConfirm } from '../../shared/review';

export function Review() {
  const store = useStore();
  const list = useApi<{ items: Tx[] }>('/transactions?status=review&limit=200', [store.review_count]);
  const [error, setError] = useState<string | null>(null);
  const [showReady, setShowReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const items = list.data?.items ?? [];
  const ready: Tx[] = [], decisions: Tx[] = [];
  for (const t of withoutArrivals(items)) (readyToConfirm(t) ? ready : decisions).push(t);
  const asks = (kind: Tx['type']) => decisions.some((t) => t.type === kind && !t.category_id && !t.review_choices.length);
  const usualExpense = useUsual('expense', asks('expense'));
  const usualIncome = useUsual('income', asks('income'));
  // Uscendo dalla pagina le scelte appena fatte partono subito, senza aspettare i secondi di «Annulla» (proposta 16).
  useEffect(() => () => { void flushChoices(true, store.toast); }, [store.toast]);
  const active = !decisions.length || (showReady && ready.length > 0);
  const total = Math.max(store.review_count, items.length);
  const commonReason = ready.every((t) => t.review_reason === ready[0]?.review_reason) ? ready[0]?.review_reason : null;

  // Caso 38. Si inviano solo gli id mostrati al momento della conferma.
  const confirmReady = async () => {
    setError(null);
    setBusy(true);
    try {
      const { confirmed } = await api<{ confirmed: number }>('/transactions/confirm-ready', {
        method: 'POST', json: { ids: ready.map((t) => t.id) },
      });
      store.toast(confirmed === 1 ? 'Confermato 1 movimento' : `Confermati ${confirmed} movimenti`);
      await store.refresh();
      list.reload();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  const count = (label: string, n: number) => <span className="ux-count">{label} <b>{n}</b></span>;
  return (
    <div className="ux finance-page stack">
      <TopBar heading title="Da rivedere" backTo="/" right={items.length > 0 &&
        <span className="ux-tally">{countOf(total, 'movimento', 'movimenti')}</span>} />
      <ErrorBox error={error ?? list.error} />
      {!list.data ? !list.error && <Loading /> : !items.length ? <p className="lead">Niente da rivedere.</p> : <>
        {total > items.length && <p className="lead">Qui vedi i primi {items.length} movimenti su {total}.</p>}
        <div className="ux-tabs">
          <button aria-pressed={!active} disabled={!decisions.length} onClick={() => setShowReady(false)}>{count('Da decidere', decisions.length)}</button>
          <button aria-pressed={active} disabled={!ready.length} onClick={() => setShowReady(true)}>{count('Pronti', ready.length)}</button>
        </div>
        <div className="ux-grid ux-review">
          {decisions.length > 0 && <div className="ux-col" data-active={!active}>
            <h2>{count('Da decidere', decisions.length)}</h2>
            {decisions.map((t) => <Decision key={t.id} t={t} usual={t.type === 'income' ? usualIncome : usualExpense} onError={setError} reload={list.reload} />)}
          </div>}
          {ready.length > 0 && <div className="ux-col" data-active={active}>
            <h2>{count('Pronti da confermare', ready.length)}</h2>
            <section className="card finance-card ux-ready">
              {commonReason &&
                <div className="ux-readyhead"><Icon name="rules" size={18} />{commonReason}</div>}
              <div>{ready.map((t) => <ReviewRow key={t.id} t={t} ready
                reason={commonReason ? null : t.review_reason} />)}</div>
              <button className="btn finance-action" disabled={busy} onClick={confirmReady}>
                <Icon name="check" size={18} />{ready.length === 1 ? 'Conferma il movimento' : `Conferma i ${ready.length} pronti`}
              </button>
              <p className="ux-explain">Apri un movimento per correggerlo o scartarlo.</p>
            </section>
          </div>}
        </div>
        {decisions.length > 0 && <p className="ux-explain">La scelta vale anche per le prossime spese nello stesso negozio.</p>}
      </>}
      <DayReview items={decisions} reload={list.reload}/>
    </div>
  );
}

const source = (t: Tx) => ({ manual: 'Manuale', capture: 'Notifica', wallet: 'Wallet', recurring: 'Ricorrente' }[t.source] ?? 'Movimento');

function ReviewRow({ t, ready, pair, reason }: { t: Tx; ready?: boolean; pair?: string; reason?: string | null }) {
  const store = useStore();
  const missing = missingExchangeRate(t);
  const original = missing || t.currency === displayCurrency();
  const card = t.card ?? store.accounts.find((a) => a.id === t.account_id)?.name;
  return (
    <a href={`#/m/${t.id}`} className={`ux-sum${ready ? ' ux-readyrow' : ''}`}>
      {pair ? <span className="ux-source"><Icon name={t.source === 'capture' ? 'bolt' : 'note'} size={18} /></span> : <CategoryIcon id={t.category_id} />}
      <span>
        <b>{pair ? [source(t), card].filter(Boolean).join(' · ') : t.merchant ?? 'Movimento'}</b>
        {pair && t.merchant && t.merchant !== pair && <small>{t.merchant}</small>}
        {ready && <small>{store.catName(t.category_id)}</small>}
        <small>{!pair && card && `${card} · `}{formatWhen(t.occurred_at)}</small>
        {reason && <small>{reason}</small>}
        {!store.discreet && t.merchant_raw && t.merchant_raw.toLowerCase() !== t.merchant?.toLowerCase() && <small>{t.merchant_raw}</small>}
      </span>
      <span className="ux-money">
        <strong>{original ? formatMoney(t.amount, t.currency) : eur(t.amount_eur)}</strong>
        {!original && <small>{formatMoney(Math.abs(t.amount), t.currency)}</small>}
        {missing && <small>Senza cambio</small>}
      </span>
      {ready && <Icon name="next" size={17} />}
    </a>
  );
}

/** Le categorie più usate di recente, per rispondere con un tocco a una spesa senza categoria (22 dic 2026). */
function useUsual(kind: 'expense' | 'income', enabled: boolean): string[] {
  const { cat } = useStore();
  const recent = useApi<{ items: Tx[] }>(enabled ? `/transactions?limit=80&type=${kind}` : null);
  const uses = new Map<string, number>();
  for (const t of recent.data?.items ?? []) if (t.category_id && cat(t.category_id)?.kind === kind) uses.set(t.category_id, (uses.get(t.category_id) ?? 0) + 1);
  return [...uses].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([id]) => id);
}

function Decision({ t, usual, onError, reload }: { t: Tx; usual: string[]; onError: (error: string | null) => void; reload: () => void }) {
  const { cat, catName, toast } = useStore();
  // Finché non scegli tu vale la categoria del movimento, anche se arriva dopo (dall’AI o da un altro telefono).
  const [picked, setCategory] = useState<string | null>(null);
  const category = picked ?? t.category_id;
  const [picking, setPicking] = useState(false);
  const act = async (fn: () => Promise<unknown>, msg: string) => {
    onError(null);
    try {
      // La risposta dice se resta qualcosa da controllare: «Confermato» con il movimento ancora lì confondeva.
      const r = await fn() as { status?: string; review_reason?: string | null } | null | undefined;
      toast(r?.status === 'review' && r.review_reason ? `${msg}. Resta da controllare: ${r.review_reason}` : msg);
      reload();
    }
    catch (e) { onError((e as Error).message); }
  };
  const path = `/transactions/${t.id}`;
  if (t.duplicate_of) {
    // Solo lettura della copia sincronizzata, senza una richiesta di rete per ogni coppia.
    const original = localDetail(`/transactions/${t.duplicate_of}`) as Tx | undefined;
    const minutes = original ? Math.floor(Math.abs(Date.parse(t.occurred_at) - Date.parse(original.occurred_at)) / 60000) : NaN;
    const merchant = t.merchant || 'Movimento';
    return (
      <section className="card finance-card ux-dup">
        <div className="ux-alert"><Icon name="copy" size={16} />{DUPLICATE}</div>
        <div className="ux-merchant"><CategoryIcon id={t.category_id} /><h2>{merchant}</h2>
          {minutes < 60 && <small>{minutes ? `${minutes} min di distanza` : 'Meno di un minuto'}</small>}
        </div>
        <div className="ux-pair">
          {original && <ReviewRow t={original} pair={merchant} />}
          <ReviewRow t={t} pair={merchant} />
        </div>
        <p className="ux-explain">{original
          ? `Se le unisci, resta la prima registrazione (${source(original).toLowerCase()} · ${formatWhen(original.occurred_at)}).`
          : 'Originale non disponibile. Sincronizza i dati prima di unire.'}</p>
        <div className="ux-options">
          <button className="btn" disabled={!original} onClick={() => act(() => api(`${path}/merge`, { method: 'POST', optimistic: mergeTx(t.id) }), 'Doppione unito')}>
            {t.type === 'expense' ? 'Unisci le spese' : 'Unisci le voci'}
          </button>
          <button className="btn" onClick={() => act(() => api(`${path}/not-duplicate`, { method: 'POST', optimistic: keepTx(t.id) }), 'Tenute entrambe')}>Tienile entrambe</button>
        </div>
      </section>
    );
  }

  // Le scelte della regola «Chiedimi», altrimenti le categorie di tutti i giorni. Con una categoria già proposta c'è da
  // confermare quella.
  const quick = t.review_choices.length ? t.review_choices : t.category_id ? [] : usual;
  // Il movimento esce subito dall'elenco e per qualche secondo c'è «Annulla» (quarto giro, proposta 16): src/choices.ts.
  const confirm = (id: string) => { onError(null); chooseLater(t, id, catName(id), toast); };
  const answer = (json: Record<string, unknown>, msg: string) => void act(() => api(path, { method: 'PUT', json }), msg);
  const discard = <button className="btn ux-other" onClick={() => removeLater([t.id], toast, 'Movimento scartato')} aria-label="Scarta il movimento"><Icon name="trash" size={18} /></button>;
  // Un prelievo o un giroconto non ha categoria: si sceglie il conto, oppure si conferma com'è.
  if (t.type === 'transfer') return (
    <section className="card finance-card ux-ask">
      <ReviewRow t={t} reason={t.review_reason} />
      <ReviewChecks t={t} save={answer}>
        {!openChecks(t).length && <button className="btn" onClick={() => act(() => api(`${path}/confirm`, { method: 'POST', json: {}, optimistic: confirmTx(t.id) }), 'Confermato')}>Conferma</button>}
        {discard}
      </ReviewChecks>
    </section>
  );
  return (
    <section className="card finance-card ux-ask">
      <ReviewRow t={t} reason={t.review_reason === ASK_CATEGORY || t.review_reason === NO_CATEGORY ? null : t.review_reason} />
      <ReviewChecks t={t} save={answer} />
      {quick.length > 0 && !picking ? (
        <div className="ux-options ux-quick">
          {quick.map((id) => <button key={id} className="btn" onClick={() => confirm(id)}><Icon name={categoryIcon(id, cat(id)?.icon ?? 'dots')} size={20} /><span>{catName(id)}</span></button>)}
          <button className="btn ux-other" onClick={() => setPicking(true)}><Icon name="dots" size={20} /><span>Altro</span></button>
        </div>
      ) : (
        <>
          <div className="ux-options">
            <CategorySelect placeholder="Scegli categoria" value={category} onChange={setCategory} kind={t.type === 'income' ? 'income' : 'expense'} />
            {discard}
          </div>
          {category && !(category === t.category_id && openChecks(t).length > 0) && <button className="btn finance-action" onClick={() => confirm(category)}>Conferma {catName(category)}</button>}
        </>
      )}
    </section>
  );
}
