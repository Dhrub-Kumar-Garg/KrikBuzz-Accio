/* Krikbuzz Live Service Worker
 * - Caches app shell and last public match scorecard (`GET /api/matches/:id`).
 * - NEVER caches auth endpoints, Authorization-bearing requests, chat, predictions, ask, or WS.
 * - Updates only when the user opts in via `SKIP_WAITING`.
 */

const SHELL_CACHE = 'krikbuzz-shell-v1';
const SCORECARD_CACHE = 'krikbuzz-scorecard-v1';
const PRECACHE_ASSETS = [
  '/',
  '/manifest.webmanifest',
  '/offline.html',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-512-maskable.png',
  '/icons/apple-touch-icon.png',
];
const PUBLIC_SNAPSHOT_RE = /^\/api\/matches\/[a-zA-Z0-9_-]+$/;

function classify(request) {
  if (request.method !== 'GET') {
    return 'none';
  }
  if (request.headers.has('Authorization') || request.headers.has('authorization')) {
    return 'none';
  }

  const url = new URL(request.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return 'none';
  }
  const path = url.pathname;

  if (path.startsWith('/api/auth')) {
    return 'none';
  }
  if (path === '/ws' || path.startsWith('/ws/')) {
    return 'none';
  }
  if (path === '/api/health' || path === '/api/stats') {
    return 'none';
  }
  if (PUBLIC_SNAPSHOT_RE.test(path)) {
    return 'scorecard';
  }
  if (
    url.origin === self.location.origin &&
    (path.startsWith('/_next/static/') ||
      path.startsWith('/icons/') ||
      path === '/manifest.webmanifest' ||
      path === '/offline.html')
  ) {
    return 'shell';
  }
  return 'none';
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(async (cache) => {
      await Promise.allSettled(
        PRECACHE_ASSETS.map(async (assetUrl) => {
          const response = await fetch(assetUrl, { cache: 'no-store' });
          if (response.ok) {
            await cache.put(assetUrl, response.clone());
          }
        }),
      );
    }),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (key) =>
                key.startsWith('krikbuzz-') && key !== SHELL_CACHE && key !== SCORECARD_CACHE,
            )
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  if (request.mode === 'navigate' && request.method === 'GET') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const url = new URL(request.url);
            if (url.origin === self.location.origin && url.pathname === '/') {
              const copy = response.clone();
              void caches.open(SHELL_CACHE).then((cache) => cache.put('/', copy));
            }
          }
          return response;
        })
        .catch(async () => {
          const shellCache = await caches.open(SHELL_CACHE);
          const cachedHome = await shellCache.match('/');
          if (cachedHome) {
            return cachedHome;
          }
          const offlineFallback = await shellCache.match('/offline.html');
          if (offlineFallback) {
            return offlineFallback;
          }
          return new Response('Offline', {
            status: 503,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          });
        }),
    );
    return;
  }

  const bucket = classify(request);
  if (bucket === 'none') {
    return;
  }

  if (bucket === 'scorecard') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            void caches.open(SCORECARD_CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(SCORECARD_CACHE);
          const cached = await cache.match(request);
          if (cached) {
            const headers = new Headers(cached.headers);
            headers.set('X-Krikbuzz-Offline-Cache', '1');
            return new Response(cached.body, {
              status: cached.status,
              statusText: cached.statusText,
              headers,
            });
          }
          return new Response(JSON.stringify({ error: 'Offline and no cached scorecard' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          });
        }),
    );
    return;
  }

  // Static app shell assets: cache-first with network fallback and background refresh.
  event.respondWith(
    caches.open(SHELL_CACHE).then(async (cache) => {
      const cached = await cache.match(request);
      if (cached) {
        return cached;
      }
      const response = await fetch(request);
      if (response.ok) {
        await cache.put(request, response.clone());
      }
      return response;
    }),
  );
});

self.addEventListener('push', (event) => {
  let payload = {
    title: 'Krikbuzz Live',
    body: 'Wicket update',
    url: '/',
    tag: 'krikbuzz-wicket',
  };
  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        payload = {
          title: typeof parsed.title === 'string' ? parsed.title : payload.title,
          body: typeof parsed.body === 'string' ? parsed.body : payload.body,
          url: typeof parsed.url === 'string' ? parsed.url : payload.url,
          tag: typeof parsed.tag === 'string' ? parsed.tag : payload.tag,
        };
      }
    } catch {
      const text = event.data.text();
      if (text) {
        payload.body = text;
      }
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      tag: payload.tag,
      renotify: false,
      data: { url: payload.url },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl =
    event.notification.data && typeof event.notification.data.url === 'string'
      ? event.notification.data.url
      : '/';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ('focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    }),
  );
});
