import { OpenAPIHono, z } from '@hono/zod-openapi';
import { CreateReplyRequestSchema } from 'shared/api-codecs';
import { httpsUrl } from 'shared/types/records';
import { postIdFromUri, type AntiphonyPostView } from '../../../lib/antiphony-post-view.js';
import { ComposedReplyViewSchema, composeRepliesForView, type ComposedReplyView } from '../../../lib/composed-reply-view.js';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { callAntiphonyJson } from '../../../lib/antiphony-client.js';
import { createReplyOrchestrated } from '../../../lib/reply-creation.js';
import { resolvePendingEmbed, consumePendingUpload } from '../../../lib/pending-uploads.js';
import { assertViewerOwnsThreadRoot, loadOwnedThreadContext, type OwnershipResult } from '../../../lib/reply-ownership.js';
import { resolveReplierIdentities } from '../../../lib/reply-identity.js';
import { buildRenditionDownloadUrl, isRenditionReady } from '../../../lib/audio-rendition.js';
import { mintMediaToken, mediaDownloadUrl } from '../../../lib/media-token.js';
import { buildAudioDownloadFilename, phoneLastFour } from 'shared/utils';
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
    summary: 'Reply to a prompt or another reply',
    description:
        'Creates a `dev.antiphony.audio.post` with a `reply` reference to `parentPostId`, authored by ' +
        'the viewer. Only the thread participants may reply past the first turn (403 otherwise). ' +
        'Supports `Idempotency-Key`.',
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
        403: errorResponse('Not a permitted participant on this thread'),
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

// ---------------------------------------------------------------------------
// Shared app-layer reply filters (feed + search)
// ---------------------------------------------------------------------------
//
// promptId / status / readStatus / date are app-layer enrichment the BFF owns —
// NONE exist on Antiphony's `GET /posts` (its only params are kind / rootAuthor /
// limit / cursor, verified against the live spec 2026-07-17). They can therefore
// only be applied in-process, AFTER composition lifts the enrichment cluster.
// The feed and search routes share BOTH the query schema and the predicate so
// the two can't drift — the exact drift that shipped in F7 H (#732): the feed
// silently dropped every filter (Zod strips unknown keys) while search honored
// them, so the filter bar worked only while a search was typed.
//
// `order`/sort is deliberately absent: Antiphony has no order param, and forward
// cursor pagination over a newest-first feed can't yield oldest-first without
// draining the whole set — so it is not implementable at the BFF and the UI
// control was removed pending Antiphony support (see tech-debt #9, archived to
// docs/archive/tech-debt-resolved-2026H1.md).

const ReplyFilterQuerySchema = z.object({
    promptId: z.string().optional().openapi({
        description: "Scope to one prompt — matches the reply's thread ROOT, not its direct parent",
    }),
    status: z.enum(['live', 'archived', 'all']).default('live').openapi({
        description: 'Inbox status (default live — archived replies are hidden unless asked for)',
    }),
    readStatus: z.enum(['all', 'read', 'unread']).default('all').openapi({
        description: 'Read-state filter (default all)',
    }),
    // `!v` — not `v === undefined`. A UI clearing a date picker sends the param as
    // an EMPTY STRING, and `Date.parse('')` is NaN, so a strict check turns
    // "I removed my date filter" into a 400. An empty bound is an absent bound.
    dateFrom: z
        .string()
        .optional()
        .refine((v) => !v || !Number.isNaN(Date.parse(v)), { message: 'Invalid dateFrom' }),
    dateTo: z
        .string()
        .optional()
        .refine((v) => !v || !Number.isNaN(Date.parse(v)), { message: 'Invalid dateTo' }),
});

// Derive the non-date filters straight from the schema so the predicate's types
// can't drift from it; the dates arrive pre-parsed as epoch-ms bounds (null = open).
type ReplyFilterParams = Pick<z.infer<typeof ReplyFilterQuerySchema>, 'promptId' | 'status' | 'readStatus'> & {
    from: number | null;
    to: number | null;
};

/**
 * The shared app-layer filter predicate for the feed and search routes. Text
 * (`q`) is deliberately NOT handled here — it's search-only; search calls this
 * AND its own transcript check. `promptId` matches the reply's thread ROOT
 * (`record.reply.root`), not its direct parent: a reply-to-a-reply still belongs
 * to the prompt that started the thread.
 */
