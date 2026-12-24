import { TripStages, type StageTrip } from './TripStages';
// Viaggi: luogo e date. Le spese restano nelle loro categorie; qui si vede quanto è costato il viaggio.
import { useState } from 'react';
import { countryChoices, countryInfo, guessCountry } from '../../shared/countries';
import { daysBetween } from '../../shared/time';
import { percentageShares } from '../shares';
import { api } from '../api';
import { Icon } from '../icons';
import { go } from '../router';
import { useApi, useStore } from '../store';
import { HowItWorks, CategoryIcon, ErrorBox, Loading, TopBar } from '../ui';
import { countOf, eur, displayCurrency, formatDayShort, formatMoney, localDay, tripPerDay } from '../util';

interface TripRow { id: string; name: string; place: string | null; start_date: string; end_date: string; spent: number; missing?: number; country?: string | null }
interface TripView extends TripRow, StageTrip {
  days: number; count: number; income: number; per_day: number; normal_per_day: number | null;
  by_category: Array<{ category_id: string | null; total: number; count: number }>;
  by_currency: Array<{ currency: string; amount: number; eur: number; missing?: number; pending?: number }>;
  duplicates?: number;
  /** Abbonamenti pagati in quei giorni, fuori dal totale finché non li si conta a mano. */
  fixed?: Array<{ id: string; merchant: string; day: string; spent: number; category_id: string | null }>;
}

const range = (a: string, b: string) => (a.slice(0, 4) === b.slice(0, 4) ? `${formatDayShort(a)} – ${formatDayShort(b)} ${b.slice(0, 4)}` : `${formatDayShort(a)} ${a.slice(0, 4)} – ${formatDayShort(b)} ${b.slice(0, 4)}`);

function TripForm({ initial, onSaved, onCancel }: { initial?: TripRow; onSaved: (id: string) => void; onCancel?: () => void }) {
  const [name, setName] = useState(initial?.name ?? '');
  const [place, setPlace] = useState(initial?.place ?? '');
  const [start, setStart] = useState(initial?.start_date ?? localDay());
  const [end, setEnd] = useState(initial?.end_date ?? localDay());
  // Paese del viaggio: proposto dal nome o dal luogo («Bangkok» → Thailandia) finché non lo scegli tu.
  const [country, setCountry] = useState(initial?.country ?? '');
  // Un viaggio già salvato tiene il suo paese, anche «Nessuno»: modificare il luogo non lo cambia (caso 344).
  const [touched, setTouched] = useState(!!initial);
  const shown = touched ? country : guessCountry(`${name} ${place}`) ?? '';
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Un tocco solo per salvataggio: il secondo, mentre il primo è in viaggio, non crea un altro viaggio (caso 134).
  const save = async () => {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      const json = { name, place, start_date: start, end_date: end, country: shown || null };
      if (initial) { await api(`/trips/${initial.id}`, { method: 'PUT', json }); onSaved(initial.id); }
      else onSaved((await api<{ id: string }>('/trips', { method: 'POST', json })).id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card">
      <h2 className="h2">{initial ? 'Modifica il viaggio' : 'Nuovo viaggio'}</h2>
      <label className="field"><span>Nome</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Es. Bangkok" /></label>
      <label className="field"><span>Luogo (facoltativo)</span><input className="input" value={place} onChange={(e) => setPlace(e.target.value)} placeholder="Es. Thailandia" /></label>
      <div className="row" style={{ gap: 8 }}>
        <label className="field grow"><span>Dal</span><input className="input" type="date" value={start} onChange={(e) => { const day = e.target.value; setStart(day); if (day > end) setEnd(day); }} /></label>
        <label className="field grow"><span>Al</span><input className="input" type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} /></label>
      </div>
      <label className="field"><span>Paese</span>
        <select className="input" aria-label="Paese del viaggio" value={shown} onChange={(e) => { setCountry(e.target.value); setTouched(true); }}>
          <option value="">Nessuno: decidono le spese di ogni giorno</option>
          {countryChoices().map((c) => <option key={c.code} value={c.code}>{c.flag} {c.name}</option>)}
        </select>
      </label>
      <span className="muted" style={{ fontSize: 13 }}>In Statistiche › Paesi i giorni del viaggio contano in questo paese, anche gli abbonamenti pagati in quei giorni. Per un viaggio in più paesi scegli «Nessuno».</span>
      <ErrorBox error={error} />
      <div className="row" style={{ gap: 8 }}>
        {onCancel && <button className="btn grow" onClick={onCancel}>Annulla</button>}
        <button className="btn primary grow" disabled={!name.trim() || busy} onClick={save}>Salva</button>
      </div>
    </section>
  );
}

