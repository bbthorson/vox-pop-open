import {
    REFRESH_COOKIE_NAME,
    SESSION_COOKIE_NAME,
    SESSION_DURATION_SECONDS,
} from '@vox-pop/web-api/constants';
import type { NextResponse } from 'next/server';

/**
 * Complete a login **entirely on the server**, given a uid the caller has
 * already authenticated.
 *
 * ## How this got so short
 *
 * Before identity phase 1 the sequence was split across a redirect: the server
 * minted a Firebase custom token, and `/complete-atproto-login` ran
 * `signInWithCustomToken` in the browser so the Firebase client SDK could
 * produce an ID token and post it back to `/api/v1/auth/session`. Phase 1 moved
 * that exchange server-side over Identity Toolkit's REST API — same three
 * steps, no browser.
 *
 * Phase 2 removed the steps themselves. The BFF now signs its own session JWT
 * (`lib/auth/session-jwt.ts`), so there is no ID token to obtain and nothing to
 * exchange: a uid goes in, credentials come out. Gone with it are the custom
 * token, the Identity Toolkit round trip, the dedicated unrestricted API key it
 * needed, and the `iam.serviceAccounts.signBlob` grant behind `createCustomToken`.
 *
 * ## Three credentials, split by where each is presented
 *
 * See `specs/auth-architecture.md`.
 *
 *   - **session JWT** (`__session`, HttpOnly) — signed, 15-minute TTL, verified
 *     offline by RSC on every gated render. Short-lived because offline
 *     verification consults no revocation list, so the TTL *is* the revocation
 *     window.
 *   - **refresh token** (`vp_refresh`, HttpOnly) — opaque, 5 days, spent by
 *     middleware to replace the above. Never sent to an API; it buys
 *     credentials, it is not one.
 *   - **browser token** (`vp_browser_token`, readable) — the opaque `vps_`
 *     bearer `authenticatedApi` attaches. JS-readable by necessity, which puts
 *     its exposure on a par with the `localStorage` copy apps/public keeps.
 *
 * All three are handed over in cookies rather than the URL, so none lands in
 * browser history, a Referer header, or a server access log.
 *
 * ## This module must stay Edge-compatible
 *
 * `middleware.ts` imports it to refresh the session, and Next.js middleware
 * runs on the Edge runtime. That rules out `@vox-pop/web-api/logger` (pino
 * needs Node), `next/headers`, and anything reaching for `node:*` — hence the
 * bare `console` calls below, which are otherwise against house style. Node
 * middleware is stable as of Next 15.5 and would lift the restriction, but
 * paying a Node cold start on every navigation to get structured logs on a
 * once-per-15-minutes code path is a bad trade.
 */

const SYSTEM_CALL_TIMEOUT_MS = 5_000;

/**
 * Name of the readable handoff cookie. Distinct from `SESSION_COOKIE_NAME`
 * (`__session`), which stays HttpOnly and is a different credential entirely —
 * conflating the two is exactly the mistake this split exists to prevent.
 */
export const BROWSER_TOKEN_COOKIE_NAME = 'vp_browser_token';

export class ServerLoginError extends Error {
    /** Short, non-sensitive tag suitable for a `?error=` query param. */
    readonly reason: string;

    constructor(reason: string, message: string) {
        super(message);
        this.name = 'ServerLoginError';
        this.reason = reason;
    }
}

function systemCallConfig(): { base: string; systemToken: string } {
    const base = process.env.VOXPOP_API_BASE_URL;
    const systemToken = process.env.SYSTEM_AUTH_TOKEN;
    if (!base || !systemToken) {
        throw new ServerLoginError(
            'misconfig',
            'VOXPOP_API_BASE_URL or SYSTEM_AUTH_TOKEN not configured',
        );
    }
    return { base: base.replace(/\/$/, ''), systemToken };
}

