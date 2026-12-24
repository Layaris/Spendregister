// Il viaggio in corso, in cima alla Home solo nei suoi giorni (quarto giro, proposta 19). Non è una delle schede da ordinare:
// compare e sparisce da sola, e si spegne in Personalizza (`trip_home` nelle funzioni dell'account).
import { countryInfo } from '../shared/countries';
import { daysBetween } from '../shared/time';
import { Icon } from './icons';
import { useApi, useStore } from './store';
import { eur, localDay, tripPerDay } from './util';

interface Trip { id: string; name: string; start_date: string; end_date: string; spent: number; country?: string | null }

/** Il viaggio di oggi; con due sovrapposti quello cominciato dopo, che è la tappa in corso. */
export const tripToday = <T extends Pick<Trip, 'start_date' | 'end_date'>>(trips: T[], today: string): T | undefined =>
  trips.filter((t) => t.start_date <= today && today <= t.end_date).sort((a, b) => (a.start_date < b.start_date ? 1 : a.start_date > b.start_date ? -1 : 0))[0];

export function TripNow() {
  const { review_count } = useStore();
  const today = localDay();
  const now = tripToday(useApi<{ items: Trip[] }>('/trips', [review_count]).data?.items ?? [], today);
  const view = useApi<Trip & { normal_per_day: number | null }>(now ? `/trips/${encodeURIComponent(now.id)}` : null, [review_count]).data;
  if (!now) return null;
  const { spent, normal_per_day: usual } = view?.id === now.id ? view : { spent: now.spent, normal_per_day: null };
  const days = daysBetween(now.start_date, now.end_date) + 1;
  const day = daysBetween(now.start_date, today) + 1;
  return (
    <a href={`#/viaggi/${encodeURIComponent(now.id)}`} className="card trip-now" data-widget="trip">
      <span className="row" style={{ gap: 10 }}>
        <span className="trip-now-flag" aria-hidden="true">{now.country ? countryInfo(now.country).flag : <Icon name="plane" size={22} />}</span>
        <b className="grow">{now.name}</b>
        <small className="muted">{day === days ? 'Ultimo giorno' : `Giorno ${day} di ${days}`}</small>
      </span>
      {days > 1 && days <= 31 && <span className="trip-now-days" aria-hidden="true">{Array.from({ length: days }, (_, i) => <i key={i} data-on={i < day || undefined} />)}</span>}
      <span className="trip-now-sums">
        <span><small className="muted">Finora</small><b className="num money">{eur(spent)}</b></span>
        <span><small className="muted">Al giorno</small><b className="num money">{eur(tripPerDay({ ...now, spent, days, per_day: Math.round(spent / days) }, today))}</b></span>
        {usual != null && <span><small className="muted">Di solito</small><b className="num money">{eur(usual)}</b></span>}
      </span>
    </a>
  );
}
