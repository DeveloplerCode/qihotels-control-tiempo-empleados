const CACHE_NAME = 'qisoftapp-cache-v12';
const urlsToCache = [
  './',
  './index.html',
  './assets/css/all.min.css',
  './assets/css/custom.css',
  './assets/css/preload.css',
  './assets/js/socket.io.min.js',
  './assets/js/db.js',
  './assets/js/all.js',
  './js/script2.js',
  './js/face-api.min.js',
  './assets/img/favicon_redondo.ico',
  './assets/img/logo-qi-foog.png',
  './images/qihoteles.png',
  './assets/js/axios.min.js',
  './assets/js/sweetalert2@11.min.js',
  './sound/adios-turno.mp3',
  './sound/Bienveno-turno.mp3',
  './sound/otro-audio-bienvenido.mp3'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => {
        return cache.addAll(urlsToCache);
      })
  );
});

// Estrategia: Network First, Fallback to Cache
self.addEventListener('fetch', event => {
  // Nunca interceptar WebSockets / Socket.IO ni llamadas externas de QR
  if (
    event.request.url.includes('/socket.io/') ||
    event.request.url.includes('api.qrserver.com')
  ) {
    return;
  }

  event.respondWith(
    fetch(event.request)
      .then(networkResponse => {
        // Actualizamos la caché con la respuesta de red más reciente
        return caches.open(CACHE_NAME).then(cache => {
          // Solo guardamos peticiones HTTP/S válidas y GET
          if (event.request.url.startsWith('http') && event.request.method === 'GET') {
            // No cachear peticiones a la API (excepto las imágenes de ximagesd)
            const isApiCall = event.request.url.includes('/v1/') && !event.request.url.includes('ximagesd');
            if (!isApiCall) {
              cache.put(event.request, networkResponse.clone()).catch(err => console.warn('[Service Worker] Cache full:', err));
            }
          }
          return networkResponse;
        });
      })
      .catch(() => {
        // Si falla la red (offline), buscamos en la caché
        return caches.match(event.request);
      })
  );
});

self.addEventListener('activate', event => {
  const cacheWhitelist = [CACHE_NAME];
  event.waitUntil(
    caches.keys().then(cacheNames => {
      return Promise.all(
        cacheNames.map(cacheName => {
          if (cacheWhitelist.indexOf(cacheName) === -1) {
            return caches.delete(cacheName);
          }
        })
      );
    })
  );
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});
