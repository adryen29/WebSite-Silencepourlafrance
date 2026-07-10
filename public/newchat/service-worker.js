const CACHE_NAME = 'newchat-shell-v1';
const SHELL_FILES = [
  '/newchat/',
  '/newchat/index.html',
  '/newchat/manifest.json',
  '/newchat/icons/icon-192.png',
  '/newchat/icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_FILES)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
  );
  self.clients.claim();
});

// Stratégie simple : réseau d'abord (le chat doit être en temps réel),
// secours sur le cache si hors-ligne (juste pour que l'app shell s'affiche).
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  event.respondWith(
    fetch(event.request).catch(() => caches.match(event.request))
  );
});
