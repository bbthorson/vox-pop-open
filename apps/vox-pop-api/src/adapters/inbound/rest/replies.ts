import { OpenAPIHono, z } from '@hono/zod-openapi';
import { CreateReplyRequestSchema } from 'shared/api-codecs';
import { httpsUrl } from 'shared/types/records';
import { postIdFromUri, type AntiphonyPostView } from '../../../lib/antiphony-post-view.js';
import { canHearReplies, resolveReplyAccess } from '../../../lib/reply-access.js';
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
import { getAntiphonyPost, listAntiphonyPosts } from '../../../lib/antiphony-client.js';
import { createReplyOrchestrated } from '../../../lib/reply-creation.js';
import { resolvePendingEmbed, consumePendingUpload } from '../../../lib/pending-uploads.js';
import {
    checkIdempotency,
    saveIdempotencyResult,
    failIdempotency,
    IdempotencyInProgressError,
} from '../../../lib/idempotency.js';
import { errorEnvelope, narrowUpstreamStatus } from '../../../lib/error-envelope.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';
import { registerReplyMutationRoutes } from './replies-mutations.js';
import { registerReplyDownloadRoute } from './replies-download.js';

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
    'x-voxpop-public-description':
        'Create a reply to a prompt, optionally carrying an audio `embed` referencing a `blob` returned by ' +
        '`POST /api/v1/audio/upload` (or a `pendingUploadId` from `POST /api/v1/audio/upload-pending`).\n\n' +
        'Authenticate with the `accessToken` from `POST /api/v1/auth/token` as a Bearer token. Supports `Idempotency-Key`.',
    'x-voxpop-error-codes': [
        'validation_failed',
        'forbidden',
        'reply_to_reply_not_supported',
        'not_found',
        'pending_upload_expired',
        'conflict',
        'service_unavailable',
    ],
    // Responders and API scripts reach this.
    middleware: [
        requireAuth({ audiences: ['creator', 'responder', 'api'] }),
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
        200: jsonResponse(CreateResponseSchema, 'Reply created', {
            example: {
                success: true,
                data: {
                    postId: '3l6zq2mxk4s2a',
                },
            },
        }),
        400: errorResponse('Validation failed'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('The parent is a reply, not a prompt, or replies are closed to the viewer'),
        404: errorResponse('Parent post not found'),
        409: errorResponse('Idempotency conflict — prior request still in flight'),
        429: errorResponse('Rate limit exceeded (10 per 15 min)'),
        500: errorResponse('Unexpected server error'),
        502: errorResponse('Audio service error'),
        503: errorResponse('Audio service unavailable'),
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
            return c.json(errorEnvelope(c, err.message, { code: 'conflict' }), 409);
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
    let result: Awaited<ReturnType<typeof createReplyOrchestrated>>;
    try {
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

        result = await createReplyOrchestrated(c, {
            authorUid: uid,
            parentPostId,
            text,
            embed: audioEmbed,
            langs,
            selfLabels,
            idempotencyKey: c.req.header('idempotency-key'),
        });
    } catch (err) {
        await failIdempotency(c, uid);
        throw err;
    }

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

    const result = await listAntiphonyPosts(
        c,
        { rootAuthor: uid, limit: SEARCH_SCAN_LIMIT },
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
    const res = await listAntiphonyPosts(
        c,
        { kind: 'reply', limit, cursor },
        { actingActor: uid },
    );
    if (!res.ok || !res.data) {
        return c.json(
            res.errorBody ?? errorEnvelope(c, 'Antiphony upstream error'),
            narrowUpstreamStatus(res.status, [503] as const),
        );
    }

    const items = res.data.items.flatMap((post) => {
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
    return c.json({ success: true as const, data: { items, nextCursor: res.data.nextCursor } }, 200);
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
        "the prompt's owner, by a member of the prompt's organization, and by the person who recorded it; the " +
        'last two get the PII-stripped basic shape with no private cluster. Anyone else gets 404.',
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
    const target = await getAntiphonyPost(c, replyId, { actingActor: uid });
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
    if (target.data.kind !== 'reply') {
        return c.json(errorEnvelope(c, 'Reply not found'), 404);
    }

    // Check root ownership so the prompt author gets the owner-tier view and
    // non-participants are refused below.
    let isRootAuthor: boolean;
    let rootView: AntiphonyPostView | null = null;
    const rootUri = target.data.record.reply?.root?.uri;
    if (!rootUri) {
        return c.json(
            errorEnvelope(c, 'Malformed reply post: missing thread root reference'),
            502,
        );
    }
    const rootId = postIdFromUri(rootUri);
    if (rootId === replyId) {
        // A reply whose root resolves to itself is malformed — never let the
        // replier's own `isAuthor` grant owner-tier. Fall back to non-owner.
        isRootAuthor = false;
    } else {
        const root = await getAntiphonyPost(c, rootId, { actingActor: uid });
        if (!root.ok || !root.data) {
            return c.json(
                root.errorBody ?? errorEnvelope(c, 'Antiphony upstream error'),
                narrowUpstreamStatus(root.status, [401, 404, 503] as const),
            );
        }
        isRootAuthor = root.data.viewer?.isAuthor === true;
        rootView = root.data;
    }

    // Hearing a reply is the permission (`specs/organizations.md` § Who hears
    // replies): the prompt's author, every member of the prompt's org
    // (`lib/reply-access.ts`; the non-owner view), and the person who recorded it. Reply
    // spaces are `managing-app`, so Antiphony answers the BFF's tenant read for
    // any reply and this is the only place the rule is applied. Before this
    // check a non-owner got the "stripped" view, which still carried the signed
    // playback URL and the transcript — i.e. the reply. 404, not 403: a reply
    // the viewer may not hear is indistinguishable from one that is gone.
    const hears =
        isRootAuthor ||
        target.data.viewer?.isAuthor === true ||
        (rootView !== null && canHearReplies(await resolveReplyAccess(rootView, uid)));
    if (!hears) {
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

// Owner-tier mutation routes (`replies-mutations.ts`) and download resolution
// (`replies-download.ts`) register here in the exact original order.
registerReplyMutationRoutes(app);
registerReplyDownloadRoute(app);

export { app as repliesRoute };
