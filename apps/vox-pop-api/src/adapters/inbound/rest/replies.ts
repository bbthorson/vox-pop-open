import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import { CreateReplyRequestSchema } from 'shared/api-codecs';
import type { AntiphonyPostView } from '../../../lib/antiphony-post-view.js';
import { ComposedReplyViewSchema, composeRepliesForView } from '../../../lib/composed-reply-view.js';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { callAntiphonyJson } from '../../../lib/antiphony-client.js';
import { createReplyOrchestrated } from '../../../lib/reply-creation.js';
import { resolvePendingEmbed, consumePendingUpload } from '../../../lib/pending-uploads.js';
import { assertViewerOwnsThreadRoot, type OwnershipResult } from '../../../lib/reply-ownership.js';
import { replyAppEnrichmentService } from '../../outbound/firebase/reply-app-enrichment-service.js';
import type { ReplyAppEnrichmentUpdate } from '@vox-pop/hosted/ports/reply-app-enrichment-dependencies';
import type { Context } from 'hono';
import {
    checkIdempotency,
    saveIdempotencyResult,
    failIdempotency,
    IdempotencyInProgressError,
} from '../../../lib/idempotency.js';
import { errorEnvelope, narrowUpstreamStatus } from '../../../lib/error-envelope.js';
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

    const { parentPostId, embed, pendingUploadId, text, langs, selfLabels } = validation.data;

    // Embed-redirect flow: the audio was staged anonymously before this user
    // authenticated. Bind it now — the upload to Antiphony needs an acting
    // actor, and this is the first moment we have one. Consumed only after the
    // reply write lands, so a failure leaves the recording recoverable.
    let audioEmbed = embed;
    let pendingStoragePath: string | undefined;
    if (pendingUploadId) {
        const bound = await resolvePendingEmbed(c, {
            pendingUploadId,
            parentPostId,
            actingActor: uid,
        });
        if (!bound.ok) {
            await failIdempotency(c, uid);
            return c.json(errorEnvelope(c, bound.message), bound.status);
        }
        audioEmbed = bound.embed;
        pendingStoragePath = bound.storagePath;
    }

    const result = await createReplyOrchestrated(c, {
        authorUid: uid,
        parentPostId,
        text,
        embed: audioEmbed,
        langs,
        selfLabels,
        idempotencyKey: c.req.header('idempotency-key'),
    });

    if (!result.ok) {
        await failIdempotency(c, uid);
        return c.json(
            result.errorBody ?? errorEnvelope(c, 'Antiphony upstream error'),
            (result.status || 502) as 400 | 401 | 403 | 404 | 409 | 429 | 500 | 502 | 503,
        );
    }

    if (pendingUploadId && pendingStoragePath) {
        await consumePendingUpload(pendingUploadId, pendingStoragePath);
    }

    const responseBody = { success: true as const, data: result.data! };
    await saveIdempotencyResult(c, uid, responseBody);

    return c.json(responseBody, 200);
});

// ---------------------------------------------------------------------------
// GET /feed — the viewer's cross-prompt inbox (Stream 4 F5)
// ---------------------------------------------------------------------------

const FeedResponseSchema = z.object({
    items: z.array(ComposedReplyViewSchema),
    nextCursor: z.string().nullable(),
});

const feedRoute = createRoute({
    method: 'get',
    path: '/feed',
    tags: ['Replies'],
    summary: "List all replies to the viewer's prompts (inbox), newest first",
    description:
        "The dashboard's cross-prompt Replies feed. Fronts Antiphony `GET /api/v1/posts?rootAuthor=<viewer>` " +
        '("replies whose thread-root was authored by the viewer"), cursor-paginated, reverse-chronological. ' +
        "Each item is a `ComposedReplyView`: Antiphony's post + hydrated replier identity + the viewer's " +
        'app-enrichment (read-state, sentiment/AI, notes, inbox status). The viewer owns every thread root here ' +
        '(that IS the query), so the owner-tier private cluster is always populated. App-layer filters ' +
        '(status/readStatus/promptId/date) are still not accepted — client-side for now.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    request: {
        query: z.object({
            limit: z.coerce.number().int().min(1).max(100).optional().openapi({ description: '1–100 (default 50)' }),
            cursor: z.string().optional().openapi({ description: 'Pagination cursor — the last reply id from the prior page' }),
        }),
    },
    responses: {
        200: jsonResponse(FeedResponseSchema, "The viewer's inbox replies, newest first"),
        400: errorResponse('Invalid query parameters'),
        401: errorResponse('Not authenticated'),
        502: errorResponse('Antiphony upstream error'),
        503: errorResponse('Antiphony client not configured'),
    },
});

app.openapi(feedRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { limit, cursor } = c.req.valid('query');
    const effectiveLimit = limit ?? 50;

    const qs = new URLSearchParams({ rootAuthor: uid, limit: String(effectiveLimit) });
    if (cursor) qs.set('cursor', cursor);

    const result = await callAntiphonyJson<{ items: AntiphonyPostView[]; nextCursor: string | null }>(
        c,
        'GET',
        `/api/v1/posts?${qs.toString()}`,
        { actingActor: uid },
    );
    if (!result.ok || !result.data) {
        return c.json(
            result.errorBody ?? errorEnvelope(c, 'Antiphony upstream error'),
            narrowUpstreamStatus(result.status, [400, 401, 503] as const),
        );
    }

    // The feed query is `rootAuthor=<viewer>`, so every reply's thread root is
    // the viewer's own prompt — owner-tier by construction.
    const items = await composeRepliesForView(result.data.items, { isRootAuthor: true });
    return c.json({ success: true as const, data: { items, nextCursor: result.data.nextCursor } }, 200);
});

