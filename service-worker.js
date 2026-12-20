const CACHE = 'finflow-v202';
const CORE = ['./', './index.html', './manifest.webmanifest', './icon.svg', './firebase-auth.js?v=finflow-202', './firebase-config.js', './assets/card-brands/american-express.png', './assets/card-brands/hipercard.png', './assets/card-brands/banescard.png', './assets/card-brands/diners-club.png', './assets/card-brands/credtodos.png', './assets/card-brands/elo.png', './assets/card-brands/visa.png', './assets/card-brands/mastercard.png', './assets/card-brands/cabal.png'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(CORE)));
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key.startsWith('finflow-') && key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET' || new URL(event.request.url).origin !== location.origin) return;
  const request = event.request;
  const appCode = request.mode === 'navigate' || ['document', 'script', 'style'].includes(request.destination);
  const refresh = async () => {
    const latestRequest = appCode ? new Request(request, { cache: 'no-cache' }) : request;
    const response = await fetch(latestRequest);
    if (response.ok) await caches.open(CACHE).then(cache => cache.put(request, response.clone()));
    return response;
  };

  if (appCode) {
    event.respondWith((async () => {
      try {
        return await refresh();
      } catch (error) {
        const cached = await caches.match(request);
        if (cached) return cached;
        if (request.mode === 'navigate') {
          const appShell = await caches.match('./index.html');
          if (appShell) return appShell;
        }
        throw error;
      }
    })());
    return;
  }

  const update = refresh();
  event.waitUntil(update.then(() => undefined).catch(() => undefined));
  event.respondWith((async () => (await caches.match(request)) || update)());
});
