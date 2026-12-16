import { OpenAPIHono, z } from '@hono/zod-openapi';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { revokeRefreshTokenFamily } from '../../../lib/ports/bindings.js';
import { renewSession } from '../../../lib/identity/issue-session.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';
import { logger } from '../../../lib/logger.js';

/**
 * Session renewal for clients that hold a refresh token directly, mounted at
 * `/api/v1/auth/session`.
 *
 *   POST /refresh — spend a refresh token, get a fresh pair.
 *   POST /revoke  — end the session (sign-out).
 *
 * ## Why these exist alongside the system-auth pair
 *
 * `system-auth-mint.ts` has routes by the same names, and they are **not**
 * duplicates — they differ in who is allowed to call them and how the caller is
 * authenticated:
 *
 *   - The system pair is `SYSTEM_AUTH_TOKEN`-gated and exists for **apps/web's
 *     server**, which holds the refresh token in an HttpOnly cookie the browser
 *     cannot read. The browser asks its own server; the server asks here.
 *   - These are for **apps/mobile**, which is a native app. It has no cookies,
 *     no server of its own, and no share of a system secret — it holds the
 *     refresh token itself, in device storage.
 *
 * apps/mobile could not use the system pair without shipping `SYSTEM_AUTH_TOKEN`
 * inside an APK, which would hand every installer a sign-in-as-anyone
 * credential. So the credential the device already has is the credential it
 * presents.
 *
 * ## "Unauthenticated" is the wrong word for these
 *
 * There is no `requireAuth()` here, and that is correct rather than a gap.
 * `exchange-code`'s docblock notes that the BFF should not expose an
 * unauthenticated endpoint that hands out sessions — this does not. **The
 * refresh token IS the authentication**: it is 256 bits of unguessable secret,
 * stored as a digest, single-use, and bound to one family whose privilege tier
 * was fixed at login. That is the standard OAuth 2.1 token endpoint, and it is
 * the one place a refresh token is ever accepted.
 *
 * What it deliberately cannot do: name its own audience, name its own lifetime,
 * or authenticate anything else. `renewSession` reads both off the stored record
 * (`refresh-tokens.ts`), so a client cannot rotate its way up a privilege tier
 * or into an immortal session.
 *
 * Unlike the system routes, these ARE IP rate-limited — the callers are real
 * devices on real networks rather than one web server, so a per-IP bucket
 * behaves the way it is meant to.
 */

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

const RefreshRequestSchema = z.object({
    refreshToken: z.string().min(1),
});

const RefreshResponseSchema = z
    .object({
        accessToken: z.string(),
        accessExpiresAt: z.string(),
        refreshToken: z.string().optional(),
        refreshExpiresAt: z.string().optional(),
    })
    .openapi('RefreshSessionResult');

const refreshRoute = createAppRoute({
    method: 'post',
    path: '/refresh',
    tags: ['Auth'],
    operationId: 'refreshSession',
    security: [],
    summary: 'Refresh a native client session',
    description:
        'Spend a refresh token to receive a fresh access token and rotated refresh token. ' +
        'The refresh token itself is the credential; callers must single-flight concurrent refreshes.',
    middleware: [rateLimit(RATE_LIMITS.burst)] as const,
    request: {
        body: {
            required: true,
            content: { 'application/json': { schema: RefreshRequestSchema } },
        },
    },
    responses: {
        200: jsonResponse(RefreshResponseSchema, 'Rotated session token pair'),
        400: errorResponse('Invalid JSON or missing refreshToken'),
        401: errorResponse('Refresh token unknown, expired, or reused (family revoked)'),
    },
});

/**
 * `POST /api/v1/auth/session/refresh` — spend a refresh token, get a new pair.
 *
 * A rejected refresh returns **401 with a code**. The client signs out either
 * way, but the reasons stay distinct because only `reused` is a security event:
 * a spent token was replayed and the family has been destroyed. `expired` /
 * `unknown` is just an ended session.
 *
 * Callers must **single-flight** this. An app resuming from background can fire
 * an outbox flush, a pull and a refetch at once, and if each redeems the same
 * refresh token the BFF sees concurrent redemptions — which reuse detection
 * reads as theft, killing the family and signing the user out. The 30-second
 * grace window in `refresh-tokens.ts` absorbs honest races; it is a backstop,
 * not a licence to skip the mutex.
 */
app.openapi(refreshRoute, async (c) => {
    const { refreshToken } = c.req.valid('json');

    const result = await renewSession(refreshToken);
    if (!result.ok) {
        if (result.reason === 'reused') {
            logger.warn('[auth] refresh rejected: token replay, family revoked');
        }
        const code = (
            {
                unknown: 'REFRESH_UNKNOWN',
                expired: 'REFRESH_EXPIRED',
                reused: 'REFRESH_REUSED',
            } as const
        )[result.reason];

        return c.json(errorEnvelope(c, 'Refresh token rejected', { code }), 401);
    }

    const { session } = result;
    return c.json(
        {
            success: true as const,
            data: {
                accessToken: session.accessToken,
                accessExpiresAt: session.accessExpiresAt.toISOString(),
                refreshToken: session.refreshToken,
                refreshExpiresAt: session.refreshExpiresAt?.toISOString(),
            },
        },
        200,
    );
});

const RevokeRequestSchema = z.object({
    refreshToken: z.string().min(1),
});

const revokeRoute = createAppRoute({
    method: 'post',
    path: '/revoke',
    tags: ['Auth'],
    operationId: 'revokeSession',
    security: [],
    summary: 'Revoke a refresh token family (sign out)',
    description:
        'Revokes the entire rotation family for the presented refresh token. ' +
        'Always answers 200, even for an unknown token, so sign-out cannot fail or act as an oracle.',
    middleware: [rateLimit(RATE_LIMITS.burst)] as const,
    request: {
        body: {
            required: true,
            content: { 'application/json': { schema: RevokeRequestSchema } },
        },
    },
    responses: {
        200: jsonResponse(z.null(), 'Session family revoked'),
        400: errorResponse('Invalid JSON or missing refreshToken'),
    },
});

/**
 * `POST /api/v1/auth/session/revoke` — sign out.
 *
 * Revokes the token's whole **family**, not just the presented token: a
 * rotation chain's successor would otherwise stay live and the user would not
 * actually be signed out.
 *
 * Always answers 200, including for a token that was never issued. Sign-out must
 * not fail — a client that reads a revoke error as "stay signed in" is worse
 * than a no-op — and a distinguishable 404 would let a caller probe which
 * tokens exist.
 *
 * This is what makes mobile sign-out mean something. The `vps_` path it replaces
 * went through `POST /auth/otp/revoke`, which authenticated with the very token
 * it destroyed; a refresh token is not an API credential, so revocation could
 * not work that way and gets its own route.
 */
app.openapi(revokeRoute, async (c) => {
    const { refreshToken } = c.req.valid('json');
    await revokeRefreshTokenFamily(refreshToken);
    return c.json({ success: true as const, data: null }, 200);
});

export { app as authSessionRoute };
