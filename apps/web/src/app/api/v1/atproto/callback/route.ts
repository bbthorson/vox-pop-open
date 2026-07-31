import { NextRequest, NextResponse } from 'next/server';
import { randomBytes } from 'node:crypto';
import { getAtprotoOAuthClient } from '@/lib/atproto/client';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';
import logger from '@vox-pop/web-api/logger';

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
 *   - **`'login'`:** new AT Proto login flow — the user authenticated via
 *     Bluesky as their primary sign-in. Calls
 *     `POST /api/v1/system/atproto/signin` on the BFF to find or create the
 *     Firebase user for this DID, then sets a short-lived HttpOnly
 *     `__atproto_pending_token` cookie and redirects to
 *     `/complete-atproto-login`, where the client exchanges it for a full
 *     Firebase session.
 *
 *   - **`'login-mobile'`:** the same login, driven by apps/mobile through an
 *     in-app browser. The cookie handoff above is unavailable — the browser's
 *     cookie jar is not reachable from the app's `fetch` — so the custom token
 *     is stashed in the BFF's one-time-code store and the app receives only the
 *     code, over the `voxpop://auth/callback` deep link.
 *
 * Stays on apps/web because the OAuth callback URL is PDS-registered to this
 * origin. Both write operations are delegated to the BFF's system endpoints —
 * apps/web has no direct Firestore access here.
 */

const SYSTEM_CALL_TIMEOUT_MS = 5_000;

/**
 * Deep-link target for the mobile handoff.
 *
 * **A hardcoded constant, deliberately — never read a redirect target from
 * `state`.** `state` originates in an unauthenticated `authorize-login` request,
 * so honouring a URL from it would turn this route into an open redirect that
 * hands an attacker a Firebase custom token. The branch below keys on `mode`
 * alone for the same reason.
 *
 * Matches the intent filter in `apps/mobile/app.json` (`scheme: "voxpop"`,
 * `host: "auth"`) and the `returnUrl` the app passes to
 * `WebBrowser.openAuthSessionAsync`.
 */
const MOBILE_DEEP_LINK = 'voxpop://auth/callback';

/**
 * 302 to a custom-scheme URL.
 *
 * `NextResponse.redirect()` validates its argument as an http(s) URL and
 * rejects `voxpop://`, so set the Location header directly.
 */
function deepLinkRedirect(params: Record<string, string>): NextResponse {
    const query = new URLSearchParams(params).toString();
    return new NextResponse(null, {
        status: 302,
        headers: { Location: `${MOBILE_DEEP_LINK}?${query}` },
    });
}

/**
 * Base URL for the AT Proto identity system endpoints. These moved off core-api
 * onto the Vox Pop BFF (Stream 4 F7 A2); `VOXPOP_API_BASE_URL` is the base. The
 * `CORE_API_BASE_URL` fallback was retired in E2 with core-api. Returns
 * `undefined` when unset so the caller surfaces the misconfig as its own error.
 */
function atprotoSystemBase(): string | undefined {
    return process.env.VOXPOP_API_BASE_URL;
}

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

/** Call the BFF to find/create a Firebase user for this DID (login flow). */
async function signInWithAtprotoDid(
    did: string,
    handle: string,
): Promise<{ ok: boolean; customToken?: string; reason?: string }> {
    const base = atprotoSystemBase();
    const systemToken = process.env.SYSTEM_AUTH_TOKEN;
    if (!base || !systemToken) return { ok: false, reason: 'misconfig' };

    const url = `${base.replace(/\/$/, '')}/api/v1/system/atproto/signin`;
    let res: Response;
    try {
        res = await fetch(url, {
            method: 'POST',
            headers: { Authorization: `Bearer ${systemToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ did, handle }),
            signal: AbortSignal.timeout(SYSTEM_CALL_TIMEOUT_MS),
        });
    } catch (err) {
        logger.error({ err }, '[AT Proto] atproto-signin HTTP failed');
        return { ok: false, reason: 'transport' };
    }

    if (!res.ok) {
        const body = await res.text().catch(() => '');
        logger.error({ status: res.status, body }, '[AT Proto] atproto-signin rejected');
        return { ok: false, reason: `upstream_${res.status}` };
    }

    const json = await res.json();
    return { ok: true, customToken: json.data?.customToken };
}

/**
 * Park a custom token in the BFF's one-time-code store and return the code.
 *
 * The code is 32 random bytes so it survives being visible in a deep link that
 * a hostile app on the same device could observe; the `verifier` — which that
 * app never sees, since it only ever travelled app→apps/web over TLS — is what
 * actually authorises the redemption.
 */
async function storeHandoffCode(
    customToken: string,
    verifier: string,
): Promise<{ ok: boolean; code?: string; reason?: string }> {
    const base = atprotoSystemBase();
    const systemToken = process.env.SYSTEM_AUTH_TOKEN;
    if (!base || !systemToken) return { ok: false, reason: 'misconfig' };

    const code = randomBytes(32).toString('base64url');
    const url = `${base.replace(/\/$/, '')}/api/v1/system/atproto-handoff/${encodeURIComponent(code)}`;

    let res: Response;
    try {
        res = await fetch(url, {
            method: 'PUT',
            headers: { Authorization: `Bearer ${systemToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ customToken, verifier }),
            signal: AbortSignal.timeout(SYSTEM_CALL_TIMEOUT_MS),
        });
    } catch (err) {
        logger.error({ err }, '[AT Proto] handoff store HTTP failed');
        return { ok: false, reason: 'transport' };
    }

    if (!res.ok) {
        const body = await res.text().catch(() => '');
        logger.error({ status: res.status, body }, '[AT Proto] handoff store rejected');
        return { ok: false, reason: `upstream_${res.status}` };
    }
    return { ok: true, code };
}

