/* Renal — a visual companion :: service worker
   Bump VERSION whenever you redeploy. The app will then offer "Update available". */
const VERSION = 'v20';

const SHELL = 'renal-shell-' + VERSION;
const FONTS = 'renal-fonts-v1';           // fonts rarely change; kept across versions
const AUDIO = 'renal-audio-v1';   // recordings, saved from Listen settings; kept across app versions
const KEEP = [SHELL, FONTS, AUDIO];

const SHELL_URLS = [
  './',
  './index.html',
  './libs.min.js',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
  './apple-touch-icon.png'
];

const FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];

// ---- install: precache the shell ----
self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(SHELL).then((c) =>
      // individual adds so one 404 can't fail the whole install
      Promise.all(SHELL_URLS.map((u) =>
        c.add(new Request(u, { cache: 'reload' })).catch(() => null)
      ))
    )
  );
  // no skipWaiting here — the page asks for it, so updates are never a surprise mid-read
});

// ---- activate: bin old caches ----
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => !KEEP.includes(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// ---- let the page trigger the update ----
self.addEventListener('message', (e) => {
  if (e.data === 'skip-waiting') self.skipWaiting();
});

// ---- recordings: play from the saved copy if there is one (answering the byte ranges
// iPhone asks for), otherwise stream them straight from the network without caching ----
async function audio(req) {
  const cache = await caches.open(AUDIO);
  const url = req.url.split('#')[0];
  const hit = await cache.match(url, { ignoreSearch: true });
  if (!hit) {
    try { return await fetch(req); } catch (err) { return new Response('', { status: 504, statusText: 'Offline' }); }
  }
  const range = req.headers.get('range');
  if (!range) return hit;
  const blob = await hit.blob();             // a Blob slices without copying the whole file
  const total = blob.size;
  const m = /bytes=(\d*)-(\d*)/.exec(range) || [];
  let start, end;
  if (m[1] === '' && m[2]) { start = Math.max(0, total - Number(m[2])); end = total - 1; }
  else { start = Number(m[1] || 0); end = m[2] ? Math.min(Number(m[2]), total - 1) : total - 1; }
  if (start >= total || start > end) {
    return new Response('', { status: 416, headers: { 'Content-Range': 'bytes */' + total } });
  }
  return new Response(blob.slice(start, end + 1), {
    status: 206,
    headers: {
      'Content-Type': hit.headers.get('Content-Type') || 'audio/mp4',
      'Content-Range': 'bytes ' + start + '-' + end + '/' + total,
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes'
    }
  });
}

// ---- strategies ----
async function cacheFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req);
  if (hit) return hit;
  try {
    const res = await fetch(req);
    // opaque responses (status 0) are normal for the Google Fonts stylesheet — still worth keeping
    if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone());
    return res;
  } catch (err) {
    return new Response('', { status: 504, statusText: 'Offline' });
  }
}

async function staleWhileRevalidate(req, key, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(key || req);
  const net = fetch(req)
    .then((res) => {
      if (res && res.ok) cache.put(key || req, res.clone());
      return res;
    })
    .catch(() => null);

  if (hit) return hit;                      // instant, refresh happens behind it
  const res = await net;
  return res || new Response('', { status: 504, statusText: 'Offline' });
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;

  let url;
  try { url = new URL(req.url); } catch (err) { return; }

  // Google Fonts — cache on first (online) load, then serve offline forever
  if (FONT_HOSTS.includes(url.hostname)) {
    e.respondWith(cacheFirst(req, FONTS));
    return;
  }

  if (url.origin !== self.location.origin) return;

  // narration recordings, and the podcast feed (always fresh from the network)
  if (url.pathname.endsWith('.m4a')) { e.respondWith(audio(req)); return; }
  if (url.pathname.endsWith('/feed.xml') || url.pathname.endsWith('/cover.jpg')) return;

  // page loads always resolve to the cached shell
  if (req.mode === 'navigate') {
    e.respondWith(staleWhileRevalidate(req, './index.html', SHELL));
    return;
  }

  e.respondWith(staleWhileRevalidate(req, null, SHELL));
});
