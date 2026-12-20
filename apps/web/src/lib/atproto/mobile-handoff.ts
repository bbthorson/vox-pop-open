import { NextResponse } from 'next/server';
import logger from '@vox-pop/bff-client/logger';
import { resolveSystemAuthToken } from '@vox-pop/bff-client/system-auth-token';

/**
 * Shared pieces of the AT Protocol login handoff.
 *
 * Extracted from `/api/v1/atproto/callback/route.ts` when mobile got its own
 * redirect URI: both callback routes call the same BFF system endpoints, and a
 * second copy of the fetch/timeout/error-shape logic is the kind of duplication
 * that drifts silently — one route gaining a fix the other never gets.
 *
 * apps/web has no direct database access, so every write here is delegated to
 * the BFF's system endpoints and authenticated with `SYSTEM_AUTH_TOKEN_WEB`.
 */

const SYSTEM_CALL_TIMEOUT_MS = 5_000;

/**
 * 32 bytes of CSPRNG entropy, base64url-encoded.
 *
 * WebCrypto + `btoa` rather than `node:crypto`'s `randomBytes(…).toString(
 * 'base64url')`: keeping the AT Proto OAuth cluster on web-standard primitives
 * means it carries no runtime assumption beyond "has WebCrypto".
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
 * Call the BFF to find/create the user for this DID (login flow).
 *
 * `uid` is the answer both callers want, and the only thing this route
 * returns. The browser path completes the login server-side from the uid alone
 * (`lib/auth/server-login.ts`); the mobile path mints a session with
 * {@link mintMobileSession}.
 */
export async function signInWithAtprotoDid(
    did: string,
    handle: string,
): Promise<{ ok: boolean; uid?: string; reason?: string }> {
    const base = atprotoSystemBase();
    const systemToken = resolveSystemAuthToken(['web']);
    if (!base || !systemToken) return { ok: false, reason: 'misconfig' };

    const url = `${base.replace(/\/$/, '')}/api/v1/system/atproto/signin`;
    let res: Response;
    try {
        res = await fetch(url, {
            method: 'POST',
            headers: { Authorization: `Bearer ${systemToken}`, 'Content-Type': 'application/json' },
            // No handle when it didn't verify (common for did:web): the BFF signs
            // the DID in without one rather than refusing it.
            body: JSON.stringify(handle ? { did, handle } : { did }),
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

/** The credentials a mobile login yields. */
interface MobileSessionCredentials {
    /** The session JWT the app presents on every request. */
    accessToken: string;
    accessExpiresAt: string;
    /**
     * The rotating refresh token the app spends to renew. Its family lives **30
     * days idle** rather than the browser's 5 — see the `client: 'native'`
     * argument below.
     */
    refreshToken: string;
    refreshExpiresAt: string;
}

/**
 * Discriminated on `ok`, so a caller that checks it gets every credential
 * without re-testing each one. An earlier shape made them all optional and
 * pushed that testing onto the callback, which promptly checked only one.
 */
type MintedMobileSession =
    | ({ ok: true } & MobileSessionCredentials)
    | { ok: false; reason: string };

/**
 * Mint the credentials apps/mobile carries.
 *
 * ## The JWT pair only, since collapse phase 3c
 *
 * This used to also mint the opaque `vps_` token, and
 * `docs/mobile-identity-cutover.md` § 2 gave a real argument for keeping it: the
 * JWT's one advantage is offline verification, which serves apps/web's RSC gate
 * and nothing on a handset, while a 15-minute TTL and a rotating family are
 * awkward for a client that flushes an offline outbox from several concurrent
 * requests on resume.
 *
 * Phase 3c answered both halves rather than overruling them. The concurrency
 * objection is met by a single-flight refresh mutex in the app
 * (`apps/mobile/src/auth/session-store.ts`), the pattern already proven on
 * apps/web. The idle-session objection — "a phone unused over a long weekend
 * comes back dead" — is met by `client: 'native'` below, which gives the refresh
 * family the same 30 days the `vps_` token had.
 *
 * What is left is a strict improvement on what it replaces: the credential
 * presented on every request drops from a 30-day bearer to a 15-minute one, and
 * the 30 days moves to a rotating, revocable token that authenticates nothing.
 */
export async function mintMobileSession(uid: string): Promise<MintedMobileSession> {
    const base = atprotoSystemBase();
    const systemToken = resolveSystemAuthToken(['web']);
    if (!base || !systemToken) return { ok: false, reason: 'misconfig' };

    const url = `${base.replace(/\/$/, '')}/api/v1/system/auth/session`;
    let res: Response;
    try {
        res = await fetch(url, {
            method: 'POST',
            headers: { Authorization: `Bearer ${systemToken}`, 'Content-Type': 'application/json' },
            // `creator`: apps/mobile is a first-party client of the full
            // account, not a responder surface. The tier follows privilege, not
            // runtime — see `SESSION_AUDIENCES` in `@vox-pop/shared`.
            //
            // `native`: orthogonal to the tier, and the only thing that varies
            // by device. It buys a 30-day idle refresh family instead of 5
            // days, which is parity with the token this replaces rather than a
            // concession — re-signing in on mobile means the whole
            // web-brokered AT Protocol ceremony.
            body: JSON.stringify({ uid, audience: 'creator', client: 'native' }),
            signal: AbortSignal.timeout(SYSTEM_CALL_TIMEOUT_MS),
        });
    } catch (err) {
        logger.error({ err }, '[AT Proto] mobile session mint HTTP failed');
        return { ok: false, reason: 'transport' };
    }

    if (!res.ok) {
        const body = await res.text().catch(() => '');
        logger.error({ status: res.status, body }, '[AT Proto] mobile session mint rejected');
        if (res.status === 403 && /"(account_disabled|ACCOUNT_DISABLED)"/.test(body)) {
            return { ok: false, reason: 'account_disabled' };
        }
        if (res.status === 403 && /"account_deactivated"/.test(body)) {
            return { ok: false, reason: 'account_deactivated' };
        }
        return { ok: false, reason: `upstream_${res.status}` };
    }

    const json = await res.json();
    const d = json.data ?? {};
    const credentials = {
        accessToken: d.accessToken,
        accessExpiresAt: d.accessExpiresAt,
        refreshToken: d.refreshToken,
        refreshExpiresAt: d.refreshExpiresAt,
    };

    // All four or none. A partial set is a login the device cannot complete, and
    // the handoff store refuses to park one — better to fail here, where there
    // is a deep link to report an error on, than at redemption.
    if (Object.values(credentials).some((v) => typeof v !== 'string' || !v)) {
        logger.error('[AT Proto] mobile session mint returned an incomplete credential set');
        return { ok: false, reason: 'mint_shape' };
    }

    return { ok: true, ...(credentials as MobileSessionCredentials) };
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
    entry: {
        uid: string;
        /** The JWT pair — the whole credential set the device redeems. */
        accessToken: string;
        accessExpiresAt: string;
        refreshToken: string;
        refreshExpiresAt: string;
    },
    verifier: string,
): Promise<{ ok: boolean; code?: string; reason?: string }> {
    const base = atprotoSystemBase();
    const systemToken = resolveSystemAuthToken(['web']);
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
