import { Hono } from 'hono';
import { z } from 'zod';
import { requireSystemAuth } from '../../../middleware/system-auth.js';
import { createOtpSession } from '../../outbound/firebase/otp-sessions.js';
import {
    createRefreshToken,
    revokeRefreshTokenFamily,
    rotateRefreshToken,
} from '../../outbound/firebase/refresh-tokens.js';
import { mintSessionJwt } from '../../../lib/auth/session-jwt.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { logger } from '../../../lib/logger.js';

/**
 * System-auth credential-issuing endpoints, mounted at `/api/v1/system/auth`.
 *
 *   POST /session          — mint a session JWT + refresh token for a uid.
 *   POST /session/refresh  — spend a refresh token, get a fresh pair.
 *   POST /session/revoke   — end a session (sign-out).
 *   POST /browser-session  — mint the opaque `vps_` bearer the browser carries.
 *
 * **Every route here requires system-auth, NOT user-auth, and takes a `uid` or
 * a bare token outright.** None of them authenticate anybody; they express an
 * authentication their caller already performed. Reachable by an end user, the
 * first would be a sign-in-as-anyone endpoint. The only caller is apps/web's
 * server — the AT Protocol callback at login, and middleware at refresh.
 *
 * ## What used to be here
 *
 * `POST /mint-session-cookie`, which handed a Firebase ID token to
 * `adminAuth.createSessionCookie`. Identity phase 2 replaced the Firebase
 * session cookie with a JWT this service signs itself (`lib/auth/session-jwt.ts`),
 * which removed the last reason apps/web needed a Firebase ID token at all —
 * and with it the Identity Toolkit REST exchange, its dedicated unrestricted
 * API key, and the `iam.serviceAccounts.signBlob` grant that custom-token
 * minting required.
 *
 * The cookie is still SET by apps/web rather than here, unchanged and for the
 * unchanged reason: `Set-Cookie` is per-origin (see
 * `specs/auth-architecture.md` § Cross-Origin Topology). This service issues
 * credential values; apps/web decides how they are stored in a browser.
 */

const app = new Hono();

// NOTE: the routes below are deliberately NOT IP rate-limited. They are
// system-to-system, called by apps/web's server (authenticated by the shared
// SYSTEM_AUTH_TOKEN via requireSystemAuth). Every caller shares the web
// server's / load-balancer's IP, so an IP-keyed limit would collapse ALL
// logins into one bucket and throttle the whole system. Abuse is gated by the
// shared secret; per-user login rate limiting belongs at the apps/web edge.

// =============================================================================
// Vox Pop session JWT — mint, refresh, revoke (identity phase 2)
// =============================================================================

/**
 * The credential pair that replaced the Firebase session cookie.
 *
 * `sessionJwt` is signed, short-lived (15 min) and verified **offline** by
 * apps/web on every gated render — that offline property is the whole reason it
 * is a JWT and not another opaque token, since `requireSession()` runs on every
 * protected page and cannot afford a lookup. `refreshToken` is its opposite in
 * every respect: opaque, long-lived, stored, revocable, and useless as an API
 * credential.
 */
interface SessionPairResponse {
    sessionJwt: string;
    sessionExpiresAt: string;
    refreshToken: string;
    refreshExpiresAt: string;
    /**
     * Present only on a refresh that asked for one — see `mintBrowserSession`
     * below. Absent on the login mint, which gets its browser token from
     * `/browser-session` in a separate call.
     */
    browserToken?: string;
    browserExpiresAt?: string;
}

const SessionMintRequestSchema = z.object({
    uid: z.string().min(1),
    /**
     * Active org, lifted into the JWT as a claim so RSC can read it without a
     * lookup — the role the Firebase custom claim played. `null` means "no
     * active org"; omitting the field leaves the claim off entirely.
     */
    currentOrg: z.string().min(1).nullish(),
});

/**
 * `POST /api/v1/system/auth/session` — mint a session JWT + refresh token for
 * a uid that has just authenticated.
 *
 * The caller is apps/web's AT Protocol callback, which has just completed the
 * OAuth exchange with the user's PDS. See the file header on why every route
 * here is system-auth.
 */
app.post('/session', requireSystemAuth(), async (c) => {
    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const validation = SessionMintRequestSchema.safeParse(body);
    if (!validation.success) {
        return c.json(
            errorEnvelope(c, 'Invalid request body', { issues: validation.error.issues }),
            400,
        );
    }

    const { uid, currentOrg } = validation.data;
    const [session, refresh] = await Promise.all([
        mintSessionJwt(uid, currentOrg === undefined ? {} : { currentOrg }),
        createRefreshToken(uid),
    ]);

    return c.json({
        success: true,
        data: {
            sessionJwt: session.token,
            sessionExpiresAt: session.expiresAt.toISOString(),
            refreshToken: refresh.token,
            refreshExpiresAt: refresh.expiresAt.toISOString(),
        } satisfies SessionPairResponse,
    });
});

