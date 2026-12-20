import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
    OAuthCallbackError,
    createAtprotoAuth,
    type AtprotoAuth,
    type AuthStore,
    type SignInErrorEvent,
    type SignInEvent,
} from '@bbthorson/atproto-cf-auth/server';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import logger from '@vox-pop/bff-client/logger';
import { resolveSystemAuthToken } from '@vox-pop/bff-client/system-auth-token';
import { adminOrigin, isAdminHostRequest } from '@/lib/admin-host';
import { attachLoginCookies, completeServerLogin, ServerLoginError } from '@/lib/auth/server-login';
import { deepLinkRedirect, mintMobileSession, signInWithAtprotoDid, storeHandoffCode } from './mobile-handoff';
import {
    SIGNED_IN_ACCOUNT_COOKIE,
    SIGNED_IN_ACCOUNT_MAX_AGE_SECONDS,
    encodeSignedInAccount,
} from './recent-accounts';
import {
    isResponderReturnPath,
    linkResponderAtprotoIdentity,
    responderRedirect,
    storeResponderHandoff,
} from './responder-handoff';
import { ATMOSPHERE_POST_SCOPE, appendQueryParam, isSafeReturnPath } from './posting-scope';

/**
 * AT Protocol sign-in, on `@bbthorson/atproto-cf-auth`, for every flow.
 *
 * ## What it owns, and what it doesn't
 *
 * The library runs in **identity mode**: it proves which DID signed in and hands
 * it to {@link onSignIn}, which issues Vox Pop's own session exactly as before
 * (`signInWithAtprotoDid` → `completeServerLogin`). It sets no cookie of its own
 * and revokes the OAuth tokens as soon as the DID is verified: nothing here
 * calls a user's PDS, so there is nothing worth keeping.
 *
 * It serves `client-metadata.json` and both callback paths, for three flows,
 * told apart by the flow's context:
 *
 *   - `mode: 'login'`: a creator signing in to the inbox, in a browser. Returns
 *     to `/callback`, bound to the browser by the library's nonce cookie.
 *   - `mode: 'login-responder'`: a replier on the capture surface. Returns to
 *     `/callback`, bound by its `verifier` (redeemed on apps/public's origin).
 *   - `mode: 'login-mobile'`: apps/mobile, through an in-app browser. Returns to
 *     its own `/callback/mobile`, bound by its `verifier`, and ends in a
 *     `voxpop://auth/callback` deep link carrying a one-time code.
 *
 * **Why mobile has its own redirect URI:** a failure before the flow's state
 * can be read (an expired or replayed code) has no context to dispatch on, and
 * an in-app browser shown a web page hangs: `openAuthSessionAsync` resolves only
 * on the deep link. The path alone says "answer with a deep link", whatever
 * failed.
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

/** apps/mobile's redirect URI, under the library's base path. */
export const MOBILE_CALLBACK_PATH = '/callback/mobile';

/** A handoff verifier: 32 random bytes base64url is 43 chars. */
const VerifierSchema = z.string().min(32).max(512);

