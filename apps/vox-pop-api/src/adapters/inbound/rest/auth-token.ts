import { OpenAPIHono, z } from '@hono/zod-openapi';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { isUserDisabled, redeemApiKey } from '../../../lib/ports/bindings.js';
import { mintSessionJwt } from '../../../lib/auth/session-jwt.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { logger } from '../../../lib/logger.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';

/**
 * `POST /api/v1/auth/token` — exchange a personal API key for an access token.
 *
 * Like `auth-session.ts`'s refresh route, there is no `requireAuth()` here
 * because **the key is the authentication**: 256 bits of secret, stored as a
 * digest, revocable from settings. What comes back is an ordinary session JWT
 * with the `api` audience and a 15-minute life, verified offline like every
 * other session — so revoking a key ends access within 15 minutes, and no route
 * pays a database read to check a key.
 *
 * The audience is the whole privilege story. `requireAuth()` defaults to
 * creator-only, so an `api` token is refused (403) everywhere except routes that
 * name it — today, `GET /api/v1/exports/replies`. Nothing a key can do reaches
 * posting, settings, or the key routes themselves.
 */

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

const TokenRequestSchema = z.object({
    apiKey: z.string().min(1).max(256).openapi({ description: 'A key from `POST /api/v1/users/me/api-keys`' }),
});

const TokenResponseSchema = z.object({
    accessToken: z.string(),
    tokenType: z.literal('Bearer'),
    /** ISO 8601. Exchange the key again after this. */
    expiresAt: z.string(),
});

const tokenRoute = createAppRoute({
    method: 'post',
    path: '/',
    tags: ['Auth'],
    operationId: 'exchangeApiKey',
    summary: 'Exchange an API key for an access token',
    description:
        'Returns a Bearer token valid for 15 minutes on the routes that accept API access (the bulk export). ' +
        'Exchange the key again when it expires. A revoked or unknown key gets 401.',
    // The key in the body is the credential; no bearer is read.
    security: [],
    // In the public spec: a partner calls this before it holds any token.
    'x-voxpop-public': true,
    middleware: [rateLimit(RATE_LIMITS.auth)] as const,
    request: { body: { content: { 'application/json': { schema: TokenRequestSchema } } } },
    responses: {
        200: jsonResponse(TokenResponseSchema, 'An api-audience access token'),
        400: errorResponse('Validation failed'),
        401: errorResponse('Unknown or revoked API key'),
        403: errorResponse('Account disabled'),
    },
});

app.openapi(tokenRoute, async (c) => {
    const { apiKey } = c.req.valid('json');

    const redeemed = await redeemApiKey(apiKey);
    if (!redeemed) {
        return c.json(errorEnvelope(c, 'Unknown or revoked API key', { code: 'invalid_api_key' }), 401);
    }

    // Same check a login makes (`issue-session.ts`): a disabled account gets no
    // new credential of any kind.
    if (await isUserDisabled(redeemed.uid)) {
        return c.json(errorEnvelope(c, 'This account has been disabled', { code: 'ACCOUNT_DISABLED' }), 403);
    }

    const { token, expiresAt } = await mintSessionJwt(redeemed.uid, {}, 'api');
    logger.info({ uid: redeemed.uid, keyId: redeemed.keyId }, '[auth-token] api key exchanged');
    return c.json(
        {
            success: true as const,
            data: { accessToken: token, tokenType: 'Bearer' as const, expiresAt: expiresAt.toISOString() },
        },
        200,
    );
});

export { app as authTokenRoute };
