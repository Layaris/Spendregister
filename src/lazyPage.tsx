import { lazy, useState, type ComponentType } from 'react';

// Pagine caricate a parte. Con il solo `lazy` la prima apertura di ogni sezione mostrava «Caricamento…» per circa 300 ms
// anche con il pezzo già scaricato: React sospende comunque, disegna l'attesa e non la toglie prima di 300 ms (misurato
// il 23 dic 2026: 330-370 ms per Statistiche, Budget, Abbonamenti, Viaggi, Altro). Qui una pagina già arrivata si
// disegna subito, senza sospendere.
const loads: Array<() => Promise<unknown>> = [];

/**
 * `failed` prende il posto della pagina se il pezzo non si scarica. Ogni pagina entra da sola fra quelle precaricate
 * (`preloadPages`).
 */
export function lazyPage<P extends object>(load: () => Promise<ComponentType<P>>, failed: ComponentType): ComponentType<P> {
  let ready: ComponentType<P> | null = null;
  const start = () => load().then((page) => { ready = page; return page; });
  loads.push(start);
  const Later = lazy(() => start().then((page) => ({ default: page }), () => ({ default: failed as ComponentType<P> }))) as unknown as ComponentType<P>;
  return function Page(props: P) {
    // Scelta fatta una volta per apertura: cambiando componente a metà la pagina ripartirebbe da capo.
    const [Shown] = useState(() => ready ?? Later);
    return <Shown {...props} />;
  };
}

/** Scarica i pezzi appena l'app è in piedi: senza rete devono esserci già. Quello che non arriva si richiede aprendolo. */
export const preloadPages = () => Promise.all(loads.map((start) => start().catch(() => {})));
