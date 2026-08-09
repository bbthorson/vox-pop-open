// --- Firebase SDK for Messaging ---
importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js');

// --- Firebase Config ---
const firebaseConfig = {
  apiKey: "",
  authDomain: "",
  projectId: "",
  storageBucket: "",
  messagingSenderId: "",
  appId: "",
};
// Skip Firebase Messaging init when config is unpopulated (e.g. local dev without
// .env.local). Without this guard, `firebase.initializeApp({apiKey: "", ...})`
// throws and the SW fails to evaluate — blocking installability and PWA shortcuts.
const hasFirebaseConfig = Boolean(firebaseConfig.apiKey && firebaseConfig.projectId);
if (hasFirebaseConfig) {
  firebase.initializeApp(firebaseConfig);
  // Called for its SIDE EFFECT, not its value — initializing messaging in a SW
  // is what makes the FCM SDK auto-display background `notification` payloads
  // (see the FCM section below). The returned instance is deliberately not
  // bound: nothing in this SW calls a method on it, because we intentionally
  // register no onBackgroundMessage/notificationclick handlers of our own.
  // DO NOT delete this line to satisfy a linter — background notifications
  // stop rendering, silently.
  //
  // Wrapped because this THROWS `messaging/unsupported-browser` wherever the
  // Push API is absent — notably iOS Safari in a normal tab (Push is installed-
  // PWA-only there). At SW top level an unhandled throw fails registration of
  // the ENTIRE worker, so an unsupported-push browser would also lose offline
  // caching and the fetch handlers below. Same class of hazard as the
  // `hasFirebaseConfig` guard above. Not logged as an error: on those origins
  // this is the expected outcome, not a fault.
  try {
    firebase.messaging();
  } catch (err) {
    console.debug('[SW] Firebase Messaging unavailable; push disabled:', err);
  }
}

// --- PWA Asset Caching ---
// Bumped v2 → v3 to evict poisoned caches. v2 accumulated `/_next/static/`
// build output (see the fetch handler), and the `activate` cleanup below is the
// only thing that clears it from an installed client.
const STATIC_CACHE_NAME = 'voxpop-static-v3';
const OFFLINE_URL = '/offline.html';
// Only cache core static assets. Avoid caching '/' (HTML) here to prevent stale deployments.
const ASSETS_TO_CACHE = [
  '/offline.html',
  '/manifest.json',
  '/icons/icon-192x192.png',
  '/icons/icon-512x512.png',
  '/favicon.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE_NAME).then((cache) => {
      console.log('[SW] Pre-caching offline page and static assets');
      return cache.addAll(ASSETS_TO_CACHE);
    })
  );
  //   self.skipWaiting(); // Removed to allow manual update control
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    console.log('[SW] Skipping waiting...');
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  console.log('[SW] Activate');
  // Clean up old caches
  event.waitUntil(
    caches.keys().then((keyList) => {
      return Promise.all(keyList.map((key) => {
        // Single allowlist entry on purpose. There was a `DYNAMIC_CACHE_NAME`
        // here that nothing ever wrote to — an empty exemption that only made
        // the allowlist look like it described two live caches.
        if (key !== STATIC_CACHE_NAME) {
          console.log('[SW] Removing old cache', key);
          return caches.delete(key);
        }
      }));
    })
  );
  return self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);
  // Ignore unsupported schemes (extensions, etc.)
  if (!url.protocol.startsWith('http')) return;

  // API calls — never cache. Authenticated responses must not leak across sessions.
  if (url.pathname.startsWith('/api/')) {
    return; // Let the browser handle API requests normally
  }

  // Next.js build output — never touched by this worker.
  //
  // Everything under `/_next/static/` is content-hashed and served with
  // `Cache-Control: immutable`, so the HTTP cache already stores it correctly
  // and for exactly as long as it stays valid. A second, permanent copy in the
  // Cache Storage API adds no offline value the HTTP cache doesn't already
  // provide, and cost us twice:
  //
  //  1. **Stale chunks.** Cache-first with no expiry served JS from a PREVIOUS
  //     build. The new HTML then asks the webpack runtime for module ids the
  //     stale chunk never defined, and every route renders blank with
  //     "Cannot read properties of undefined (reading 'call')". Observed
  //     locally with 19 chunks held from a build whose `.next` had been wiped.
  //  2. **Unbounded growth.** One entry per asset per deploy, evicted never.
  //     That is what drives `cache.put` into QuotaExceededError, which used to
  //     surface as the synthetic 408 below on assets the network had served
  //     perfectly well.
  //
  // Navigation requests are handled by the network-first branch below and are
  // unaffected — the offline fallback still works.
  if (url.pathname.startsWith('/_next/static/')) {
    return;
  }

  // Strategy 2: Network-First for Navigation (HTML)
  // Ensures user always gets the latest version of the app (latest chunks)
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request)
        .catch(() => {
          return caches.match(OFFLINE_URL);
        })
    );
    return;
  }

  // Strategy 3: Cache-First for the remaining static assets — the pre-cached
  // shell (offline page, manifest, icons) plus un-hashed files under /public.
  event.respondWith(
    caches.match(event.request)
      .then((response) => {
        // Return cached asset if found
        return response || fetch(event.request).then(networkResponse => {
          // Optional: Cache newly fetched static assets that weren't pre-cached
          // Only cache valid responses
          if (!networkResponse || networkResponse.status !== 200 || networkResponse.type !== 'basic') {
            return networkResponse;
          }
          // The cache write is best-effort and deliberately NOT part of the
          // chain we respond with. `cache.put` rejects on QuotaExceededError,
          // and while it sat inside this promise that rejection propagated to
          // the `.catch` below — turning an asset the network had just served
          // successfully into a synthetic 408. Storing a copy is an
          // optimization; failing to store one must never fail the request.
          const copy = networkResponse.clone();
          caches.open(STATIC_CACHE_NAME)
            .then(cache => cache.put(event.request, copy))
            .catch(() => undefined);
          return networkResponse;
        });
      })
      .catch(() => {
        // Genuine cache-lookup or network failure (offline). Reaching here now
        // means the asset really is unavailable, so 408 is honest.
        return new Response('Network error happened', {
          status: 408,
          headers: { 'Content-Type': 'text/plain' },
        });
      })
  );
});

// --- FCM Push Notifications ---
// We intentionally do NOT register an onBackgroundMessage handler here. The
// backend (functions/src/triggers/replies.ts) sends a `notification` payload,
// which the FCM SW SDK auto-displays once `firebase.messaging()` is initialized
// above. Calling showNotification ourselves on top of that produced TWO
// notifications per push.
//
// Click-through is handled entirely by FCM's built-in notificationclick
// handler via `webpush.fcmOptions.link` in the message. We do NOT register our
// own notificationclick listener: FCM is the only source of notifications in
// this SW, and a second listener would run alongside FCM's on every click —
// opening/focusing the URL twice (and ours could resolve to '/' since the
// original `data.url` is not reliably present on SDK-rendered notifications).
// If we ever move to data-only payloads, re-add both an onBackgroundMessage
// handler (rendering exactly once) and a notificationclick listener.
