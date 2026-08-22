import { NextRequest, NextResponse } from 'next/server';
import { getAtprotoOAuthClient, resolveAtprotoBaseUrl } from '@/lib/atproto/client';
import {
    atprotoSystemBase,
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

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/atproto/callback
 *
 * Handles the OAuth callback from the user's PDS (Bluesky). Dispatches on
 * `state.mode`:
 *
 *   - **`'connect'` (or absent):** existing behaviour — the user was already
 *     signed in and connected their Bluesky identity. Writes `{handle, did}`
 *     to their profile via the BFF's system endpoint and redirects to
 *     `/settings?atproto=connected`.
 *
 *   - **`'login'`:** AT Proto login flow — the user authenticated via Bluesky as
 *     their primary sign-in. Calls `POST /api/v1/system/atproto/signin` on the
 *     BFF to find or create the user for this DID, then completes the login
 *     **on this request** (`lib/auth/server-login.ts`): uid → session JWT +
 *     refresh token + opaque browser token, and redirects to `/` already
 *     signed in. The old `__atproto_pending_token` / `/complete-atproto-login`
 *     handshake is gone (it existed only to borrow the browser's Firebase SDK
 *     for a token exchange), and so is the exchange itself — identity phase 2
 *     made the BFF the issuer, so there is nothing left to trade a custom token
 *     for.
 *
 *   - **`'login-mobile'`:** a **fallback only.** apps/mobile authorizes against
 *     its own redirect URI (`./mobile`), so its callbacks land there and never
 *     here. This branch survives for a request that somehow arrives on the
 *     browser path with mobile state — it deep-links rather than stranding the
 *     app on a web page. See `ATPROTO_MOBILE_CALLBACK_PATH` for why the split
 *     exists.
 *
 * Stays on apps/web because the OAuth callback URL is PDS-registered to this
 * origin. Both write operations are delegated to the BFF's system endpoints —
 * apps/web has no direct Firestore access here.
 */

const SYSTEM_CALL_TIMEOUT_MS = 5_000;

/** Call the BFF to store {handle, did} on an existing user (connect flow). */
async function writeBlueskyIdentity(
    uid: string,
    identity: { handle: string; did: string },
): Promise<{ ok: boolean; reason?: string }> {
    const base = atprotoSystemBase();
    const systemToken = process.env.SYSTEM_AUTH_TOKEN;
    if (!base || !systemToken) return { ok: false, reason: 'misconfig' };

    const url = `${base.replace(/\/$/, '')}/api/v1/system/users/${encodeURIComponent(uid)}/bluesky-identity`;
    let res: Response;
    try {
        res = await fetch(url, {
            method: 'PUT',
            headers: { Authorization: `Bearer ${systemToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(identity),
            signal: AbortSignal.timeout(SYSTEM_CALL_TIMEOUT_MS),
        });
    } catch (err) {
        logger.error({ err }, '[AT Proto] bluesky-identity HTTP failed');
        return { ok: false, reason: 'transport' };
    }

    if (res.status === 404) return { ok: false, reason: 'account_missing' };
    if (!res.ok) {
        const body = await res.text().catch(() => '');
        logger.error({ status: res.status, body }, '[AT Proto] bluesky-identity rejected');
        return { ok: false, reason: `upstream_${res.status}` };
    }
    return { ok: true };
}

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
            return NextResponse.redirect(new URL('/settings?atproto=error&reason=missing_state', base));
        }

        let decoded: { mode?: string; uid?: string; handle?: string; verifier?: string } | null = null;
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

        const { mode, uid, handle: inputHandle, verifier } = decoded;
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

                // The session JWT pair the app signs in with. This has been a
                // Firebase custom token, then the opaque `vps_` bearer, and is
                // now the pair — collapse phase 3c.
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
                // already signed in — no `/complete-atproto-login` bounce
                // (identity phase 1), and since phase 2 no Firebase custom
                // token either: the BFF issues a session JWT from the uid.
                // The DID travels onto the session as a claim. This is the only
                // door that can set it — a ceremony against the user's PDS just
                // proved it — and `requireAdmin()` in the BFF gates the operator
                // console on exactly that (`specs/admin-dashboard.md` § 3.3).
                const credentials = await completeServerLogin(result.uid, did);

                const response = NextResponse.redirect(new URL('/', base));
                attachLoginCookies(response, credentials, req.nextUrl.protocol === 'https:');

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

        // ── Connect flow (mode === 'connect' or absent — legacy compat) ────────
        if (!uid) {
            logger.error('[AT Proto] Connect callback missing uid in state');
            return NextResponse.redirect(new URL('/settings?atproto=error&reason=missing_uid', base));
        }

        const result = await writeBlueskyIdentity(uid, { handle, did });
        if (!result.ok) {
            const reason = encodeURIComponent(result.reason ?? 'write_failed');
            return NextResponse.redirect(
                new URL(`/settings?atproto=error&reason=${reason}`, base),
            );
        }

        logger.info({ did, handle, uid }, '[AT Proto] connected Bluesky identity to user');
        return NextResponse.redirect(new URL('/settings?atproto=connected', base));
    } catch (error) {
        logger.error({ err: error }, '[AT Proto] Callback error');
        const reason = encodeURIComponent(error instanceof Error ? error.message : 'unknown');
        return NextResponse.redirect(new URL(`/settings?atproto=error&reason=${reason}`, base));
    }
}
