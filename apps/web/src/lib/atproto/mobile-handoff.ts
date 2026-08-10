import { NextResponse } from 'next/server';
import logger from '@vox-pop/web-api/logger';

/**
 * Shared pieces of the AT Protocol login handoff.
 *
 * Extracted from `/api/v1/atproto/callback/route.ts` when mobile got its own
 * redirect URI: both callback routes call the same BFF system endpoints, and a
 * second copy of the fetch/timeout/error-shape logic is the kind of duplication
 * that drifts silently — one route gaining a fix the other never gets.
 *
 * apps/web has no direct Firestore access, so every write here is delegated to
 * the BFF's system endpoints and authenticated with `SYSTEM_AUTH_TOKEN`.
 */

const SYSTEM_CALL_TIMEOUT_MS = 5_000;

/**
 * 32 bytes of CSPRNG entropy, base64url-encoded.
 *
 * WebCrypto + `btoa` rather than `node:crypto`'s `randomBytes(…).toString(
 * 'base64url')`, matching `session-crypto.ts`: these two modules were the only
 * `node:crypto` importers left in apps/web's server path, and keeping the AT
 * Proto OAuth cluster on web-standard primitives means it carries no runtime
 * assumption beyond "has WebCrypto".
 */
function randomBase64Url(byteLength: number): string {
    const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
    return btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
}

/**
 * Deep-link target for the mobile handoff.
 *
 * **A hardcoded constant, deliberately — never read a redirect target from
 * `state`.** `state` originates in an unauthenticated `authorize-login`
 * request, so honouring a URL from it would turn the callback into an open
 * redirect. (It only ever carries the one-time code, never the session itself —
 * but a redirect an attacker chooses is a hole regardless of the payload.)
 *
 * Matches the intent filter in `apps/mobile/app.json` (`scheme: "voxpop"`,
 * `host: "auth"`) and the `returnUrl` the app passes to
 * `WebBrowser.openAuthSessionAsync`.
 */
export const MOBILE_DEEP_LINK = 'voxpop://auth/callback';

/**
 * 302 to the mobile deep link.
 *
 * `NextResponse.redirect()` validates its argument as an http(s) URL and
 * rejects `voxpop://`, so set the Location header directly.
 */
export function deepLinkRedirect(params: Record<string, string>): NextResponse {
    const query = new URLSearchParams(params).toString();
    return new NextResponse(null, {
        status: 302,
        headers: { Location: `${MOBILE_DEEP_LINK}?${query}` },
    });
}

/**
 * Base URL for the AT Proto identity system endpoints. These moved off core-api
 * onto the Vox Pop BFF (Stream 4 F7 A2). Returns `undefined` when unset so the
 * caller surfaces the misconfig as its own error.
 */
export function atprotoSystemBase(): string | undefined {
    return process.env.VOXPOP_API_BASE_URL;
}

/**
 * Call the BFF to find/create a Firebase user for this DID (login flow).
 *
 * `uid` is the answer both callers want, and since **identity phase 4** it is
 * the only thing this route returns. The browser path completes the login
 * server-side from the uid alone (`lib/auth/server-login.ts`); the mobile path
 * mints a session with {@link mintMobileSession}. Neither asks the BFF to sign
 * a Firebase custom token any more — mobile stopped running the client SDK, so
 * there was nothing left to redeem one with.
 */
export async function signInWithAtprotoDid(
    did: string,
    handle: string,
): Promise<{ ok: boolean; uid?: string; reason?: string }> {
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
    return { ok: true, uid: json.data?.uid };
}

/**
 * Mint the credential apps/mobile carries: the opaque `vps_` session token,
 * from the BFF endpoint apps/web's own browser token already comes from.
 *
 * **The same credential every non-RSC client uses, deliberately.** The signed
 * session JWT was considered and rejected: its one advantage is offline
 * verification, which serves apps/web's RSC gate and nothing on a handset —
 * every mobile request crosses the network to the BFF regardless. What comes
 * attached to it (a 15-minute TTL renewed by a rotating refresh family with
 * reuse detection) is actively wrong for a client that flushes an offline
 * outbox from several concurrent requests on resume. See
 * `docs/mobile-identity-cutover.md` § 2.
 *
 * No new endpoint: `/system/auth/browser-session` is system-auth-gated, which
 * is exactly why apps/web fronts this leg rather than the app calling the BFF
 * directly.
 */
export async function mintMobileSession(
    uid: string,
): Promise<{ ok: boolean; token?: string; expiresAt?: string; reason?: string }> {
    const base = atprotoSystemBase();
    const systemToken = process.env.SYSTEM_AUTH_TOKEN;
    if (!base || !systemToken) return { ok: false, reason: 'misconfig' };

    const url = `${base.replace(/\/$/, '')}/api/v1/system/auth/browser-session`;
    let res: Response;
    try {
        res = await fetch(url, {
            method: 'POST',
            headers: { Authorization: `Bearer ${systemToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ uid }),
            signal: AbortSignal.timeout(SYSTEM_CALL_TIMEOUT_MS),
        });
    } catch (err) {
        logger.error({ err }, '[AT Proto] mobile session mint HTTP failed');
        return { ok: false, reason: 'transport' };
    }

    if (!res.ok) {
        const body = await res.text().catch(() => '');
        logger.error({ status: res.status, body }, '[AT Proto] mobile session mint rejected');
        return { ok: false, reason: `upstream_${res.status}` };
    }

    const json = await res.json();
    const token = json.data?.token;
    if (typeof token !== 'string' || !token) {
        logger.error('[AT Proto] mobile session mint returned no token');
        return { ok: false, reason: 'mint_shape' };
    }
    return { ok: true, token, expiresAt: json.data?.expiresAt };
}

/**
 * Park a session credential in the BFF's one-time-code store and return the code.
 *
 * The code is 32 random bytes so it survives being visible in a deep link that
 * a hostile app on the same device could observe; the `verifier` — which that
 * app never sees, since it only ever travelled app→apps/web over TLS — is what
 * actually authorises the redemption.
 */
export async function storeHandoffCode(
    entry: { credential: string; uid: string },
    verifier: string,
): Promise<{ ok: boolean; code?: string; reason?: string }> {
    const base = atprotoSystemBase();
    const systemToken = process.env.SYSTEM_AUTH_TOKEN;
    if (!base || !systemToken) return { ok: false, reason: 'misconfig' };

    const code = randomBase64Url(32);
    const url = `${base.replace(/\/$/, '')}/api/v1/system/atproto-handoff/${encodeURIComponent(code)}`;

    let res: Response;
    try {
        res = await fetch(url, {
            method: 'PUT',
            headers: { Authorization: `Bearer ${systemToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...entry, verifier }),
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
