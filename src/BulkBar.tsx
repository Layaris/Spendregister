// Movimenti › Seleziona: la stessa modifica su più movimenti insieme (22 dic 2026).
// Ogni movimento passa dalle rotte di sempre, una richiesta per ciascuno: valgono le stesse regole del dettaglio, e se
// una non riesce le altre restano fatte e si dice quante mancano.
import { useState } from 'react';
import { api, isUnreachable, type Tx } from './api';
import { Icon } from './icons';
import { removeLater } from './deletions';
import { sync } from './localcopy';
import { confirmTx, editTx } from './optimistic';
import { useApi, useStore } from './store';
import { AccountOptions, CategorySheet, SheetDialog } from './ui';
import { countOf } from './util';

/** Una spesa ancora solo sul telefono non ha un movimento sul server da modificare. */
export const pickable = (t: Pick<Tx, 'id'>) => !t.id.startsWith('attesa-');

/**
 * Su quali dei movimenti scelti vale una modifica. Una categoria è di spesa o di entrata: con tutt'e due le cose scelte si
 * cambiano le spese. Prelievi, giroconti e correzioni del saldo hanno i loro conti e nessuna categoria.
 */
export function bulkTargets<T extends Pick<Tx, 'type'>>(items: T[], action: 'category' | 'other'): { kind: 'expense' | 'income'; targets: T[] } {
  const kind = items.some((t) => t.type === 'expense') ? 'expense' : 'income';
  return { kind, targets: items.filter((t) => (action === 'category' ? t.type === kind : t.type !== 'transfer')) };
}

/** Quattro alla volta. Senza rete ci si ferma: le altre fallirebbero uguali. */
async function runAll(items: Tx[], run: (t: Tx) => Promise<unknown>): Promise<{ failed: Tx[]; error: string | null }> {
  const queue = [...items];
  const failed: Tx[] = [];
  let error: string | null = null;
  let stop = false;
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let t = queue.shift(); t; t = queue.shift()) {
      if (stop) { failed.push(t); continue; }
      try { await run(t); }
      catch (e) { failed.push(t); error ??= (e as Error).message; stop ||= isUnreachable(e); }
    }
  }));
  return { failed, error };
}

type Sheet = 'category' | 'account' | 'trip' | 'label';

