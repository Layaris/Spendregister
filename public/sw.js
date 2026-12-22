// Copia dei file dell'app sul telefono, così si apre anche senza rete (i dati arrivano dalla copia locale di api.ts).
// Pagine: prima la rete, la copia solo se manca. File con l'impronta nel nome (/assets/…): dalla copia, non cambiano mai.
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
      const res = await fetch(new Request(path, { cache: 'reload' }));
      if (wrongFile(path, res)) throw new Error('File non disponibile: ' + path);
      await cache.put(path, res);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith('ledgy-app-') && key !== CACHE).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

// Rete presente ma ferma (segnale debole, Wi-Fi senza internet): dopo SLOW_MS si apre la copia installata invece di una
// pagina bianca, e per mezzo minuto gli altri file non aspettano di nuovo.
const SLOW_MS = 3000;
let slowUntil = 0;

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (url.pathname.startsWith('/assets/')) {
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (!wrongFile(url.pathname, res)) await cache.put(req, res.clone()).catch(() => {});
      return res;
    })());
    return;
  }
  e.respondWith((async () => {
    const navigate = req.mode === 'navigate';
    let response;
    const network = fetch(req).then((res) => { response = res; return res.status < 500 ? res : null; }, () => null);
    const first = await Promise.race([network, new Promise((ok) => { setTimeout(ok, Date.now() < slowUntil ? 0 : SLOW_MS, 'slow'); })]);
    if (first && first !== 'slow') { slowUntil = 0; return first; }
    if (first === 'slow') slowUntil = Date.now() + 30_000;
    // L'HTML offline appartiene sempre ai bundle installati, anche durante un aggiornamento interrotto.
    const cache = await caches.open(CACHE);
    return (await cache.match(navigate ? '/' : req)) || (await network) || response || Response.error();
  })());
});

// Notifiche: il server manda una spinta vuota; qui si chiede cosa mostrare (l'iscrizione fa da chiave).
self.addEventListener('push', (e) => {
  e.waitUntil((async () => {
    let items = [];
    try {
      const sub = await self.registration.pushManager.getSubscription();
      const res = await fetch('/api/push-public/pending', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint: sub ? sub.endpoint : '' }) });
      if (res.ok) items = (await res.json()).items || [];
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
