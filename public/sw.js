// Service Worker: App-Shell offline, Senderdaten mit Netzwerk-zuerst-Strategie
const VERSION = 'globe-radio-v2';
const SHELL = [
  '/',
  '/css/app.css',
  '/js/main.js', '/js/api.js', '/js/globe.js', '/js/i18n.js', '/js/nowplaying.js', '/js/panel.js', '/js/player.js', '/js/spotify.js', '/js/store.js', '/js/util.js',
  '/vendor/globe.gl/globe.gl.min.js',
  '/vendor/hls.js/hls.light.min.js',
  '/textures/earth-blue-marble.jpg', '/textures/earth-dark.jpg',
  '/manifest.webmanifest', '/icons/icon.svg', '/icons/icon-192.png', '/icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return; // Streams, Logos usw. nicht anfassen

  // Live-Daten nie cachen
  if (/^\/api\/(nowplaying|stream|spotify|click|debug)/.test(url.pathname)) return;

  // Senderdaten: Netzwerk zuerst, offline aus dem Cache
  if (url.pathname.startsWith('/api/')) {
    e.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(VERSION + '-data').then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => caches.match(req).then((r) => r || new Response(JSON.stringify({ error: 'offline' }), { status: 503, headers: { 'Content-Type': 'application/json' } })))
    );
    return;
  }

  // Navigation (/, /listen/…, /visit/…): App-Shell
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).catch(() => caches.match('/')));
    return;
  }

  // Statische Dateien: Cache zuerst, im Hintergrund aktualisieren
  e.respondWith(
    caches.match(req).then((cached) => {
      const net = fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(VERSION).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => cached);
      return cached || net;
    })
  );
});
