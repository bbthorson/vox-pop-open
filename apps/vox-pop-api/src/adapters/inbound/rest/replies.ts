import { OpenAPIHono, z } from '@hono/zod-openapi';
import { CreateReplyRequestSchema } from 'shared/api-codecs';
import { httpsUrl } from 'shared/types/records';
import { AntiphonyPostViewSchema, postIdFromUri, type AntiphonyPostView } from '../../../lib/antiphony-post-view.js';
import { deleteOwnReply } from '../../../lib/reply-deletion.js';
import {
    ReplyFilterQuerySchema,
    matchesReplyFilters,
    readInboxPage,
    toReplyFilterParams,
} from '../../../lib/reply-feed.js';
import { ComposedReplyViewSchema, composeRepliesForView } from '../../../lib/composed-reply-view.js';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { callAntiphonyJson } from '../../../lib/antiphony-client.js';
import { createReplyOrchestrated } from '../../../lib/reply-creation.js';
import { resolvePendingEmbed, consumePendingUpload } from '../../../lib/pending-uploads.js';
import { assertViewerOwnsThreadRoot, loadOwnedThreadContext, type OwnershipResult } from '../../../lib/reply-ownership.js';
import { resolveReplierIdentities } from '../../../lib/reply-identity.js';
import { replyDownloadFilename, resolveReplyDownload } from '../../../lib/reply-download.js';
import { replyAppEnrichmentService } from '../../../lib/ports/bindings.js';
import type { ReplyAppEnrichmentUpdate } from '@vox-pop/hosted/ports/reply-app-enrichment-dependencies';
import type { Context } from 'hono';
import {
    checkIdempotency,
    saveIdempotencyResult,
    failIdempotency,
    IdempotencyInProgressError,
} from '../../../lib/idempotency.js';
import { errorEnvelope, narrowUpstreamStatus } from '../../../lib/error-envelope.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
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

