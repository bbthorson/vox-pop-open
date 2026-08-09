import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
    installRedirectErrorShim,
    __resetRedirectErrorShimForTests,
} from './redirect-error-shim';

/**
 * Two halves worth testing:
 *
 *  1. On a runtime that supports `redirect: 'error'` — Node, i.e. Firebase App
 *     Hosting, which is still the live host — the shim must do NOTHING. That is
 *     what makes it safe to ship ahead of any hosting change.
 *  2. On a runtime that rejects it at `new Request()` — workerd — it must both
 *     make construction work AND preserve the rejecting semantics, rather than
 *     quietly downgrading to `'manual'` and letting redirects through. That
 *     second half is the security-relevant one: this is SSRF hardening on the
 *     AT Proto identity-resolution path.
 *
 * workerd is simulated by subclassing the real `Request` to throw on
 * `redirect: 'error'`, which is exactly how workerd behaves.
 */

const RealRequest = globalThis.Request;
const realFetch = globalThis.fetch;

/** Stands in for workerd: rejects `redirect: 'error'` at construction. */
class WorkerdLikeRequest extends RealRequest {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
        if (init?.redirect === 'error') {
            throw new TypeError(
                'Invalid redirect value, must be one of "follow" or "manual"',
            );
        }
        super(input as RequestInfo, init);
    }
}

/**
 * Put a workerd-like runtime and a stubbed transport in place, THEN install.
 *
 * Order matters and is easy to get wrong: the shim captures `globalThis.fetch`
 * at install time and creates its `WeakSet` then, so a stub swapped in
 * afterwards is never called and a Request built before installing is not in
 * the set. Everything must be staged before `installRedirectErrorShim()`.
 */
function setupWorkerd(underlying = new Response(null, { status: 302 })) {
    globalThis.Request = WorkerdLikeRequest as unknown as typeof Request;
    globalThis.fetch = vi.fn(async () => underlying.clone()) as never;
    installRedirectErrorShim();
}

beforeEach(() => {
    __resetRedirectErrorShimForTests();
});

afterEach(() => {
    globalThis.Request = RealRequest;
    globalThis.fetch = realFetch;
    __resetRedirectErrorShimForTests();
    vi.restoreAllMocks();
});

describe('installRedirectErrorShim', () => {
    describe('on a runtime that supports redirect: "error" (Node / App Hosting)', () => {
        it('reports that it did not install', () => {
            expect(installRedirectErrorShim()).toBe(false);
        });

        it('leaves globalThis.Request and globalThis.fetch untouched', () => {
            installRedirectErrorShim();
            expect(globalThis.Request).toBe(RealRequest);
            expect(globalThis.fetch).toBe(realFetch);
        });
    });

    describe('on a runtime that rejects it (workerd)', () => {
        it('installs, and redirect: "error" then constructs', () => {
            globalThis.Request = WorkerdLikeRequest as unknown as typeof Request;
            expect(installRedirectErrorShim()).toBe(true);
            expect(
                () =>
                    new Request('https://example.com/', {
                        redirect: 'error' as RequestRedirect,
                    }),
            ).not.toThrow();
        });

        it('downgrades the wire value to "manual"', () => {
            setupWorkerd();
            const req = new Request('https://example.com/', {
                redirect: 'error' as RequestRedirect,
            });
            expect(req.redirect).toBe('manual');
        });

        it('still REJECTS on a redirect — semantics preserved, not downgraded', async () => {
            setupWorkerd(new Response(null, { status: 302 }));
            const req = new Request('https://example.com/', {
                redirect: 'error' as RequestRedirect,
            });
            await expect(globalThis.fetch(req)).rejects.toThrow(/Redirect not allowed/);
        });

        it('enforces when redirect: "error" is passed to fetch() directly', async () => {
            setupWorkerd(new Response(null, { status: 301 }));
            await expect(
                globalThis.fetch('https://example.com/', {
                    redirect: 'error' as RequestRedirect,
                }),
            ).rejects.toThrow(/Redirect not allowed/);
        });

        it('passes a non-redirect response straight through', async () => {
            setupWorkerd(new Response('ok', { status: 200 }));
            const req = new Request('https://example.com/', {
                redirect: 'error' as RequestRedirect,
            });
            const res = await globalThis.fetch(req);
            expect(res.status).toBe(200);
        });

        it('does not enforce on requests that never asked for "error"', async () => {
            setupWorkerd(new Response(null, { status: 302 }));
            // A caller who genuinely wants `manual` must still receive the 3xx.
            const req = new Request('https://example.com/', { redirect: 'manual' });
            const res = await globalThis.fetch(req);
            expect(res.status).toBe(302);
        });

        it('carries the strict intent through a clone', async () => {
            setupWorkerd(new Response(null, { status: 302 }));
            const original = new Request('https://example.com/', {
                redirect: 'error' as RequestRedirect,
            });
            // `@atproto-labs/fetch`'s `asRequest` re-wraps on every transform;
            // if intent were lost here, enforcement would silently stop.
            const cloned = new Request(original);
            await expect(globalThis.fetch(cloned)).rejects.toThrow(/Redirect not allowed/);
        });

        it('is idempotent — a second call does not double-wrap', () => {
            setupWorkerd();
            const patchedRequest = globalThis.Request;
            const patchedFetch = globalThis.fetch;
            expect(installRedirectErrorShim()).toBe(true);
            expect(globalThis.Request).toBe(patchedRequest);
            expect(globalThis.fetch).toBe(patchedFetch);
        });
    });
});
