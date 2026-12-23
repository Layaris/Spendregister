import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';
import './finance-layout.css';
import './detail-layout.css';
import './themes.css';
import './planning.css';
import './finance-views.css';
import './quick-views.css';
import { startLocal } from './localcopy';
import { startUpdates } from './update';
import { watchViewport } from './viewport';
import { watchEvening } from './evening';
import { refreshTheme } from './store';

// La copia dei dati sul telefono (IndexedDB) si apre prima del primo disegno: le schermate partono già da lì.
// Se il telefono è lento ad aprirla si parte comunque dopo poco, e le schermate si aggiornano quando è pronta.
void Promise.race([startLocal().catch(() => {}), new Promise((r) => setTimeout(r, 400))]).then(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});

// iPhone, app installata: rimette la barra in basso se iOS lascia la finestra corta (src/viewport.ts).
watchViewport();
// Tema della sera, se acceso: cambia da solo anche con l'app aperta.
watchEvening(refreshTheme);

// Copia dei file dell'app sul telefono (public/sw.js): così si apre anche senza rete.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  startUpdates();
  window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => {}); });
}