const createRouteDef = createAppRoute({
    method: 'post',
    path: '/',
    tags: ['Replies'],
    operationId: 'createReply',
    summary: 'Reply to a prompt',
    description:
        'Creates a `dev.antiphony.audio.post` with a `reply` reference to `parentPostId`, authored by ' +
        'the viewer. `parentPostId` must be a prompt: replying to a reply is refused with 403 and ' +
        '`error.code: reply_to_reply_not_supported`. A `pendingUploadId` that has expired, or was ' +
        'staged for another prompt, is refused with 404 and `error.code: pending_upload_expired`; any ' +
        'other 404 means the parent is gone. Supports `Idempotency-Key`.',
    // Responders reach this. Answering a prompt is the entire reason the
    // responder tier exists, so this is the one write it must keep.
    middleware: [
        requireAuth({ audiences: ['creator', 'responder'] }),
        rateLimit(RATE_LIMITS.write),
    ] as const,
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
        403: errorResponse('The parent is a reply, not a prompt (`reply_to_reply_not_supported`), or replies are closed to the viewer'),
        404: errorResponse('Parent post not found'),
        409: errorResponse('Idempotency conflict — prior request still in flight'),
        // Two sources, hence the explicit entry overriding what createAppRoute
        // would derive: the local `write` limit (10 per 15 min), and an upstream
        // 429 passed through from Antiphony below.
        429: errorResponse('Rate limit exceeded (10 per 15 min), or Antiphony rejected the write'),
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
            return c.json(errorEnvelope(c, bound.message, { code: bound.code }), bound.status);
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

const feedRoute = createAppRoute({
    method: 'get',
    path: '/feed',
    tags: ['Replies'],
    operationId: 'listReplyFeed',
    summary: "List all replies to the viewer's prompts (inbox), newest first",
    description:
        "The dashboard's cross-prompt Replies feed. Fronts Antiphony `GET /api/v1/posts?rootAuthor=<viewer>` " +
        '("replies whose thread-root was authored by the viewer"), cursor-paginated, reverse-chronological. ' +
        "Each item is a `ComposedReplyView`: Antiphony's post + hydrated replier identity + the viewer's " +
        'app-enrichment (read-state, sentiment/AI, notes, inbox status). The viewer owns every thread root here ' +
        '(that IS the query), so the owner-tier private cluster is always populated. Accepts the app-layer ' +
        'filters `promptId` / `status` (default `live`) / `readStatus` / `dateFrom` / `dateTo`, applied ' +
        'in-process after composition (they have no Antiphony analogue). Filtered pages are back-filled ' +
        'upstream so a page returns up to `limit` matches; `nextCursor` is null only when the inbox is ' +
        'exhausted. There is intentionally no sort/order param — see the schema note.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    request: {
        query: z
            .object({
                limit: z.coerce.number().int().min(1).max(100).optional().openapi({ description: '1–100 (default 50)' }),
                cursor: z.string().optional().openapi({ description: 'Pagination cursor — the last reply id from the prior page' }),
            })
            .merge(ReplyFilterQuerySchema),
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
    const query = c.req.valid('query');

    const page = await readInboxPage(c, uid, {
        limit: query.limit ?? 50,
        cursor: query.cursor,
        filters: toReplyFilterParams(query),
    });
    if (!page.ok) {
        return c.json(page.errorBody, narrowUpstreamStatus(page.status, [400, 401, 503] as const));
    }
    return c.json(
        { success: true as const, data: { items: page.items, nextCursor: page.nextCursor } },
        200,
    );
});

// ---------------------------------------------------------------------------
// GET /search — cross-prompt transcript search (Stream 4 F7 H)
// ---------------------------------------------------------------------------
//
// A SCAN, not an index — and deliberately so. It fetches one bounded page of the
// viewer's inbox from Antiphony (the same `rootAuthor=<viewer>` query the feed
// uses), composes it, and filters in-process on the transcript.
//
// core-api's version was a Firestore scan over the viewer's replies, so this is
// the same shape of operation, but the data now lives in Antiphony, which has no
// text query at all. The honest options were: (a) scan a bounded window here,
// (b) mirror every transcript into a Vox Pop search index, or (c) delete the
// search box. (b) is a real feature with real sync failure modes and no user
// asking for it; (c) throws away a working UI. So: (a), bounded, with the limit
// stated plainly — search covers the most recent `SEARCH_SCAN_LIMIT` replies,
// which for every account that exists today is *all of them*. When someone has
// more replies than that AND misses a hit, THAT is the moment to build the index.
//
// Response shape (`{items, query}`) is unchanged from core-api's, so
// `use-reply-search.ts` flips base URL and nothing else.

/** How deep a search reaches. One Antiphony page; see the note above. */
const SEARCH_SCAN_LIMIT = 100;

// Search = the shared app-layer filters + the required text query. Extending
// the shared schema (rather than re-declaring the filters) is what keeps search
// and the feed from drifting apart.
const SearchQuerySchema = ReplyFilterQuerySchema.extend({
    q: z.string().min(2, 'Search query must be at least 2 characters'),
});

const SearchResponseSchema = z.object({
    items: z.array(ComposedReplyViewSchema),
    query: z.string(),
});

const searchRoute = createAppRoute({
    method: 'get',
    path: '/search',
    tags: ['Replies'],
    operationId: 'searchReplies',
    summary: "Search the transcripts of replies to the viewer's prompts",
    description:
        'Case-insensitive substring match on the transcript, with the same app-layer filters as the feed ' +
        `(prompt, status, read-state, date range). Scans the most recent ${SEARCH_SCAN_LIMIT} replies — it is a ` +
        'bounded scan, not a search index.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    request: { query: SearchQuerySchema },
    responses: {
        200: jsonResponse(SearchResponseSchema, 'Matching replies, newest first'),
        400: errorResponse('Invalid query parameters'),
        401: errorResponse('Not authenticated'),
        502: errorResponse('Antiphony upstream error'),
        503: errorResponse('Antiphony client not configured'),
    },
});

app.openapi(searchRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { q, promptId, status, readStatus, dateFrom, dateTo } = c.req.valid('query');

    const qs = new URLSearchParams({ rootAuthor: uid, limit: String(SEARCH_SCAN_LIMIT) });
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

    // Owner-tier by construction (rootAuthor = the viewer), which is what makes
    // `transcription` / `isRead` / `status` present at all — they're the private
    // enrichment cluster, withheld from anyone but the thread-root author.
    const composed = await composeRepliesForView(result.data.items, { isRootAuthor: true });

    const needle = q.toLowerCase();
    const filters = toReplyFilterParams({ promptId, status, readStatus, dateFrom, dateTo });

    // Text match is search-only; every other filter is the shared predicate.
    const items = composed.filter(
        (r) => !!r.transcription?.toLowerCase().includes(needle) && matchesReplyFilters(r, filters),
    );

    return c.json({ success: true as const, data: { items, query: q } }, 200);
});

// ---------------------------------------------------------------------------
// GET /mine — the replies the viewer recorded (the listener's account page)
// ---------------------------------------------------------------------------

/**
 * One of the viewer's own replies, as their account page lists it: enough to
 * recognise and replay it, and the id to delete it by. Deliberately not a
 * `ComposedReplyView`: that is the prompt owner's view of a reply, with their
 * notes and scores, none of which the listener may see.
 */
const MyReplySchema = z
    .object({
        postId: z.string(),
        /** The prompt it answered. */
        promptId: z.string(),
        createdAt: z.string(),
        durationMs: z.number().int().min(0).optional(),
        /** Playback URL. Signed and short-lived for a reply in a reply space: replay it now, never store it. */
        audioUrl: httpsUrl().optional(),
    })
    .openapi('MyReply');

const MyRepliesResponseSchema = z.object({
    items: z.array(MyReplySchema),
    nextCursor: z.string().nullable(),
});

const mineRoute = createAppRoute({
    method: 'get',
    path: '/mine',
    tags: ['Replies'],
    operationId: 'listMyReplies',
    summary: 'List the replies the viewer recorded',
    description:
        "The viewer's own replies, newest first, for the listener's account page, where each can be deleted " +
        '(`DELETE /replies/{replyId}`). Fronts Antiphony `GET /api/v1/posts?kind=reply` with the viewer as acting actor.',
    // Responders reach this: a listener has no other way to find, and so to
    // delete, what they recorded (partner-readiness § 2.4).
    middleware: [requireAuth({ audiences: ['creator', 'responder'] }), rateLimit(RATE_LIMITS.read)] as const,
    request: {
        query: z.object({
            cursor: z.string().optional(),
            limit: z.coerce.number().int().min(1).max(50).default(20),
        }),
    },
    responses: {
        200: jsonResponse(MyRepliesResponseSchema, "The viewer's replies"),
        400: errorResponse('Validation failed'),
        502: errorResponse('Antiphony upstream error'),
        503: errorResponse('Antiphony client not configured'),
    },
});

app.openapi(mineRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { cursor, limit } = c.req.valid('query');
    const qs = new URLSearchParams({ kind: 'reply', limit: String(limit) });
    if (cursor) qs.set('cursor', cursor);

    const res = await callAntiphonyJson<unknown>(c, 'GET', `/api/v1/posts?${qs.toString()}`, { actingActor: uid });
    const parsed = res.ok
        ? z.object({ items: z.array(AntiphonyPostViewSchema), nextCursor: z.string().nullable() }).safeParse(res.data)
        : null;
    if (!parsed?.success) {
        return c.json(
            res.errorBody ?? errorEnvelope(c, 'Antiphony upstream error'),
            narrowUpstreamStatus(res.ok ? 502 : res.status, [503] as const),
        );
    }

    const items = parsed.data.items.flatMap((post) => {
        const rootUri = post.record.reply?.root?.uri;
        // Only what the viewer wrote, and only replies with a prompt to name.
        if (post.kind !== 'reply' || post.viewer?.isAuthor !== true || !rootUri) return [];
        return [
            {
                postId: postIdFromUri(post.uri),
                promptId: postIdFromUri(rootUri),
                createdAt: post.record.createdAt,
                ...(post.embed?.durationMs !== undefined ? { durationMs: post.embed.durationMs } : {}),
                ...(post.embed?.url ? { audioUrl: post.embed.url } : {}),
            },
        ];
    });
    return c.json({ success: true as const, data: { items, nextCursor: parsed.data.nextCursor } }, 200);
});