/** Prima i viaggi che contano adesso, dal più vicino; poi quelli finiti, dal più recente (G8). */
export function splitTrips<T extends { start_date: string; end_date: string }>(items: T[], today: string): { next: T[]; past: T[] } {
  const next = items.filter((t) => t.end_date >= today).sort((a, b) => a.start_date.localeCompare(b.start_date));
  const past = items.filter((t) => t.end_date < today).sort((a, b) => b.start_date.localeCompare(a.start_date));
  return { next, past };
}

function TripLine({ t, today }: { t: TripRow; today: string }) {
  const days = daysBetween(t.start_date, t.end_date) + 1;
  const running = t.start_date <= today && today <= t.end_date;
  const future = t.start_date > today;
  const perDay = tripPerDay({ ...t, days, per_day: Math.round(t.spent / days) }, today);
  const country = t.country ? countryInfo(t.country) : null;
  const away = daysBetween(today, t.start_date);
  return (
    <a href={`#/viaggi/${t.id}`} className="lrow trip-line">
      {country ? <span className="trip-flag" role="img" aria-label={country.name}>{country.flag}</span>
        : <span className="lrow-ic" style={{ background: 'var(--blue-soft)', color: 'var(--blue-ink)' }}><Icon name="plane" size={18} /></span>}
      <span className="grow stack" style={{ gap: 1, minWidth: 0 }}>
        <b>{t.name}</b>
        <span className="muted" style={{ fontSize: 13 }}>{range(t.start_date, t.end_date)}{t.place && t.place !== t.name ? ` · ${t.place}` : ''}</span>
        {running && <span className="chip ok" style={{ alignSelf: 'flex-start' }}>In corso · giorno {daysBetween(t.start_date, today) + 1} di {days}</span>}
        {future && <span className="chip" style={{ alignSelf: 'flex-start' }}>{away === 1 ? 'Parti domani' : `Fra ${away} giorni`}</span>}
      </span>
      {(!future || t.spent > 0 || !!t.missing) && <span className="stack trip-money" style={{ gap: 1, textAlign: 'right' }}>
        <b className="num money">{eur(t.spent)}{t.missing ? ' + ?' : ''}</b>
        {!future && t.spent > 0 && <small className="muted num money">{eur(perDay)} al giorno</small>}
      </span>}
      <Icon name="next" size={18} />
    </a>
  );
}

export function Trips() {
  const list = useApi<{ items: TripRow[] }>('/trips');
  const [adding, setAdding] = useState(false);
  const today = localDay();
  return (
    <div className="stack" style={{ gap: 14 }}>
      <TopBar heading title="Viaggi" backTo="/altro" right={!adding ? <button className="btn primary" onClick={() => setAdding(true)}><Icon name="plus" size={18} />Nuovo</button> : undefined} />
      <HowItWorks>Scegli luogo, date e paese: Ledgy ti dice quanto hai speso in viaggio. Le spese restano nelle loro categorie (il ristorante resta Ristoranti).</HowItWorks>
      {adding && <TripForm onSaved={(id) => go(`/viaggi/${id}`)} onCancel={() => setAdding(false)} />}
      {!list.data ? <Loading error={list.error} /> : !list.data.items.length && !adding ? <p className="empty">Nessun viaggio. Creane uno con Nuovo.</p> : (
        (() => {
          const { next, past } = splitTrips(list.data.items, today);
          return ([['Prossimi e in corso', next], ['Conclusi', past]] as const).map(([title, items]) => items.length > 0 && (
            <section key={title} className="stack" style={{ gap: 8 }}>
              <h2 className="list-head">{title}</h2>
              <div className="list">{items.map((t) => <TripLine key={t.id} t={t} today={today} />)}</div>
            </section>
          ));
        })()
      )}
    </div>
  );
}

