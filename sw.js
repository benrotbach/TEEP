/* TEEP demo: offline support.
   Pages: network first, cached copy when offline.
   Static files (fonts included): cache first. */
const VERSION = 'teep-v9';
const CORE = [
  './',
  './index.html',
  './accessibility.html',
  './privacy.html',
  './manifest.webmanifest',
  './icon.svg',
  './icon-180.png',
  './icon-192.png',
  './icon-512.png',
  './maskable-192.png',
  './maskable-512.png',
  './fonts/big-shoulders-latin-ext.woff2',
  './fonts/big-shoulders-latin.woff2',
  './fonts/geist-mono-latin-ext.woff2',
  './fonts/geist-mono-latin.woff2',
  './fonts/geist-mono-symbols2.woff2',
  './fonts/heebo-hebrew.woff2',
  './fonts/heebo-latin-ext.woff2',
  './fonts/heebo-latin.woff2',
  './fonts/heebo-math.woff2',
  './fonts/heebo-symbols.woff2'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/* every page is kept under its own address, so the case study never replaces the app */
const pageKey = url => /\/(index\.html)?$/.test(url.pathname) ? './index.html' : url.origin + url.pathname;

async function networkFirst(req) {
  const page = pageKey(new URL(req.url));
  const cache = await caches.open(VERSION);
  try {
    const res = await fetch(req, { cache: 'no-cache' }); // ask the site, not the browser's own 10 minute copy
    if (res && res.ok) cache.put(page, res.clone());
    return res;
  } catch (err) {
    return (await cache.match(page)) || (await cache.match('./index.html')) || (await cache.match('./')) || Response.error();
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(VERSION);
  const hit = await cache.match(req);
  if (hit) return hit;
  try {
    const res = await fetch(req);
    if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone());
    return res;
  } catch (err) {
    return Response.error();
  }
}

/* a page that was open in the background asks when the site last changed. Nothing about the person is sent */
self.addEventListener('message', e => {
  if (e.data !== 'fresh' || !e.ports[0]) return;
  e.waitUntil(fetch('./', { method: 'HEAD', cache: 'no-store' })
    .then(r => r.ok ? r.headers.get('last-modified') : null)
    .catch(() => null)
    .then(t => e.ports[0].postMessage(t)));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (/\.mp4$/.test(url.pathname)) return; // video is streamed in ranges, so it goes straight to the network

  if (req.mode === 'navigate' && url.origin === location.origin) {
    e.respondWith(networkFirst(req));
  } else if (url.origin === location.origin) {
    e.respondWith(cacheFirst(req));
  }
});
