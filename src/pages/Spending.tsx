import { useState, type ReactNode } from 'react';
import type { Stats, Tx } from '../api';
import { shiftDay } from '../../shared/time';
import { Icon } from '../icons';
import { useStore, useApi } from '../store';
import { CategoryIcon, TxRow, ErrorBox, Loading } from '../ui';
import { percentageShares } from '../shares';
import { bucketize, catLink, countOf, eur, eurRound, formatPercent, localDay, NATURE_LABEL } from '../util';

type Cat = Stats['by_category'][number];
type Card = Stats['by_card'][number];
type Range = { from: string; to: string };
const tones = { must: 'var(--out)', need: 'var(--budget-warning)', want: 'var(--income-bar)', none: 'var(--muted)' };
const natureKeys = ['must', 'need', 'want', 'none'] as const;
const share = (v: number, total: number) => (total > 0 ? (v / total) * 100 : 0);
const parts = (rows: Array<{ total: number }>, total: number) =>
  percentageShares(
    rows.map((x) => x.total),
    total
  );
const pct = (n: number) => formatPercent(n) + '%';

function Rank({
  icon,
  title,
  value,
  total,
  ratio,
  color,
  selected,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  value: number;
  total: number;
  ratio: number;
  color: string;
  selected?: boolean;
  onClick: () => void;
}) {
  const { discreet } = useStore();
  return (
    <button type="button" className="ld-rank" onClick={onClick} aria-pressed={selected}>
      {icon}
      <span className="grow">
        <span className="ld-values">
          <b>{title}</b>
          {!discreet && total > 0 && <small>{pct(ratio)}</small>}
          <strong className="num money">{eur(value)}</strong>
        </span>
        {!discreet && total > 0 && (
          <span className="ld-track">
            <i style={{ width: `${share(value, total)}%`, background: color }} />
          </span>
        )}
      </span>
      <Icon name="next" size={15} />
    </button>
  );
}

/** Le righe si chiedono solo all'apertura. Il totale è sempre quello dell'aggregazione, anche se la lista è paginata. */
function Payments({ range, category, card }: { range: Range; category?: string | null; card?: string | null }) {
  const [limit, setLimit] = useState(6);
  const query = new URLSearchParams({ ...range, type: 'expense', counted: '1' });
  if (category !== undefined) query.set('category', category ?? '-');
  if (card !== undefined) query.set('card', card ?? '-');
  const { data, error } = useApi<{ items: Tx[] }>(`/transactions?${query}&limit=${Math.min(limit + 1, 500)}`);
  const rows = data?.items;
  const href =
    category === undefined
      ? `/movimenti?from=${range.from}&to=${shiftDay(range.to, -1)}&type=expense`
      : catLink(category, range.from, range.to, 'expense');
  return (
    <section className="card ld-payments">
      <div className="row between">
        <h2 className="h2">Pagamenti</h2>
        <a href={`#${href}&counted=1${card === undefined ? '' : '&card=' + encodeURIComponent(card ?? '-')}`}>Apri in Movimenti<Icon name="next" size={13} /></a>
      </div>
      <ErrorBox error={error} />
      {rows ? (
        <div>
          {rows.slice(0, limit).map((t) => (
            <TxRow key={t.id} t={t} />
          ))}
          {!rows.length && <small className="muted">Nessun pagamento con cambio disponibile.</small>}
          {rows.length > limit && (
            <button className="btn" onClick={() => setLimit(Math.min(limit + 30, 500))}>
              Mostra altri
            </button>
          )}
        </div>
      ) : (
        !error && <Loading />
      )}
    </section>
  );
}

/**
 * Tetto delle barre: un giorno molto più alto degli altri (l'affitto) schiacciava tutto il resto a un filo. Se il picco è
 * più del triplo del secondo, la scala si ferma poco sopra il secondo e la barra tagliata porta scritto il suo importo.
 */
