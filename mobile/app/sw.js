/* ===================================================================
   AX Music Mobile - Service Worker
   策略：App Shell 预缓存（含离线音轨）；静态资源 cache-first + 后台更新；
        导航 network-first 并回落缓存的 index.html；跨域请求直连网络。
   =================================================================== */
const CACHE_VERSION = 'ax-mobile-v4';
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/mobile.css',
  './css/mobile-redesign.css',
  './js/demo-library.js',
  './js/recommend.js',
  './js/store.js',
  './js/api-mobile.js',
  './js/player.js',
  './js/app.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-192.png',
  './icons/apple-touch-icon.png',
  './icons/favicon.png',
  './audio/offline-1.wav',
  './audio/offline-2.wav',
  './audio/offline-3.wav',
  './audio/offline-4.wav',
  './audio/offline-5.wav',
  './audio/offline-6.wav'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then(cache => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
      .catch(err => console.warn('[SW] 预缓存部分失败', err))
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE_VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', event => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // 在线 API / 外部音源直连，不拦截

  // 页面导航：网络优先，断网回落 App Shell
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).then(res => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_VERSION).then(c => c.put('./index.html', copy));
        }
        return res;
      }).catch(() => caches.match('./index.html'))
    );
    return;
  }

  // 本地音频：<audio> 会发 Range 请求，必须回 206 分片，否则时长/进度读不出来
  if (url.pathname.includes('/audio/')) {
    event.respondWith((async () => {
      const cached = await caches.match(req);
      if (!cached) return fetch(req).catch(() => new Response('', { status: 404 }));
      const buf = await cached.arrayBuffer();
      const total = buf.byteLength;
      const headers = { 'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes' };
      const range = req.headers.get('range');
      if (!range) {
        return new Response(buf, { status: 200, headers: { ...headers, 'Content-Length': String(total) } });
      }
      const m = /bytes=(\d+)-(\d*)/.exec(range);
      const start = m ? Math.min(+m[1], total - 1) : 0;
      const end = m && m[2] ? Math.min(+m[2], total - 1) : total - 1;
      const chunk = buf.slice(start, end + 1);
      return new Response(chunk, {
        status: 206,
        headers: {
          ...headers,
          'Content-Length': String(chunk.byteLength),
          'Content-Range': `bytes ${start}-${end}/${total}`
        }
      });
    })());
    return;
  }

  // 静态资源：缓存优先 + 后台更新（stale-while-revalidate）
  event.respondWith(
    caches.match(req).then(cached => {
      const network = fetch(req).then(res => {
        if (res && res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE_VERSION).then(c => c.put(req, copy));
        }
        return res;
      }).catch(() => cached || caches.match('./index.html'));
      return cached || network;
    })
  );
});
