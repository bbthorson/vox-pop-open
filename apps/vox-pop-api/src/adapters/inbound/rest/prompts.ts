import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import { CreateAudioPostRequestSchema } from 'shared/api-codecs';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { callAntiphonyJson } from '../../../lib/antiphony-client.js';
import {
    checkIdempotency,
    saveIdempotencyResult,
    failIdempotency,
    IdempotencyInProgressError,
} from '../../../lib/idempotency.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';

/**
 * `POST /api/v1/prompts` — create-prompt (Stream 4 F3, "write ops").
 *
 * Writes the root `dev.antiphony.audio.post` to Antiphony via the
 * service-token client (F1); no reply reference, since a prompt is a
 * thread-root by definition. Reuses `CreateAudioPostRequestSchema` as-is —
 * Antiphony's own wire contract doesn't distinguish prompts from replies at
 * the schema level either (`reply` presence is the discriminator), so this
 * route's only job on top of the shared schema is to reject a body that
 * carries one.
 *
 * **v1 scope: Antiphony write only, no Vox Pop Firestore write.** No
 * per-prompt app-state hook exists anywhere in the codebase today —
 * screening rules are user-keyed not prompt-keyed, no connector has a
 * "publish this prompt" field, and FCM registration + atproto publish are
 * already separate, client-triggered, non-blocking calls
 * (`apps/web/src/hooks/use-prompt-creation.ts`). A `prompt_app_state/{postId}`
 * doc (org attribution, visibility, a greeting-candidate flag) is the natural
 * landing spot once one of those is actually needed — not built speculatively.
 *
 * Org-owned prompts (`orgId`) are out of scope: `CreateAudioPostRequestSchema`
 * has no field for it, and even the frozen reference `apps/core-api` handler
 * never wired org attribution through to `audioPostService.createPost` either.
 */

const CreateResponseSchema = z.object({ postId: z.string() });

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

const createRouteDef = createRoute({
    method: 'post',
    path: '/',
    tags: ['Prompts'],
    summary: 'Create a prompt (root audio post)',
    description:
        'Creates a `dev.antiphony.audio.post` with no `reply` reference, authored by the viewer. ' +
        'Use `POST /api/v1/replies` to reply to an existing prompt or reply. Supports `Idempotency-Key`.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: {
        headers: z.object({
            'idempotency-key': z.string().optional().openapi({
                description: 'Optional idempotency key — repeated requests with the same key return the cached response.',
            }),
        }),
        body: {
            content: { 'application/json': { schema: CreateAudioPostRequestSchema } },
        },
    },
    responses: {
        200: jsonResponse(CreateResponseSchema, 'Prompt created'),
        400: errorResponse('Validation failed, or the body carries a reply reference'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Antiphony rejected the write'),
        404: errorResponse('Antiphony rejected the write'),
        409: errorResponse('Idempotency conflict — prior request still in flight'),
        429: errorResponse('Antiphony rejected the write'),
        500: errorResponse('Antiphony upstream error'),
        502: errorResponse('Antiphony upstream error'),
        503: errorResponse('Antiphony client not configured'),
    },
});

app.openapi(createRouteDef, async (c) => {
    const uid = c.get('viewerUid')!;

    // Idempotency: a retry with the same key returns the cached response
    // (completed) or 409 (still processing). Doc id is per-user.
    try {
        const idem = await checkIdempotency(c, uid);
        if (idem) {
            return c.json(idem.cached as object, 200);
        }
    } catch (err) {
        if (err instanceof IdempotencyInProgressError) {
            return c.json(errorEnvelope(c, err.message), 409);
        }
        throw err;
    }

    let rawBody: unknown;
    try {
        rawBody = await c.req.json();
    } catch {
        await failIdempotency(c, uid);
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const validation = CreateAudioPostRequestSchema.safeParse(rawBody);
    if (!validation.success) {
        await failIdempotency(c, uid);
        return c.json(errorEnvelope(c, 'Validation failed', { issues: validation.error.issues }), 400);
    }

    if (validation.data.reply) {
        await failIdempotency(c, uid);
        return c.json(
            errorEnvelope(c, 'Prompts must not include a reply reference — use POST /api/v1/replies'),
            400,
        );
    }

    const result = await callAntiphonyJson<{ postId: string }>(c, 'POST', '/api/v1/posts', {
        body: validation.data,
        actingActor: uid,
        idempotencyKey: c.req.header('idempotency-key'),
    });

    if (!result.ok) {
        await failIdempotency(c, uid);
        return c.json(
            result.errorBody ?? errorEnvelope(c, 'Antiphony upstream error'),
            (result.status || 502) as 400 | 401 | 403 | 404 | 409 | 429 | 500 | 502 | 503,
        );
    }

    const responseBody = { success: true as const, data: result.data! };
    await saveIdempotencyResult(c, uid, responseBody);

    return c.json(responseBody, 200);
});

export { app as promptsRoute };
