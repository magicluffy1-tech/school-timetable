const CACHE_NAME = 'timetable-staff-v45';
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './config.js',
  './shared.js',
  './core.js',
  './tc.js',
  './tt17.js',
  './common.js',
  './hwpx.js',
  './excel_io.js',
  './staff.js',
  './extras.js',
  './manifest.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  event.respondWith(
    fetch(event.request).catch(() => caches.match(event.request))
  );
});
