// Two jobs: open without a connection, and send the two headers that let the page use several processor cores.
const CACHE = 'lewis-1';
const piece = path => /\/m\/[^/]+\/\d+\.bin$/.test(path);   // big weights live in the page's own storage, not here

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

function isolate(r) {
  if (!r || r.type === 'opaque' || r.status === 0) return r;
  const h = new Headers(r.headers);
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Cross-Origin-Embedder-Policy', 'require-corp');
  h.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
}

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || piece(url.pathname)) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE), key = url.origin + url.pathname;
    if (url.pathname.includes('/ort/')) { const hit = await cache.match(key); if (hit) return isolate(hit); }
    try {
      const r = await fetch(e.request.url, { cache: 'no-cache', credentials: 'same-origin' });
      if (r.status === 200) await cache.put(key, r.clone());
      return isolate(r);
    } catch (err) {
      const hit = await cache.match(key);
      if (hit) return isolate(hit);
      throw err;
    }
  })());
});
