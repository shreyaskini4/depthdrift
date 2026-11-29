/**
 * Drift Service Worker
 * Precaches the app shell and ONNX Runtime WASM binaries.
 * Never precaches or intercepts Hugging Face .onnx / .onnx_data model requests
 * (the depth worker manages those directly via the Cache API).
 */

const SHELL_CACHE = 'drift-shell-v1';
const RUNTIME_CACHE = 'drift-runtime-v1';
const WASM_CACHE = 'drift-wasm-v1';

const APP_SHELL_URLS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icon-192.png',
  '/icon-512.png',
];

const WASM_URLS = [
  '/wasm/ort-wasm-simd-threaded.mjs',
  '/wasm/ort-wasm-simd-threaded.wasm',
  '/wasm/ort-wasm-simd-threaded.jsep.mjs',
  '/wasm/ort-wasm-simd-threaded.jsep.wasm',
];

const ACTIVE_CACHES = new Set([SHELL_CACHE, RUNTIME_CACHE, WASM_CACHE]);

function isModelRequest(url) {
  const pathname = url.pathname.toLowerCase();
  return (
    pathname.endsWith('.onnx') ||
    pathname.endsWith('.onnx_data') ||
    url.hostname.includes('huggingface.co') ||
    url.hostname.includes('hf.co')
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    Promise.all([
      caches.open(SHELL_CACHE).then((cache) => cache.addAll(APP_SHELL_URLS)),
      caches.open(WASM_CACHE).then((cache) =>
        Promise.allSettled(WASM_URLS.map((u) => cache.add(u)))
      ),
    ]).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => !ACTIVE_CACHES.has(key))
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Never intercept cross-origin requests (Hugging Face, Google Fonts, etc.)
  // or any .onnx / .onnx_data model file requests.
  if (url.origin !== self.location.origin || isModelRequest(url)) {
    return;
  }

  // Cache-first for /wasm/* binaries and scripts
  if (url.pathname.startsWith('/wasm/')) {
    event.respondWith(cacheFirst(request, WASM_CACHE));
    return;
  }

  // Cache-first for Vite content-hashed /assets/* (JS, CSS, bundled wasm)
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(cacheFirst(request, RUNTIME_CACHE));
    return;
  }

  // Network-first with cached shell fallback for navigation requests
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put('/index.html', copy));
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match('/index.html');
          return cached || (await caches.match('/')) || Response.error();
        })
    );
    return;
  }

  // Stale-while-revalidate for remaining same-origin shell/static assets
  event.respondWith(staleWhileRevalidate(request, SHELL_CACHE));
});

async function cacheFirst(request, cacheName) {
  const cached = await caches.match(request);
  if (cached) return cached;

  const response = await fetch(request);
  if (response && response.ok && response.type === 'basic') {
    const cache = await caches.open(cacheName);
    cache.put(request, response.clone());
  }
  return response;
}

async function staleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);

  const networkPromise = fetch(request)
    .then((response) => {
      if (response && response.ok && response.type === 'basic') {
        cache.put(request, response.clone());
      }
      return response;
    })
    .catch(() => cached);

  return cached || networkPromise;
}
