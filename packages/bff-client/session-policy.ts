import { decodeJwt } from 'jose/jwt/decode';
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
 * So the policy lives here, once, as a pure function over the cookie pair.
 * Consumers apply the decision; they do not re-derive it. Keeping it pure (no
 * `NextRequest`, no I/O, no clock injection beyond the JWT's own `exp`) is what
 * lets the exhaustive table in `session-policy.test.ts` stand in for testing
 * every gate separately.
 *
 * Credential-collapse phase 4 removed the third cookie this took: the readable
 * `vp_browser_token`. Note what that does and does not fix — one credential
 * means the gates can no longer disagree about *which* credential to trust, and
 * this function is still what stops them disagreeing about what a given one
 * means.
 *
 * ## Scope
 *
 * This decides *renewal and sign-out*, not authorisation. Nothing here grants
 * access: the RSC gate still verifies the JWT signature (`requireSession`), and
 * the BFF still verifies every credential it is presented. A forged `exp` buys
 * an attacker a refresh attempt with a refresh token they do not have.
 */

/**
 * The two login cookies, already read out of wherever they live. Undefined
 * means absent — an empty string is treated the same way, since that is what a
 * cleared cookie looks like on the way back in.
 */
export interface SessionCookies {
    /** `__session` — the Ed25519 session JWT. Readable; see `SESSION_COOKIE_NAME`. */
    sessionJwt?: string;
    /** `vp_refresh` — the opaque, rotating refresh token. HttpOnly. */
    refreshToken?: string;
}

export type SessionDecision =
    /** Usable as-is. Render it. */
    | { action: 'pass' }
    /**
     * Renewable. `refreshToken` is carried on the decision so the caller does
     * not have to re-read (and re-null-check) the cookie the policy already
     * proved is there.
     */
    | { action: 'refresh'; refreshToken: string }
    /**
     * Dead, and not renewable. The caller MUST clear **both** cookies — not just
     * the one it happens to gate on. Leaving either behind is how the loop above
     * survived; that was three cookies then and is two now, and the requirement
     * did not get weaker for being smaller.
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
 *  1. **A live JWT with room to spare** — pass.
 *
 *     This branch used to require a second cookie to match, because RSC and the
 *     browser read different ones and a JWT alone meant RSC fully authenticated
 *     while every `authenticatedApi` call went out anonymous — half-signed-in,
 *     which is worse than signed-out because nothing in the UI announces it.
 *     Phase 4 made that state unrepresentable rather than merely checked for.
 *
 *  2. **A refresh token** — refresh, whatever the JWT looks like. This covers
 *     expired, near-expiry, corrupt, and absent alike.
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

    const remaining = sessionJwt ? secondsUntilExpiry(sessionJwt) : null;
    const comfortablyLive = remaining !== null && remaining > SESSION_REFRESH_THRESHOLD_SECONDS;

    if (comfortablyLive) return { action: 'pass' };

    if (refreshToken) {
        return { action: 'refresh', refreshToken };
    }

    if (remaining !== null && remaining > 0) return { action: 'pass' };

    return { action: 'sign-out' };
}

/**
 * Is there anything to clear? Lets a caller skip a pointless `Set-Cookie` pair
 * on the overwhelmingly common case of a genuinely signed-out visitor arriving
 * at `/login`.
 */
export function hasAnyLoginCookie(cookies: SessionCookies): boolean {
    return Boolean(cookies.sessionJwt || cookies.refreshToken);
}
