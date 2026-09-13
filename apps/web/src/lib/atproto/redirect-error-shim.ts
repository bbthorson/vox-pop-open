/**
 * `redirect: 'error'` compatibility shim for workerd (Cloudflare Workers).
 *
 * ## Why this exists
 *
 * The AT Protocol OAuth stack fetches with `redirect: 'error'` — in
 * `@atproto/oauth-client`'s `fetchMetadata` and `@atproto-labs/handle-resolver`'s
 * XRPC resolver — and `@atproto-labs/fetch` *requires* callers to pass either
 * `'error'` or `'manual'` explicitly, treating the absence as a bug. That is
 * deliberate SSRF hardening on their side: a redirect during identity
 * resolution is a redirect to an attacker-chosen host.
 *
 * workerd does not implement `redirect: 'error'`. It only has `'manual'`
 * ("return the 3xx without following"), and it rejects `'error'`
 * **at `new Request()` construction** — not at fetch time. That timing is the
 * whole reason this is a global patch rather than something tidier:
 * `NodeOAuthClient` accepts an injectable `fetch`, but the throw happens while
 * the Request is being built, before any injected fetch is reached. There is no
 * seam except the constructor itself.
 *
 * ## What it does
 *
 * Maps `'error'` → `'manual'` at construction, remembers which Requests asked
 * for the strict behaviour in a `WeakSet`, and restores the rejecting semantics
 * at fetch time by throwing on a 3xx. The SSRF protection is preserved, not
 * downgraded — a redirect still fails the request. Callers who genuinely want
 * `'manual'` (and want to inspect the 3xx) are untouched, because only requests
 * that explicitly asked for `'error'` are in the set.
 *
 * ## Why it is safe on Node
 *
 * It feature-detects and **no-ops entirely where `redirect: 'error'` already
 * works** — a plain Node host leaves `globalThis.fetch` untouched, which is why
 * this could ship well ahead of the hosting change it was written for.
 *
 * ⚠️ **That change has happened: this patch now engages in production.**
 * `apps/web` is served by the `vox-pop-inbox` Worker (Phase 6 decommission,
 * 2026-08-15), and workerd is exactly the runtime that would otherwise throw.
 * The dormant case is now only Node — local dev and the test suite. Treat the
 * wrapper as live code on the request path, not as insurance.
 *
 * Scope note: when it does engage it wraps *every* `fetch` in the isolate, so
 * keep the wrapper cheap and side-effect-free for the common path. Requests
 * that did not ask for `'error'` take one WeakSet lookup and are passed
 * straight through.
 */

/** Module-level so a second `register()` (dev HMR, test re-import) is a no-op. */
let installed = false;

/**
 * Install the shim if — and only if — the runtime needs it.
 *
 * @returns `true` if the shim is active (either just installed, or already
 * installed by an earlier call), `false` if the runtime supports
 * `redirect: 'error'` natively and nothing was changed.
 */
export function installRedirectErrorShim(): boolean {
    if (installed) return true;

    try {
        // Constructing a Request performs no I/O, so the URL is never contacted.
        new Request('https://redirect-error-probe.invalid/', {
            redirect: 'error' as RequestRedirect,
        });
        // Supported natively (Node / App Hosting) — leave the globals alone.
        return false;
    } catch {
        // workerd — fall through and patch.
    }

    const NativeRequest = globalThis.Request;
    const nativeFetch = globalThis.fetch;

    /** Requests whose author asked for `redirect: 'error'`. */
    const strict = new WeakSet<Request>();

    class PatchedRequest extends NativeRequest {
        constructor(input: RequestInfo | URL, init?: RequestInit) {
            let wanted = false;
            if (init?.redirect === 'error') {
                wanted = true;
                init = { ...init, redirect: 'manual' };
            } else if (
                init?.redirect == null &&
                input instanceof NativeRequest &&
                strict.has(input)
            ) {
                // Cloning a strict Request (which `@atproto-labs/fetch`'s
                // `asRequest` does on every transform) must carry the intent
                // forward, or the enforcement below silently stops applying.
                wanted = true;
            }
            super(input as RequestInfo, init);
            if (wanted) strict.add(this as unknown as Request);
        }
    }

    globalThis.Request = PatchedRequest as unknown as typeof Request;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        let enforce = false;
        if (init?.redirect === 'error') {
            enforce = true;
            init = { ...init, redirect: 'manual' };
        } else if (input instanceof NativeRequest && strict.has(input)) {
            enforce = true;
        }

        const res = await nativeFetch(input as RequestInfo, init);

        if (enforce && res.status >= 300 && res.status < 400) {
            // Match what `redirect: 'error'` would have done: fail, don't
            // expose the 3xx. Cancelling the body avoids leaking the stream.
            res.body?.cancel?.().catch(() => undefined);
            throw new TypeError(
                `Redirect not allowed (status ${res.status}) — request specified redirect: 'error'`,
            );
        }
        return res;
    }) as typeof fetch;

    installed = true;
    return true;
}

/** Test-only: forget that the shim ran so a fresh install can be exercised. */
export function __resetRedirectErrorShimForTests(): void {
    installed = false;
}