// ---------------------------------------------------------------------------
// GET /{replyId} — single-reply lookup for deep-link recovery (Stream 4 F7 G3)
// ---------------------------------------------------------------------------

const ReplyByIdParamSchema = z.object({
    replyId: z.string().openapi({ description: 'The reply post id' }),
});

const getByIdRoute = createAppRoute({
    method: 'get',
    path: '/{replyId}',
    tags: ['Replies'],
    operationId: 'getReply',
    summary: 'Fetch a single reply by id (deep-link recovery)',
    description:
        "Powers the dashboard's deep-link recovery when a `?replyId=` lives past the loaded feed pages. " +
        'Fronts Antiphony `GET /api/v1/posts/{id}` (visibility enforced by Antiphony via the acting actor — ' +
        'a reply the viewer may not see comes back 404) and returns a `ComposedReplyView`: the post + hydrated ' +
        'replier identity + the viewer\'s app-enrichment. The owner-tier private cluster (notes/sentiment/AI, ' +
        'author PII) is populated ONLY when the viewer owns the thread root (the prompt). A reply is readable by ' +
        "the prompt's owner and by the person who recorded it, who gets the PII-stripped basic shape with no " +
        'private cluster; anyone else gets 404.',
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

    // Hearing a reply is the permission (`specs/organizations.md` § Who hears
    // replies): the prompt's author, and the person who recorded it. Reply
    // spaces are `managing-app`, so Antiphony answers the BFF's tenant read for
    // any reply and this is the only place the rule is applied. Before this
    // check a non-owner got the "stripped" view, which still carried the signed
    // playback URL and the transcript — i.e. the reply. 404, not 403: a reply
    // the viewer may not hear is indistinguishable from one that is gone.
    if (target.data.kind === 'reply' && !isRootAuthor && target.data.viewer?.isAuthor !== true) {
        return c.json(errorEnvelope(c, 'Reply not found'), 404);
    }

    const [composed] = await composeRepliesForView([target.data], { isRootAuthor });
    return c.json({ success: true as const, data: composed }, 200);
});

