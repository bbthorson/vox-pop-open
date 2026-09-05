import 'server-only';
import type { NextRequest, NextResponse } from 'next/server';

/**
 * Binding the AT Protocol OAuth callback to the browser that started it.
 *
 * ## What was missing
 *
 * The ceremony's `state` is opaque to the PDS — `@atproto/oauth-client-node`
 * keeps our payload server-side as `appState` and puts only a random key on the
 * wire — so the callback's `mode`, `uid` and `handle` are not attacker-supplied
 * in the usual sense. What was missing is the other half: nothing tied the
 * *completing* browser to the *initiating* one. Any browser that could reach
 * the callback URL with a valid authorization code completed the flow and
 * received the resulting cookies, or, in connect mode, wrote a Bluesky identity
 * onto the account named in the state.
 *
 * That is the login-CSRF shape: an attacker starts a ceremony with their own
 * Bluesky account, holds the callback URL, and gets a victim to visit it — the
 * victim's browser is then signed in as the attacker, and everything they
 * record afterwards lands in the attacker's inbox. It is the reason OAuth 2.0
 * requires `state` to be bound to the user agent (RFC 6749 § 10.12); we had the
 * parameter and not the binding.
 *
 * ## The binding
 *
 * At authorize we mint a random nonce, put it in the appState *and* set it as a
 * short-lived HttpOnly cookie. At callback the two must match. A browser that
 * did not start the ceremony has no cookie, so it cannot finish one.
 *
 * `SameSite=Lax`, not `Strict`: the callback arrives as a **top-level
 * cross-site redirect from the user's PDS**, and `Strict` withholds the cookie
 * on exactly that navigation — the same constraint the session cookies carry
 * (`server-login.ts` § cookieOptions). `Lax` still sends it there, which is
 * what we need, and the value proves nothing on its own: it is compared against
 * a server-side record, so having it is only useful to the browser that also
 * has the matching appState.
 *
 * HttpOnly because no client code reads it, and the ten-minute lifetime matches
 * the OAuth state store's own TTL — a nonce that outlived the state it is
 * checked against would be a cookie with nothing to prove.
 *
 * ## What is deliberately NOT covered
 *
 * apps/mobile. Its ceremony is started by a `fetch` from the app and completed
 * in an in-app browser, which are two different cookie jars, so a cookie
 * written at authorize is simply not present at callback. That flow has its own
 * binding of the same shape and better properties: a 32-byte `verifier` the app
 * generates, carries in the appState, and must present again to redeem the
 * handoff code (`system-atproto-handoff.ts`). One binding per flow, not two.
 */

/**
 * Deliberately not `__Host-` prefixed. The ceremony can start on the dashboard
 * origin and finish on the operator console's (`resolveAtprotoBaseUrl`), and a
 * `__Host-` cookie is locked to the exact origin that set it.
 */
export const ATPROTO_NONCE_COOKIE = 'vp_atproto_nonce';

/** Matches the OAuth state store's TTL — see the module note. */
export const ATPROTO_NONCE_MAX_AGE_SECONDS = 600;

/**
 * 32 bytes of CSPRNG, base64url. Same size as the mobile verifier, and for the
 * same reason: it has to be unguessable to something that can otherwise drive
 * the whole ceremony.
 */
export function createOAuthNonce(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    return Buffer.from(bytes).toString('base64url');
}

/**
 * Attach the nonce to an authorize response.
 *
 * `secure` follows the request's own protocol rather than `NODE_ENV`, for the
 * reason `server-login.ts` documents: local dev runs over plain HTTP, where a
 * `Secure` cookie is silently dropped — which would present as every local
 * login failing the nonce check with no cookie to explain it.
 */
export function attachOAuthNonce(res: NextResponse, nonce: string, isSecure: boolean): void {
    res.cookies.set(ATPROTO_NONCE_COOKIE, nonce, {
        httpOnly: true,
        sameSite: 'lax',
        secure: isSecure,
        path: '/',
        maxAge: ATPROTO_NONCE_MAX_AGE_SECONDS,
    });
}

/** The nonce this browser was given at authorize, if any. */
export function readOAuthNonce(req: NextRequest): string | undefined {
    return req.cookies.get(ATPROTO_NONCE_COOKIE)?.value;
}

/**
 * Retire the cookie once the ceremony ends, however it ends.
 *
 * Cleared on failure as well as success: a nonce left behind after a rejected
 * callback is a live credential for a ceremony nobody is going to finish, and
 * clearing it means a retry starts from a clean pair rather than reusing half
 * of the last one.
 */
export function clearOAuthNonce(res: NextResponse, isSecure: boolean): void {
    res.cookies.set(ATPROTO_NONCE_COOKIE, '', {
        httpOnly: true,
        sameSite: 'lax',
        secure: isSecure,
        path: '/',
        maxAge: 0,
    });
}

/**
 * Constant-time comparison of the cookie against the appState's copy.
 *
 * Both values are server-issued and one is secret, so a timing oracle here is a
 * stretch — but this is a secret comparison on an auth path and the cheap
 * version costs nothing.
 */
export function nonceMatches(cookieValue: string | undefined, stateValue: unknown): boolean {
    if (typeof stateValue !== 'string' || stateValue.length === 0) return false;
    if (typeof cookieValue !== 'string' || cookieValue.length === 0) return false;
    if (cookieValue.length !== stateValue.length) return false;

    let diff = 0;
    for (let i = 0; i < cookieValue.length; i++) {
        diff |= cookieValue.charCodeAt(i) ^ stateValue.charCodeAt(i);
    }
    return diff === 0;
}