export function BulkBar({ items, total, onAll, onKeep, onDelete }: {
  items: Tx[]; total: string;
  /** Sceglie tutti i movimenti caricati. */ onAll: () => void;
  /** Cosa resta scelto dopo una modifica (`null`: si esce dalla selezione). */ onKeep: (ids: string[] | null) => void;
  /** Quelli scelti sono appena spariti dall'elenco. */ onDelete: (ids: string[]) => void;
}) {
  const store = useStore();
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [busy, setBusy] = useState(false);
  const [label, setLabel] = useState('');
  const trips = useApi<{ items: Array<{ id: string; name: string }> }>(sheet === 'trip' ? '/trips' : null);
  const { kind, targets } = bulkTargets(items, sheet === 'category' ? 'category' : 'other');
  const left = items.length - targets.length;

  const run = async (fn: (t: Tx) => Promise<unknown>, done: string) => {
    setSheet(null);
    setBusy(true);
    const { failed, error } = await runAll(targets, fn);
    await sync().catch(() => {});
    await store.refresh().catch(() => {});
    setBusy(false);
    const ok = targets.length - failed.length;
    const skipped = left ? `. ${countOf(left, 'altro resta com’era', 'altri restano com’erano')}` : '';
    store.toast(failed.length ? `${ok} su ${targets.length} modificati. ${error ?? ''}` : `${countOf(ok, 'movimento', 'movimenti')}: ${done}${skipped}`);
    onKeep(failed.length ? failed.map((t) => t.id) : null);
  };
  const put = (json: Record<string, unknown>) => (t: Tx) => api(`/transactions/${t.id}`, { method: 'PUT', json, optimistic: editTx(t.id, json), background: true });
  const category = (id: string | null) => run((t) => (id && t.status === 'review'
    ? api(`/transactions/${t.id}/confirm`, { method: 'POST', json: { category_id: id }, optimistic: confirmTx(t.id, id), background: true })
    : put({ category_id: id })(t)), store.catName(id));
  const note = left > 0 && <p className="muted" style={{ margin: 0 }}>Vale per {countOf(targets.length, 'movimento', 'movimenti')} su {items.length}: {sheet === 'category' ? `gli altri non sono ${kind === 'expense' ? 'spese' : 'entrate'}` : 'gli altri sono spostamenti tra conti'}.</p>;

  const buttons: Array<[string, string, () => void, boolean]> = [
    ['tag', 'Categoria', () => setSheet('category'), bulkTargets(items, 'category').targets.length > 0],
    ['wallet', 'Conto', () => setSheet('account'), bulkTargets(items, 'other').targets.length > 0],
    ['plane', 'Viaggio', () => setSheet('trip'), bulkTargets(items, 'other').targets.length > 0],
    ['note', 'Etichetta', () => { setLabel(''); setSheet('label'); }, bulkTargets(items, 'other').targets.length > 0],
    ['trash', 'Elimina', () => { const ids = items.map((t) => t.id); removeLater(ids, store.toast); onDelete(ids); onKeep(null); }, items.length > 0],
  ];
  return (
    <>
      <div className="bulk-bar" role="toolbar" aria-label="Modifica i movimenti scelti">
        <div className="row between">
          <span aria-live="polite"><b>{busy ? 'Salvo…' : countOf(items.length, 'selezionato', 'selezionati')}</b>{items.length > 0 && <span className="money num"> · {total}</span>}</span>
          <button type="button" disabled={busy} onClick={onAll}>Tutti</button>
        </div>
        <div className="bulk-actions">
          {buttons.map(([icon, name, onClick, can]) => <button key={name} type="button" disabled={busy || !can} onClick={onClick}><Icon name={icon} size={20} />{name}</button>)}
        </div>
      </div>
      {sheet === 'category' && <CategorySheet value={null} kind={kind} onPick={(id) => void category(id)} onClose={() => setSheet(null)} />}
      {sheet && sheet !== 'category' && (
        <SheetDialog label={{ account: 'Cambia conto', trip: 'Metti in un viaggio', label: 'Aggiungi un’etichetta' }[sheet]} onClose={() => setSheet(null)}>
          <div className="modal card sheet">
            <h2 className="h2">{{ account: 'Conto', trip: 'Viaggio', label: 'Etichetta' }[sheet]}</h2>
            {note}
            {sheet === 'account' && (
              <select className="input" aria-label="Conto" value="" onChange={(e) => void run(put({ account_id: e.target.value }), store.accounts.find((a) => a.id === e.target.value)?.name ?? 'conto cambiato')}>
                <option value="" disabled>Scegli il conto</option><AccountOptions />
              </select>
            )}
            {sheet === 'trip' && (
              <select className="input" aria-label="Viaggio" value="" onChange={(e) => {
                const trip = e.target.value === '-' ? null : e.target.value;
                void run((t) => api(`/trips/of/${t.id}`, { method: 'PUT', json: { trip_id: trip }, background: true }), trip ? trips.data?.items.find((x) => x.id === trip)?.name ?? 'viaggio' : 'fuori dai viaggi');
              }}>
                <option value="" disabled>Scegli il viaggio</option>
                {trips.data?.items.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                <option value="-">Nessun viaggio</option>
              </select>
            )}
            {sheet === 'label' && (
              <form className="stack" onSubmit={(e) => {
                e.preventDefault();
                const name = label.trim();
                if (name) void run((t) => (t.labels.some((l) => l.toLowerCase() === name.toLowerCase()) ? Promise.resolve() : put({ labels: [...t.labels, name] })(t)), `etichetta ${name}`);
              }}>
                <input className="input" autoFocus list="bulk-labels" aria-label="Etichetta" placeholder="Es. Lavoro" maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} />
                <datalist id="bulk-labels">{store.labels.map((l) => <option key={l.id} value={l.name} />)}</datalist>
                <button className="btn primary" disabled={!label.trim()}>Aggiungi</button>
              </form>
            )}
            <button className="btn" onClick={() => setSheet(null)}>Annulla</button>
          </div>
        </SheetDialog>
      )}
    </>
  );
}
