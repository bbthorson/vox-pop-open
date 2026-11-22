import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
    createAtprotoAuth,
    type AtprotoAuth,
    type AuthStore,
    type SignInErrorEvent,
    type SignInEvent,
} from '@bbthorson/atproto-cf-auth/server';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import logger from '@vox-pop/bff-client/logger';
import { resolveSystemAuthToken } from '@vox-pop/bff-client/system-auth-token';
import { adminOrigin } from '@/lib/admin-host';
import { resolveAtprotoBaseUrl } from './client';
import { attachLoginCookies, completeServerLogin, ServerLoginError } from '@/lib/auth/server-login';
import { signInWithAtprotoDid } from './mobile-handoff';
import {
    SIGNED_IN_ACCOUNT_COOKIE,
    SIGNED_IN_ACCOUNT_MAX_AGE_SECONDS,
    encodeSignedInAccount,
} from './recent-accounts';
import { isResponderReturnPath, responderRedirect, storeResponderHandoff } from './responder-handoff';

/**
 * AT Protocol sign-in for the browser flows, on `@bbthorson/atproto-cf-auth`.
 *
 * ## What it owns, and what it doesn't
 *
 * The library runs in **identity mode**: it proves which DID signed in and hands
 * it to {@link onSignIn}, which issues Vox Pop's own session exactly as before
 * (`signInWithAtprotoDid` → `completeServerLogin`). It sets no cookie of its own
 * and revokes the OAuth tokens as soon as the DID is verified: nothing here
 * calls a user's PDS, so there is nothing worth keeping.
 *
 * It serves `client-metadata.json` and the `/callback` path for both browser
 * flows: a creator signing in to the inbox (`mode: 'login'`), and a replier
 * signing in on the capture surface (`mode: 'login-responder'`).
 *
 * **apps/mobile is not on it yet.** Its flow still runs on
 * `@atproto/oauth-client-node` (`client.ts`) and returns to `/callback/mobile`,
 * which is why that path is listed in `callbackPaths` here: the client metadata
 * this library serves is the one document every flow is checked against, so it
 * must name the mobile redirect URI too.
 *
 * ## Storage
 *
 * apps/web has no database. In-flight sign-ins are kept through the BFF's
 * existing `/api/v1/system/atproto-state/:key` endpoint, which stores any JSON
 * value under a key for ten minutes: the library hands it opaque sealed strings,
 * so the BFF never sees an OAuth secret in the clear. Identity mode writes the
 * OAuth session only for the instant between token exchange and revocation, so
 * the ten-minute TTL covers that too.
 */

const STATE_ENDPOINT_PATH = '/api/v1/system/atproto-state';
const STORE_TIMEOUT_MS = 5_000;

/** The flows that start in a browser and come back to `/callback`. */
const FlowContextSchema = z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('login') }),
    z.object({
        mode: z.literal('login-responder'),
        verifier: z.string().min(32).max(512),
        returnTo: z.string().refine(isResponderReturnPath),
    }),
]);
export type AtprotoFlowContext = z.infer<typeof FlowContextSchema>;

function storeBase(): string {
    const base = process.env.VOXPOP_API_BASE_URL;
    if (!base) throw new Error('VOXPOP_API_BASE_URL must be set for AT Proto sign-in storage');
    return base.replace(/\/$/, '');
}

function systemAuthHeader(): { Authorization: string } {
    const token = resolveSystemAuthToken(['web']);
    if (!token) throw new Error('SYSTEM_AUTH_TOKEN_WEB must be set for AT Proto sign-in storage');
    return { Authorization: `Bearer ${token}` };
}

const StateEnvelopeSchema = z.object({ success: z.literal(true), data: z.object({ state: z.string() }) });

/**
 * The library's store, over the BFF. A failure throws: the library turns that
 * into `authorize_failed` or `callback_failed`, and the person signs in again.
 */