function matchesReplyFilters(r: ComposedReplyView, f: ReplyFilterParams): boolean {
    if (f.status !== 'all' && r.status !== f.status) return false;
    if (f.readStatus === 'read' && !r.isRead) return false;
    if (f.readStatus === 'unread' && r.isRead) return false;
    if (f.promptId) {
        const rootUri = r.record.reply?.root?.uri;
        if (!rootUri || postIdFromUri(rootUri) !== f.promptId) return false;
    }
    if (f.from !== null || f.to !== null) {
        // `record.createdAt` is TYPED as a Date but arrives as a raw ISO STRING at
        // runtime — `callAntiphonyJson` only `JSON.parse`s the upstream body and
        // `composeReplyViews` spreads it through without the schema transform, so
        // the value is never coerced. `new Date(...)` normalizes both shapes;
        // calling `.getTime()` on the bare string would throw. A malformed date
        // yields NaN, and NaN comparisons are always false, so a bad row passes
        // the filter (lenient) rather than crashing the whole request.
        const at = new Date(r.record.createdAt).getTime();
        if (f.from !== null && at < f.from) return false;
        if (f.to !== null && at > f.to) return false;
    }
    return true;
}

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

// How many upstream pages the fill loop will scan before giving up and handing
// the client a cursor to continue from. Bounds worst-case latency when a filter
// is highly selective (e.g. one archived reply buried deep in a live inbox).
const MAX_FEED_UPSTREAM_PAGES = 5;