export function TripDetail({ id }: { id: string }) {
  const store = useStore();
  const v = useApi<TripView>(`/trips/${id}`, [store.review_count]);
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [counting, setCounting] = useState<string | null>(null);
  const [countError, setCountError] = useState<string | null>(null);
  const count = async (tx: string) => {
    setCounting(tx);
    setCountError(null);
    try { await api(`/trips/of/${encodeURIComponent(tx)}`, { method: 'PUT', json: { trip_id: id } }); v.reload(); }
    catch (e) { setCountError((e as Error).message); }
    finally { setCounting(null); }
  };
  if (v.error) return <div className="stack"><TopBar backTo="/viaggi" /><ErrorBox error={v.error} /></div>;
  if (!v.data) return <Loading error={v.error} />;
  const t = v.data;
  const perDay = tripPerDay(t);
  const diff = t.normal_per_day ? Math.round(((perDay - t.normal_per_day) / t.normal_per_day) * 100) : null;
  const showMovements = () => {
    try { sessionStorage.setItem('ledgy-filters', JSON.stringify({ trip: t.id })); } catch { /* ignora */ }
    go('/movimenti');
  };
  const country = t.country ? countryInfo(t.country) : null;
  const countryInTitle = country && t.name.trim().toLowerCase() === country.name.toLowerCase();
  const location = [t.place, country && !countryInTitle && `${country.flag} ${country.name}`].filter(Boolean).join(' · ');
  const missing = t.by_currency.filter((c) => c.missing);
  const shares = percentageShares(t.by_category.map((c) => c.total), t.spent);
  const peak = Math.max(perDay, t.normal_per_day ?? 0);
  const today = localDay();
  const elapsed = today >= t.start_date && today < t.end_date ? daysBetween(t.start_date, today) + 1 : t.days;
  const average = (label: string, value: number) => (
    <div className="ux-av">
      <div><span>{label}</span><strong>{eur(value)}</strong></div>
      {!store.discreet && peak > 0 && <div className="ux-track" aria-hidden="true"><div style={{ width: `${value * 100 / peak}%` }} /></div>}
    </div>
  );
  const closeEditor = () => { setEditing(false); setConfirm(false); setDeleteError(null); };

  return (
    <div className="ux finance-page stack ux-viaggi">
      <TopBar heading title={t.name + (countryInTitle ? ` ${country.flag}` : '')} backTo="/viaggi"
        right={<button className="btn ux-edit" onClick={() => editing ? closeEditor() : setEditing(true)}>{editing ? 'Chiudi' : 'Modifica'}</button>} />
      {editing && <>
        <TripForm initial={t} onSaved={() => { closeEditor(); v.reload(); }} onCancel={closeEditor} />
        <ErrorBox error={deleteError} />
        {confirm ? (
          <div className="row" style={{ gap: 8 }}>
            <button className="btn grow" disabled={deleting} style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }} onClick={async () => {
              setDeleting(true);
              try { await api(`/trips/${t.id}`, { method: 'DELETE' }); go('/viaggi'); }
              catch (e) { setDeleteError((e as Error).message); setDeleting(false); }
            }}>Elimina il viaggio</button>
            <button className="btn" disabled={deleting} onClick={() => setConfirm(false)}>Annulla</button>
          </div>
        ) : <button className="btn ghost" style={{ color: 'var(--danger)' }} onClick={() => setConfirm(true)}>Elimina il viaggio (i movimenti restano)</button>}
      </>}
      {missing.length > 0 && <p className="finance-warning">Totale parziale. Cambio non disponibile per {missing.map((c) => formatMoney(c.pending ?? c.amount, c.currency)).join(' + ')}.</p>}
      {!!t.duplicates && <p className="finance-warning">{countOf(t.duplicates, 'possibile doppione escluso', 'possibili doppioni esclusi')} dal totale.</p>}
      <section className="card finance-card ux-summary">
        <div className="ux-ticket">
          <div className="ux-routeblock">
            <div className="ux-route">
              <span>{formatDayShort(t.start_date)}{t.start_date.slice(0, 4) !== t.end_date.slice(0, 4) && ` ${t.start_date.slice(0, 4)}`}</span>
              <i /><Icon name="plane" size={23} /><i />
              <span>{formatDayShort(t.end_date)} {t.end_date.slice(0, 4)}</span>
            </div>
            <div className="ux-ticketmain">
              <span><span>Speso in {countOf(elapsed, 'giorno', 'giorni')}</span><b className="ux-metric">{eur(t.spent)}</b></span>
              <button className="btn ux-jump" onClick={showMovements}>
                <span>{t.count === 1 ? 'Vedi il movimento' : <><span className="ux-longtext">Vedi i </span>{t.count} movimenti</>}</span>
                <Icon name="next" size={17} />
              </button>
            </div>
          </div>
          <div className="ux-compare">
            <div className="ux-sides">
              <h2>Media giornaliera</h2>
              {diff != null && !store.discreet && <span className="ux-delta">{diff > 0 ? '+' : ''}{diff}%</span>}
            </div>
            {average('In viaggio', perDay)}
            {t.normal_per_day != null && t.normal_per_day > 0 && average('Di solito', t.normal_per_day)}
          </div>
        </div>
      </section>
      <TripStages key={id} trip={t} reload={v.reload} />
      <div className="ux-grid ux-tripbody">
        {t.by_category.length > 0 && (
          <section className="card finance-card ux-cats">
            <div className="ux-sides"><h2>Per categoria</h2>{!store.discreet && shares.length > 0 && <small>Quota del totale</small>}</div>
            {!store.discreet && t.spent > 0 && <div className="ux-stack" aria-hidden="true">
              {t.by_category.map((c) => c.total > 0 && <span key={c.category_id ?? 'none'} style={{ flex: c.total, background: store.cat(c.category_id)?.color ?? 'var(--accent)' }} />)}
            </div>}
            <div>{t.by_category.slice(0, expanded ? undefined : 8).map((c, i) => (
              <div key={c.category_id ?? 'none'} className="ux-catrow">
                <CategoryIcon id={c.category_id} size={34} />
                <span><b>{store.catName(c.category_id)}</b><small>{countOf(c.count, 'spesa', 'spese')}</small></span>
                {!store.discreet && shares.length > 0 && <span>{shares[i].toLocaleString('it-IT', { minimumFractionDigits: 1 })}%</span>}
                <strong>{eur(c.total)}</strong>
              </div>
            ))}</div>
            {t.by_category.length > 8 && <button className="btn" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              {expanded ? 'Mostra meno' : `Altre ${t.by_category.length - 8} categorie`}
            </button>}
          </section>
        )}
        <div className="ux-col">
          {!!t.fixed?.length && <section className="card finance-card trip-fixed">
            <h2>Fuori dal viaggio</h2>
            <small className="muted">Abbonamenti e spese fisse pagati in questi giorni: non sono costi del viaggio.</small>
            {t.fixed.map((f) => (
              <div key={f.id} className="row">
                <CategoryIcon id={f.category_id} size={32} />
                <a href={`#/m/${encodeURIComponent(f.id)}`} className="grow"><b>{f.merchant}</b><small>{formatDayShort(f.day)}</small></a>
                <strong className="money">{eur(f.spent)}</strong>
                <button className="btn small" disabled={counting !== null} aria-label={`Conta ${f.merchant} nel viaggio`} onClick={() => void count(f.id)}>Conta</button>
              </div>
            ))}
            <ErrorBox error={countError} />
          </section>}
          {t.by_currency.length > 0 && <section className="card finance-card ux-fxcurrencies">
            <h2>Per valuta</h2>
            <div className="ux-exchange">
              <div className="ux-sides"><small>Importo originale</small><small>In {displayCurrency() === 'EUR' ? 'euro' : displayCurrency()}</small></div>
              {t.by_currency.map((c) => (
                <div key={c.currency} className="ux-sides">
                  <span><i>{c.currency}</i>{formatMoney(c.amount, c.currency)}</span>
                  <b>{c.missing && c.pending === c.amount ? 'Da convertire' : eur(c.eur) + (c.missing ? ' + ?' : '')}</b>
                </div>
              ))}
            </div>
          </section>}
          <section className="card finance-card ux-triphelp">
            <div className="ux-sides"><h2>Spese del viaggio</h2><Icon name="calendar" size={20} /></div>
            {location && <b>{location}</b>}
            <p>Ledgy include le spese nelle date del viaggio. Per aggiungere un volo comprato prima o togliere una spesa di casa, apri il movimento e cambia «Viaggio».</p>
          </section>
        </div>
      </div>
    </div>
  );
}