// ---------------------------------------------------------------------------
// DELETE /{replyId} — the listener deletes their own reply
// ---------------------------------------------------------------------------

const DeleteReplyResponseSchema = z.object({
    replyId: z.string(),
    /** `already-deleted` on a repeat: the reply is gone either way. */
    status: z.enum(['deleted', 'already-deleted']),
});

const deleteRoute = createAppRoute({
    method: 'delete',
    path: '/{replyId}',
    tags: ['Replies'],
    operationId: 'deleteReply',
    summary: 'Delete a reply the viewer recorded',
    description:
        'Deletes the reply on Antiphony, with its audio, transcript and renditions, then the Vox Pop state about it ' +
        "(the prompt owner's notes and scores, the counters). Only the reply's author may: anyone else gets 403, " +
        'including the prompt owner, who archives instead. Idempotent: a repeat answers 200 with ' +
        '`status: already-deleted`. Cannot be undone.',
    // Responders reach this: deleting what you recorded is the listener's
    // right, and the responder session is the only one a listener has.
    middleware: [requireAuth({ audiences: ['creator', 'responder'] }), rateLimit(RATE_LIMITS.burst)] as const,
    request: { params: ReplyByIdParamSchema },
    responses: {
        200: jsonResponse(DeleteReplyResponseSchema, 'Reply deleted'),
        400: errorResponse('Validation failed'),
        403: errorResponse('The viewer did not record this reply'),
        404: errorResponse('Reply not found'),
        502: errorResponse('Antiphony upstream error'),
        503: errorResponse('Antiphony client not configured'),
    },
});

