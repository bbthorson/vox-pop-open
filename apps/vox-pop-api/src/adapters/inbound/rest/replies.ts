import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import { CreateReplyRequestSchema } from 'shared/api-codecs';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { createReplyOrchestrated } from '../../../lib/reply-creation.js';
import {
    checkIdempotency,
    saveIdempotencyResult,
    failIdempotency,
    IdempotencyInProgressError,
} from '../../../lib/idempotency.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';

/**
 * `POST /api/v1/replies` — create-reply (Stream 4 F3, "write ops").
 *
 * Thin wrapper over the shared `createReplyOrchestrated` (also used by
 * `replies-system.ts` for apps/telephony) — resolves `parentPostId` to the
 * StrongRefs Antiphony's `POST /api/v1/posts` requires, writes the reply, and
 * kicks off best-effort recipient notification + the enrichment-queue seam.
 * Reply-gating (participant-only sub-threads) is enforced by Antiphony itself
 * from `authorId` + the resolved parent — no extra header/flag needed here.
 */

const CreateResponseSchema = z.object({ postId: z.string() });

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

const createRouteDef = createRoute({
    method: 'post',
    path: '/',
    tags: ['Replies'],
    summary: 'Reply to a prompt or another reply',
    description:
        'Creates a `dev.antiphony.audio.post` with a `reply` reference to `parentPostId`, authored by ' +
        'the viewer. Only the thread participants may reply past the first turn (403 otherwise). ' +
        'Supports `Idempotency-Key`.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: {
        headers: z.object({
            'idempotency-key': z.string().optional().openapi({
                description: 'Optional idempotency key — repeated requests with the same key return the cached response.',
            }),
        }),
        body: {
            content: { 'application/json': { schema: CreateReplyRequestSchema } },
        },
    },
    responses: {
        200: jsonResponse(CreateResponseSchema, 'Reply created'),
        400: errorResponse('Validation failed'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not a permitted participant on this thread'),
        404: errorResponse('Parent post not found'),
        409: errorResponse('Idempotency conflict — prior request still in flight'),
        429: errorResponse('Antiphony rejected the write'),
        500: errorResponse('Antiphony upstream error'),
        502: errorResponse('Antiphony upstream error'),
        503: errorResponse('Antiphony client not configured'),
    },
});

app.openapi(createRouteDef, async (c) => {
    const uid = c.get('viewerUid')!;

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

    const validation = CreateReplyRequestSchema.safeParse(rawBody);
    if (!validation.success) {
        await failIdempotency(c, uid);
        return c.json(errorEnvelope(c, 'Validation failed', { issues: validation.error.issues }), 400);
    }

    const result = await createReplyOrchestrated(c, {
        authorUid: uid,
        parentPostId: validation.data.parentPostId,
        text: validation.data.text,
        embed: validation.data.embed,
        langs: validation.data.langs,
        selfLabels: validation.data.selfLabels,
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

export { app as repliesRoute };
