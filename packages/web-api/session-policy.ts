import { decodeJwt } from 'jose';
import { SESSION_REFRESH_THRESHOLD_SECONDS } from './constants';

/**
 * The single answer to "is this browser's session usable, and what should we do
 * about it?"
 *
 * ## Why this is one pure function rather than a check at each gate
 *
 * apps/web asks that question in three places — middleware before a protected
 * render, the RSC gate inside it, and the login page deciding whether an
 * arriving visitor is already signed in. When each place answered it from
 * whichever credential it happened to have, they could disagree, and a
 * disagreement between the login page and the dashboard is not a wrong answer,
 * it is an **infinite redirect loop**: `/` decides you are signed out and sends
 * you to `/login`, `/login` decides you are signed in and sends you to `/`,
 * forever, with no iteration counter anywhere in the cycle.
 *
 * That is not hypothetical — it was the shipped behaviour. `/` gated on the
 * 15-minute `__session` JWT while `/login` gated on `vp_browser_token`, whose
 * server-side record lives **30 days**. Any state where the browser token
 * outlived the refresh chain looped until the user cleared their cookies by
 * hand. Nothing self-healed, because neither side ever invalidated the
 * credential the other side was trusting.
 *
 * So the policy lives here, once, as a pure function over the cookie triple.
 * Consumers apply the decision; they do not re-derive it. Keeping it pure (no
 * `NextRequest`, no I/O, no clock injection beyond the JWT's own `exp`) is what
 * lets the exhaustive table in `session-policy.test.ts` stand in for testing
 * every gate separately.
 *
 * ## Scope
 *
 * This decides *renewal and sign-out*, not authorisation. Nothing here grants
 * access: the RSC gate still verifies the JWT signature (`requireSession`), and
 * the BFF still verifies every credential it is presented. A forged `exp` buys
 * an attacker a refresh attempt with a refresh token they do not have.
 */

/**
 * The three login cookies, already read out of wherever they live. Undefined
 * means absent — an empty string is treated the same way, since that is what a
 * cleared cookie looks like on the way back in.
 */
export interface SessionCookies {
    /** `__session` — the Ed25519 session JWT. */
    sessionJwt?: string;
    /** `vp_refresh` — the opaque, rotating refresh token. */
    refreshToken?: string;
    /** `vp_browser_token` — the readable `vps_` bearer the browser attaches. */
    browserToken?: string;
}

export type SessionDecision =
    /** Usable as-is. Render it. */
    | { action: 'pass' }
    /**
     * Renewable. `refreshToken` is carried on the decision so the caller does
     * not have to re-read (and re-null-check) the cookie the policy already
     * proved is there.
     */
    | { action: 'refresh'; refreshToken: string; mintBrowserSession: boolean }
    /**
     * Dead, and not renewable. The caller MUST clear all three cookies — not
     * just the one it happens to gate on. Leaving any of them behind is exactly
     * how the loop above survived.
     */
    | { action: 'sign-out' };

/**
 * Seconds until the session JWT expires, or null when it carries no usable
 * expiry (absent, undecodable, or no numeric `exp`).
 *
 * `decodeJwt` does NOT verify the signature, and that is correct here: the only
 * decision riding on this value is whether to *attempt* a refresh, and the
 * refresh itself is authorised by the opaque refresh token, not by anything in
 * this payload. Every path that grants access verifies properly.
 */
export function secondsUntilExpiry(sessionJwt: string): number | null {
    try {
        const { exp } = decodeJwt(sessionJwt);
        if (typeof exp !== 'number') return null;
        return exp - Math.floor(Date.now() / 1000);
    } catch {
        // Not a decodable JWT — treat as unusable so the refresh path replaces it.
        return null;
    }
}

/**
 * Decide what to do with the credentials this browser presented.
 *
 * The order of the branches is the policy:
 *
 *  1. **A live JWT with room to spare, and a browser token to match** — pass.
 *     Both halves are required. A JWT alone leaves RSC fully authenticated
 *     while every browser `authenticatedApi` call goes out anonymous, and
 *     half-signed-in is worse than signed-out because nothing in the UI
 *     announces it.
 *
 *  2. **A refresh token** — refresh, whatever the JWT looks like. This covers
 *     expired, near-expiry, corrupt, and absent alike, plus the fresh-JWT case
 *     where only the browser token went missing (hence `mintBrowserSession`,
 *     which is opt-in because minting writes a session record and orphans the
 *     previous one for its full 30 days).
 *
 *  3. **No way to renew, but the JWT has not expired yet** — pass, and let the
 *     user have the minutes that are left rather than interrupting them.
 *
 *  4. **Otherwise** — sign out. This is the branch that used to be missing: an
 *     expired JWT with no refresh token used to fall through to "pass", because
 *     the check upstream tested cookie *presence* and the `__session` cookie
 *     carries a 5-day `maxAge` around a 15-minute token. Every such request
 *     rendered, failed verification, and redirected to `/login` — which bounced
 *     it straight back.
 */
export function decideSession(cookies: SessionCookies): SessionDecision {
    const sessionJwt = cookies.sessionJwt || undefined;
    const refreshToken = cookies.refreshToken || undefined;
    const browserToken = cookies.browserToken || undefined;

    const remaining = sessionJwt ? secondsUntilExpiry(sessionJwt) : null;
    const comfortablyLive = remaining !== null && remaining > SESSION_REFRESH_THRESHOLD_SECONDS;

    if (comfortablyLive && browserToken) return { action: 'pass' };

    if (refreshToken) {
        return { action: 'refresh', refreshToken, mintBrowserSession: !browserToken };
    }

    if (remaining !== null && remaining > 0) return { action: 'pass' };

    return { action: 'sign-out' };
}

/**
 * Is there anything to clear? Lets a caller skip a pointless `Set-Cookie`
 * triple on the overwhelmingly common case of a genuinely signed-out visitor
 * arriving at `/login`.
 */
export function hasAnyLoginCookie(cookies: SessionCookies): boolean {
    return Boolean(cookies.sessionJwt || cookies.refreshToken || cookies.browserToken);
}