/** Each flow's context, as `authorize` was given it. */
const FlowContextSchema = z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('login') }),
    z.object({
        mode: z.literal('login-responder'),
        verifier: VerifierSchema,
        returnTo: z.string().refine(isResponderReturnPath),
    }),
    z.object({
        mode: z.literal('link-responder'),
        uid: z.string().min(1),
        returnTo: z.string().refine(isResponderReturnPath),
    }),
    z.object({ mode: z.literal('login-mobile'), verifier: VerifierSchema }),
    z.object({
        mode: z.literal('connect-posting'),
        did: z.string().min(1),
        returnTo: z.string().refine(isSafeReturnPath),
    }),
]);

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
        async set(key, value, ttlSeconds) {
            await call(
                key,
                {
                    method: 'PUT',
                    headers: { ...systemAuthHeader(), 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        state: value,
                        ...(ttlSeconds !== undefined ? { ttlSeconds } : {}),
                    }),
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
export async function onSignIn({ user, request, flow, keptSession }: SignInEvent): Promise<Response> {
    const context = FlowContextSchema.safeParse(flow.context);
    if (!context.success) {
        logger.warn({ did: user.did }, '[AT Proto] callback with no recognized mode; refusing');
        return loginError(request, 'unknown_mode');
    }
    const handle = user.handle ?? '';

    if (context.data.mode === 'connect-posting') {
        const origin = new URL(request.url).origin;
        if (user.did !== context.data.did) {
            if (keptSession) {
                const session = await getAtprotoAuth().restore(user.did, { origin }).catch(() => null);
                await session?.signOut().catch(() => undefined);
            }
            logger.warn(
                { expectedDid: context.data.did, actualDid: user.did },
                '[AT Proto] connect-posting account mismatch',
            );
            return NextResponse.redirect(
                new URL(
                    appendQueryParam(context.data.returnTo, 'atmosphere_posting', 'account_mismatch'),
                    request.url,
                ),
            );
        }
        if (!keptSession) {
            logger.info({ did: user.did }, '[AT Proto] connect-posting scope not granted / unsupported');
            return NextResponse.redirect(
                new URL(
                    appendQueryParam(context.data.returnTo, 'atmosphere_posting', 'unsupported'),
                    request.url,
                ),
            );
        }
        logger.info({ did: user.did }, '[AT Proto] connect-posting session kept');
        return NextResponse.redirect(
            new URL(
                appendQueryParam(context.data.returnTo, 'atmosphere_posting', 'connected'),
                request.url,
            ),
        );
    }

    if (context.data.mode === 'login-mobile') return completeMobileSignIn(user.did, handle, context.data.verifier);

    if (context.data.mode === 'link-responder') {
        const { uid, returnTo } = context.data;
        try {
            const linked = await linkResponderAtprotoIdentity(uid, user.did, handle);
            if (!linked.ok) {
                return responderRedirect(returnTo, {
                    atproto_link_error: linked.reason === 'already_in_use' ? 'already_in_use' : 'link_failed',
                });
            }
            logger.info({ uid, did: user.did }, '[AT Proto] responder identity linked');
            return responderRedirect(returnTo, { atproto_linked: handle || user.did });
        } catch (err) {
            logger.error({ err, uid }, '[AT Proto] Responder identity link failed unexpectedly');
            return responderRedirect(returnTo, { atproto_link_error: 'link_failed' });
        }
    }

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
 * apps/mobile: find or create the user, mint the session JWT pair, park it under
 * a one-time code only the app's `verifier` redeems (`/exchange-code`), and
 * deep-link the code back. Neither the credentials nor the verifier ever go to
 * the app over the deep link. Every failure is a deep link too.
 */
async function completeMobileSignIn(did: string, handle: string, verifier: string): Promise<Response> {
    try {
        const result = await signInWithAtprotoDid(did, handle);
        if (!result.ok || !result.uid) return deepLinkRedirect({ error: result.reason ?? 'signin_failed' });

        const minted = await mintMobileSession(result.uid);
        if (!minted.ok) return deepLinkRedirect({ error: minted.reason });

        const stored = await storeHandoffCode(
            {
                uid: result.uid,
                accessToken: minted.accessToken,
                accessExpiresAt: minted.accessExpiresAt,
                refreshToken: minted.refreshToken,
                refreshExpiresAt: minted.refreshExpiresAt,
            },
            verifier,
        );
        if (!stored.ok || !stored.code) return deepLinkRedirect({ error: stored.reason ?? 'handoff_failed' });

        logger.info({ did }, '[AT Proto] mobile login: handoff code stored, deep-linking');
        return deepLinkRedirect({ code: stored.code });
    } catch (err) {
        // The message stays in the logs: the app shows its own copy.
        logger.error({ err }, '[AT Proto] mobile sign-in failed unexpectedly');
        // Not `invalid_session`: Bluesky's side succeeded, ours threw.
        return deepLinkRedirect({ error: 'signin_exception' });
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

/**
 * Which part of a failed mobile callback broke, as the deep link's `error`.
 *
 * These used to collapse into one `invalid_session`, which left a failure on a
 * device with nothing to go on: the app shows the reason code, and these are
 * the distinctions that point at different fixes. Nothing here is secret (no
 * token, no state value), only which check failed.
 *
 *   - `pds_error`: the authorization server redirected back with an error.
 *   - `flow_mismatch`: the state was for another callback path or browser.
 *   - `state_unknown`: no stored sign-in for this state. It expired (ten
 *     minutes), or this callback was already used once.
 *   - `state_missing`, `code_missing`, `issuer_mismatch`: a malformed callback.
 *   - `token_<error>`: the token endpoint refused the code, e.g.
 *     `token_invalid_grant`.
 *   - `invalid_session`: anything else.
 */
export function mobileCallbackFailureReason(code: SignInErrorEvent['code'], cause: unknown): string {
    if (code === 'browser_mismatch') return 'flow_mismatch';
    if (!(cause instanceof OAuthCallbackError)) return 'invalid_session';
    if (cause.params.get('error') !== null) return 'pds_error';
    const message = cause.message;
    if (/Unknown authorization session/i.test(message)) return 'state_unknown';
    if (/Missing "state"/i.test(message)) return 'state_missing';
    if (/Missing "code"/i.test(message)) return 'code_missing';
    if (/issuer|\biss\b/i.test(message)) return 'issuer_mismatch';
    // A refusal from the token endpoint is an OAuthResponseError, wrapped as the
    // cause. Duck-typed: the class is not re-exported by the library.
    const inner: unknown = cause.cause;
    if (typeof inner === 'object' && inner !== null && 'error' in inner) {
        const tokenError = (inner as { error: unknown }).error;
        if (typeof tokenError === 'string' && /^[a-z_]{1,40}$/.test(tokenError)) return `token_${tokenError}`;
    }
    return 'invalid_session';
}

/** A callback that failed before {@link onSignIn}: send each flow back where it started. */
function onSignInError({ code, cause, request, flow }: SignInErrorEvent): Response {
    if (cause) logger.warn({ err: cause, code }, '[AT Proto] callback failed');
    // apps/mobile, by path: the one thing known even when the state couldn't be
    // read. The app's vocabulary: `cancelled`, plus the reasons in
    // `mobileCallbackFailureReason`.
    if (flow?.callbackPath === MOBILE_CALLBACK_PATH || new URL(request.url).pathname.endsWith(MOBILE_CALLBACK_PATH)) {
        if (code === 'access_denied') return deepLinkRedirect({ error: 'cancelled' });
        const reason = mobileCallbackFailureReason(code, cause);
        logger.warn({ err: cause, code, reason }, '[AT Proto] mobile callback failed');
        return deepLinkRedirect({ error: reason });
    }
    const context = FlowContextSchema.safeParse(flow?.context);
    if (context.success && context.data.mode === 'connect-posting') {
        return NextResponse.redirect(
            new URL(
                appendQueryParam(
                    context.data.returnTo,
                    'atmosphere_posting',
                    code === 'access_denied' ? 'denied' : 'error',
                ),
                request.url,
            ),
        );
    }
    if (context.success && context.data.mode === 'link-responder') {
        return responderRedirect(context.data.returnTo, {
            atproto_link_error: code === 'access_denied' ? 'access_denied' : 'callback_failed',
        });
    }
    if (context.success && context.data.mode === 'login-responder') {
        return responderRedirect(context.data.returnTo, {
            atproto_error: code === 'access_denied' ? 'access_denied' : 'signin_failed',
        });
    }
    return loginError(request, LOGIN_ERROR_REASONS[code] ?? 'callback_failed');
}

/**
 * Which origin is this request's OAuth ceremony being run as?
 *
 * `vox-pop-inbox` answers on two hostnames, the creator dashboard and the
 * operator console (`specs/admin-dashboard.md` § 4), and in AT Protocol OAuth
 * the client id is the metadata URL, so those are two OAuth clients. Every leg
 * of a flow (authorize, the metadata the PDS fetches, the callback) has to agree
 * on one, and deriving it from the request's `Host` is what makes them agree:
 * the PDS redirects to a URI on the admin host, so the callback arrives there.
 *
 * Any other host, and every host while `ADMIN_HOST` is unset, is the dashboard:
 * `APP_CONFIG.BASE_URL`.
 */
export function resolveAtprotoBaseUrl(req: { headers: Headers }): string {
    const admin = adminOrigin();
    if (admin && isAdminHostRequest(req.headers.get('host'))) return admin;
    return APP_CONFIG.BASE_URL;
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

function parsePrivateKeys(): Array<string | Record<string, unknown>> | undefined {
    const raw = process.env.ATPROTO_OAUTH_PRIVATE_KEYS;
    if (!raw) return undefined;
    try {
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
            return parsed as Array<string | Record<string, unknown>>;
        }
        logger.warn('[atproto] ATPROTO_OAUTH_PRIVATE_KEYS must be a non-empty JSON array');
    } catch (err) {
        logger.warn({ err }, '[atproto] failed to parse ATPROTO_OAUTH_PRIVATE_KEYS');
    }
    return undefined;
}

let auth: AtprotoAuth | undefined;

/** The one instance, created on first use so env is read at request time. */
export function getAtprotoAuth(): AtprotoAuth {
    if (auth) return auth;
    const key = process.env.SESSION_ENCRYPTION_KEY;
    if (!key) throw new Error('SESSION_ENCRYPTION_KEY must be set for AT Proto sign-in');
    const privateKeys = parsePrivateKeys();
    auth = createAtprotoAuth({
        // The admin console is its own OAuth client (the client id is the
        // metadata URL), and says so on the consent screen.
        appName: (origin) => (origin === adminOrigin() ? `${APP_CONFIG.NAME} Admin` : APP_CONFIG.NAME),
        store: bffAuthStore(),
        // Prefixed, so the key derived from it differs from any other use of
        // SESSION_ENCRYPTION_KEY, and long enough for the library's 32-character
        // floor whatever the key's length.
        secret: `atproto-cf-auth:${key}`,
        basePath: '/api/v1/atproto',
        mode: 'identity',
        extraScopes: [ATMOSPHERE_POST_SCOPE],
        ...(privateKeys ? { privateKeys } : {}),
        callbackPaths: [MOBILE_CALLBACK_PATH],
        signUpServers: [],
        onSignIn,
        onSignInError,
    });
    return auth;
}