async function systemPost<T>(path: string, body: unknown, reason: string): Promise<T> {
    const { base, systemToken } = systemCallConfig();

    let res: Response;
    try {
        res = await fetch(`${base}${path}`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${systemToken}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(SYSTEM_CALL_TIMEOUT_MS),
        });
    } catch (err) {
        console.error('[auth] system call transport failed', { path, err });
        throw new ServerLoginError(reason, `${path} unreachable`);
    }

    if (!res.ok) {
        const text = await res.text().catch(() => '');
        console.error('[auth] system call rejected', { path, status: res.status, body: text });
        throw new ServerLoginError(reason, `${path} returned ${res.status}`);
    }

    const json = (await res.json().catch(() => null)) as { data?: T } | null;
    if (!json?.data) {
        throw new ServerLoginError(reason, `${path} returned a malformed envelope`);
    }
    return json.data;
}

export interface ServerLoginCredentials {
    sessionJwt: string;
    refreshToken: string;
    browserToken: string;
}

/** Wire shape of `POST /api/v1/system/auth/session` and its refresh sibling. */
export interface SessionPair {
    sessionJwt: string;
    sessionExpiresAt: string;
    refreshToken: string;
    refreshExpiresAt: string;
    /** Only when the refresh explicitly asked for one — see `refreshServerSession`. */
    browserToken?: string;
    browserExpiresAt?: string;
}

/**
 * uid → (session JWT, refresh token, opaque browser token).
 *
 * `uid` is passed in rather than derived here: the BFF already knows it (it
 * created or found the user during the AT Protocol sign-in), and re-deriving an
 * identity we were handed is how unverified-payload parsing creeps back in —
 * the exact bug `otp-sessions.ts` documents.
 *
 * The two calls are sequential rather than concurrent only because a failure in
 * the first should not leave an orphaned browser session behind; both are cheap.
 */
export async function completeServerLogin(uid: string): Promise<ServerLoginCredentials> {
    const pair = await systemPost<SessionPair>(
        '/api/v1/system/auth/session',
        { uid },
        'session_mint_failed',
    );

    const { token: browserToken } = await systemPost<{ token: string }>(
        '/api/v1/system/auth/browser-session',
        { uid },
        'browser_session_failed',
    );

    return {
        sessionJwt: pair.sessionJwt,
        refreshToken: pair.refreshToken,
        browserToken,
    };
}

/**
 * Spend a refresh token for a fresh pair. Returns null when the token is
 * rejected — expired, unknown, or replayed.
 *
 * Null rather than throwing because every caller (middleware) treats all three
 * the same way: clear the cookies and let the request fall through to the
 * signed-out path. The BFF distinguishes them in its own logs, where the
 * `reused` case is a security event; here it is just an ended session.
 *
 * `mintBrowserSession` asks for a replacement opaque browser token in the same
 * round trip. Set it only when that cookie is actually gone: minting is a
 * Firestore write, and the token it replaces would otherwise sit orphaned for
 * its full 30 days.
 */
export async function refreshServerSession(
    refreshToken: string,
    options: { mintBrowserSession?: boolean } = {},
): Promise<SessionPair | null> {
    try {
        return await systemPost<SessionPair>(
            '/api/v1/system/auth/session/refresh',
            { refreshToken, mintBrowserSession: options.mintBrowserSession ?? false },
            'refresh_failed',
        );
    } catch (err) {
        console.info('[auth] session refresh rejected', err);
        return null;
    }
}

/**
 * Revoke a refresh token's whole family (sign-out). Best-effort: a failure here
 * must never strand the user signed in on this device, and the cookies go
 * regardless.
 */
export async function revokeServerSession(refreshToken: string): Promise<void> {
    try {
        await systemPost('/api/v1/system/auth/session/revoke', { refreshToken }, 'revoke_failed');
    } catch (err) {
        console.warn('[auth] session revoke failed; clearing cookies anyway', err);
    }
}

