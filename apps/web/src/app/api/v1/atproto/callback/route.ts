import { NextRequest, NextResponse } from 'next/server';
import { getAtprotoOAuthClient, resolveAtprotoBaseUrl } from '@/lib/atproto/client';
import {
    deepLinkRedirect,
    mintMobileSession,
    signInWithAtprotoDid,
    storeHandoffCode,
} from '@/lib/atproto/mobile-handoff';
import {
    attachLoginCookies,
    completeServerLogin,
    ServerLoginError,
} from '@/lib/auth/server-login';
import logger from '@vox-pop/bff-client/logger';
import {
    clearOAuthNonce,
    nonceMatches,
    readOAuthNonce,
} from '@/lib/atproto/oauth-nonce';
import { responderRedirect, storeResponderHandoff } from '@/lib/atproto/responder-handoff';
import {
    SIGNED_IN_ACCOUNT_COOKIE,
    SIGNED_IN_ACCOUNT_MAX_AGE_SECONDS,
    encodeSignedInAccount,
} from '@/lib/atproto/recent-accounts';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/atproto/callback
 *
 * Handles the OAuth callback from the user's PDS (Bluesky). Dispatches on
 * `state.mode`:
 *
 *   - **`'login'`:** AT Proto login flow — the user authenticated via Bluesky as
 *     their primary sign-in. Calls `POST /api/v1/system/atproto/signin` on the
 *     BFF to find or create the user for this DID, then completes the login
 *     **on this request** (`lib/auth/server-login.ts`): uid → session JWT +
 *     refresh token + opaque browser token, and redirects to `/` already
 *     signed in. The BFF is the session issuer, so there is no client-side
 *     token exchange or intermediate `/complete-atproto-login` page.
 *
 *   - **`'login-responder'`:** a replier on the capture surface (apps/public)
 *     proving who they are instead of by SMS code. Finds or creates the user
 *     for the DID, parks the uid under a one-time code at the BFF, and sends the
 *     browser back to the prompt page with the code in the fragment. Bound by
 *     its `verifier`, like mobile. See `lib/atproto/responder-handoff.ts`.
 *
 *   - **`'login-mobile'`:** a **fallback only.** apps/mobile authorizes against
 *     its own redirect URI (`./mobile`), so its callbacks land there and never
 *     here. This branch survives for a request that somehow arrives on the
 *     browser path with mobile state — it deep-links rather than stranding the
 *     app on a web page. See `ATPROTO_MOBILE_CALLBACK_PATH` for why the split
 *     exists.
 *
 * There used to be a third mode, `'connect'` (and an absent `mode` meant it):
 * an already-signed-in user attaching a Bluesky identity to their account, which
 * wrote `{handle, did}` through the BFF and landed on `/settings?atproto=…`.
 * **It was removed once Bluesky became the login** (PR #642). Nothing had
 * started such a ceremony since — `POST /api/v1/atproto/authorize`, its only
 * entry point, had no caller left in any app — so the branch was an unreachable
 * identity write reachable by URL, and the settings screen it redirected to
 * never read the query parameters it was sent. An unknown mode is now a
 * `/login` error rather than a silent write.
 *
 * The BFF's `PUT /system/users/:uid/bluesky-identity` is deliberately left in
 * place: it is a documented system endpoint (docs/system-api.md) and retiring it
 * is a separate call from retiring this client of it.
 *
 * Stays on apps/web because the OAuth callback URL is PDS-registered to this
 * origin. Every write is delegated to the BFF's system endpoints — apps/web has
 * no direct data access here.
 */

export async function GET(req: NextRequest) {
    const params = req.nextUrl.searchParams;

    // Every redirect below is built against this rather than APP_CONFIG.BASE_URL.
    //
    // The PDS redirects to the URI the flow authorized with, so a ceremony
    // started on the operator console arrives here on the console's hostname —
    // and must land back there. Bouncing to `inbox.voxpop.audio` would drop the
    // operator on the wrong origin holding a cookie the console cannot read,
    // which is the whole point of the split (`specs/admin-dashboard.md` § 4).
    // With ADMIN_HOST unset this is APP_CONFIG.BASE_URL and nothing changes.
    const base = resolveAtprotoBaseUrl(req);

    try {
        const client = getAtprotoOAuthClient(base);
        const { session, state } = await client.callback(params);

        if (!state) {
            logger.error('[AT Proto] Callback missing state parameter');
            return NextResponse.redirect(new URL('/login?error=atproto_missing_state', base));
        }

        // No `uid`: that was the connect flow's field, naming the account the
        // ceremony was started for. A sign-in has no account yet.
        let decoded: {
            mode?: string;
            handle?: string;
            verifier?: string;
            nonce?: string;
            returnTo?: string;
        } | null = null;
        try {
            const payload = JSON.parse(Buffer.from(state, 'base64url').toString());
            if (payload && typeof payload === 'object') decoded = payload;
        } catch {
            // ignore — decoded stays null
        }

        if (!decoded) {
            logger.error('[AT Proto] Failed to decode state');
            return NextResponse.redirect(new URL('/login?error=atproto_invalid_state', base));
        }

        const { mode, handle: inputHandle, verifier, nonce, returnTo } = decoded;
        const did = session.did;
        const handle = inputHandle ?? '';

        // ── Mobile login flow (mode === 'login-mobile') ────────────────────────
        if (mode === 'login-mobile') {
            try {
                if (!verifier) {
                    logger.error('[AT Proto] mobile callback missing verifier in state');
                    return deepLinkRedirect({ error: 'missing_verifier' });
                }

                const result = await signInWithAtprotoDid(did, handle);
                if (!result.ok || !result.uid) {
                    return deepLinkRedirect({ error: result.reason ?? 'signin_failed' });
                }

                // The session JWT pair the app signs in with.
                const minted = await mintMobileSession(result.uid);
                if (!minted.ok) {
                    return deepLinkRedirect({ error: minted.reason });
                }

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
                if (!stored.ok || !stored.code) {
                    return deepLinkRedirect({ error: stored.reason ?? 'handoff_failed' });
                }

                logger.info({ did }, '[AT Proto] mobile login: handoff code stored, deep-linking');
                return deepLinkRedirect({ code: stored.code });
            } catch (mobileErr) {
                logger.error({ err: mobileErr }, '[AT Proto] Mobile login flow failed unexpectedly');
                return deepLinkRedirect({ error: 'signin_failed' });
            }
        }

        // ── Replier sign-in for the capture surface (mode === 'login-responder')
        //
        // Before the nonce check, like mobile: the nonce cookie lives on this
        // origin, and the code is redeemed on apps/public's, so the binding to
        // the starting browser is the verifier, checked at redemption.
        if (mode === 'login-responder') {
            if (!verifier) {
                logger.error('[AT Proto] responder callback missing verifier in state');
                return responderRedirect(returnTo, { atproto_error: 'signin_failed' });
            }
            try {
                const result = await signInWithAtprotoDid(did, handle);
                if (!result.ok || !result.uid) {
                    return responderRedirect(returnTo, { atproto_error: 'signin_failed' });
                }
                const stored = await storeResponderHandoff(result.uid, verifier);
                if (!stored.ok) {
                    return responderRedirect(returnTo, { atproto_error: 'signin_failed' });
                }
                logger.info({ did }, '[AT Proto] responder sign-in: handoff code stored');
                return responderRedirect(returnTo, { atproto_code: stored.code });
            } catch (responderErr) {
                logger.error({ err: responderErr }, '[AT Proto] Responder sign-in failed unexpectedly');
                return responderRedirect(returnTo, { atproto_error: 'signin_failed' });
            }
        }

        // ── Browser binding, before either browser flow acts ──────────────────
        //
        // Everything above this line is the `login-mobile` fallback, which is
        // bound by its `verifier` instead (see `oauth-nonce.ts`). Everything
        // below either signs a browser in or writes an identity onto an
        // account, and both must be done by the browser that started the
        // ceremony — otherwise a valid callback URL held by an attacker signs
        // a victim in as the attacker (RFC 6749 § 10.12).
        //
        // The nonce is compared, not merely required: an absent one in the
        // appState means the ceremony was started before this shipped, and
        // those are refused rather than grandfathered. The state store's TTL is
        // ten minutes, so the entire population of such ceremonies is gone ten
        // minutes after deploy, and the failure mode is "click sign in again".
        const isSecure = req.nextUrl.protocol === 'https:';
        if (!nonceMatches(readOAuthNonce(req), nonce)) {
            logger.warn(
                { mode, hasCookie: readOAuthNonce(req) !== undefined, hasStateNonce: !!nonce },
                '[AT Proto] callback nonce did not match the initiating browser; refusing',
            );
            const rejected = NextResponse.redirect(
                new URL('/login?error=atproto_state_mismatch', base),
            );
            clearOAuthNonce(rejected, isSecure);
            return rejected;
        }

        // ── Login flow (mode === 'login') ──────────────────────────────────────
        if (mode === 'login') {
            try {
                const result = await signInWithAtprotoDid(did, handle);
                if (!result.ok || !result.uid) {
                    const reason = encodeURIComponent(result.reason ?? 'signin_failed');
                    return NextResponse.redirect(
                        new URL(`/login?error=atproto_${reason}`, base),
                    );
                }

                // Finish the login here. The user goes straight to the dashboard
                // already signed in — no `/complete-atproto-login` bounce: the
                // BFF issues a session JWT from the uid.
                //
                // The DID is NOT passed. `signInWithAtprotoDid` above just wrote
                // it to the account, and the BFF reads it from there when it
                // mints — so the admin claim is a fact about the uid rather than
                // a value this route asserted. See `completeServerLogin`.
                const credentials = await completeServerLogin(result.uid);

                const response = NextResponse.redirect(new URL('/', base));
                attachLoginCookies(response, credentials, isSecure);
                // The ceremony is over; the nonce has nothing left to prove.
                clearOAuthNonce(response, isSecure);
                // Tell the next page which account just signed in, so /login can
                // offer it as a one-tap card next time. The DID is the one the
                // authorization server vouched for; the handle is what was typed
                // (the browser looks the canonical one up). Not a credential.
                response.cookies.set(
                    SIGNED_IN_ACCOUNT_COOKIE,
                    encodeSignedInAccount({ did, ...(handle && !handle.startsWith('did:') ? { handle } : {}) }),
                    { maxAge: SIGNED_IN_ACCOUNT_MAX_AGE_SECONDS, path: '/', sameSite: 'lax', secure: isSecure, httpOnly: false },
                );

                logger.info({ did, uid: result.uid }, '[AT Proto] login completed server-side');
                return response;
            } catch (loginErr) {
                const reason =
                    loginErr instanceof ServerLoginError ? loginErr.reason : 'signin_failed';
                logger.error({ err: loginErr, reason }, '[AT Proto] Login flow failed unexpectedly');
                return NextResponse.redirect(
                    new URL(`/login?error=atproto_${encodeURIComponent(reason)}`, base),
                );
            }
        }

        // ── Anything else ────────────────────────────────────────────────────
        //
        // Only `login`, `login-mobile` and `login-responder` reach a handler now. An absent or
        // unrecognized mode used to fall through to the connect flow, which
        // wrote an identity; it is refused instead. A ceremony started before
        // the connect removal decodes to `mode: undefined` and lands here, and
        // "sign in again" is the right answer for one.
        logger.warn({ mode, did }, '[AT Proto] callback with no recognized mode; refusing');
        const unknown = NextResponse.redirect(new URL('/login?error=atproto_unknown_mode', base));
        clearOAuthNonce(unknown, isSecure);
        return unknown;
    } catch (error) {
        logger.error({ err: error }, '[AT Proto] Callback error');
        // A replier who declined at their PDS (or whose callback failed) goes
        // back to the prompt page, not to a dashboard login they never asked
        // for. The OAuth client's callback error carries the appState.
        const responderReturn = responderReturnFromError(error);
        if (responderReturn) {
            return responderRedirect(responderReturn, { atproto_error: 'callback_failed' });
        }
        // `/login`, not `/settings`. Every surviving flow here is a sign-in, so
        // the caller is by definition not signed in yet — and `/settings` is
        // behind `PROTECTED_PREFIXES`, so middleware bounced them to `/login`
        // anyway, with the reason stripped off on the way. Same destination,
        // now carrying something the login page can actually render.
        //
        // The message is deliberately not forwarded: it is upstream text from
        // the PDS or the OAuth client, and a URL is not the place to render it.
        // The log line above is where the detail belongs.
        return NextResponse.redirect(new URL('/login?error=atproto_callback_failed', base));
    }
}

/**
 * The `returnTo` of a `login-responder` ceremony whose callback threw, if the
 * error carries its appState (`OAuthCallbackError.state`). `null` otherwise.
 */
function responderReturnFromError(error: unknown): string | null {
    if (!error || typeof error !== 'object' || !('state' in error)) return null;
    const { state } = error;
    if (typeof state !== 'string') return null;
    try {
        const payload: unknown = JSON.parse(Buffer.from(state, 'base64url').toString());
        if (
            payload &&
            typeof payload === 'object' &&
            'mode' in payload &&
            payload.mode === 'login-responder' &&
            'returnTo' in payload &&
            typeof payload.returnTo === 'string'
        ) {
            return payload.returnTo;
        }
    } catch {
        // Not ours to decode; fall through to the dashboard's error page.
    }
    return null;
}