/** Riga del dettaglio di un movimento: in quale viaggio è, e per cambiarlo. */
export function TripRowForTx({ txId }: { txId: string }) {
  const trips = useApi<{ items: TripRow[] }>('/trips');
  const of = useApi<{ trip: { id: string; name: string } | null; trips?: Array<{ id: string; name: string }> }>(`/trips/of/${txId}`);
  if (!trips.data?.items.length || !of.data) return null;
  // Viaggi sovrapposti: il movimento conta in tutti quelli che lo includono, e lo si dice (caso 137).
  const all = of.data.trips ?? (of.data.trip ? [of.data.trip] : []);
  return (
    <>
    {all.length > 1 && <p className="muted" style={{ fontSize: 13, margin: '0 6px' }}>Conta in {all.length} viaggi: {all.map((t) => t.name).join(', ')}. Scegline uno per tenerlo solo lì.</p>}
    <label className="lrow">
      <span className="lrow-ic"><Icon name="plane" size={18} /></span>
      <span className="lrow-label">Viaggio</span>
      <select className="lrow-input" style={{ textAlign: 'right', border: 0, background: 'transparent', font: 'inherit', color: 'inherit' }} aria-label="Viaggio"
        value={all.length > 1 ? '__more' : of.data.trip?.id ?? ''} onChange={async (e) => { if (e.target.value === '__more') return; await api(`/trips/of/${txId}`, { method: 'PUT', json: { trip_id: e.target.value || null } }); of.reload(); }}>
        {/* Più viaggi insieme: nessuno è già «scelto», così anche il primo si può confermare (caso 263). */}
        {all.length > 1 && <option value="__more" disabled>{all.length} viaggi</option>}
        <option value="">Nessuno</option>
        {trips.data.items.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
      </select>
    </label>
    </>
  );
}