/**
 * Cookie options shared by all three credentials.
 *
 * `secure` follows the request's own protocol rather than `NODE_ENV`: local dev
 * and LAN testing run over plain HTTP, and a `Secure` cookie there is silently
 * dropped — which presents as a login that "succeeds" and bounces straight back
 * to /login.
 *
 * `sameSite: 'lax'` is required, not merely chosen: the AT Protocol callback
 * arrives as a top-level cross-site redirect from the user's PDS, and `strict`
 * would withhold the cookies on exactly that navigation.
 */
function cookieOptions(isSecure: boolean) {
    return {
        maxAge: SESSION_DURATION_SECONDS,
        secure: isSecure,
        path: '/',
        sameSite: 'lax' as const,
    };
}

/**
 * Attach all three credentials to a response.
 *
 * The `__session` cookie's `maxAge` is the refresh token's 5 days, not the
 * JWT's 15 minutes. That is deliberate: the cookie is transport, and the JWT's
 * signed `exp` is the authority. Letting the cookie outlive the token is what
 * allows middleware to see a just-expired credential and refresh it in place,
 * instead of finding no cookie at all and bouncing an active user to /login.
 */
export function attachLoginCookies(
    response: NextResponse,
    credentials: ServerLoginCredentials,
    isSecure: boolean,
): NextResponse {
    const opts = cookieOptions(isSecure);

    response.cookies.set(SESSION_COOKIE_NAME, credentials.sessionJwt, {
        ...opts,
        httpOnly: true,
    });

    response.cookies.set(REFRESH_COOKIE_NAME, credentials.refreshToken, {
        ...opts,
        httpOnly: true,
    });

    response.cookies.set(BROWSER_TOKEN_COOKIE_NAME, credentials.browserToken, {
        ...opts,
        // Readable by design — the browser attaches it as a Bearer header.
        httpOnly: false,
    });

    return response;
}

/**
 * Refresh the credentials on an in-flight response.
 *
 * ## Why the browser token is rewritten too
 *
 * It used to be left alone, on the reasoning that the BFF resolves it by record
 * lookup so it never goes stale the way a signed token does. That was true of
 * the *token* and false of the *cookie*: every `maxAge` here is 5 days, and
 * only the two HttpOnly cookies were being re-set. A creator using the app
 * daily therefore had `__session` and `vp_refresh` slide forward indefinitely
 * while `vp_browser_token` kept its original login+5d expiry and simply
 * vanished — leaving RSC fully authenticated and every browser
 * `authenticatedApi` call anonymous. Half-signed-in is worse than signed-out,
 * because nothing in the UI announces it.
 *
 * So the value is carried forward on each refresh, which costs nothing: same
 * token, new expiry. `pair.browserToken` is set only when middleware found the
 * cookie already gone and asked the BFF to mint a replacement, which is what
 * recovers the case where the underlying 30-day record outlived its usefulness
 * or the client dropped the cookie after a 401.
 */
export function attachRefreshedCookies(
    response: NextResponse,
    pair: SessionPair,
    isSecure: boolean,
    currentBrowserToken?: string,
): NextResponse {
    const opts = cookieOptions(isSecure);

    response.cookies.set(SESSION_COOKIE_NAME, pair.sessionJwt, { ...opts, httpOnly: true });
    response.cookies.set(REFRESH_COOKIE_NAME, pair.refreshToken, { ...opts, httpOnly: true });

    const browserToken = pair.browserToken ?? currentBrowserToken;
    if (browserToken) {
        response.cookies.set(BROWSER_TOKEN_COOKIE_NAME, browserToken, {
            ...opts,
            httpOnly: false,
        });
    }

    return response;
}

/** Clear every login cookie. Used on sign-out and on a rejected refresh. */
export function clearLoginCookies(response: NextResponse): NextResponse {
    response.cookies.delete(SESSION_COOKIE_NAME);
    response.cookies.delete(REFRESH_COOKIE_NAME);
    response.cookies.delete(BROWSER_TOKEN_COOKIE_NAME);
    return response;
}