app.openapi(deleteRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { replyId } = c.req.valid('param');
    const result = await deleteOwnReply(c, replyId, uid);
    if (!result.ok) {
        return c.json(result.errorBody, narrowUpstreamStatus(result.status, [400, 403, 404, 503] as const));
    }
    return c.json({ success: true as const, data: { replyId, status: result.status } }, 200);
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
app.openapi(readRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { postId } = c.req.valid('param');
    const result = await applyReplyAction(c, postId, uid, { readAt: new Date() });
    if (!result.ok) {
        return c.json(result.errorBody, narrowUpstreamStatus(result.status, [400, 401, 403, 404, 503] as const));
    }
    return c.json({ success: true as const, data: { postId } }, 200);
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

// ---------------------------------------------------------------------------
// GET /{postId}/download — a named, editor-importable copy of a reply
// ---------------------------------------------------------------------------

const DownloadResponseSchema = z.object({
    /**
     * Where the client should fetch the audio from: a `/api/v1/media/{token}`
     * URL on this service, for both formats. It streams the bytes and sets
     * `Content-Disposition`. It carries its credential in the URL, because
     * neither consumer can attach a bearer: web builds an `<a href>` and mobile
     * hands the URL to the OS download manager.
     *
     * `original` used to be the stored blob's own URL. That did not download on
     * web: the blob is cross-origin and has no `Content-Disposition`, so the
     * browser navigated to it (`docs/ux-audit-2026-07.md` R11).
     */
    url: httpsUrl(),
    /**
     * The name the download lands under, e.g. `my-show-best-take-alice.mp3`.
     * An `original` keeps the stem and takes its real extension, usually `.webm`.
     */
    filename: z.string(),
    /** `mp3` when a rendition was served; `original` when falling back to the stored upload. */
    format: z.enum(['mp3', 'original']),
});

const downloadRoute = createAppRoute({
    method: 'get',
    path: '/{postId}/download',
    tags: ['Replies'],
    operationId: 'getReplyDownload',
    summary: 'Resolve a named, editor-importable download for a reply',
    description:
        'Returns the URL and filename the dashboard should download a reply under. Replies are recorded by ' +
        "`MediaRecorder`, so the stored blob is webm/opus named after its content address — a format Premiere, " +
        'Pro Tools, and Logic cannot import, under a name no creator can find again. This resolves an mp3 ' +
        'rendition (transcoded and cached upstream; the canonical blob is never re-encoded, because its CID is ' +
        'the atproto blob ref) and returns a `/api/v1/media/{token}` URL that streams it as an attachment named ' +
        '`show-prompt-replier.mp3`.\n\n' +
        '**Two steps because the fetch cannot carry a bearer.** This call is bearer-authenticated; the URL it ' +
        'returns is not, and does not need to be — it carries a short-lived token scoped to this one reply. That ' +
        'is what lets an `<a href>` (web) or an OS download manager (mobile) fetch the bytes at all.\n\n' +
        'Author-tier: only the PROMPT owner may download, same actor as the notes/status/read writers. Degrades ' +
        "rather than fails — if no rendition is configured or ready, the response has `format: 'original'`: the " +
        'same kind of `/api/v1/media/{token}` URL, streaming the stored upload instead, named with its real ' +
        'extension (usually `.webm`).',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    request: { params: PostIdParamSchema },
    responses: {
        200: jsonResponse(DownloadResponseSchema, 'The resolved download'),
        400: errorResponse('Validation failed'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not the prompt owner'),
        404: errorResponse('Reply not found, or it carries no audio'),
        502: errorResponse('Antiphony upstream error'),
        503: errorResponse('Antiphony client not configured'),
    },
});

app.openapi(downloadRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { postId } = c.req.valid('param');

    // Same author-tier gate as the app-action writers, but keeping the posts it
    // fetched: the reply carries the audio, the root carries the prompt title.
    const ctx = await loadOwnedThreadContext(c, postId, uid);
    if (!ctx.ok) {
        return c.json(ctx.errorBody, narrowUpstreamStatus(ctx.status, [400, 401, 403, 404, 503] as const));
    }

    const sourceUrl = ctx.target.embed?.url;
    if (!sourceUrl) {
        // A reply with no audio embed is a real state (text-only, or an embed
        // that failed to hydrate), not an upstream error — 404 the download.
        return c.json(errorEnvelope(c, 'This reply has no audio to download'), 404);
    }

    // The filename's three parts. `show` and `replier` are two profile reads
    // batched into one call; the prompt title comes free off the root.
    const identities = await resolveReplierIdentities([ctx.root.authorId, ctx.target.authorId]);
    const filename = replyDownloadFilename({
        owner: identities.get(ctx.root.authorId),
        promptTitle: ctx.root.record.title ?? ctx.root.record.text,
        replier: identities.get(ctx.target.authorId),
    });

    // The resolved name, not the composed one: an `original` comes back with
    // its real extension (`.webm`, usually) in place of the `.mp3` composed above.
    const resolved = await resolveReplyDownload(c, { postId, uid, sourceUrl, filename });
    return c.json(
        { success: true as const, data: { url: resolved.url, filename: resolved.filename, format: resolved.format } },
        200,
    );
});

export { app as repliesRoute };
