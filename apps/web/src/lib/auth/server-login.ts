import {
    REFRESH_COOKIE_NAME,
    SESSION_COOKIE_NAME,
    SESSION_DURATION_SECONDS,
} from '@vox-pop/bff-client/constants';
import { SessionMintResponseSchema, type SessionMintResponse } from 'shared/api-codecs';
import type { NextResponse } from 'next/server';
import { resolveSystemAuthToken } from '@vox-pop/bff-client/system-auth-token';

/**
 * Complete a login **entirely on the server**, given a uid the caller has
 * already authenticated.
 *
 * ## Why it is one call
 *
 * The BFF signs its own session JWT (`lib/auth/session-jwt.ts`), so there is no
 * third-party token to obtain and nothing to exchange: a uid goes in,
 * credentials come out.
 *
 * ## Two credentials, split by what each is for
 *
 * See `specs/auth-architecture.md`.
 *
 *   - **session JWT** (`__session`, readable) — signed, 15-minute TTL, verified
 *     offline by RSC on every gated render and attached as a Bearer header by
 *     `authenticatedApi`. Short-lived because offline verification consults no
 *     revocation list, so the TTL *is* the revocation window.
 *   - **refresh token** (`vp_refresh`, HttpOnly) — opaque, 5 days, spent by
 *     middleware (or `POST /api/v1/auth/session/refresh`) to replace the above.
 *     Never sent to an API; it buys credentials, it is not one.
 *
 * Both are handed over in cookies rather than the URL, so neither lands in
 * browser history, a Referer header, or a server access log.
 *
 * ## There were three, and the third is what this plan was named after
 *
 * `vp_browser_token` held the opaque `vps_` bearer — a *different* credential,
 * with a 30-day server-side record, answering "am I signed in?" differently from
 * `__session` and capable of disagreeing with it. That disagreement shipped, as
 * an infinite redirect between `/` and `/login`. Phase 3 made it a copy of the
 * session JWT; phase 4 deleted it, and `__session` gave up `HttpOnly` so browser
 * JS could read the one that remains. See `SESSION_COOKIE_NAME` on why that is a
 * hardening against what it replaces rather than a relaxation.
 *
 * What the short TTL costs is a renewal path the browser can reach. `vps_`
 * outlived every tab, so the old adapter never needed one; a 15-minute token
 * expires while someone is still looking at the page. Middleware only refreshes
 * on document navigation, so `POST /api/v1/auth/session/refresh` exists for the
 * tab that never navigates.
 *
 * ## Why this module avoids Node-only imports
 *
 * `proxy.ts` imports it to refresh the session. Until Next 16 that file was
 * edge middleware, which ruled out `@vox-pop/bff-client/logger` (pino needs
 * Node), `next/headers`, and anything reaching for `node:*` — hence the bare
 * `console` calls below, which are otherwise against house style. A Next 16
 * proxy runs on Node, so the restriction is gone, but nothing here needs to
 * lift it: the module is small, and keeping it runtime-neutral costs nothing.
 */

const SYSTEM_CALL_TIMEOUT_MS = 5_000;

export class ServerLoginError extends Error {
    /** Short, non-sensitive tag suitable for a `?error=` query param. */
    readonly reason: string;
    /** Upstream HTTP status when the BFF responded with a non-2xx status. */
    readonly status?: number;

    constructor(reason: string, message: string, status?: number) {
        super(message);
        this.name = 'ServerLoginError';
        this.reason = reason;
        this.status = status;
    }
}

function systemCallConfig(): { base: string; systemToken: string } {
    const base = process.env.VOXPOP_API_BASE_URL;
    const systemToken = resolveSystemAuthToken(['web']);
    if (!base || !systemToken) {
        throw new ServerLoginError(
            'misconfig',
            'VOXPOP_API_BASE_URL or SYSTEM_AUTH_TOKEN not configured',
        );
    }
    return { base: base.replace(/\/$/, ''), systemToken };
}

async function systemPost(path: string, body: unknown, reason: string): Promise<unknown> {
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
        // An operator disabled this account. Its own reason, because retrying
        // will never help and the sign-in page should say so. The BFF sends
        // `account_disabled` since the snake_case rename (2026-10-16); the old
        // spelling is still matched because web and the BFF deploy separately,
        // and a web build ahead of its BFF would otherwise lose this message.
        // Drop `ACCOUNT_DISABLED` once both have shipped.
        if (res.status === 403 && /"(account_disabled|ACCOUNT_DISABLED)"/.test(text)) {
            throw new ServerLoginError('account_disabled', `${path} refused a disabled account`, res.status);
        }
        // Its owner deactivated this account. Restoring it is an operator's
        // job, so the sign-in page says to contact support rather than retry.
        if (res.status === 403 && /"account_deactivated"/.test(text)) {
            throw new ServerLoginError('account_deactivated', `${path} refused a deactivated account`, res.status);
        }
        throw new ServerLoginError(reason, `${path} returned ${res.status}`, res.status);
    }

    const json = (await res.json().catch(() => null)) as { data?: unknown } | null;
    if (!json?.data) {
        throw new ServerLoginError(reason, `${path} returned a malformed envelope`);
    }
    return json.data;
}

