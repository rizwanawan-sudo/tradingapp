/**
 * Cache-first service worker. The app has no backend, so once it is cached it
 * works with the phone in airplane mode — which is where a lot of practising
 * actually happens.
 *
 * Bump CACHE when shipping changes, otherwise clients keep the old bundle.
 */

const CACHE = 'session-drummer-v1';

const ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css',
  './js/main.js',
  './js/audio/engine.js',
  './js/audio/feature-worklet.js',
  './js/analysis/onset.js',
  './js/analysis/tempo.js',
  './js/analysis/beat.js',
  './js/analysis/chords.js',
  './js/analysis/structure.js',
  './js/drummer/kit.js',
  './js/drummer/patterns.js',
  './js/drummer/brain.js',
  './js/drummer/scheduler.js',
  './js/ui/visuals.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    caches.match(e.request).then((hit) => {
      if (hit) return hit;
      return fetch(e.request).then((res) => {
        // Only cache our own same-origin assets.
        if (res.ok && new URL(e.request.url).origin === self.location.origin) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      }).catch(() => hit);
    })
  );
});
