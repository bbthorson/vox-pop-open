// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';

/**
 * Routing tests for the service worker's `fetch` handler.
 *
 * This handler has now leaked twice in the same direction, both times because
 * its cache-first branch was a catch-all `else` that silently adopted whatever
 * new same-origin GET the app learned to make: `/_next/static/` build output
 * (fixed by the v2 → v3 bump) and then authenticated RSC payloads (v3 → v4).
 * The RSC one poisoned clients across deploys — a cached flight payload names
 * client chunk filenames, so the router kept asking for `/_next/static/chunks/…`
 * files the new build did not contain, and a reload did not clear it.
 *
 * What is worth pinning is therefore not the caching mechanics but the ROUTING
 * DECISION: for a given request, does this worker take the response over
 * (`respondWith`) or leave it on the network? These tests assert exactly that,
 * against the real template source.
 */

type FakeEvent = {
    request: {
        method: string;
        url: string;
        mode: string;
        headers: { has: (name: string) => boolean };
    };
    respondWith: ReturnType<typeof vi.fn>;
    waitUntil: ReturnType<typeof vi.fn>;
};

/** Evaluate sw-template.js in a fake ServiceWorkerGlobalScope, return its listeners. */
function loadServiceWorker(extra: Record<string, unknown> = {}): Map<string, (event: FakeEvent) => void> {
    const source = fs.readFileSync(
        path.join(__dirname, 'sw-template.js'),
        'utf8',
    );

    const listeners = new Map<string, (event: FakeEvent) => void>();
    const self = {
        addEventListener: (type: string, handler: (event: FakeEvent) => void) => {
            listeners.set(type, handler);
        },
        skipWaiting: vi.fn(),
        clients: { claim: vi.fn() },
        ...extra,
    };

    const caches = {
        // Always a cache MISS, so the shell branch falls through to `fetch`.
        // These tests never assert on the response, only on who owns it.
        match: vi.fn(async () => undefined),
        open: vi.fn(async () => ({ put: vi.fn(async () => undefined), addAll: vi.fn(async () => undefined) })),
        keys: vi.fn(async () => []),
        delete: vi.fn(async () => true),
    };

    const fetchStub = vi.fn(async () => new Response('', { status: 200 }));

    // Bare identifiers in the template resolve to these parameters.
    new Function(
        'self', 'caches', 'fetch', 'console',
        source,
    )(self, caches, fetchStub, console);

    return listeners;
}

/** Build a fetch event. `rsc: true` sets the `RSC` request header. */
function makeEvent(
    url: string,
    { method = 'GET', mode = 'cors', rsc = false }: { method?: string; mode?: string; rsc?: boolean } = {},
): FakeEvent {
    return {
        request: {
            method,
            url,
            mode,
            headers: { has: (name: string) => rsc && name.toUpperCase() === 'RSC' },
        },
        respondWith: vi.fn(),
        waitUntil: vi.fn(),
    };
}

const ORIGIN = 'https://inbox.voxpop.audio';

describe('sw-template fetch handler', () => {
    let onFetch: (event: FakeEvent) => void;

    beforeEach(() => {
        const listeners = loadServiceWorker();
        const handler = listeners.get('fetch');
        if (!handler) throw new Error('sw-template registered no fetch listener');
        onFetch = handler;
    });

    /** Did the worker take the response over, or leave it on the network? */
    function handledBySW(url: string, opts?: { method?: string; mode?: string; rsc?: boolean }): boolean {
        const event = makeEvent(url, opts);
        onFetch(event);
        return event.respondWith.mock.calls.length > 0;
    }

    describe('never intercepted', () => {
        it.each([
            // The regression this file exists for. An RSC payload is an
            // authenticated response AND names the build's client chunk files;
            // caching one poisons the router across the next deploy.
            ['RSC prefetch with the _rsc param', `${ORIGIN}/prompts?_rsc=1a2b3c`, { rsc: true }],
            ['RSC read carrying only the header', `${ORIGIN}/settings`, { rsc: true }],
            ['RSC param without the header', `${ORIGIN}/replies?_rsc=9f8e`, {}],
            // Authenticated BFF reads.
            ['a same-origin API call', `${ORIGIN}/api/v1/auth/session`, {}],
            // Build output: content-hashed and immutable, the HTTP cache
            // already handles it correctly.
            ['a hashed static chunk', `${ORIGIN}/_next/static/chunks/9289-f0c79e12f499535e.js`, {}],
            ['an optimized image', `${ORIGIN}/_next/image?url=%2Ficons%2Ficon.png&w=64&q=75`, {}],
            // Not an offline-shell asset, so it belongs on the network.
            ['an unrecognized same-origin path', `${ORIGIN}/some/other/thing.json`, {}],
        ])('leaves %s on the network', (_label, url, opts) => {
            expect(handledBySW(url, opts as Record<string, unknown>)).toBe(false);
        });

        it('ignores non-GET requests', () => {
            expect(handledBySW(`${ORIGIN}/offline.html`, { method: 'POST' })).toBe(false);
        });

        it('ignores unsupported schemes', () => {
            expect(handledBySW('chrome-extension://abc/inject.js')).toBe(false);
        });
    });

    describe('intercepted', () => {
        it('handles navigations, so the offline fallback still works', () => {
            expect(handledBySW(`${ORIGIN}/`, { mode: 'navigate' })).toBe(true);
        });

        it.each([
            ['the offline page', `${ORIGIN}/offline.html`],
            ['the web app manifest', `${ORIGIN}/manifest.json`],
            ['a PWA icon', `${ORIGIN}/icons/icon-192x192.png`],
            ['a self-hosted font', `${ORIGIN}/fonts/inter-latin.woff2`],
            ['the favicon', `${ORIGIN}/favicon.svg`],
        ])('serves %s from the offline shell cache', (_label, url) => {
            expect(handledBySW(url)).toBe(true);
        });

        it('does not intercept an RSC navigation to a shell-shaped path', () => {
            // Ordering guard: the RSC bail-out must come BEFORE the shell
            // allowlist, or a `?_rsc=` read of an allowlisted path is cached.
            expect(handledBySW(`${ORIGIN}/manifest.json?_rsc=abc`)).toBe(false);
        });
    });

    it('names a cache version above the poisoned v3, so activate evicts it', () => {
        const source = fs.readFileSync(path.join(__dirname, 'sw-template.js'), 'utf8');
        const match = /const STATIC_CACHE_NAME = 'voxpop-static-v(\d+)'/.exec(source);
        expect(match, 'STATIC_CACHE_NAME should be a versioned voxpop-static-vN name').not.toBeNull();
        // v2 held build output, v3 held RSC payloads. Both are evicted only by
        // the `activate` cleanup, which fires only when this name changes.
        expect(Number(match![1])).toBeGreaterThanOrEqual(4);
    });
});