export function bffAuthStore(): AuthStore {
    const url = (key: string) => `${storeBase()}${STATE_ENDPOINT_PATH}/${encodeURIComponent(key)}`;
    const call = async (key: string, init: RequestInit, what: string): Promise<Response> => {
        const res = await fetch(url(key), { ...init, signal: AbortSignal.timeout(STORE_TIMEOUT_MS) });
        if (!res.ok && !(init.method === 'GET' && res.status === 404)) {
            const body = await res.text().catch(() => '');
            logger.error({ status: res.status, body }, `[atproto] store ${what} failed`);
            throw new Error(`AT Proto store ${what} failed: ${res.status}`);
        }
        return res;
    };
    return {
        async get(key) {
            const res = await call(key, { method: 'GET', headers: systemAuthHeader() }, 'GET');
            if (res.status === 404) return undefined;
            const parsed = StateEnvelopeSchema.safeParse(await res.json().catch(() => null));
            return parsed.success ? parsed.data.data.state : undefined;
        },
        async set(key, value) {
            // The BFF applies its own ten-minute TTL; see the module header.
            await call(
                key,
                {
                    method: 'PUT',
                    headers: { ...systemAuthHeader(), 'Content-Type': 'application/json' },
                    body: JSON.stringify({ state: value }),
                },
                'PUT',
            );
        },
        async delete(key) {
            await call(key, { method: 'DELETE', headers: systemAuthHeader() }, 'DELETE');
        },
    };
}

/** `/login?error=atproto_<reason>` on the origin the callback arrived on. */
function loginError(request: Request, reason: string): NextResponse {
    return NextResponse.redirect(new URL(`/login?error=atproto_${encodeURIComponent(reason)}`, request.url));
}

/** A completed sign-in: issue Vox Pop's session, or hand the replier a code. */
export async function onSignIn({ user, request, flow }: SignInEvent): Promise<Response> {
    const context = FlowContextSchema.safeParse(flow.context);
    if (!context.success) {
        logger.warn({ did: user.did }, '[AT Proto] callback with no recognized mode; refusing');
        return loginError(request, 'unknown_mode');
    }
    const handle = user.handle ?? '';

    if (context.data.mode === 'login-responder') {
        const { verifier, returnTo } = context.data;
        try {
            const result = await signInWithAtprotoDid(user.did, handle);
            if (!result.ok || !result.uid) return responderRedirect(returnTo, { atproto_error: 'signin_failed' });
            const stored = await storeResponderHandoff(result.uid, verifier);
            if (!stored.ok) return responderRedirect(returnTo, { atproto_error: 'signin_failed' });
            logger.info({ did: user.did }, '[AT Proto] responder sign-in: handoff code stored');
            return responderRedirect(returnTo, { atproto_code: stored.code });
        } catch (err) {
            logger.error({ err }, '[AT Proto] Responder sign-in failed unexpectedly');
            return responderRedirect(returnTo, { atproto_error: 'signin_failed' });
        }
    }

    // mode === 'login': a creator signing in to the inbox.
    try {
        const result = await signInWithAtprotoDid(user.did, handle);
        if (!result.ok || !result.uid) return loginError(request, result.reason ?? 'signin_failed');

        // The DID is NOT passed to the mint: `signInWithAtprotoDid` just wrote
        // it to the account, and the BFF reads it from there, so the admin
        // claim is a fact about the uid rather than a value this route asserted.
        const credentials = await completeServerLogin(result.uid);
        const isSecure = new URL(request.url).protocol === 'https:';
        const response = NextResponse.redirect(new URL('/', request.url));
        attachLoginCookies(response, credentials, isSecure);
        // Which account just signed in, for /login's one-tap card next time.
        // Not a credential: see `recent-accounts.ts`.
        response.cookies.set(
            SIGNED_IN_ACCOUNT_COOKIE,
            encodeSignedInAccount({ did: user.did, ...(user.handle ? { handle: user.handle } : {}) }),
            { maxAge: SIGNED_IN_ACCOUNT_MAX_AGE_SECONDS, path: '/', sameSite: 'lax', secure: isSecure, httpOnly: false },
        );
        logger.info({ did: user.did, uid: result.uid }, '[AT Proto] login completed server-side');
        return response;
    } catch (err) {
        const reason = err instanceof ServerLoginError ? err.reason : 'signin_failed';
        logger.error({ err, reason }, '[AT Proto] Login flow failed unexpectedly');
        return loginError(request, reason);
    }
}

