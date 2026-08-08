import { SESSION_COOKIE_NAME, SESSION_DURATION_SECONDS } from '@vox-pop/web-api/constants';
import logger from '@vox-pop/web-api/logger';
import type { NextResponse } from 'next/server';
import { exchangeCustomTokenForIdToken } from './custom-token-exchange';

/**
 * Complete a login **entirely on the server**, given a Firebase custom token.
 *
 * Before identity phase 1 this sequence was split across a redirect: the server
 * minted a custom token, and `/complete-atproto-login` ran
 * `signInWithCustomToken` in the browser so the Firebase client SDK could
 * produce an ID token and post it back to `/api/v1/auth/session`. The browser
 * was never the point — it was just the only thing that could do the exchange.
 * Now the server does all three steps and the user lands signed in.
 *
 * Two credentials come out, because apps/web presents different things in
 * different places (see `specs/auth-architecture.md`):
 *
 *   - **session cookie** — HttpOnly, verified offline by RSC on every gated
 *     render. Unchanged in kind; still minted by the BFF from an ID token.
 *   - **browser token** — an opaque `vps_` bearer for `authenticatedApi`. This
 *     replaces the Firebase ID token, which only the client SDK could refresh.
 *
 * The browser token is handed over in a **readable** cookie rather than the
 * URL, so it never lands in browser history, a Referer header, or a server
 * access log. It is JS-readable by necessity — the browser has to attach it to
 * an Authorization header — which puts its exposure on a par with the
 * `localStorage` copy apps/public already keeps.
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
        logger.error({ err, path }, '[auth] system call transport failed');
        throw new ServerLoginError(reason, `${path} unreachable`);
    }

    if (!res.ok) {
        const text = await res.text().catch(() => '');
        logger.error({ status: res.status, body: text, path }, '[auth] system call rejected');
        throw new ServerLoginError(reason, `${path} returned ${res.status}`);
    }

    const json = (await res.json().catch(() => null)) as { data?: T } | null;
    if (!json?.data) {
        throw new ServerLoginError(reason, `${path} returned a malformed envelope`);
    }
    return json.data;
}

export interface ServerLoginCredentials {
    sessionCookie: string;
    browserToken: string;
}

/**
 * Custom token → ID token → (session cookie, opaque browser token).
 *
 * `uid` is passed separately rather than decoded from the token here: the BFF
 * already knows it (it created or found the user), and decoding a JWT locally
 * just to read a claim we were handed is how unverified-payload parsing creeps
 * back in — the exact bug `otp-sessions.ts` documents.
 */
export async function completeServerLogin(
    customToken: string,
    uid: string,
): Promise<ServerLoginCredentials> {
    const idToken = await exchangeCustomTokenForIdToken(customToken);

    const { sessionCookie } = await systemPost<{ sessionCookie: string }>(
        '/api/v1/system/auth/mint-session-cookie',
        { idToken, expiresInMs: SESSION_DURATION_SECONDS * 1000 },
        'mint_failed',
    );

    const { token: browserToken } = await systemPost<{ token: string }>(
        '/api/v1/system/auth/browser-session',
        { uid },
        'browser_session_failed',
    );

    return { sessionCookie, browserToken };
}

/**
 * Attach both credentials to a redirect response.
 *
 * `secure` follows the request's own protocol rather than `NODE_ENV`: local
 * dev and LAN testing run over plain HTTP, and a `Secure` cookie there is
 * silently dropped — which presents as a login that "succeeds" and bounces
 * straight back to /login.
 */
export function attachLoginCookies(
    response: NextResponse,
    credentials: ServerLoginCredentials,
    isSecure: boolean,
): NextResponse {
    response.cookies.set(SESSION_COOKIE_NAME, credentials.sessionCookie, {
        maxAge: SESSION_DURATION_SECONDS,
        httpOnly: true,
        secure: isSecure,
        path: '/',
        sameSite: 'lax',
    });

    response.cookies.set(BROWSER_TOKEN_COOKIE_NAME, credentials.browserToken, {
        maxAge: SESSION_DURATION_SECONDS,
        // Readable by design — the browser attaches it as a Bearer header.
        httpOnly: false,
        secure: isSecure,
        path: '/',
        sameSite: 'lax',
    });

    return response;
}