app.openapi(feedRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { limit, cursor, promptId, status, readStatus, dateFrom, dateTo } = c.req.valid('query');
    const effectiveLimit = limit ?? 50;
    const filters: ReplyFilterParams = {
        promptId,
        status,
        readStatus,
        from: dateFrom ? Date.parse(dateFrom) : null,
        to: dateTo ? Date.parse(dateTo) : null,
    };

    // Antiphony has no app-layer filter params, so filtering happens AFTER the
    // upstream read. A page of 20 can shrink to 2 (or 0 while more remain), so we
    // fill server-side: pull upstream pages until we have `effectiveLimit`
    // matches or the inbox is exhausted, capped so latency stays bounded. Fetch
    // `effectiveLimit` per upstream page so the common no-filter case is a single
    // round-trip (no regression from the pre-filter feed).
    const matches: ComposedReplyView[] = [];
    let upstreamCursor: string | undefined = cursor;
    let lastExaminedId: string | null = null;
    let upstreamExhausted = false;

    for (let page = 0; page < MAX_FEED_UPSTREAM_PAGES && matches.length < effectiveLimit; page++) {
        const qs = new URLSearchParams({ rootAuthor: uid, limit: String(effectiveLimit) });
        if (upstreamCursor) qs.set('cursor', upstreamCursor);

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
        const composed = await composeRepliesForView(result.data.items, { isRootAuthor: true });

        let examined = 0;
        for (const r of composed) {
            examined++;
            // Antiphony's cursor is "the last reply id from the prior page", so a
            // post id is a valid cursor. Track the last id we actually looked at
            // (matched OR rejected) — resuming from here can neither skip a reply
            // nor re-serve one.
            lastExaminedId = postIdFromUri(r.uri);
            if (matchesReplyFilters(r, filters)) {
                matches.push(r);
                if (matches.length >= effectiveLimit) break;
            }
        }

        const wholePageConsumed = examined === composed.length;
        // Exhaustion is only real when we drained the WHOLE page and upstream
        // reports no more. If we stopped mid-page (limit hit), the page's tail is
        // unread, so upstream is NOT exhausted from our position.
        if (wholePageConsumed && result.data.nextCursor === null) {
            upstreamExhausted = true;
            break;
        }
        if (matches.length >= effectiveLimit) break;
        upstreamCursor = result.data.nextCursor ?? undefined;
        // Defensive: a non-exhausted page reporting no cursor would loop forever.
        if (!upstreamCursor) {
            upstreamExhausted = true;
            break;
        }
    }

    // Cursor rule: null IFF the inbox is exhausted — the one signal that ends the
    // client's infinite scroll. If the page cap tripped with matches still to
    // find, upstream is NOT exhausted, so return the last examined id and let the
    // client scroll on (the set stays complete, just unevenly paged).
    const nextCursor = upstreamExhausted ? null : lastExaminedId;
    return c.json(
        { success: true as const, data: { items: matches.slice(0, effectiveLimit), nextCursor } },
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
    const filters: ReplyFilterParams = {
        promptId,
        status,
        readStatus,
        from: dateFrom ? Date.parse(dateFrom) : null,
        to: dateTo ? Date.parse(dateTo) : null,
    };

    // Text match is search-only; every other filter is the shared predicate.
    const items = composed.filter(
        (r) => !!r.transcription?.toLowerCase().includes(needle) && matchesReplyFilters(r, filters),
    );

    return c.json({ success: true as const, data: { items, query: q } }, 200);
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
    // `null` is the port's clear-this-field signal; the Firebase binding turns
    // it into a real `FieldValue.delete()` so "never read" and "marked unread"
    // are the same stored state.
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
     * Where the client should fetch the audio from.
     *
     * On `mp3`, a `/api/v1/media/{token}` URL on this service — it streams the
     * rendition and sets `Content-Disposition`. On `original`, the stored blob
     * directly. Either way it carries whatever credential it needs in the URL,
     * because neither consumer can attach a bearer: web builds an `<a href>` and
     * mobile hands the URL to the OS download manager.
     */
    url: httpsUrl(),
    /** The name the download should land under, e.g. `my-show-best-take-alice.mp3`. */
    filename: z.string(),
    /** `mp3` when a rendition was served; `original` when falling back to the stored blob. */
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
        'rather than fails — if no rendition provider is configured, or the transcode fails, the response carries ' +
        "the raw stored URL with `format: 'original'` and no token (the client then names it from the URL, since " +
        '`download` on an anchor is ignored cross-origin).',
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
    const owner = identities.get(ctx.root.authorId);
    const replier = identities.get(ctx.target.authorId);
    const replierLastFour = phoneLastFour(replier?.phoneNumber);
    const filename = buildAudioDownloadFilename({
        show: owner?.handle ?? owner?.displayName,
        prompt: ctx.root.record.title ?? ctx.root.record.text,
        // Phone repliers have no handle, so they go by the last four digits of
        // their number — enough to tell two voicemails on one prompt apart.
        // Never the full number: downloaded files get handed to editors and
        // co-hosts, and the name travels with them. `||`, not `??`: a caller-ID
        // identity is minted with `handle: ''`, which `??` would stop at.
        replier: replier?.handle || replier?.displayName || (replierLastFour ? `caller ${replierLastFour}` : undefined),
    });

    const renditionUrl = buildRenditionDownloadUrl(sourceUrl);
    // Probing (rather than optimistically returning the URL) is what lets the
    // fallback exist at all: Antiphony rejects sources it does not serve, and a
    // link that 404s after the click has no recovery path in the UI.
    // The HEAD also warms the cache, so the streaming route's GET is a cache hit
    // rather than a second transcode — see `isRenditionReady` for why that is
    // still true against Antiphony, and what it costs.
    if (renditionUrl && (await isRenditionReady(renditionUrl))) {
        // The rendition URL is NOT what the client gets. It goes to
        // `/api/v1/media/{token}` on this service instead, which streams those
        // same bytes and sets `Content-Disposition` — the header no upstream sets
        // any more, carrying a filename only Vox Pop can compose. See
        // `rest/media.ts` for that argument and `lib/media-token.ts` for the
        // token's scope.
        const token = await mintMediaToken({ postId, uid, filename });
        return c.json(
            { success: true as const, data: { url: mediaDownloadUrl(c, token), filename, format: 'mp3' as const } },
            200,
        );
    }

    // The safety net, unchanged: a webm blob named after its CID is a bad
    // download, and a bad download beats a broken one. No token is minted —
    // there is nothing for the media route to stream.
    return c.json({ success: true as const, data: { url: sourceUrl, filename, format: 'original' as const } }, 200);
});

export { app as repliesRoute };
