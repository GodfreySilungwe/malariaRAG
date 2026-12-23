/* BUILD_VERSION is replaced in build/service-worker.js after each production build. */
const BUILD_VERSION = "__BUILD_VERSION__";
const CACHE_PREFIX = "malaria-policy-";
const CACHE_NAME = `${CACHE_PREFIX}${BUILD_VERSION}`;
const APP_ROOT = new URL(self.registration.scope).href;
const API_PATH = /\/(chat|health)(\/|$)/;
const STATIC_PATH = /\/static\//;
const STATIC_FILE = /\.(?:css|js|svg|png|webp|ico|woff2?)$/i;

self.addEventListener("install", () => {});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const cacheNames = await caches.keys();
    await Promise.all(cacheNames
      .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
      .map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || API_PATH.test(url.pathname)) return;

  if (request.mode === "navigate") {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const response = await fetch(request);
        if (response.ok) await cache.put(APP_ROOT, response.clone());
        return response;
      } catch {
        return await cache.match(APP_ROOT) || Response.error();
      }
    })());
    return;
  }

  if (STATIC_PATH.test(url.pathname) || STATIC_FILE.test(url.pathname) || url.pathname.endsWith("/manifest.json")) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cachedResponse = await cache.match(request);
      const networkResponse = fetch(request).then(async (response) => {
        if (response.ok) await cache.put(request, response.clone());
        return response;
      });
      return cachedResponse || networkResponse;
    })());
  }
});
