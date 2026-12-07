import { OpenAPIHono, z } from '@hono/zod-openapi';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import {
    createInboundWebhook,
    getAccountBlock,
    listInboundWebhooks,
    revokeInboundWebhook,
    updateInboundWebhook,
    type InboundWebhookSummary,
} from '../../../lib/ports/bindings.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';

/**
 * Per-user inbound audio webhooks, mounted at `/api/v1/users/me/inbound-webhooks`.
 *
 *   GET    /       — list the viewer's webhooks (never the tokens).
 *   POST   /       — create a webhook; the bearer token is returned once here.
 *   PATCH  /{id}   — rename or change the default target prompt.
 *   DELETE /{id}   — revoke a webhook.
 *
 * Creator-session only (`requireAuth()` default), matching `users-api-keys.ts`.
 */

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

const InboundWebhookViewSchema = z
    .object({
        id: z.string(),
        name: z.string(),
        promptId: z.string().nullable(),
        /** Full POST URL to give to an external phone provider, PBX, or script. */
        ingestUrl: z.string(),
        /** Last four characters of the bearer token. */
        hint: z.string(),
        createdAt: z.string(),
        lastUsedAt: z.string().nullable(),
        revokedAt: z.string().nullable(),
    })
    .openapi('InboundWebhook');

function ingestUrlFor(reqUrl: string, id: string): string {
    const origin = new URL(reqUrl).origin;
    return `${origin}/api/v1/ingest/${encodeURIComponent(id)}`;
}

function toView(w: InboundWebhookSummary, reqUrl: string): z.infer<typeof InboundWebhookViewSchema> {
    return {
        id: w.id,
        name: w.name,
        promptId: w.promptId,
        ingestUrl: ingestUrlFor(reqUrl, w.id),
        hint: w.hint,
        createdAt: w.createdAt.toISOString(),
        lastUsedAt: w.lastUsedAt?.toISOString() ?? null,
        revokedAt: w.revokedAt?.toISOString() ?? null,
    };
}

const listRoute = createAppRoute({
    method: 'get',
    path: '/',
    tags: ['Inbound webhooks'],
    operationId: 'listInboundWebhooks',
    summary: "List the viewer's inbound audio webhooks",
    description: 'Every inbound webhook the viewer has created, revoked ones included, newest first. Never returns a token.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    responses: {
        200: jsonResponse(z.object({ items: z.array(InboundWebhookViewSchema) }), "The viewer's inbound webhooks"),
        401: errorResponse('Not authenticated'),
    },
});

app.openapi(listRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const webhooks = await listInboundWebhooks(uid);
    return c.json({ success: true as const, data: { items: webhooks.map((w) => toView(w, c.req.url)) } }, 200);
});

const PromptIdFieldSchema = z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[^/]+$/, 'promptId must not contain slashes');

const CreateInboundWebhookBodySchema = z.object({
    name: z.string().trim().min(1).max(64).openapi({ description: 'A label, e.g. "My Telnyx hotline"' }),
    promptId: PromptIdFieldSchema.nullable().optional().openapi({
        description: 'Optional target prompt ID; omit or pass null to land on your voicemail default / latest prompt.',
    }),
});

const createRoute = createAppRoute({
    method: 'post',
    path: '/',
    tags: ['Inbound webhooks'],
    operationId: 'createInboundWebhook',
    summary: 'Create an inbound audio webhook',
    description:
        'Creates a dedicated `POST /api/v1/ingest/{id}` URL and returns its bearer token in `token`. ' +
        '**This is the only time the token is shown**: only a sha256 hash is stored. At most 10 active webhooks per account.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.hourly)] as const,
    request: { body: { content: { 'application/json': { schema: CreateInboundWebhookBodySchema } } } },
    responses: {
        200: jsonResponse(InboundWebhookViewSchema.extend({ token: z.string() }), 'The new webhook, with its one-time token'),
        400: errorResponse('Validation failed'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Account disabled or deactivated'),
        409: errorResponse('Too many active webhooks — revoke one first'),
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
    const { name, promptId } = c.req.valid('json');
    const result = await createInboundWebhook(uid, { name, promptId: promptId ?? null });
    if (!result.ok) {
        return c.json(
            errorEnvelope(c, 'You already have 10 active inbound webhooks. Revoke one to make another.', {
                code: 'inbound_webhook_limit',
            }),
            409,
        );
    }
    return c.json({ success: true as const, data: { ...toView(result.summary, c.req.url), token: result.token } }, 200);
});

const UpdateInboundWebhookBodySchema = z
    .object({
        name: z.string().trim().min(1).max(64).optional(),
        promptId: PromptIdFieldSchema.nullable().optional(),
    })
    .refine((d) => d.name !== undefined || d.promptId !== undefined, {
        message: 'Provide at least one field to update',
    });

const updateRoute = createAppRoute({
    method: 'patch',
    path: '/{id}',
    tags: ['Inbound webhooks'],
    operationId: 'updateInboundWebhook',
    summary: 'Update an inbound audio webhook',
    description: 'Rename an active webhook or change its default target prompt.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: {
        params: z.object({ id: z.string().min(1).max(64) }),
        body: { content: { 'application/json': { schema: UpdateInboundWebhookBodySchema } } },
    },
    responses: {
        200: jsonResponse(InboundWebhookViewSchema, 'Updated webhook'),
        400: errorResponse('Validation failed'),
        401: errorResponse('Not authenticated'),
        404: errorResponse('Webhook not found or already revoked'),
    },
});

app.openapi(updateRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { id } = c.req.valid('param');
    const patch = c.req.valid('json');
    const updated = await updateInboundWebhook(uid, id, patch);
    if (!updated) {
        return c.json(errorEnvelope(c, 'Inbound webhook not found', { code: 'not_found' }), 404);
    }
    return c.json({ success: true as const, data: toView(updated, c.req.url) }, 200);
});

const revokeRoute = createAppRoute({
    method: 'delete',
    path: '/{id}',
    tags: ['Inbound webhooks'],
    operationId: 'revokeInboundWebhook',
    summary: 'Revoke an inbound audio webhook',
    description: 'Immediately stops the webhook token from being accepted at `POST /api/v1/ingest/{id}`.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: { params: z.object({ id: z.string().min(1).max(64) }) },
    responses: {
        200: jsonResponse(z.object({ revoked: z.literal(true) }), 'Webhook revoked'),
        401: errorResponse('Not authenticated'),
        404: errorResponse('Webhook not found or already revoked'),
    },
});

app.openapi(revokeRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { id } = c.req.valid('param');
    const revoked = await revokeInboundWebhook(uid, id);
    if (!revoked) {
        return c.json(errorEnvelope(c, 'Inbound webhook not found', { code: 'not_found' }), 404);
    }
    return c.json({ success: true as const, data: { revoked: true as const } }, 200);
});

export { app as usersInboundWebhooksRoute };
