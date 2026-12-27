// La categoria si cambia toccando l'icona della riga (quarto giro, proposta 14): in Movimenti e nei Costi bancari.
import { useState, type MouseEvent, type ReactNode } from 'react';
import type { Tx } from './api';
import { pickable } from './BulkBar';
import { chooseLater } from './choices';
import { useStore } from './store';
import { CategorySheet } from './ui';

/** `items`: le righe che si vedono. `onClickCapture` va sul contenitore dell'elenco, `sheet` accanto. */
export function useRecategorize(items: Tx[] | null | undefined, off = false): { onClickCapture: (e: MouseEvent) => void; sheet: ReactNode } {
  const store = useStore();
  const [target, setTarget] = useState<Tx | null>(null);
  return {
    onClickCapture(e) {
      const row = off ? null : (e.target as Element).closest?.('.category-icon')?.closest<HTMLAnchorElement>('a.txrow');
      const t = row && items?.find((x) => x.id === decodeURIComponent(row.hash.slice(4)));
      if (!t || t.type === 'transfer' || !pickable(t) || e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.preventDefault();
      e.stopPropagation();
      setTarget(t);
    },
    sheet: target && <CategorySheet subject={target} value={target.category_id} kind={target.type === 'income' ? 'income' : 'expense'} onClose={() => setTarget(null)}
      onPick={(id) => {
        setTarget(null);
        if (id !== target.category_id || target.status === 'review') chooseLater(target, id, store.catName(id), store.toast);
      }} />,
  };
}