/**
 * The library's error codes, in the `?error=atproto_*` vocabulary /login
 * already speaks (`BlueskyLoginWidget`'s `CALLBACK_ERROR_MESSAGES`).
 */
const LOGIN_ERROR_REASONS: Partial<Record<SignInErrorEvent['code'], string>> = {
    access_denied: 'access_denied',
    browser_mismatch: 'state_mismatch',
    callback_failed: 'callback_failed',
};

/** A callback that failed before {@link onSignIn}: send each flow back where it started. */
export function onSignInError({ code, cause, request, flow }: SignInErrorEvent): Response {
    if (cause) logger.warn({ err: cause, code }, '[AT Proto] callback failed');
    const context = FlowContextSchema.safeParse(flow?.context);
    if (context.success && context.data.mode === 'login-responder') {
        return responderRedirect(context.data.returnTo, {
            atproto_error: code === 'access_denied' ? 'access_denied' : 'signin_failed',
        });
    }
    return loginError(request, LOGIN_ERROR_REASONS[code] ?? 'callback_failed');
}

/** The origin the loopback development client registers its redirects on. */
const LOOPBACK_ORIGIN = 'http://127.0.0.1:3000';

/**
 * The request, as seen from the origin this ceremony runs as.
 *
 * The library names its OAuth client after the request's origin. Vox Pop pins
 * that instead: the dashboard's `APP_CONFIG.BASE_URL`, or the admin console's
 * origin when the request came in on `ADMIN_HOST` (`resolveAtprotoBaseUrl`), so
 * a request with any other `Host` can't conjure a third OAuth client out of
 * it. In development, `localhost` becomes the loopback IP, which is the only
 * host AT Protocol's development client may redirect to.
 *
 * The copy is a GET carrying the URL and headers, which is all the library
 * reads from it.
 */
export function canonicalRequest(req: Request): Request {
    const base = resolveAtprotoBaseUrl(req);
    const origin = /localhost|127\.0\.0\.1/.test(base) ? LOOPBACK_ORIGIN : new URL(base).origin;
    const url = new URL(req.url);
    if (url.origin === origin) return req;
    // URL and headers (the callback's nonce cookie) only, never a body: every
    // caller has read its body already, and the library reads none.
    return new Request(`${origin}${url.pathname}${url.search}`, { headers: req.headers });
}

let auth: AtprotoAuth | undefined;

/** The one instance, created on first use so env is read at request time. */
export function getAtprotoAuth(): AtprotoAuth {
    if (auth) return auth;
    const key = process.env.SESSION_ENCRYPTION_KEY;
    if (!key) throw new Error('SESSION_ENCRYPTION_KEY must be set for AT Proto sign-in');
    auth = createAtprotoAuth({
        // The admin console is its own OAuth client (the client id is the
        // metadata URL), and says so on the consent screen.
        appName: (origin) => (origin === adminOrigin() ? `${APP_CONFIG.NAME} Admin` : APP_CONFIG.NAME),
        store: bffAuthStore(),
        // Domain-separated from session-crypto's use of the same key, and long
        // enough for the library's 32-character floor whatever the key's length.
        secret: `atproto-cf-auth:${key}`,
        basePath: '/api/v1/atproto',
        mode: 'identity',
        // apps/mobile's redirect URI, still served by its own route; see above.
        callbackPaths: ['/callback/mobile'],
        signUpServers: [],
        onSignIn,
        onSignInError,
    });
    return auth;
}