export function chartTop(values: number[]): { top: number; cut: boolean; mean: number } {
  const sorted = [...values].sort((a, b) => b - a);
  const [peak = 0, second = 0] = sorted;
  const limit = Math.ceil((second * 1.45) / 10_000) * 10_000;
  // Con importi piccoli il tetto arrotondato alla decina può superare il picco: allora non c'è niente da tagliare.
  const cut = second > 0 && peak > second * 3 && limit < peak;
  const rest = cut ? sorted.slice(1) : sorted;
  const mean = rest.length ? Math.round(rest.reduce((a, v) => a + v, 0) / rest.length) : 0;
  return { top: cut ? limit : peak, cut, mean };
}

function Trend({ s }: { s: Stats }) {
  const store = useStore();
  const [nature, setNature] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  // Accorcia solo la coda futura vuota. Una spesa già a calendario non deve scomparire dal grafico.
  const today = localDay();
  const end = s.from <= today && s.to > today && !s.daily.some((d) => d.day > today && d.spent > 0) ? shiftDay(today, 1) : s.to;
  const { unit, buckets } = bucketize(s.from, end, s.daily, ['must', 'need', 'want', 'spent']);
  const peak = buckets.reduce((max, b) => (b.spent > max.spent ? b : max), buckets[0]);
  const index = buckets.findIndex((b) => b.key === chosen);
  const selected = buckets[index] ?? peak;
  if (!peak || !s.spent) return null;
  const title = { day: 'giorno', week: 'settimana', month: 'mese', year: 'anno' }[unit];
  const start = (key: string) => (unit === 'year' ? key + '-01-01' : unit === 'month' ? key + '-01' : key);
  const from = index <= 0 ? s.from : start(selected.key);
  const to = buckets[index + 1] ? start(buckets[index + 1].key) : end;
  const label = (key: string, short: string) =>
    unit === 'month' ? short + ' ' + key.slice(0, 4) : unit === 'week' ? 'Dal ' + short : short;
  const { top, cut, mean } = chartTop(buckets.map((b) => b.spent));
  const step = Math.ceil(buckets.length / (unit === 'day' ? 6 : 4));
  return (
    <>
      <div className="row between wrap">
        <h2 className="h2">Spesa per {title}</h2>
        <button className="ld-link" aria-pressed={nature} onClick={() => setNature(!nature)}>
          {nature ? 'Mostra totale' : 'Dividi per natura'} <Icon name="down" size={14} />
        </button>
      </div>
      {!store.discreet && (
        <div className="ld-trend">
          <div className="ld-axis">
            <span>{eurRound(top)}</span>
            <span>{eurRound(Math.round(top / 2))}</span>
            <span>{eur(0)}</span>
          </div>
          <div className="ld-days">
            {buckets.length > 2 && mean > 0 && (
              <span className="ld-mean" aria-hidden="true" style={{ bottom: share(mean, top) + '%' }}>
                <em>media {eurRound(mean)}{cut ? ' senza il picco' : ''}</em>
              </span>
            )}
            {buckets.map((b, i) => {
              const active = b === selected;
              const values = { ...b, none: Math.max(0, b.spent - b.must - b.need - b.want) };
              const high = b.spent > top;
              // Tagliata, la barra tiene le proporzioni fra le nature.
              const scale = high ? b.spent : top;
              const caption = label(b.key, b.label) + ' · ' + eur(b.spent);
              return (
                <button
                  key={b.key}
                  type="button"
                  aria-label={caption}
                  title={caption}
                  aria-pressed={active}
                  onClick={() => setChosen(chosen === b.key ? null : b.key)}
                >
                  {nature
                    ? natureKeys.map(
                        (k) => values[k] > 0 && <i key={k} style={{ height: share(values[k], scale) + '%', background: tones[k] }} />
                      )
                    : b.spent > 0 && <i style={{ height: share(b.spent, scale) + '%' }} />}
                  {high && (
                    <span className="ld-cut" aria-hidden="true" data-side={i > buckets.length / 2 ? 'left' : 'right'}>
                      {eurRound(b.spent)}
                    </span>
                  )}
                  {i % step === 0 && (
                    <small>
                      {unit === 'day'
                        ? Number(b.key.slice(8))
                        : unit === 'week'
                          ? b.label
                          : unit === 'month' && buckets.length > 12
                            ? b.label + ' ' + b.key.slice(2, 4)
                            : b.label}
                    </small>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
      {nature && (
        <div className="ld-legend">
          {natureKeys.map((n) => {
            const v = s.by_nature.filter((x) => (n === 'none' ? !x.nature : x.nature === n)).reduce((a, x) => a + x.total, 0);
            return (
              (n !== 'none' || v > 0) && (
                <span key={n}>
                  <i style={{ background: tones[n] }} />
                  {n === 'none' ? 'Senza natura' : NATURE_LABEL[n]} <b>{eur(v)}</b>
                </span>
              )
            );
          })}
        </div>
      )}
      <div className="ld-day-choice">
        <button
          disabled={buckets.indexOf(selected) === 0}
          aria-label="Periodo precedente del grafico"
          onClick={() => setChosen(buckets[buckets.indexOf(selected) - 1].key)}
        >
          <Icon name="back" size={15} />
        </button>
        <button className="grow" onClick={() => setChosen(chosen ? null : peak.key)}>
          <span>
            {chosen ? '' : 'Picco · '}
            {label(selected.key, selected.label)}
          </span>
          <b className="money">{eur(selected.spent)}</b>
          {chosen && <Icon name="close" size={14} />}
        </button>
        <button
          disabled={selected === buckets.at(-1)}
          aria-label="Periodo successivo del grafico"
          onClick={() => setChosen(buckets[buckets.indexOf(selected) + 1].key)}
        >
          <Icon name="next" size={15} />
        </button>
      </div>
      {chosen && index >= 0 && <Payments key={from + to} range={{ from, to }} />}
    </>
  );
}

/** Vista facoltativa. Le fasce usano lo stesso denominatore da entrambi i lati.
 * Con molte categorie si raggruppano solo le code del diagramma, mai le righe del dettaglio. */
function Connections({ s, active, onPick }: { s: Stats; active?: Cat; onPick: (c: Cat) => void }) {
  const store = useStore();
  if (!s.spent || !s.links?.length || store.discreet) return null;
  const groups = <T extends Cat | Card>(rows: T[], name: (r: T) => string) => {
    const sizes =
      rows.length > 5
        ? [...rows.slice(0, 4).map((x) => x.total), rows.slice(4).reduce((a, x) => a + x.total, 0)]
        : rows.map((x) => x.total);
    let offset = 0;
    return sizes.map((total, i) => {
      const h = (total / s.spent) * 116,
        y = offset + 32;
      offset += h + 48;
      return { y, h, cursor: y, name: i === 4 && rows.length > 5 ? 'Altre' : name(rows[i]), total };
    });
  };
  const cards = groups(s.by_card, (c) => c.card ?? 'Senza carta');
  const cats = groups(s.by_category, (c) => store.catName(c.category_id));
  const left = new Map(s.by_card.map((x, i) => [x.card, Math.min(4, i)]));
  const right = new Map(s.by_category.map((x, i) => [x.category_id, Math.min(4, i)]));
  const selected = active && right.get(active.category_id);
  const paths = s.links.map((x, i) => {
    const l = cards[left.get(x.card)!],
      r = cats[right.get(x.category_id)!];
    const w = (116 * x.total) / s.spent;
    const a = l.cursor,
      b = r.cursor;
    l.cursor += w;
    r.cursor += w;
    return (
      <path
        key={i}
        d={`M110 ${a} C163 ${a} 157 ${b} 210 ${b} v${w} C157 ${b + w} 163 ${a + w} 110 ${a + w}Z`}
        fill={store.cat(x.category_id)?.color ?? 'var(--accent)'}
        opacity={selected === undefined || x.category_id === active?.category_id ? 0.7 : 0.12}
      />
    );
  });
  return (
    <div className="ld-connections">
      <svg
        role="img"
        aria-label="Spese dalle carte alle categorie"
        viewBox={`0 0 320 ${116 + Math.max(cats.length, cards.length) * 48 + 18}`}
      >
        {paths}
        {[cards, cats].map((side, j) =>
          side.map((x, i) => (
            <g key={j + '-' + i}>
              <rect x={j ? 210 : 106} y={x.y} height={x.h} width={4} fill="var(--accent)" />
              <text x={j ? 319 : 1} y={x.y + x.h / 2 - 3} textAnchor={j ? 'end' : 'start'} fill="var(--ink)">
                {x.name.length > 14 ? x.name.slice(0, 12) + '…' : x.name}
              </text>
              <text x={j ? 319 : 1} y={x.y + x.h / 2 + 13} textAnchor={j ? 'end' : 'start'} fill="var(--muted)">
                {eurRound(x.total)}
              </text>
            </g>
          ))
        )}
      </svg>
      <div className="row wrap">
        {s.by_category.map((c) => (
          <button key={c.category_id ?? '-'} className="btn small" aria-pressed={active === c} onClick={() => onPick(c)}>
            {store.catName(c.category_id)}
          </button>
        ))}
      </div>
    </div>
  );
}

export function Spending({ s, label, delta, warning }: { s: Stats; label: string; delta: ReactNode; warning: string | null }) {
  const store = useStore();
  const [expanded, setExpanded] = useState(false);
  const [graph, setGraph] = useState(false);
  const [category, setCategory] = useState<string | null>();
  const [card, setCard] = useState<string | null>();
  const selected = s.by_category.find((c) => c.category_id === category);
  const group = selected?.category_id;
  const links = selected ? (s.links?.filter((x) => x.category_id === group) ?? []) : s.by_card;
  const chosen = links.find((x) => x.card === card);
  const subs = selected ? s.by_subcategory.filter((x) => x.parent_id === group && x.category_id !== group) : [];
  const direct = subs.length && s.by_subcategory.find((x) => x.category_id === group);
  const total = selected?.total ?? s.spent;
  const ratios = parts(s.by_category, s.spent);
  const cardRatios = parts(links, total);
  const count = s.by_category.reduce((a, x) => a + x.count, 0);
  const pick = (c?: Cat) => {
    setCategory(selected === c ? undefined : c?.category_id);
    setCard(undefined);
    if (!graph && c && selected !== c && window.innerWidth < 1024)
      requestAnimationFrame(() => document.querySelector('.ld-stats .ld-hero')?.scrollIntoView({ block: 'start' }));
  };
  const toggle =
    !store.discreet && !!s.links?.length && !!s.spent ? (
      <button className="ld-link" onClick={() => setGraph(!graph)} aria-expanded={graph}>
        {graph ? 'Chiudi collegamenti' : selected ? 'Collegamenti' : 'Carte e categorie'}<Icon name="next" size={14} />
      </button>
    ) : null;
  const categories = (
    <section className="card ld-list">
      <div className="row between">
        <h2 className="h2">Spese per categoria</h2>
        {s.by_category.length > 4 && (
          <button className="ld-link ld-expand" onClick={() => setExpanded(!expanded)}>
            {expanded ? 'Riduci' : `Tutte e ${s.by_category.length}`}<Icon name="next" size={14} />
          </button>
        )}
      </div>
      {warning && <small className="muted">{warning}</small>}
      {!s.by_category.length && !warning && <span className="muted">Nessuna spesa in questo periodo.</span>}
      {s.spent > 0 && <small className="muted">Ogni barra indica la quota su {eur(s.spent)}.</small>}
      {s.by_category.map((x, i) => (
        <div key={x.category_id ?? '-'} className={i >= 4 && !expanded ? 'ld-extra' : ''}>
          <Rank
            icon={<CategoryIcon id={x.category_id} size={34} />}
            title={store.catName(x.category_id)}
            value={x.total}
            total={s.spent}
            color={store.cat(x.category_id)?.color ?? 'var(--accent)'}
            ratio={ratios[i]}
            selected={selected === x}
            onClick={() => pick(x)}
          />
        </div>
      ))}
    </section>
  );
  const cards = (
    <section id="per-carta" className="card ld-list">
      <div className="row between wrap">
        <h2 className="h2">{selected ? store.catName(group) + ' per carta' : 'Spese per carta'}</h2>
        {toggle}
      </div>
      <small className="muted">{selected ? `Qui il 100% corrisponde a ${eur(total)}.` : 'Le stesse spese, suddivise per carta.'}</small>
      {graph && <Connections s={s} active={selected} onPick={pick} />}
      {links.map((x, i) => (
        <Rank
          key={x.card ?? '-'}
          value={x.total}
          total={total}
          ratio={cardRatios[i]}
          selected={x === chosen}
          title={`${x.card ?? 'Senza carta'} · ${x.count}`}
          color={x.card ? 'var(--accent)' : 'var(--muted)'}
          onClick={() => setCard(x === chosen ? undefined : x.card)}
          icon={<Icon name={x.card ? 'card' : 'cash'} size={22} />}
        />
      ))}
      {!selected && (
        <a href="#/carte" className="ld-link">
          Carte e banche<Icon name="next" size={14} />
        </a>
      )}
    </section>
  );
  const merchants = !!s.by_merchant.length && (
    <details className="card ld-merchants">
      <summary>Dove spendi di più</summary>
      <div>
        {s.by_merchant.slice(0, 8).map((m) => (
          <a key={m.merchant} className="row shop" href={`#/negozio/${encodeURIComponent(m.merchant)}`}>
            <span className="grow">
              {m.merchant} · {m.count}
            </span>
            <b className="num money">{eur(m.total)}</b>
            <Icon name="next" size={15} />
          </a>
        ))}
      </div>
    </details>
  );
  return (
    <div className="ld-stats">
      <div className="stack ld-categories">
        {categories}
        {merchants}
      </div>
      <div className="stack ld-charts" id="ld-focus">
        {selected ? (
          <section className="ld-hero stack">
            <div className="row between wrap">
              <div>
                <b>{store.catName(group)}</b>
                <small>{countOf(selected.count, 'pagamento', 'pagamenti')}</small>
              </div>
              <strong className="money">{eur(selected.total)}</strong>
              <button aria-label="Torna a tutte le spese" className="ld-close" onClick={() => pick()}>
                <Icon name="close" size={18} />
              </button>
            </div>
            {!store.discreet && s.spent > 0 && (
              <>
                <span className="ld-track">
                  <i style={{ width: share(selected.total, s.spent) + '%', background: 'currentColor' }} />
                </span>
                <span>
                  {pct(ratios[s.by_category.indexOf(selected)])} delle spese del periodo ({eur(s.spent)})
                </span>
              </>
            )}
          </section>
        ) : (
          <section className="card ld-summary">
            <div className="row between wrap">
              <div>
                <span>Spesa totale · {label}</span>
                <strong className="money">{eur(s.spent)}</strong>
              </div>
              <span className="chip">{countOf(count, 'pagamento', 'pagamenti')}</span>
              {!store.discreet && delta}
            </div>
            <Trend s={s} />
          </section>
        )}
        {!!links.length && cards}
        {(selected || chosen) && (
          <Payments key={JSON.stringify([group, chosen?.card])} range={{ from: s.from, to: s.to }} category={group} card={chosen?.card} />
        )}
        {!!subs.length && (
          <section className="card">
            <h2 className="h2">Sottocategorie</h2>
            {direct && (
              <a href={'#' + catLink(group ?? null, s.from, s.to, 'expense', true)} className="row between">
                <span>
                  {store.catName(group)} senza sottocategoria · {direct.count}
                </span>
                <b>{eur(direct.total)}</b>
              </a>
            )}
            {subs.map((x) => (
              <a className="row between" key={x.category_id} href={'#' + catLink(x.category_id, s.from, s.to, 'expense')}>
                <span>
                  {store.catName(x.category_id)} · {x.count}
                </span>
                <b>{eur(x.total)}</b>
              </a>
            ))}
          </section>
        )}
      </div>
    </div>
  );
}