// ---------------------------------------------------------------------------
// GET /{replyId} — single-reply lookup for deep-link recovery (Stream 4 F7 G3)
// ---------------------------------------------------------------------------

const ReplyByIdParamSchema = z.object({
    replyId: z.string().openapi({ description: 'The reply post id' }),
});

const getByIdRoute = createRoute({
    method: 'get',
    path: '/{replyId}',
    tags: ['Replies'],
    summary: 'Fetch a single reply by id (deep-link recovery)',
    description:
        "Powers the dashboard's deep-link recovery when a `?replyId=` lives past the loaded feed pages. " +
        'Fronts Antiphony `GET /api/v1/posts/{id}` (visibility enforced by Antiphony via the acting actor — ' +
        'a reply the viewer may not see comes back 404) and returns a `ComposedReplyView`: the post + hydrated ' +
        'replier identity + the viewer\'s app-enrichment. The owner-tier private cluster (notes/sentiment/AI, ' +
        'author PII) is populated ONLY when the viewer owns the thread root (the prompt); a non-owner gets the ' +
        'PII-stripped basic shape with no private cluster — same tiering as the thread + inbox reads.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    request: { params: ReplyByIdParamSchema },
    responses: {
        200: jsonResponse(ComposedReplyViewSchema, 'The composed reply'),
        401: errorResponse('Not authenticated'),
        404: errorResponse('Reply not found'),
        502: errorResponse('Antiphony upstream error'),
        503: errorResponse('Antiphony client not configured'),
    },
});

app.openapi(getByIdRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { replyId } = c.req.valid('param');

    // The target post. Antiphony gates visibility by the acting actor, so a
    // reply this viewer can't see (foreign private thread) returns 404 here,
    // which the web `getById` maps back to `null` (its "gone" deep-link state).
    const target = await callAntiphonyJson<AntiphonyPostView>(
        c,
        'GET',
        `/api/v1/posts/${encodeURIComponent(replyId)}`,
        { actingActor: uid },
    );
    if (!target.ok || !target.data) {
        return c.json(
            target.errorBody ?? errorEnvelope(c, 'Reply not found'),
            narrowUpstreamStatus(target.status, [401, 404, 503] as const),
        );
    }

    // Owner-tier gate: does the viewer own the thread root (the prompt)? We check
    // `viewer.isAuthor` on the ROOT, NEVER on the target — on a reply, Antiphony's
    // `isAuthor` means "viewer is the replier", the wrong actor for the owner-only
    // cluster. So for a reply, owner-tier is granted ONLY from a separately
    // fetched root; a prompt is its own root. Mirrors `assertViewerOwnsThreadRoot`
    // but returns a boolean (a non-owner reads the stripped view) not a 403.
    let isRootAuthor: boolean;
    if (target.data.kind === 'reply') {
        const rootUri = target.data.record.reply?.root?.uri;
        if (!rootUri) {
            return c.json(
                errorEnvelope(c, 'Malformed reply post: missing thread root reference'),
                502,
            );
        }
        const rootId = rootUri.slice(rootUri.lastIndexOf('/') + 1);
        if (rootId === replyId) {
            // A reply whose root resolves to itself is malformed — never let the
            // replier's own `isAuthor` grant owner-tier. Fall back to non-owner.
            isRootAuthor = false;
        } else {
            const root = await callAntiphonyJson<AntiphonyPostView>(
                c,
                'GET',
                `/api/v1/posts/${encodeURIComponent(rootId)}`,
                { actingActor: uid },
            );
            if (!root.ok || !root.data) {
                return c.json(
                    root.errorBody ?? errorEnvelope(c, 'Antiphony upstream error'),
                    narrowUpstreamStatus(root.status, [401, 404, 503] as const),
                );
            }
            isRootAuthor = root.data.viewer?.isAuthor === true;
        }
    } else {
        // A prompt IS its own root — its own `viewer.isAuthor` is authoritative.
        isRootAuthor = target.data.viewer?.isAuthor === true;
    }

    const [composed] = await composeRepliesForView([target.data], { isRootAuthor });
    return c.json({ success: true as const, data: composed }, 200);
});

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
 * Author-tier guard + merge-write, shared by the three writers. Returns a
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

const notesRoute = createRoute({
    method: 'patch',
    path: '/{postId}/notes',
    tags: ['Replies'],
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

const statusRoute = createRoute({
    method: 'patch',
    path: '/{postId}/status',
    tags: ['Replies'],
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

const readRoute = createRoute({
    method: 'post',
    path: '/{postId}/read',
    tags: ['Replies'],
    summary: 'Mark a reply read by the prompt owner',
    description:
        'Sets `readAt` so the composed view reports `isRead: true`. Idempotent. (Marking unread again is a ' +
        'later follow-up — it needs field-delete support in the enrichment port.)',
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
app.openapi(readRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { postId } = c.req.valid('param');
    const result = await applyReplyAction(c, postId, uid, { readAt: new Date() });
    if (!result.ok) {
        return c.json(result.errorBody, narrowUpstreamStatus(result.status, [400, 401, 403, 404, 503] as const));
    }
    return c.json({ success: true as const, data: { postId } }, 200);
});

export { app as repliesRoute };
