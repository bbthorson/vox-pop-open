import { useEffect } from 'react';
import { resolveBase } from '@vox-pop/bff-client/client';

/**
 * The audience-reach beacon — `specs/prompt-reach-analytics.md` § 5.2.
 *
 * Tells the BFF that a human actually looked at a prompt, so the creator's
 * performance panel has a denominator for its reply count and can distinguish
 * "the prompt is bad" from "nobody saw it".
 *
 * ## Why this is client-side at all
 *
 * `/@handle/:promptId` renders on a Worker and already fetches the prompt from
 * the BFF, so counting server-side would need none of this file. It is the
 * wrong seam: the page, the OG card renderer (`og/[handle]/[promptId].png.ts`)
 * and the oEmbed endpoint (`api/oembed.ts`) all fetch the same prompt, so one
 * Slack or Twitter unfurl is up to three "views" and zero humans — on the
 * product's primary distribution surface.
 *
 * Counting here inverts that: crawlers do not run JS, so they exclude
 * themselves for free. Everything below exists to hold that property against
 * the other ways a "view" can be counted that nobody performed.
 */

/** Per-tab, per-prompt guard. Deliberately `sessionStorage`, see `markSeen`. */
const SESSION_KEY_PREFIX = 'vp.reach.v1.';

/**
 * Has this tab already counted this prompt?
 *
 * `sessionStorage`, not `localStorage`: a view is a per-visit fact, so a person
 * who comes back tomorrow should count again, and one who refreshes or hits
 * back should not. Scoped per prompt id so browsing several prompts in a
 * creator's list counts each once.
 *
 * Every access is wrapped: Safari private mode throws on `sessionStorage` even
 * to read it, and a thrown analytics beacon must never take a prompt page down.
 * On a throw we return "not seen" and let the beacon fire — over-counting by a
 * refresh is a far smaller error than a blank page.
 */
function alreadySeen(promptId: string): boolean {
    try {
        return sessionStorage.getItem(SESSION_KEY_PREFIX + promptId) !== null;
    } catch {
        return false;
    }
}

function markSeen(promptId: string): void {
    try {
        sessionStorage.setItem(SESSION_KEY_PREFIX + promptId, '1');
    } catch {
        // Ignored — see `alreadySeen`.
    }
}

/** `requestIdleCallback` where it exists, a macrotask where it does not (Safari). */
function whenIdle(fn: () => void): () => void {
    const ric = (globalThis as { requestIdleCallback?: (cb: () => void) => number })
        .requestIdleCallback;
    if (typeof ric === 'function') {
        const handle = ric(fn);
        return () => {
            (globalThis as { cancelIdleCallback?: (h: number) => void }).cancelIdleCallback?.(handle);
        };
    }
    const timer = setTimeout(fn, 1_000);
    return () => clearTimeout(timer);
}

/**
 * Fire one reach event. Never throws, never rejects.
 *
 * `keepalive` rather than `navigator.sendBeacon`: the request needs a JSON
 * content type, which is not CORS-safelisted, so it takes a preflight — and
 * `sendBeacon` handles preflighted cross-origin requests inconsistently, failing
 * silently when it does not. `fetch` with `keepalive` gives the same
 * survives-the-navigation property with ordinary, debuggable CORS.
 */
export function sendReach(promptId: string, kind: 'view' | 'listen'): void {
    // Already carries the `/api/v1` prefix, and falls back to a same-origin
    // relative base when `NEXT_PUBLIC_VOXPOP_API_BASE_URL` is unset — which is
    // what `npm run dev:stack` relies on.
    try {
        void fetch(`${resolveBase()}/reach`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ promptId, kind }),
            keepalive: true,
            // No credentials: this endpoint is anonymous by design and sending
            // the responder's session cookie to it would be a needless widening.
            credentials: 'omit',
        }).catch(() => {
            // A rejected request costs one count. It must never reach the user.
        });
    } catch {
        // `.catch()` does not cover a SYNCHRONOUS throw — no `fetch` at all, or
        // one that rejects the init object. Rare, but the whole point of a
        // beacon is that it cannot break the page it is measuring.
    }
}

/**
 * Count one view of `promptId`, once per tab.
 *
 * The three conditions, each closing a way to count a view nobody performed:
 *
 *  - **idle, not on mount** — hydration is not a view, and firing during it puts
 *    a network request on the critical path of a page whose whole job is to load
 *    fast on a phone.
 *  - **visible** — a prerendered or prefetched page hydrates in the background
 *    with `visibilityState === 'hidden'`. Chrome and Safari both do this for
 *    likely navigations, so without this check a link the user never followed
 *    counts as a view. If it is hidden we wait rather than give up: a real
 *    navigation to a prerendered page fires `visibilitychange`, and that IS the
 *    view.
 *  - **once per tab** — a refresh or a back-navigation is the same visit.
 */
export function useReachBeacon(promptId: string | undefined): void {
    useEffect(() => {
        if (!promptId || alreadySeen(promptId)) return;

        let done = false;
        const fire = () => {
            if (done || alreadySeen(promptId)) return;
            done = true;
            markSeen(promptId);
            sendReach(promptId, 'view');
        };

        let cancelIdle: (() => void) | undefined;
        const onVisible = () => {
            if (document.visibilityState !== 'visible') return;
            document.removeEventListener('visibilitychange', onVisible);
            cancelIdle = whenIdle(fire);
        };

        if (document.visibilityState === 'visible') {
            cancelIdle = whenIdle(fire);
        } else {
            document.addEventListener('visibilitychange', onVisible);
        }

        return () => {
            document.removeEventListener('visibilitychange', onVisible);
            cancelIdle?.();
        };
    }, [promptId]);
}