/**
 * Parse a credential-issuing response, or refuse it.
 *
 * ## This is the check whose absence caused a total login outage
 *
 * The envelope check above proves only that *something* came back under `data`.
 * It cannot tell an access token from a differently-named one, and the two
 * services on either side of this call deploy separately — so "the BFF is
 * running a different version of this contract" is a normal, expected state
 * during any rollout, not an exotic one.
 *
 * When credential collapse renamed `sessionJwt` → `accessToken` and apps/web
 * shipped first, the untyped cast that used to stand here handed back an object
 * whose `accessToken` was `undefined`. That became an empty `__session` cookie,
 * the login reported success, and the RSC gate bounced the user to /login — a
 * silent lockout with a healthy-looking refresh token keeping `decideSession`
 * from ever concluding "signed out". A shape mismatch has to be an error at the
 * call, because every layer downstream of here is built to trust the credential
 * it is handed.
 *
 * Throwing `ServerLoginError` is what makes it visible: the AT Protocol callback
 * turns it into `/login?error=atproto_session_mint_failed`, which the sign-in
 * widget renders as an actual message.
 */
function parseSessionResponse(data: unknown, path: string, reason: string): SessionResponse {
    const parsed = SessionMintResponseSchema.safeParse(data);
    if (!parsed.success) {
        console.error('[auth] system call returned an unrecognised session shape', {
            path,
            // Field names only — never the values, which are credentials.
            got: data && typeof data === 'object' ? Object.keys(data) : typeof data,
            issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
        });
        throw new ServerLoginError(
            reason,
            `${path} returned a session shape this build does not understand — ` +
                'the BFF is probably running a different version of the auth contract',
        );
    }
    return parsed.data;
}

/** What a completed login yields: one access credential, one way to renew it. */
export interface ServerLoginCredentials {
    sessionJwt: string;
    /**
     * ISO 8601 expiry of `sessionJwt`.
     *
     * Unused by the cookie helpers — a cookie's `maxAge` is the refresh
     * token's, deliberately, so middleware can see a just-expired JWT and renew
     * it in place. It exists for `/api/auth/dev-login`, which hands the
     * credentials to apps/mobile in a JSON body; a native client stores the
     * expiry and renews against it, having no middleware to do it for them.
     */
    accessExpiresAt: string;
    refreshToken: string;
}

/**
 * Wire shape of `POST /api/v1/system/auth/session` and its refresh sibling.
 *
 * Derived from `SessionMintResponseSchema` in `shared/api-codecs` rather than
 * declared here, so the type and the runtime check cannot disagree — a
 * hand-written interface next to an unvalidated cast is exactly how the field
 * rename that broke login typechecked cleanly on both sides.
 *
 * `refreshToken` is optional because the BFF's responder tier has none — that
 * tier gets a 12-hour access token and re-authenticates. apps/web is always a
 * creator, so it always gets one, but the type says what the endpoint says
 * rather than what this caller happens to receive.
 */
export type SessionResponse = SessionMintResponse;

/**
 * uid → (session JWT, refresh token).
 *
 * `uid` is passed in rather than derived here: the BFF already knows it (it
 * created or found the user during the AT Protocol sign-in), and re-deriving an
 * identity we were handed is how unverified-payload parsing creeps back in —
 * the exact bug `otp-sessions.ts` documents.
 *
 * ## `did` is no longer a parameter, and that is the point
 *
 * This used to take the DID the OAuth ceremony proved and send it in the mint
 * body, where the BFF lifted it onto the session as the claim `requireAdmin()`
 * gates the operator console on (`specs/admin-dashboard.md` § 3.3). Sending it
 * made the claim a *caller assertion*: anything that could reach
 * `POST /system/auth/session` could name any DID against any uid, and what
 * stands in front of that route is one shared secret. The BFF now reads the DID
 * off the uid's stored Bluesky identity — written by `/system/atproto/signin`
 * after the ceremony — so the claim says something true about the account
 * instead of something true about the caller.
 *
 * Callers with no ceremony (dev-login) get the same treatment for free: no
 * linked identity, no claim. dev-login puts its synthetic DID on the *fixture*
 * rather than on the mint call, which is the same shape a real account has.
 *
 * ## One round trip, and now one access credential
 *
 * This used to make two system calls — one per credential — purely because the
 * BFF minted them in two places. Collapse phase 1 put both behind a single
 * issuer; phase 3 stopped asking for the second one at all, since the readable
 * cookie now carries the JWT.
 *
 * A missing `refreshToken` is a hard failure, not a fallback. apps/web is always
 * a creator, and a creator with no way to renew is a session that dies silently
 * in 15 minutes — better to refuse the login than to hand back one that half
 * works.
 *
 * The `includeBrowserToken` option this briefly carried is **gone**, along with
 * the credential it asked for. Its only caller was dev-login, on apps/mobile's
 * behalf; phase 3c moved that app onto the JWT and phase 4 deleted `vps_`
 * outright.
 *
 * `client` is not a parameter either: every caller here is a browser. The
 * native client's longer refresh family is requested by `mintMobileSession`,
 * which is the mobile login path and does not go through this function.
 */