/**
 * The Web Push half: the BFF's encrypted payload ({ title, body, url, postId })
 * arrives as a `push` event, and nothing renders it for us.
 */
describe('sw-template Web Push', () => {
    const origin = 'https://inbox.voxpop.audio';

    function setup() {
        const showNotification = vi.fn(async () => undefined);
        const openWindow = vi.fn(async () => undefined);
        const matchAll = vi.fn(async () => [] as Array<{ url: string; focus: () => Promise<void> }>);
        const listeners = loadServiceWorker({
            registration: { showNotification },
            location: { origin },
            clients: { claim: vi.fn(), matchAll, openWindow },
        }) as unknown as Map<string, (event: unknown) => void>;
        return { listeners, showNotification, openWindow, matchAll };
    }

    function pushEvent(payload: unknown) {
        const waits: Promise<unknown>[] = [];
        return {
            data: { json: () => { if (payload instanceof Error) throw payload; return payload; } },
            waitUntil: (p: Promise<unknown>) => waits.push(p),
            settled: () => Promise.all(waits),
        };
    }

    it('shows the notification with the payload title, body and a per-post tag', async () => {
        const { listeners, showNotification } = setup();
        const event = pushEvent({ title: 'New reply from Alice', body: 'Reply to your prompt', url: `${origin}/replies?post=p1`, postId: 'p1' });

        listeners.get('push')!(event);
        await event.settled();

        expect(showNotification).toHaveBeenCalledWith('New reply from Alice', expect.objectContaining({
            body: 'Reply to your prompt',
            tag: 'reply-p1',
            data: { url: `${origin}/replies?post=p1` },
        }));
    });

    it('still shows a notification when the payload is not JSON', async () => {
        const { listeners, showNotification } = setup();
        const event = pushEvent(new Error('not json'));

        listeners.get('push')!(event);
        await event.settled();

        expect(showNotification).toHaveBeenCalledTimes(1);
    });

    function clickEvent(url: string | undefined) {
        const waits: Promise<unknown>[] = [];
        return {
            notification: { close: vi.fn(), data: url === undefined ? undefined : { url } },
            waitUntil: (p: Promise<unknown>) => waits.push(p),
            settled: () => Promise.all(waits),
        };
    }

    it('opens the notification url on click when no window is open', async () => {
        const { listeners, openWindow } = setup();
        const event = clickEvent(`${origin}/replies?post=p1`);

        listeners.get('notificationclick')!(event);
        await event.settled();

        expect(event.notification.close).toHaveBeenCalled();
        expect(openWindow).toHaveBeenCalledWith(`${origin}/replies?post=p1`);
    });

    it('focuses an already-open window on that url instead of opening another', async () => {
        const { listeners, openWindow, matchAll } = setup();
        const focus = vi.fn(async () => undefined);
        matchAll.mockResolvedValue([{ url: `${origin}/replies?post=p1`, focus }]);
        const event = clickEvent(`${origin}/replies?post=p1`);

        listeners.get('notificationclick')!(event);
        await event.settled();

        expect(focus).toHaveBeenCalled();
        expect(openWindow).not.toHaveBeenCalled();
    });

    it('never follows an off-origin url from a payload', async () => {
        const { listeners, openWindow } = setup();
        const event = clickEvent('https://evil.example/phish');

        listeners.get('notificationclick')!(event);
        await event.settled();

        expect(openWindow).toHaveBeenCalledWith(`${origin}/`);
    });
});
