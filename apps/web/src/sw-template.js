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
let messaging = null;
if (hasFirebaseConfig) {
  firebase.initializeApp(firebaseConfig);
  messaging = firebase.messaging();
}

// --- PWA Asset Caching ---
const STATIC_CACHE_NAME = 'voxpop-static-v2';
const DYNAMIC_CACHE_NAME = 'voxpop-dynamic-v1';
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
        if (key !== STATIC_CACHE_NAME && key !== DYNAMIC_CACHE_NAME) {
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

  // Strategy 3: Cache-First for static assets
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
          return caches.open(STATIC_CACHE_NAME).then(cache => {
            cache.put(event.request, networkResponse.clone());
            return networkResponse;
          });
        });
      })
      .catch(() => {
        // If both cache and network fail, return a fallback response
        return new Response('Network error happened', {
          status: 408,
          headers: { 'Content-Type': 'text/plain' },
        });
      })
  );
});

// --- FCM Push Notifications ---
if (messaging) {
  messaging.onBackgroundMessage((payload) => {
    console.log('[sw.js] Received background message ', payload);
    const notificationTitle = payload.notification?.title || 'New Message';
    const notificationOptions = {
      body: payload.notification?.body || 'You have a new audio recording.',
      icon: payload.notification?.icon || '/icons/icon-192x192.png',
      data: payload.data
    };
    self.registration.showNotification(notificationTitle, notificationOptions)
      .catch(err => console.error('[sw.js] Error showing notification:', err));
  });
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = event.notification.data?.url || '/';
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url === targetUrl && 'focus' in client) {
          return client.focus();
        }
      }
      if (clients.openWindow) {
        return clients.openWindow(targetUrl);
      }
    })
  );
});
