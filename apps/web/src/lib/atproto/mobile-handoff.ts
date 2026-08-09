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
 * redirect that hands an attacker a Firebase custom token.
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
 * `uid` is the answer both callers actually want. The browser path completes
 * the login server-side from the uid alone (`lib/auth/server-login.ts`) — since
 * identity phase 2 the BFF signs its own session JWT, so there is no token to
 * exchange and no reason to mint one.
 *
 * `wantsCustomToken` is therefore **mobile-only**: apps/mobile still runs the
 * Firebase client SDK and redeems a custom token via `signInWithCustomToken`.
 * Leaving it off elsewhere avoids minting a full sign-in credential on a path
 * that has nothing to do with it.
 */
export async function signInWithAtprotoDid(
    did: string,
    handle: string,
    wantsCustomToken = false,
): Promise<{ ok: boolean; customToken?: string; uid?: string; reason?: string }> {
    const base = atprotoSystemBase();
    const systemToken = process.env.SYSTEM_AUTH_TOKEN;
    if (!base || !systemToken) return { ok: false, reason: 'misconfig' };

    const url = `${base.replace(/\/$/, '')}/api/v1/system/atproto/signin`;
    let res: Response;
    try {
        res = await fetch(url, {
            method: 'POST',
            headers: { Authorization: `Bearer ${systemToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ did, handle, mintCustomToken: wantsCustomToken }),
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
    return { ok: true, customToken: json.data?.customToken, uid: json.data?.uid };
}

/**
 * Park a custom token in the BFF's one-time-code store and return the code.
 *
 * The code is 32 random bytes so it survives being visible in a deep link that
 * a hostile app on the same device could observe; the `verifier` — which that
 * app never sees, since it only ever travelled app→apps/web over TLS — is what
 * actually authorises the redemption.
 */
export async function storeHandoffCode(
    customToken: string,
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
