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
function loadServiceWorker(): Map<string, (event: FakeEvent) => void> {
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
    };

    const caches = {
        // Always a cache MISS, so the shell branch falls through to `fetch`.
        // These tests never assert on the response, only on who owns it.
        match: vi.fn(async () => undefined),
        open: vi.fn(async () => ({ put: vi.fn(async () => undefined), addAll: vi.fn(async () => undefined) })),
        keys: vi.fn(async () => []),
        delete: vi.fn(async () => true),
    };

    // `importScripts` and `firebase` are top-level in the template. The
    // committed template has an EMPTY firebase config, so `hasFirebaseConfig`
    // is false and neither `initializeApp` nor `messaging` is reached.
    const importScripts = vi.fn();
    const firebase = { initializeApp: vi.fn(), messaging: vi.fn() };
    const fetchStub = vi.fn(async () => new Response('', { status: 200 }));

    // Bare identifiers in the template resolve to these parameters.
    new Function(
        'self', 'caches', 'importScripts', 'firebase', 'fetch', 'console',
        source,
    )(self, caches, importScripts, firebase, fetchStub, console);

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
