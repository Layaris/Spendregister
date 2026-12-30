import { useEffect, useState, type ComponentType } from 'react';
import { Loading } from './ui';

// Pagine caricate a parte. Niente `lazy` né `Suspense`: React tiene l'attesa almeno 300 ms anche quando il pezzo arriva in
// dieci. Dal 23 dic 2026 una pagina già scaricata si disegna subito; dal 30 dic vale anche per la prima (app riaperta su
// una sezione, avviso toccato, movimento aperto nel primo secondo): da 320 a 20 ms.
const loads: Array<() => Promise<unknown>> = [];

/**
 * `failed` prende il posto della pagina se il pezzo non si scarica. Ogni pagina entra da sola fra quelle precaricate
 * (`preloadPages`).
 */
export function lazyPage<P extends object>(load: () => Promise<ComponentType<P>>, failed: ComponentType): ComponentType<P> {
  let ready: ComponentType<P> | null = null;
  const start = () => load().then((page) => { ready = page; return page; });
  loads.push(start);
  return function Page(props: P) {
    // Una volta scelta, la pagina non cambia più: cambiando componente a metà ripartirebbe da capo.
    const [Shown, show] = useState(() => ready);
    useEffect(() => {
      if (Shown) return;
      let here = true;
      const done = (page: ComponentType<P>) => { if (here) show(() => page); };
      start().then(done, () => done(failed as ComponentType<P>));
      return () => { here = false; };
    }, [Shown]);
    return Shown ? <Shown {...props} /> : <Loading />;
  };
}

/** Scarica i pezzi appena l'app è in piedi: senza rete devono esserci già. Quello che non arriva si richiede aprendolo. */
export const preloadPages = () => Promise.all(loads.map((start) => start().catch(() => {})));