const SessionRefreshRequestSchema = z.object({
    refreshToken: z.string().min(1),
    /**
     * Ask for a replacement opaque browser token alongside the pair.
     *
     * apps/web sets this only when the browser-token cookie is *missing* while
     * the refresh token is still good — which happens when the 30-day `vps_`
     * record outlived by the session, or when the client deleted the cookie
     * after a 401. Both leave a browser that renders fine through RSC but
     * cannot authenticate a single `authenticatedApi` call, and re-minting here
     * is what makes that state self-healing on the next navigation.
     *
     * Deliberately opt-in rather than automatic: minting on every refresh would
     * write a new session record every 15 minutes per active user, and orphan
     * the previous one for its full 30 days.
     */
    mintBrowserSession: z.boolean().optional(),
});

/**
 * `POST /api/v1/system/auth/session/refresh` — spend a refresh token, get a
 * new pair.
 *
 * Called from apps/web's middleware when the session JWT is close to expiring.
 *
 * A rejected refresh returns **401 with a `reason`**. The caller redirects to
 * /login either way, but the reasons are kept distinct because only `reused`
 * is a security event: it means a spent token was replayed and the family has
 * been destroyed. `expired`/`unknown` is just an ended session.
 */
app.post('/session/refresh', requireSystemAuth(), async (c) => {
    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const validation = SessionRefreshRequestSchema.safeParse(body);
    if (!validation.success) {
        return c.json(
            errorEnvelope(c, 'Invalid request body', { issues: validation.error.issues }),
            400,
        );
    }

    const result = await rotateRefreshToken(validation.data.refreshToken);
    if (!result.ok) {
        if (result.reason === 'reused') {
            logger.warn('[auth] refresh rejected: token replay, family revoked');
        }
        // Distinct codes rather than one code plus a `reason` field: the
        // envelope's `code` is the contract's machine-readable discriminator,
        // and smuggling a second one alongside it means clients end up parsing
        // two things to make one decision.
        const code = (
            {
                unknown: 'REFRESH_UNKNOWN',
                expired: 'REFRESH_EXPIRED',
                reused: 'REFRESH_REUSED',
            } as const
        )[result.reason];

        return c.json(errorEnvelope(c, 'Refresh token rejected', { code }), 401);
    }

    // `currentOrg` is intentionally NOT carried across a refresh. Re-reading it
    // would cost a Firestore read on a path whose whole point is to be cheap,
    // and an org switch already forces its own re-mint.
    const [session, browser] = await Promise.all([
        mintSessionJwt(result.uid),
        validation.data.mintBrowserSession ? createOtpSession(result.uid) : null,
    ]);

    return c.json({
        success: true,
        data: {
            sessionJwt: session.token,
            sessionExpiresAt: session.expiresAt.toISOString(),
            refreshToken: result.next.token,
            refreshExpiresAt: result.next.expiresAt.toISOString(),
            ...(browser
                ? {
                      browserToken: browser.token,
                      browserExpiresAt: browser.expiresAt.toISOString(),
                  }
                : {}),
        } satisfies SessionPairResponse,
    });
});

const SessionRevokeRequestSchema = z.object({
    refreshToken: z.string().min(1),
});

/**
 * `POST /api/v1/system/auth/session/revoke` — end a session (sign-out).
 *
 * Revokes the token's whole **family**, not just the presented token: a
 * rotation chain's successor would otherwise stay live and the user would not
 * actually be signed out.
 *
 * Always answers 200, including for a token that was never issued. Sign-out
 * must not fail — a client that reads a revoke error as "stay signed in" is
 * worse than a no-op — and a distinguishable 404 would let a caller probe
 * which tokens exist.
 */
app.post('/session/revoke', requireSystemAuth(), async (c) => {
    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const validation = SessionRevokeRequestSchema.safeParse(body);
    if (!validation.success) {
        return c.json(
            errorEnvelope(c, 'Invalid request body', { issues: validation.error.issues }),
            400,
        );
    }

    await revokeRefreshTokenFamily(validation.data.refreshToken);
    return c.json({ success: true, data: null });
});

const BrowserSessionRequestSchema = z.object({
    uid: z.string().min(1),
});

/**
 * `POST /api/v1/system/auth/browser-session` — issue the opaque bearer token
 * that apps/web's browser code carries as `Authorization: Bearer`.
 *
 * The other half of taking the Firebase client SDK out of apps/web (identity
 * phase 1). A login yields credentials split by where each is presented:
 *
 *   - the **session JWT** (minted above) is what RSC verifies offline on every
 *     gated render, and rides in an HttpOnly cookie;
 *   - this **opaque token** is what the browser sends to the BFF, replacing the
 *     Firebase ID token that only the client SDK could mint or refresh.
 *
 * It is deliberately the *same* credential apps/public responders already
 * carry: `sessionVerifier` resolves any `vps_` token by server-side record
 * lookup, so every `requireAuth` route accepts this with no change. The storage
 * module is still named for OTP because the Firestore collection is — the
 * mechanism was never phone-specific, only its first caller was.
 *
 * Not folded into `/session`: this token has a 30-day life against the session
 * JWT's 15 minutes, and it is issued to surfaces (apps/public) that get no
 * session JWT at all. One endpoint returning credentials on two different
 * lifecycles would make both harder to reason about.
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
