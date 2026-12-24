// Copia dei file dell'app sul telefono, così si apre anche senza rete (i dati arrivano dalla copia locale di api.ts).
// I file della versione installata (pagina compresa) escono subito dalla copia, senza aspettare la rete: ogni apertura
// aspettava due giri verso il server (la pagina, poi theme.js) prima di poter disegnare qualcosa (23 dic 2026). A ogni
// apertura il browser controlla da solo se questo file è cambiato: allora scarica la versione nuova e l'app la propone
// (src/update.ts). Il resto (altre icone, comando iPhone) passa dalla rete, con la copia solo se manca.
// L'API non passa mai di qui.
// Vite antepone la lista dei file e l'impronta della build al worker distribuito.
const build = self.LEDGY_BUILD ?? { revision: 'dev', files: ['/'] };
const CACHE = 'ledgy-app-' + build.revision;

// Mentre esce una versione nuova il server può rispondere con la pagina HTML al posto di un file che non ha ancora (o
// non ha più): conservata sotto quel nome, l'app non si aprirebbe più fino alla versione dopo.
const wrongFile = (path, res) => !res.ok || (path.startsWith('/assets/') && (res.headers.get('content-type') || '').includes('html'));

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // Un file sbagliato ferma l'installazione: resta la versione di prima e il browser riprova.
    await Promise.all(build.files.map(async (path) => {
      // Un file di /assets/ con lo stesso nome ha lo stesso contenuto: si prende dalla versione di prima invece di
      // riscaricare tutta l'app (quasi 1 MB) a ogni pubblicazione.
      const same = path.startsWith('/assets/') && await caches.match(path);
      if (same && !wrongFile(path, same)) { await cache.put(path, same); return; }
      const res = await fetch(new Request(path, { cache: 'reload' }));
      if (wrongFile(path, res)) throw new Error('File non disponibile: ' + path);
      await cache.put(path, res);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    // La versione appena prima resta: una scheda aperta con quella può dover ancora aprire una sua pagina, che sul
    // server non c'è più.
    const old = (await caches.keys()).filter((key) => key.startsWith('ledgy-app-') && key !== CACHE);
    await Promise.all(old.slice(0, -1).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  const asset = url.pathname.startsWith('/assets/');
  const navigate = req.mode === 'navigate';
  const installed = navigate ? url.pathname === '/' : build.files.includes(url.pathname);
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // Pagina e file sono sempre della stessa versione, anche durante un aggiornamento interrotto; un file di /assets/ che
    // qui non c'è può essere della versione di prima, ancora aperta in un'altra scheda.
    const hit = (installed && await cache.match(navigate ? '/' : req)) || (asset && await caches.match(req));
    if (hit) return hit;
    try {
      const res = await fetch(req);
      if (asset && !wrongFile(url.pathname, res)) await cache.put(req, res.clone()).catch(() => {});
      if (res.status < 500 || !navigate) return res;
      return (await cache.match('/')) || res;
    } catch {
      return (navigate && await cache.match('/')) || Response.error();
    }
  })());
});

// Notifiche: il server manda una spinta vuota; qui si chiede cosa mostrare (l'iscrizione fa da chiave).
self.addEventListener('push', (e) => {
  e.waitUntil((async () => {
    let items = [];
    try {
      const sub = await self.registration.pushManager.getSubscription();
      const res = await fetch('/api/push-public/pending', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint: sub ? sub.endpoint : '' }) });
      if (res.ok) {
        const news = await res.json();
        items = news.items || [];
        // Il numero dei movimenti da rivedere sull'icona dell'app, dove il telefono lo permette.
        const badge = news.review > 0 ? self.navigator.setAppBadge?.(news.review) : self.navigator.clearAppBadge?.();
        await badge?.catch(() => {});
      }
    } catch { /* senza rete si mostra l'avviso generico */ }
    // iPhone chiede di mostrare sempre qualcosa per ogni spinta.
    if (!items.length) items = [{ id: 'ledgy', title: 'Ledgy', body: 'Ci sono novità sulle tue spese.', url: '/' }];
    await Promise.all(items.map((n) => self.registration.showNotification(n.title, {
      body: n.body, tag: n.id, data: { url: n.url || '/' }, icon: '/brand/app-icon-acqua-192.png',
    })));
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || '/', self.location.origin).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin === self.location.origin) { await w.focus(); return w.navigate(url); }
    }
    return self.clients.openWindow(url);
  })());
});
