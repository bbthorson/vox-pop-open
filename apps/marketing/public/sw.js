/**
 * Kill-switch service worker for the marketing apex (voxpop.phonicfactory.com).
 *
 * The apex previously served apps/web (the inbox PWA), which registered a
 * Firebase-Messaging service worker at `/sw.js` (scope `/`). When the domain was
 * repurposed to this static marketing site, browsers that had visited the old
 * inbox kept that worker ACTIVE — it applied the inbox's CSP (no `prompts.` /
 * `embed.` origins in connect-src) and intercepted requests, breaking the
 * landing-page embed demo and prefetching dead inbox routes (`/login.txt`).
 *
 * The marketing site itself uses NO service worker. This file exists ONLY to
 * replace and tear down that stale worker: browsers re-fetch the SW script on
 * navigation, see these different bytes, install + activate this one, which then
 * clears all caches and unregisters itself so the page reloads clean.
 *
 * Pair with a `Cache-Control: no-cache` header on `/sw.js` (firebase.json) so an
 * intermediary can't keep serving the old script. Safe to delete once enough
 * time has passed that no stale inbox workers remain in the wild.
 */
self.addEventListener('install', () => {
    // Activate immediately rather than waiting for existing clients to close.
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        (async () => {
            try {
                const keys = await caches.keys();
                await Promise.all(keys.map((key) => caches.delete(key)));
            } catch {
                /* best-effort cache purge */
            }
            // Remove this registration so the apex is service-worker-free again.
            // Order is intentional: unregister BEFORE navigating, so the reloads
            // below are no longer SW-controlled and the page heals on the first
            // load. `matchAll` still returns open windows after unregister (it
            // doesn't close them), so there is no race here.
            await self.registration.unregister();
            // Reload controlled tabs so they re-fetch without the dead worker.
            // Navigate in parallel and isolate failures — one tab that refuses
            // navigation shouldn't block healing the others.
            const clients = await self.clients.matchAll({ type: 'window' });
            await Promise.all(
                clients.map(async (client) => {
                    try {
                        await client.navigate(client.url);
                    } catch {
                        /* best-effort reload */
                    }
                }),
            );
        })(),
    );
});
