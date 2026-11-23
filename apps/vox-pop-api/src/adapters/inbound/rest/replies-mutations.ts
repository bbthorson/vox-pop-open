import { type OpenAPIHono, z } from '@hono/zod-openapi';
import type { Context } from 'hono';
import type { ReplyAppEnrichmentUpdate } from '@vox-pop/hosted/ports/reply-app-enrichment-dependencies';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { assertViewerOwnsThreadRoot, type OwnershipResult } from '../../../lib/reply-ownership.js';
import { replyAppEnrichmentService } from '../../../lib/ports/bindings.js';
import { narrowUpstreamStatus } from '../../../lib/error-envelope.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse } from '../../../lib/openapi-envelopes.js';

// ---------------------------------------------------------------------------
// App-action writers (Stream 4 F4) — notes / status / read.
//
// These populate the reply's app-enrichment doc (`enrichments/replies/items/
// {postId}`) that the composed reads surface. All three are author-tier: only
// the PROMPT owner (thread-root author) may write, enforced by
// `assertViewerOwnsThreadRoot` (the replier authored the reply, but the
// recipient owns the annotations). They give the enrichment record real data
// today, ahead of the still-deferred AI producer.
// ---------------------------------------------------------------------------

const PostIdParamSchema = z.object({ postId: z.string().openapi({ description: 'The reply post id' }) });
const WriteOkSchema = z.object({ postId: z.string() });

/**
 * Author-tier guard + merge-write, shared by the writers. Returns a
 * discriminated result so each handler emits the response through its own
 * OpenAPI-typed `c.json`. `c` is the base Hono context (structurally the
 * OpenAPI one) — enough for `assertViewerOwnsThreadRoot`'s Antiphony reads.
 */
async function applyReplyAction(
    c: Context,
    postId: string,
    viewerUid: string,
    patch: ReplyAppEnrichmentUpdate,
): Promise<OwnershipResult> {
    const ownership = await assertViewerOwnsThreadRoot(c, postId, viewerUid);
    if (!ownership.ok) return ownership;
    await replyAppEnrichmentService.update(postId, patch);
    return { ok: true };
}

const notesRoute = createAppRoute({
    method: 'patch',
    path: '/{postId}/notes',
    tags: ['Replies'],
    operationId: 'updateReplyNotes',
    summary: "Save the prompt owner's private notes on a reply",
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: {
        params: PostIdParamSchema,
        body: { content: { 'application/json': { schema: z.object({ notes: z.string().max(5000) }) } } },
    },
    responses: {
        200: jsonResponse(WriteOkSchema, 'Notes saved'),
        400: errorResponse('Validation failed'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not the prompt owner'),
        404: errorResponse('Reply not found'),
        502: errorResponse('Antiphony upstream error'),
        503: errorResponse('Antiphony client not configured'),
    },
});

const statusRoute = createAppRoute({
    method: 'patch',
    path: '/{postId}/status',
    tags: ['Replies'],
    operationId: 'updateReplyStatus',
    summary: "Set a reply's inbox triage status (live/archived)",
    description:
        'App-layer triage only — archiving hides the reply from the default inbox; it does NOT delete the Antiphony post.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: {
        params: PostIdParamSchema,
        body: { content: { 'application/json': { schema: z.object({ status: z.enum(['live', 'archived']) }) } } },
    },
    responses: {
        200: jsonResponse(WriteOkSchema, 'Status updated'),
        400: errorResponse('Validation failed'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not the prompt owner'),
        404: errorResponse('Reply not found'),
        502: errorResponse('Antiphony upstream error'),
        503: errorResponse('Antiphony client not configured'),
    },
});

const readRoute = createAppRoute({
    method: 'post',
    path: '/{postId}/read',
    tags: ['Replies'],
    operationId: 'markReplyRead',
    summary: 'Mark a reply read by the prompt owner',
    description:
        'Sets `readAt` so the composed view reports `isRead: true`. Idempotent. ' +
        'Reversible via `DELETE` on the same path.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: { params: PostIdParamSchema },
    responses: {
        200: jsonResponse(WriteOkSchema, 'Marked read'),
        400: errorResponse('Validation failed'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not the prompt owner'),
        404: errorResponse('Reply not found'),
        502: errorResponse('Antiphony upstream error'),
        503: errorResponse('Antiphony client not configured'),
    },
});

const unreadRoute = createAppRoute({
    method: 'delete',
    path: '/{postId}/read',
    tags: ['Replies'],
    operationId: 'markReplyUnread',
    summary: 'Mark a reply unread again',
    description:
        'Clears `readAt` so the composed view reports `isRead: false`. Idempotent — clearing an already-unread ' +
        'reply is a no-op. The undo for `POST` on the same path: without it, marking read is a one-way door and ' +
        'a misclick permanently drains the Unread view.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: { params: PostIdParamSchema },
    responses: {
        200: jsonResponse(WriteOkSchema, 'Marked unread'),
        400: errorResponse('Validation failed'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not the prompt owner'),
        404: errorResponse('Reply not found'),
        502: errorResponse('Antiphony upstream error'),
        503: errorResponse('Antiphony client not configured'),
    },
});

export function registerReplyMutationRoutes(app: OpenAPIHono): void {
    app.openapi(notesRoute, async (c) => {
        const uid = c.get('viewerUid')!;
        const { postId } = c.req.valid('param');
        const { notes } = c.req.valid('json');
        const result = await applyReplyAction(c, postId, uid, { notes });
        if (!result.ok) {
            return c.json(result.errorBody, narrowUpstreamStatus(result.status, [400, 401, 403, 404, 503] as const));
        }
        return c.json({ success: true as const, data: { postId } }, 200);
    });

    app.openapi(statusRoute, async (c) => {
        const uid = c.get('viewerUid')!;
        const { postId } = c.req.valid('param');
        const { status } = c.req.valid('json');
        const result = await applyReplyAction(c, postId, uid, { status });
        if (!result.ok) {
            return c.json(result.errorBody, narrowUpstreamStatus(result.status, [400, 401, 403, 404, 503] as const));
        }
        return c.json({ success: true as const, data: { postId } }, 200);
    });

    app.openapi(readRoute, async (c) => {
        const uid = c.get('viewerUid')!;
        const { postId } = c.req.valid('param');
        const result = await applyReplyAction(c, postId, uid, { readAt: new Date() });
        if (!result.ok) {
            return c.json(result.errorBody, narrowUpstreamStatus(result.status, [400, 401, 403, 404, 503] as const));
        }
        return c.json({ success: true as const, data: { postId } }, 200);
    });

    app.openapi(unreadRoute, async (c) => {
        const uid = c.get('viewerUid')!;
        const { postId } = c.req.valid('param');
        // `null` is the port's clear-this-field signal; the Postgres binding
        // stores it as SQL NULL, so "never read" and "marked unread" are the same
        // stored state.
        const result = await applyReplyAction(c, postId, uid, { readAt: null });
        if (!result.ok) {
            return c.json(result.errorBody, narrowUpstreamStatus(result.status, [400, 401, 403, 404, 503] as const));
        }
        return c.json({ success: true as const, data: { postId } }, 200);
    });
}