export async function completeServerLogin(uid: string): Promise<ServerLoginCredentials> {
    const path = '/api/v1/system/auth/session';
    const session = parseSessionResponse(
        await systemPost(path, { uid, audience: 'creator' }, 'session_mint_failed'),
        path,
        'session_mint_failed',
    );

    if (!session.refreshToken) {
        throw new ServerLoginError(
            'session_mint_failed',
            'Session mint returned no refresh token for a creator session',
        );
    }

    return {
        sessionJwt: session.accessToken,
        accessExpiresAt: session.accessExpiresAt,
        refreshToken: session.refreshToken,
    };
}

/**
 * Spend a refresh token for a fresh pair. Returns null when the token is
 * rejected — expired, unknown, or replayed.
 *
 * Null rather than throwing because every caller treats all three the same way:
 * clear the cookies and fall through to the signed-out path. The BFF
 * distinguishes them in its own logs, where the `reused` case is a security
 * event; here it is just an ended session.
 *
 * Callers are middleware (document navigations) and
 * `POST /api/v1/auth/session/refresh` (the browser's own renewal path).
 *
 * `mintBrowserSession` is gone: there is no second credential to mint, because
 * the readable cookie is now a copy of the access token this call already
 * returns.
 */
export type RefreshSessionResult =
    | { ok: true; pair: SessionResponse }
    | { ok: false; reason: 'rejected' | 'transient' };

export async function refreshServerSession(
    refreshToken: string,
): Promise<RefreshSessionResult> {
    const path = '/api/v1/system/auth/session/refresh';
    try {
        // Validated for the same reason the mint is, and it matters more here:
        // an unvalidated renewal rewrites the session cookie on every document
        // navigation, so a shape mismatch would overwrite a *live* credential
        // with an empty one and keep doing it.
        const pair = parseSessionResponse(
            await systemPost(path, { refreshToken }, 'refresh_failed'),
            path,
            'refresh_failed',
        );
        return { ok: true, pair };
    } catch (err) {
        if (err instanceof ServerLoginError && (err.status === 401 || err.status === 403)) {
            console.info('[auth] session refresh rejected', err);
            return { ok: false, reason: 'rejected' };
        }
        console.warn('[auth] session refresh failed transiently', err);
        return { ok: false, reason: 'transient' };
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
 * Cookie options shared by both credentials.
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
 * Attach both credentials to a response.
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

    // Readable by design: `authenticatedApi` builds its Bearer header from this
    // cookie, and cannot do that from an HttpOnly one. The second cookie that
    // used to exist for exactly that reason is what phase 4 removed.
    response.cookies.set(SESSION_COOKIE_NAME, credentials.sessionJwt, {
        ...opts,
        httpOnly: false,
    });

    // The renewal credential stays HttpOnly, and that is the line that matters:
    // script can read a 15-minute token, never the 5-day one that mints more.
    response.cookies.set(REFRESH_COOKIE_NAME, credentials.refreshToken, {
        ...opts,
        httpOnly: true,
    });

    return response;
}

/**
 * Refresh the credentials on an in-flight response.
 *
 * The refreshed access token is written, never the old one carried forward with
 * a new `maxAge`. That is obvious with one cookie and was not with two: while
 * the readable cookie held `vps_`, carrying its value forward was exactly right
 * — the BFF resolved it by record lookup, so it never went stale and only the
 * *cookie* needed its expiry extended. Two separate rules for two cookies
 * produced two separate half-signed-in bugs, in opposite directions:
 *
 *   - The readable cookie was at first not re-set at all, so `__session` and
 *     `vp_refresh` slid forward indefinitely while `vp_browser_token` hit its
 *     original login+5d expiry and vanished — RSC authenticated, every browser
 *     call anonymous.
 *   - Once it held the JWT, carrying it forward would have re-stamped a fresh
 *     5-day `maxAge` onto a token expiring in seconds — the same failure from
 *     the other side, and invisible, because the cookie would be present and
 *     merely useless.
 *
 * One cookie cannot desynchronise from itself. That is most of what phase 4
 * bought here.
 */
export function attachRefreshedCookies(
    response: NextResponse,
    pair: SessionResponse,
    isSecure: boolean,
): NextResponse {
    const opts = cookieOptions(isSecure);

    response.cookies.set(SESSION_COOKIE_NAME, pair.accessToken, { ...opts, httpOnly: false });
    if (pair.refreshToken) {
        response.cookies.set(REFRESH_COOKIE_NAME, pair.refreshToken, { ...opts, httpOnly: true });
    }

    return response;
}

/** Clear every login cookie. Used on sign-out and on a rejected refresh. */
export function clearLoginCookies(response: NextResponse): NextResponse {
    response.cookies.delete(SESSION_COOKIE_NAME);
    response.cookies.delete(REFRESH_COOKIE_NAME);
    return response;
}
