import { OpenAPIHono, z } from '@hono/zod-openapi';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { createApiKey, getAccountBlock, listApiKeys, revokeApiKey, type ApiKeySummary } from '../../../lib/ports/bindings.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';

/**
 * Personal API keys, mounted at `/api/v1/users/me/api-keys`.
 *
 *   GET    /       — list the viewer's keys (never the secrets).
 *   POST   /       — make a key; the secret is in this response and nowhere else.
 *   DELETE /{id}   — revoke a key.
 *
 * All three are creator-session only — the `requireAuth()` default — and that
 * is load-bearing: an `api`-audience token must never be able to mint or revoke
 * keys, or one leaked key could make itself permanent. A script exchanges its
 * key at `POST /api/v1/auth/token` (`auth-token.ts`).
 */

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

const ApiKeyViewSchema = z
    .object({
        id: z.string(),
        name: z.string(),
        /** Last four characters of the key. */
        hint: z.string(),
        createdAt: z.string(),
        lastUsedAt: z.string().nullable(),
        revokedAt: z.string().nullable(),
    })
    .openapi('ApiKey');

function toView(k: ApiKeySummary): z.infer<typeof ApiKeyViewSchema> {
    return {
        id: k.id,
        name: k.name,
        hint: k.hint,
        createdAt: k.createdAt.toISOString(),
        lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
        revokedAt: k.revokedAt?.toISOString() ?? null,
    };
}

const listRoute = createAppRoute({
    method: 'get',
    path: '/',
    tags: ['API keys'],
    operationId: 'listApiKeys',
    summary: "List the viewer's API keys",
    description: 'Every key the viewer has made, revoked ones included, newest first. Never returns a secret.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    responses: {
        200: jsonResponse(z.object({ items: z.array(ApiKeyViewSchema) }), "The viewer's API keys"),
        401: errorResponse('Not authenticated'),
    },
});

app.openapi(listRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const keys = await listApiKeys(uid);
    return c.json({ success: true as const, data: { items: keys.map(toView) } }, 200);
});

const CreateApiKeyBodySchema = z.object({
    name: z.string().trim().min(1).max(64).openapi({ description: 'A label, e.g. "Export script on my laptop"' }),
});

const createRoute = createAppRoute({
    method: 'post',
    path: '/',
    tags: ['API keys'],
    operationId: 'createApiKey',
    summary: 'Create an API key',
    description:
        'Returns the new key in `key`. **This is the only time the key is shown**: only a hash is stored. ' +
        'Exchange it at `POST /api/v1/auth/token` for a short-lived token the export routes accept. ' +
        'At most 10 live keys per account.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.hourly)] as const,
    request: { body: { content: { 'application/json': { schema: CreateApiKeyBodySchema } } } },
    responses: {
        200: jsonResponse(ApiKeyViewSchema.extend({ key: z.string() }), 'The new key, with its secret'),
        400: errorResponse('Validation failed'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Account disabled or deactivated'),
        409: errorResponse('Too many live keys — revoke one first'),
    },
});

app.openapi(createRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const block = await getAccountBlock(uid);
    if (block) {
        return c.json(
            errorEnvelope(
                c,
                block === 'deactivated'
                    ? 'This account was deactivated. Contact support to restore it.'
                    : 'This account has been disabled',
                { code: block === 'deactivated' ? 'account_deactivated' : 'account_disabled' },
            ),
            403,
        );
    }
    const { name } = c.req.valid('json');
    const result = await createApiKey(uid, name);
    if (!result.ok) {
        return c.json(
            errorEnvelope(c, 'You already have 10 active API keys. Revoke one to make another.', {
                code: 'api_key_limit',
            }),
            409,
        );
    }
    return c.json({ success: true as const, data: { ...toView(result.summary), key: result.key } }, 200);
});

const revokeRoute = createAppRoute({
    method: 'delete',
    path: '/{id}',
    tags: ['API keys'],
    operationId: 'revokeApiKey',
    summary: 'Revoke an API key',
    description:
        'Stops the key being exchanged for new tokens. A token already issued from it stays valid until it ' +
        'expires, at most 15 minutes later.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: { params: z.object({ id: z.string().min(1).max(64) }) },
    responses: {
        200: jsonResponse(z.object({ id: z.string() }), 'The key was revoked'),
        401: errorResponse('Not authenticated'),
        404: errorResponse('No live key with that id'),
    },
});

app.openapi(revokeRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { id } = c.req.valid('param');
    if (!(await revokeApiKey(uid, id))) {
        return c.json(errorEnvelope(c, 'API key not found'), 404);
    }
    return c.json({ success: true as const, data: { id } }, 200);
});

export { app as usersApiKeysRoute };
