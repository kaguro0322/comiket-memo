const CACHE_NAME = 'comiket-memo-v2.12.1';

const PRECACHE_ASSETS = [
  './',
  './index.html',
  './style.css?v=2.12.1',
  './app.js?v=2.12.1',
  './manifest.json',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './libs/qrcode.min.js?v=2.12.1',
  './libs/jsQR.min.js?v=2.12.1',
  './maps/c109-mapdata.js?v=2.12.1'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // オンライン時は常に最新を取得してキャッシュ更新、圏外・機内モード時は即キャッシュから返す
  event.respondWith(
    fetch(request)
      .then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const clone1 = res.clone();
          const clone2 = request.mode === 'navigate' ? res.clone() : null;
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(request, clone1);
            if (clone2) cache.put('./index.html', clone2);
          });
        }
        return res;
      })
      .catch(() =>
        caches.match(request).then((cached) => {
          if (cached) return cached;
          if (request.mode === 'navigate') return caches.match('./index.html');
          return cached;
        })
      )
  );
});
