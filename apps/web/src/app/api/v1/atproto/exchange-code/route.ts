import { NextRequest } from 'next/server';
import { rateLimit, RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';
import { jsonData, jsonError } from '@vox-pop/bff-client/route-envelope';
import logger from '@vox-pop/bff-client/logger';
import { z } from 'zod';
import { resolveSystemAuthToken } from '@vox-pop/bff-client/system-auth-token';

export const dynamic = 'force-dynamic';

/**
 * POST /api/v1/atproto/exchange-code
 *
 * Redeems the one-time code apps/mobile received over the
 * `voxpop://auth/callback` deep link for the session token the callback route
 * parked in the BFF's handoff store. The app writes it to its session store and
 * carries it as `Authorization: Bearer` from then on.
 *
 * Until identity phase 4 the parked value was a Firebase custom token, and the
 * app finished by calling `signInWithCustomToken`. It then became the opaque
 * `vps_` bearer, and since collapse phase 3c it is the session JWT pair — an
 * access token the app presents, and a rotating refresh token it spends against
 * `POST /api/v1/auth/session/refresh` on the BFF. There is no exchange step left
 * on the device either way.
 *
 * This is the mobile counterpart of the browser login, which finishes with
 * `Set-Cookie` in the callback itself. A native app can't be served that way —
 * the in-app browser's jar is not reachable from the app's own `fetch` — hence
 * the code.
 *
 * ## Why the public face is here and not on the BFF
 *
 * The store itself lives on the BFF (apps/web has no direct Firestore access)
 * behind system-auth. Fronting it here keeps apps/web the single auth origin
 * the mobile app talks to for the whole ceremony, and — more importantly —
 * means the BFF never exposes an unauthenticated endpoint that hands out
 * sessions. Costs one extra hop on a once-per-login call.
 *
 * ## Authentication
 *
 * Unauthenticated by necessity: the caller has no session yet — that is what
 * it is trying to obtain. What guards it is the `verifier`, generated on-device
 * and sent to `authorize-login` over TLS. It never appears in the deep link, so
 * an app that hijacked the `voxpop://` scheme holds the code but cannot redeem
 * it. `RATE_LIMITS.auth` (5/min) bounds guessing on top of that.
 */

const SYSTEM_CALL_TIMEOUT_MS = 5_000;

const BodySchema = z.object({
    // Both bounds mirror the BFF's `system-atproto-handoff.ts` so a value that
    // would be rejected there is rejected here instead of after a round trip.
    code: z.string().min(1).max(256),
    verifier: z.string().min(32).max(512),
});

export async function POST(req: NextRequest) {
    const rateLimitResult = await rateLimit(req, RATE_LIMITS.auth);
    if (rateLimitResult) return rateLimitResult;

    let body: unknown;
    try {
        body = await req.json();
    } catch {
        return jsonError('Invalid JSON body', 400);
    }

    const validation = BodySchema.safeParse(body);
    if (!validation.success) {
        return jsonError('Invalid request body', 400);
    }

    const base = process.env.VOXPOP_API_BASE_URL;
    const systemToken = resolveSystemAuthToken(['web']);
    if (!base || !systemToken) {
        logger.error('[AT Proto] exchange-code misconfigured — missing API base or system token');
        return jsonError('Sign-in is unavailable', 500);
    }

    const { code, verifier } = validation.data;
    const url = `${base.replace(/\/$/, '')}/api/v1/system/atproto-handoff/${encodeURIComponent(code)}/consume`;

    let res: Response;
    try {
        res = await fetch(url, {
            method: 'POST',
            headers: { Authorization: `Bearer ${systemToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ verifier }),
            signal: AbortSignal.timeout(SYSTEM_CALL_TIMEOUT_MS),
        });
    } catch (err) {
        logger.error({ err }, '[AT Proto] handoff consume HTTP failed');
        return jsonError('Could not complete sign-in', 502);
    }

    if (!res.ok) {
        // Every rejection collapses to one flat 400. The BFF already refuses to
        // distinguish missing / expired / consumed / wrong-verifier so it can't
        // be used as an oracle; passing its status through would undo that.
        logger.warn({ status: res.status }, '[AT Proto] handoff consume rejected');
        return jsonError('Invalid or expired code', 400);
    }

    const json = (await res.json().catch(() => ({}))) as {
        data?: {
            uid?: string;
            accessToken?: string;
            accessExpiresAt?: string;
            refreshToken?: string;
            refreshExpiresAt?: string;
        };
    };
    const { uid, accessToken, accessExpiresAt, refreshToken, refreshExpiresAt } = json.data ?? {};

    // All or nothing. A partial set is a sign-in the device cannot complete:
    // an access token with no refresh token gives it fifteen minutes and no way
    // to renew, which would present as the app logging itself out shortly after
    // a successful login.
    if (!uid || !accessToken || !accessExpiresAt || !refreshToken || !refreshExpiresAt) {
        logger.error('[AT Proto] handoff consume returned an incomplete session');
        return jsonError('Could not complete sign-in', 502);
    }

    // The session JWT pair, which is the whole credential set since collapse
    // phase 3c. The opaque `sessionToken` that used to lead this response is
    // gone: the app presents `accessToken` now, and returning a `vps_` bearer
    // beside it would mean minting a 30-day credential nothing reads.
    //
    // `uid` rides along because the app keys local state (onboarding flags,
    // push registration) on it before any authenticated read returns.
    return jsonData({
        user: { uid },
        accessToken,
        accessExpiresAt,
        refreshToken,
        refreshExpiresAt,
    });
}
