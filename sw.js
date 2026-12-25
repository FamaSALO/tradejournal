'use strict';

const CACHE_NAME = 'tradejournal-v2.7.0';
const APP_SHELL = [
  './',
  './index.html',
  './css/styles.css',
  './js/preferences.js',
  './js/i18n-en.js',
  './js/i18n.js',
  './js/desktop-bridge.js',
  './js/utils.js',
  './js/blobstore.js',
  './js/store.js',
  './js/sample.js',
  './js/symbols.js',
  './js/csv.js',
  './js/crypto.js',
  './js/zip.js',
  './js/upscale.js',
  './js/pdf.js',
  './js/ui-widgets.js',
  './js/pwa.js',
  './js/charts.js',
  './js/app.js',
  './manifest.webmanifest',
  './assets/og-image.png',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/icon-maskable-512.png',
  './assets/icons/apple-touch-icon.png'
];

let cachePromise = null;
function getCache() {
  if (!cachePromise) {
    cachePromise = caches.open(CACHE_NAME).catch(function (err) {
      cachePromise = null;
      throw err;
    });
  }
  return cachePromise;
}

self.addEventListener('install', function (event) {
  event.waitUntil(
    getCache().then(function (cache) {
      // Reload bypasses the browser HTTP cache so a freshly installed worker
      // never keeps stale scripts or styles from the previous release.
      // Fetch index.html once and alias it to './' to avoid downloading it twice.
      const uniqueShell = APP_SHELL.filter(function (url) { return url !== './'; });
      const requests = uniqueShell.map(function (url) {
        return new Request(url, { cache: 'reload' });
      });
      return cache.addAll(requests).then(function () {
        if (typeof cache.match !== 'function' || typeof cache.put !== 'function') return;
        return cache.match('./index.html').then(function (indexRes) {
          if (indexRes) return cache.put('./', indexRes.clone());
        });
      });
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (key) {
        return key !== CACHE_NAME;
      }).map(function (key) {
        return caches.delete(key);
      }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener('message', function (event) {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

const SHELL_BASE = (self.location && self.location.href) || (self.location.origin + '/');
const APP_SHELL_PATHS = new Set(APP_SHELL.map(function (entry) {
  return new URL(entry, SHELL_BASE).pathname;
}));

self.addEventListener('fetch', function (event) {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      getCache().then(function (cache) {
        return cache.match(request).then(function (cached) {
          if (cached) return cached;
          return cache.match('./index.html').then(function (fallback) {
            if (fallback) return fallback;
            return fetch(request).then(function (response) {
              return response;
            }).catch(function () {
              return cache.match('./index.html');
            });
          });
        });
      })
    );
    return;
  }

  if (APP_SHELL_PATHS.has(url.pathname)) {
    event.respondWith(
      getCache().then(function (cache) {
        return cache.match(request).then(function (cached) {
          if (cached) return cached;
          return fetch(request).then(function (response) {
            if (response && response.ok && response.type === 'basic') {
              const copy = response.clone();
              event.waitUntil(cache.put(request, copy));
            }
            return response;
          });
        });
      })
    );
    return;
  }

  event.respondWith(
    getCache().then(function (cache) {
      return cache.match(request).then(function (cached) {
        const network = fetch(request).then(function (response) {
          if (response && response.ok && response.type === 'basic') {
            const copy = response.clone();
            return cache.put(request, copy).then(function () { return response; });
          }
          return response;
        }).catch(function () {
          return cached;
        });
        if (cached) {
          event.waitUntil(network);
          return cached;
        }
        return network;
      });
    })
  );
});