import { Hono } from 'hono';
import { z } from 'zod';
import { requireSystemAuth } from '../../../middleware/system-auth.js';
import { mintSessionCookie } from '../../outbound/firebase/user-auth.js';
import { createOtpSession } from '../../outbound/firebase/otp-sessions.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { logger } from '../../../lib/logger.js';

/**
 * System-auth session-cookie minting endpoint mounted at
 * `/api/v1/system/auth/mint-session-cookie`.
 *
 *   POST /mint-session-cookie — exchange a Firebase ID token for a
 *                                session cookie value.
 *
 * **Requires system-auth, NOT user-auth.** The caller is apps/web's
 * `ensureSessionCookie` shim, which receives the ID token from the
 * browser (in the `Authorization` header) and forwards it here. End
 * users must never hit this endpoint — it would let an attacker
 * mint long-lived session cookies for any ID token they control.
 *
 * Ported off the retiring core-api (Stream 4 F7 G1) verbatim from
 * `apps/core-api/.../system-auth-mint.ts` — same system-auth posture,
 * same `createSessionCookie` call, same envelope. apps/web's
 * `packages/web-api/session-management.ts` flips its base URL from
 * CORE_API_BASE_URL to VOXPOP_API_BASE_URL; no other change. This is on
 * the critical login path (`ensureSessionCookie` runs on every login),
 * so the route had to land on the BFF before core-api can be retired.
 * The `/auth/session` route itself stays on apps/web because the cookie
 * has to be set on apps/web's response (per-origin cookie semantics —
 * see specs/auth-architecture.md § Cross-Origin Topology).
 *
 * ## Body shape
 *
 *   { idToken: string, expiresInMs: number }
 *
 * `expiresInMs` is bounded to match Firebase's allowed range
 * (5 min to 14 days). Tighter bounds can be applied by the caller —
 * apps/web uses 5 days, matching the previous default in
 * `SESSION_DURATION_SECONDS`.
 *
 * ## Response
 *
 *   200 { success: true, data: { sessionCookie: string } }
 *
 *   400 { success: false, error: { message, code: 'INVALID_ID_TOKEN' }, requestId }
 *        — Firebase rejected the ID token (expired, revoked, malformed,
 *        wrong project, etc.). The `code` discriminator lets the
 *        caller surface a 401 to the end user without re-parsing the
 *        message.
 */

const MintRequestSchema = z.object({
    /**
     * Firebase ID token to exchange. Validated by the underlying
     * `adminAuth.createSessionCookie` call (we don't pre-validate here
     * — Firebase's verifier owns the rules).
     */
    idToken: z.string().min(1),
    /**
     * Session cookie lifetime in milliseconds. Firebase enforces
     * 5 minutes ≤ expiresIn ≤ 14 days; we enforce the same bounds
     * here so a misconfigured caller gets a 400 instead of a 500.
     */
    expiresInMs: z
        .number()
        .int()
        .min(5 * 60 * 1000, 'expiresInMs must be at least 5 minutes')
        .max(14 * 24 * 60 * 60 * 1000, 'expiresInMs must be at most 14 days'),
});

const app = new Hono();

// NOTE: deliberately NOT IP rate-limited. This is a system-to-system endpoint
// called by apps/web's server during login (authenticated by the shared
// SYSTEM_AUTH_TOKEN via requireSystemAuth). Every caller shares the web
// server's / load-balancer's IP, so an IP-keyed limit would collapse ALL
// logins into one bucket and throttle the whole system. Abuse is gated by the
// shared secret; per-user login rate limiting belongs at the apps/web edge.
app.post('/mint-session-cookie', requireSystemAuth(), async (c) => {
    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const validation = MintRequestSchema.safeParse(body);
    if (!validation.success) {
        return c.json(
            errorEnvelope(c, 'Invalid request body', { issues: validation.error.issues }),
            400,
        );
    }

    const { idToken, expiresInMs } = validation.data;

    try {
        const sessionCookie = await mintSessionCookie(idToken, expiresInMs);
        return c.json({ success: true, data: { sessionCookie } });
    } catch (err) {
        // Firebase rejects the ID token: expired, revoked, malformed,
        // from a different project, etc. Surface as 400 with a
        // discriminator code so apps/web can map to a 401 for the end
        // user without scraping the message. Anything else (Firebase
        // outage, network) falls through to the error handler as 500.
        const code = (err as { code?: string })?.code ?? '';
        const fbAuthError = code.startsWith('auth/');
        if (fbAuthError) {
            const message = err instanceof Error ? err.message : String(err);
            logger.info(
                { code, message },
                '[auth] createSessionCookie rejected ID token',
            );
            return c.json(
                errorEnvelope(c, 'Invalid ID token', { code: 'INVALID_ID_TOKEN' }),
                400,
            );
        }
        throw err;
    }
});

const BrowserSessionRequestSchema = z.object({
    uid: z.string().min(1),
});

/**
 * `POST /api/v1/system/auth/browser-session` — issue the opaque bearer token
 * that apps/web's browser code carries as `Authorization: Bearer`.
 *
 * The other half of taking the Firebase client SDK out of apps/web (identity
 * phase 1). Two credentials come out of one login, split by where each is
 * presented:
 *
 *   - the **session cookie** (minted above) is what RSC verifies offline on
 *     every gated render, and stays HttpOnly;
 *   - this **opaque token** is what the browser sends to the BFF, replacing the
 *     Firebase ID token that only the client SDK could mint or refresh.
 *
 * It is deliberately the *same* credential apps/public responders already
 * carry: `sessionVerifier` resolves any `vps_` token by server-side record
 * lookup, so every `requireAuth` route accepts this with no change. The storage
 * module is still named for OTP because the Firestore collection is — the
 * mechanism was never phone-specific, only its first caller was.
 *
 * **System-auth, not user-auth, and it takes a `uid` outright** — so it must
 * never be reachable by an end user, exactly like `mint-session-cookie` above.
 * The only caller is apps/web's AT Protocol callback, which has just verified
 * the OAuth exchange with the user's PDS.
 */
app.post('/browser-session', requireSystemAuth(), async (c) => {
    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const validation = BrowserSessionRequestSchema.safeParse(body);
    if (!validation.success) {
        return c.json(
            errorEnvelope(c, 'Invalid request body', { issues: validation.error.issues }),
            400,
        );
    }

    const session = await createOtpSession(validation.data.uid);
    return c.json({
        success: true,
        data: { token: session.token, expiresAt: session.expiresAt.toISOString() },
    });
});

export { app as systemAuthMintRoute };
