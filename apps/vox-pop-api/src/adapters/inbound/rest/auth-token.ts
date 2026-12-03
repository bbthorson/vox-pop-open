import { OpenAPIHono, z } from '@hono/zod-openapi';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { getAccountBlock, redeemApiKey } from '../../../lib/ports/bindings.js';
import { mintSessionJwt } from '../../../lib/auth/session-jwt.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { logger } from '../../../lib/logger.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, errorExample, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';
import { ACCOUNT_DEACTIVATED_CODE, ACCOUNT_DISABLED_CODE } from '../../../lib/identity/issue-session.js';
import type { ErrorCode } from '../../../lib/error-codes.js';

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
    'x-voxpop-public-description':
        'Exchange a personal API key for a Bearer access token. The token is valid for 15 minutes on every ' +
        'operation that accepts API access; when it expires, exchange the key again. Keys do not expire on their ' +
        'own, so a revoked key stops working within 15 minutes.\n\n' +
        'Create and revoke keys from your Vox Pop account. Treat a key like a password: it is shown once, and ' +
        'anyone holding it can export your replies.',
    // The handler's own codes. The rate-limit and server-error codes are added
    // from the middleware by `createAppRoute`.
    'x-voxpop-error-codes': ['validation_failed', 'invalid_api_key', 'account_disabled'],
    middleware: [rateLimit(RATE_LIMITS.auth)] as const,
    request: { body: { content: { 'application/json': { schema: TokenRequestSchema } } } },
    responses: {
        200: jsonResponse(TokenResponseSchema, 'An api-audience access token', {
            example: {
                success: true,
                data: {
                    accessToken: 'eyJhbGciOiJFUzI1NiIsImtpZCI6IjEifQ.eyJzdWIiOiJ1c2VyXzEyMyJ9.c2lnbmF0dXJl',
                    tokenType: 'Bearer',
                    expiresAt: '2026-10-16T12:15:00.000Z',
                },
            },
        }),
        400: errorResponse('Validation failed', { example: errorExample('validation_failed', 'Invalid request body') }),
        401: errorResponse('Unknown or revoked API key', {
            example: errorExample('invalid_api_key', 'Unknown or revoked API key'),
        }),
        403: errorResponse('Account disabled', {
            example: errorExample('account_disabled', 'This account has been disabled'),
        }),
    },
});

app.openapi(tokenRoute, async (c) => {
    const { apiKey } = c.req.valid('json');

    const redeemed = await redeemApiKey(apiKey);
    if (!redeemed) {
        return c.json(errorEnvelope(c, 'Unknown or revoked API key', { code: 'invalid_api_key' satisfies ErrorCode }), 401);
    }

    // Same check a login makes (`issue-session.ts`): a disabled or deactivated
    // account gets no new credential of any kind.
    const block = await getAccountBlock(redeemed.uid);
    if (block) {
        return c.json(
            errorEnvelope(
                c,
                block === 'deactivated'
                    ? 'This account was deactivated. Contact support to restore it.'
                    : 'This account has been disabled',
                { code: block === 'deactivated' ? ACCOUNT_DEACTIVATED_CODE : ACCOUNT_DISABLED_CODE },
            ),
            403,
        );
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
