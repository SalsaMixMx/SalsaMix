const CACHE_NAME = 'salsamix-abonos-20261207c';
// Librerías externas con versión fija (Firebase y Leaflet). Se guardan en caché para que
// la app pueda abrir sin internet aunque el navegador haya borrado su propia caché.
const RUNTIME_CACHE = 'salsamix-libs-v1';
const CACHEABLE_HOSTS = ['www.gstatic.com', 'unpkg.com'];
const FIREBASE_SDK = [
  'https://www.gstatic.com/firebasejs/12.17.0/firebase-app.js',
  'https://www.gstatic.com/firebasejs/12.17.0/firebase-firestore.js',
  'https://www.gstatic.com/firebasejs/12.17.0/firebase-auth.js'
];
const APP_SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/styles.css',
  './js/app.js',
  './js/firebase.js',
  './assets/img/logo-header.png',
  './assets/img/logo-full.png',
  './assets/img/logo-ticket.png',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/apple-touch-icon.png'
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await Promise.allSettled(APP_SHELL.map(async url => {
      try {
        const response = await fetch(new Request(url, { cache: 'reload' }));
        if (response && response.ok) await cache.put(url, response.clone());
      } catch (error) {
        console.warn('[SalsaMix SW] No se pudo precargar', url, error);
      }
    }));
    const libs = await caches.open(RUNTIME_CACHE);
    await Promise.allSettled(FIREBASE_SDK.map(async url => {
      if (await libs.match(url)) return;
      const response = await fetch(url, { mode: 'cors' });
      if (response && response.ok) await libs.put(url, response.clone());
    }));
  })());
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key !== CACHE_NAME && key !== RUNTIME_CACHE).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    // Primero caché para Firebase SDK y Leaflet (URLs con versión, no cambian).
    // Las conexiones de datos de Firestore (firestore.googleapis.com) no se tocan.
    if (!CACHEABLE_HOSTS.includes(url.hostname)) return;
    event.respondWith((async () => {
      const cache = await caches.open(RUNTIME_CACHE);
      const cached = await cache.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (response && (response.ok || response.type === 'opaque')) await cache.put(request, response.clone());
      return response;
    })());
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request, { cache: 'no-store' });
        if (response && response.ok) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put('./index.html', response.clone());
        }
        return response;
      } catch (error) {
        return (await caches.match('./index.html')) || new Response('Sin conexión', { status: 503 });
      }
    })());
    return;
  }

  event.respondWith((async () => {
    const cached = await caches.match(request);
    const networkPromise = fetch(request, { cache: 'no-cache' }).then(async response => {
      if (response && response.ok) {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(request, response.clone());
      }
      return response;
    }).catch(() => null);
    if (cached) {
      event.waitUntil(networkPromise);
      return cached;
    }
    return (await networkPromise) || new Response('Sin conexión', { status: 503 });
  })());
});
