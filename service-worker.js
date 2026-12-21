const CACHE = 'finflow-v225';
const CORE = ['./', './index.html', './manifest.webmanifest', './icon.svg', './firebase-auth.js?v=finflow-205', './firebase-config.js', './assets/card-brands/american-express.png', './assets/card-brands/hipercard.png', './assets/card-brands/banescard.png', './assets/card-brands/diners-club.png', './assets/card-brands/credtodos.png', './assets/card-brands/elo.png', './assets/card-brands/visa.png', './assets/card-brands/mastercard.png', './assets/card-brands/cabal.png'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(CORE.map(path => new Request(path, { cache: 'reload' })))));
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
    const url = new URL(request.url);
    const shell = request.mode === 'navigate' &&
      ['./', './index.html'].some(path => new URL(path, self.registration.scope).pathname === url.pathname);
    // Use a fresh URL online, but keep a stable offline key.
    if (shell) url.searchParams.set('_ff_refresh', Date.now().toString());
    const response = shell
      ? await fetch(url.href, { cache: 'no-store', credentials: request.credentials })
      : await fetch(request, appCode ? { cache: 'no-store' } : undefined);
    if (response.ok) {
      try {
        const cache = await caches.open(CACHE);
        await cache.put(shell ? './index.html' : request, response.clone());
      } catch (error) {
        console.warn('Falha ao salvar cópia offline', error);
      }
    }
    return response;
  };

  if (appCode) {
    event.respondWith((async () => {
      try {
        return await refresh();
      } catch (error) {
        const cached = await caches.match(request.mode === 'navigate' ? './index.html' : request);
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