export async function GET(req: NextRequest) {
    const params = req.nextUrl.searchParams;

    try {
        const client = getAtprotoOAuthClient();
        const { session, state } = await client.callback(params);

        if (!state) {
            logger.error('[AT Proto] Callback missing state parameter');
            return NextResponse.redirect(new URL('/settings?atproto=error&reason=missing_state', APP_CONFIG.BASE_URL));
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
            return NextResponse.redirect(new URL('/login?error=atproto_invalid_state', APP_CONFIG.BASE_URL));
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
                if (!result.ok || !result.customToken) {
                    return deepLinkRedirect({ error: result.reason ?? 'signin_failed' });
                }

                const stored = await storeHandoffCode(result.customToken, verifier);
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
                if (!result.ok || !result.customToken) {
                    const reason = encodeURIComponent(result.reason ?? 'signin_failed');
                    return NextResponse.redirect(
                        new URL(`/login?error=atproto_${reason}`, APP_CONFIG.BASE_URL),
                    );
                }

                // Store the custom token in a short-lived HttpOnly cookie.
                // The completion page reads it via GET /api/v1/atproto/consume-token,
                // exchanges it for a Firebase session, then navigates to /dashboard.
                const response = NextResponse.redirect(
                    new URL('/complete-atproto-login', APP_CONFIG.BASE_URL),
                );
                response.cookies.set('__atproto_pending_token', result.customToken, {
                    httpOnly: true,
                    secure: process.env.NODE_ENV === 'production',
                    sameSite: 'lax',
                    maxAge: 120, // 2-minute window to consume
                    path: '/',
                });
                logger.info({ did }, '[AT Proto] login flow: pending token set, redirecting to completion page');
                return response;
            } catch (loginErr) {
                logger.error({ err: loginErr }, '[AT Proto] Login flow failed unexpectedly');
                return NextResponse.redirect(
                    new URL('/login?error=atproto_signin_failed', APP_CONFIG.BASE_URL),
                );
            }
        }

        // ── Connect flow (mode === 'connect' or absent — legacy compat) ────────
        if (!uid) {
            logger.error('[AT Proto] Connect callback missing uid in state');
            return NextResponse.redirect(new URL('/settings?atproto=error&reason=missing_uid', APP_CONFIG.BASE_URL));
        }

        const result = await writeBlueskyIdentity(uid, { handle, did });
        if (!result.ok) {
            const reason = encodeURIComponent(result.reason ?? 'write_failed');
            return NextResponse.redirect(
                new URL(`/settings?atproto=error&reason=${reason}`, APP_CONFIG.BASE_URL),
            );
        }

        logger.info({ did, handle, uid }, '[AT Proto] connected Bluesky identity to user');
        return NextResponse.redirect(new URL('/settings?atproto=connected', APP_CONFIG.BASE_URL));
    } catch (error) {
        logger.error({ err: error }, '[AT Proto] Callback error');
        const reason = encodeURIComponent(error instanceof Error ? error.message : 'unknown');
        return NextResponse.redirect(new URL(`/settings?atproto=error&reason=${reason}`, APP_CONFIG.BASE_URL));
    }
}
