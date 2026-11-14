import { OpenAPIHono, z } from '@hono/zod-openapi';
import { CreateAudioPostRequestSchema } from 'shared/api-codecs';
import { resolvePromptAuthors, unknownPromptAuthor, visibleAuthorDid } from '../../../lib/prompt-author.js';
import { PromptViewPublic } from '../../../lib/public-views.js';
import { logger } from '../../../lib/logger.js';
import {
    AntiphonyPromptSummarySchema,
    postIdFromUri,
    type AntiphonyPostView,
} from '../../../lib/antiphony-post-view.js';
import { ComposedReplyViewSchema, composeRepliesForView } from '../../../lib/composed-reply-view.js';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { checkCreatorPro } from '../../../middleware/require-tier.js';
import { optionalAuth, requireAuth } from '../../../middleware/auth.js';
import { antiphonyAudioSource, callAntiphonyJson, fetchAntiphonyAudio } from '../../../lib/antiphony-client.js';
import { ensureReplySpace } from '../../../lib/reply-space.js';
import { MAX_AUDIO_SIZE } from '../../../lib/audio-validation.js';
import { XRPC_NSID } from 'shared/nsid';
import { callAntiphonyXrpc } from '../../../lib/antiphony-xrpc.js';
import { actingIdentity } from '../../../lib/acting-identity.js';
import { checkPromptOwnership } from '../../../lib/prompt-ownership.js';
import { isPromptGoneToPublic } from '../../../lib/public-prompt.js';
import {
    getPromptAppState,
    getPromptAppStates,
    getPromptEnrichmentRollups,
    setPromptStatus,
} from '../../../lib/ports/bindings.js';
import {
    checkIdempotency,
    saveIdempotencyResult,
    failIdempotency,
    IdempotencyInProgressError,
} from '../../../lib/idempotency.js';
import { errorEnvelope, narrowUpstreamStatus } from '../../../lib/error-envelope.js';
import type { ErrorCode } from '../../../lib/error-codes.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, errorExample, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';

/**
 * `/api/v1/prompts` — create-prompt (Stream 4 F3, "write ops") + composed
 * reads (Stream 4 F2, "read composition").
 *
 * **POST /** writes the root `dev.antiphony.audio.post` to Antiphony via the
 * service-token client (F1); no reply reference, since a prompt is a
 * thread-root by definition. Reuses `CreateAudioPostRequestSchema` as-is —
 * Antiphony's own wire contract doesn't distinguish prompts from replies at
 * the schema level either (`reply` presence is the discriminator), so this
 * route's only job on top of the shared schema is to reject a body that
 * carries one.
 *
 * **v1 scope: Antiphony write only, no Vox Pop app-state write.** No
 * per-prompt app-state hook existed at the time this route was written —
 * screening rules are user-keyed not prompt-keyed, no connector has a
 * "publish this prompt" field, and FCM registration + atproto publish are
 * already separate, client-triggered, non-blocking calls
 * (`apps/web/src/hooks/use-prompt-creation.ts`). The `prompt_app_state/
 * {postId}` doc flagged here as the natural landing spot now exists (F2 —
 * see `prompt-app-state.ts`), but only carries `replyCount`/`lastReplyAt` so
 * far; org attribution / visibility / a greeting-candidate flag remain
 * unbuilt until actually needed.
 *
 * Org-owned prompts (`orgId`) are out of scope: `CreateAudioPostRequestSchema`
 * has no field for it, and the `apps/core-api` handler this route was ported
 * from never wired org attribution through to `audioPostService.createPost`
 * either. (That app was deleted in Stream 4 E2, so the second half of this
 * claim now lives only in git history. Tracked in `docs/tech-debt.md`
 * § Org-scoped prompts.)
 *
 * **GET / and GET /:postId** compose Antiphony's `AudioPostView` with that
 * same `prompt_app_state` counter into `PromptSummaryView`. **GET
 * /:postId/replies** (thread reads) is a straight relay of Antiphony's own
 * `AudioPostView` — no per-reply app-enrichment merge yet, see that route's
 * comment for why. See the route declarations below for what's deliberately
 * NOT merged yet (the F4-scoped CRM/AI enrichment cluster).
 */

const CreateResponseSchema = z.object({ postId: z.string() });

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

const createRouteDef = createAppRoute({
    method: 'post',
    path: '/',
    tags: ['Prompts'],
    operationId: 'createPrompt',
    summary: 'Create a prompt (root audio post)',
    description:
        'Creates a `dev.antiphony.audio.post` with no `reply` reference, authored by the viewer. ' +
        'Use `POST /api/v1/replies` to reply to an existing prompt or reply. Every prompt is opted into ' +
        'Antiphony transcription and silence trimming; `processing.denoise` is the only stage a caller chooses. ' +
        'Supports `Idempotency-Key`.',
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
        403: errorResponse(
            '`processing.denoise` requested by an account without Creator Pro (`TIER_REQUIRED`, feature `audio.voice-isolation`), or Antiphony rejected the write',
        ),
        404: errorResponse('Antiphony rejected the write'),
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

    // Denoise is the paid half of this route (`audio.voice-isolation`,
    // `docs/features.yaml`): prompt creation itself is free by policy, so the
    // gate is on the opt-in, not on the route. Checked here, after validation
    // and before the Antiphony write — this is where the spend is committed.
    // `checkCreatorPro` refuses any tier but `creator_pro` (missing profile
    // included) with `TierRequiredError`.
    //
    // Replies are NOT gated the same way: `reply-creation.ts` opts every reply
    // into denoise regardless of tier. A reply's author is the audience member
    // (often a phone caller), who can never be the one paying, and telephony
    // audio is what needs denoise most.
    if (validation.data.processing?.denoise) {
        const refusal = await checkCreatorPro(c, 'audio.voice-isolation');
        if (refusal) {
            await failIdempotency(c, uid);
            return c.json(refusal.body, refusal.status);
        }
    }

    // `actingIdentity` rather than a bare `actingActor` — this is a post CREATE,
    // so it also asserts the author's AT Proto DID when they have one linked.
    // Two stages every prompt gets, set here rather than accepted from the
    // client: the request codec's `processing` stays `.strict()` to the one
    // stage a creator chooses (`denoise`), and neither of these is a choice.
    //
    //   - `transcribe`, the same way every reply is (`lib/reply-creation.ts`).
    //     A transcript is a fact about the audio, so Antiphony produces it
    //     (CLAUDE.md § What belongs to Antiphony), free to the creator
    //     (`enrichment.transcription`). The public page's captions and the
    //     share video's subtitles read it.
    //   - `trim`, which cuts the dead air before the creator starts talking and
    //     after they stop: the fumble for the stop button, the breath before
    //     the question. It is the one edit nearly every take needs, and the
    //     creation flow has no editor (`audio.silence-trim`). Free upstream,
    //     so not gated like denoise.
    //
    // Antiphony orders the stages itself (denoise → trim → transcribe), so the
    // transcript is timed against the trimmed audio, and the read view resolves
    // `embed.url` and `embed.durationMs` to the trimmed variant together. That
    // is what keeps captions on the public page and in the share video (whose
    // bytes come from `embed.url`, via `GET /{postId}/audio`) in step with what
    // plays. Neither client sends `embed.waveform`, so there are no client
    // peaks left describing the untrimmed take.
    const body = {
        ...validation.data,
        processing: { ...validation.data.processing, transcribe: true, trim: true },
    };

    const result = await callAntiphonyJson<{ postId: string }>(c, 'POST', '/api/v1/posts', {
        body,
        ...(await actingIdentity(uid)),
        idempotencyKey: c.req.header('idempotency-key'),
    });

    if (!result.ok) {
        await failIdempotency(c, uid);
        return c.json(
            result.errorBody ?? errorEnvelope(c, 'Antiphony upstream error'),
            (result.status || 502) as 400 | 401 | 403 | 404 | 409 | 429 | 500 | 502 | 503,
        );
    }

    // The prompt stays flat and public; its replies get a space of their own
    // (`lib/reply-space.ts`, `specs/organizations.md` § 6). Awaited so the space
    // is normally there before the first reply's upload, but never fatal: the
    // prompt already exists, and the reply path creates a missing space lazily,
    // as it does for every prompt from before reply spaces. `ensureReplySpace`
    // logs its own failure.
    await ensureReplySpace(c, result.data!.postId);

    const responseBody = { success: true as const, data: result.data! };
    await saveIdempotencyResult(c, uid, responseBody);

    return c.json(responseBody, 200);
});

// ---------------------------------------------------------------------------
// GET / and GET /:postId — read composition (Stream 4 F2, "read composition")
// ---------------------------------------------------------------------------
//
// Both compose Antiphony's `AudioPostView` with the BFF's own `replyCount`/
// `lastReplyAt` counter (`prompt-app-state.ts`) into `PromptSummaryView`.
//
// Auth differs between them, and the split is the point:
//
//   - `GET /` is requireAuth() — it's "list MY prompts", meaningless without a
//     viewer, and Antiphony requires an acting-actor on its list-mine query.
//   - `GET /{postId}` is optionalAuth() (F5.5) — a prompt is a PUBLIC artifact.
//     It's the thing the public capture surface (the voxpop.audio apex)
//     renders to an anonymous visitor so they can record a reply, so that
//     surface must be able to read one with no session. This is parity with
//     the endpoint it replaces (core-api's
//     `GET /prompts/{promptId}` is likewise optionalAuth), not a widening.
//
// An anonymous read carries no acting-actor upstream, so Antiphony computes a
// signed-out viewer state (`canReply: false`, `replyDisabledReason:
// 'unauthenticated'`) — correct: the reply itself is written only after the
// responder passes the OTP gate, and that write carries a real actor.

const ListResponseSchema = z.object({
    items: z.array(AntiphonyPromptSummarySchema),
    nextCursor: z.string().nullable(),
});

const listRoute = createAppRoute({
    method: 'get',
    path: '/',
    tags: ['Prompts'],
    operationId: 'listPrompts',
    summary: "List the viewer's own prompts",
    description:
        "Paginated list of the viewer's own root posts (kind=prompt), composed with the BFF's own " +
        '`replyCount`/`lastReplyAt` app-enrichment. Cursor-paginated by post id.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    request: {
        query: z.object({
            limit: z.coerce.number().int().min(1).max(100).optional().openapi({ description: '1–100 (default 20)' }),
            cursor: z.string().optional().openapi({ description: 'Pagination cursor — the last post id from the prior page' }),
        }),
    },
    responses: {
        200: jsonResponse(ListResponseSchema, "Paginated, composed list of the viewer's prompts"),
        400: errorResponse('Invalid query parameters'),
        401: errorResponse('Not authenticated'),
        502: errorResponse('Antiphony upstream error'),
        503: errorResponse('Antiphony client not configured'),
    },
});

app.openapi(listRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { limit, cursor } = c.req.valid('query');
    const effectiveLimit = limit ?? 20;

    const qs = new URLSearchParams({ kind: 'prompt', limit: String(effectiveLimit) });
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

    const { items, nextCursor } = result.data;
    // Both joins are batched over the whole page — one app-state read and one
    // profile read, never one per item. Hydrating in the map below would be the
    // N+1 the hydration rule in CLAUDE.md names.
    const postIds = items.map((item) => postIdFromUri(item.uri));
    // The engagement rollup is author-only, and this list is the viewer's own
    // prompts by construction, so it composes on every item.
    const [appStates, authors, rollups] = await Promise.all([
        getPromptAppStates(postIds),
        resolvePromptAuthors(items.map((item) => item.authorId)),
        getPromptEnrichmentRollups(postIds),
    ]);
    const composed = items.map((item) => {
        const state = appStates.get(postIdFromUri(item.uri));
        return {
            ...item,
            author: authors.get(item.authorId) ?? unknownPromptAuthor(item.authorId),
            replyCount: state?.replyCount ?? 0,
            lastReplyAt: state?.lastReplyAt,
            status: state?.status ?? 'live',
            // Absent stays absent — see `AntiphonyPromptSummarySchema`. A `?? 0`
            // here would report "seen zero times" for every prompt that predates
            // the counters.
            views: state?.viewCount,
            listens: state?.listenCount,
            engagement: rollups.get(postIdFromUri(item.uri)),
        };
    });

    // Archived prompts stay IN this list — it's the owner's own inventory, and
    // the dashboard's "show archived" toggle needs something to toggle. The
    // filtering is the client's call. (The public reads below are the opposite:
    // there, archived means gone.)
    return c.json({ success: true as const, data: { items: composed, nextCursor } }, 200);
});

const getByIdRoute = createAppRoute({
    method: 'get',
    path: '/{postId}',
    tags: ['Prompts'],
    operationId: 'getPrompt',
    summary: 'Get a prompt by id (public)',
    description:
        "Returns the composed `PromptSummaryView` (Antiphony's hydrated post + the BFF's own reply-count " +
        'app-enrichment). 404s if the post exists but is a reply, not a prompt — fetch replies via ' +
        '`GET /api/v1/prompts/:postId/replies` instead. Public: a prompt is readable without a session ' +
        '(this is what the capture surface renders to an anonymous visitor). A signed-in caller ' +
        'additionally gets a populated `viewer` state. Author-only: `views`, `listens`, `engagement`, and ' +
        "`authorDid` when the author keeps their Bluesky account off their profile. The public document " +
        'publishes the anonymous shape (`PromptViewPublic`) instead of this one.',
    // In the public spec: the embed widget (apps/embed) renders this read, and
    // its source is published. Only the ANONYMOUS call is published — this
    // stays `optionalAuth()` with the default creator audience, so an API token
    // is treated as anonymous here, exactly as before (see `publicOperation`
    // in lib/public-openapi.ts). The flag changes the document, not the route.
    'x-voxpop-public': true,
    'x-voxpop-public-description':
        'One prompt, by id. Takes no credential. This is the read the embed widget renders: the question ' +
        '(`record.title`, with `record.text` as its body), and, when the prompt was recorded, a playable ' +
        'audio URL in `embed.url` with waveform peaks (0 to 100) in `embed.waveform`.\n\n' +
        '`embed.url` is a signed link that expires; fetch the prompt again for a fresh one rather than ' +
        'storing it. `author` is the public profile of whoever asked, and `authorId` is its `id`. Audience ' +
        'counts are not part of this response: they are visible only to the person who asked.\n\n' +
        'A prompt that has been closed, or an id that belongs to a reply rather than a prompt, is a `404`, ' +
        'the same as an id that does not exist. Limited to 60 requests a minute per IP address.',
    // The handler's own codes; the rate-limit and server-error codes come from
    // the middleware via `createAppRoute`.
    'x-voxpop-error-codes': ['unauthenticated', 'not_found', 'service_unavailable'],
    // What an anonymous caller gets, which is all the public document covers.
    // See lib/public-views.ts; `prompts.test.ts` pins the response against it.
    'x-voxpop-public-response': {
        schema: 'PromptViewPublic',
        example: {
            success: true,
            data: {
                uri: 'at://u_8f3k2m9q/dev.antiphony.audio.post/3mi5a5dynk2n3',
                cid: 'bafyreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy',
                kind: 'prompt',
                authorId: 'u_8f3k2m9q',
                record: {
                    title: 'What should we cover next season?',
                    text: 'Tell us the one topic you want a whole episode on, and why.',
                    createdAt: '2026-10-12T15:04:05.000Z',
                },
                embed: {
                    $type: 'dev.antiphony.embed.audio#view',
                    url: 'https://media.example.com/signed/3mi5a5dynk2n3.webm?expires=1760630700&sig=c2lnbmF0dXJl',
                    durationMs: 18400,
                    waveform: [4, 18, 52, 71, 40, 12],
                },
                author: { id: 'u_8f3k2m9q', handle: 'myshow', displayName: 'My Show' },
                replyCount: 12,
                lastReplyAt: '2026-10-15T18:42:07.000Z',
                status: 'live',
            },
        },
    },
    middleware: [optionalAuth(), rateLimit(RATE_LIMITS.read)] as const,
    request: {
        params: z.object({
            postId: z.string().openapi({ description: 'The post id', example: '3mi5a5dynk2n3' }),
        }),
    },
    responses: {
        200: jsonResponse(AntiphonyPromptSummarySchema, 'Composed prompt view', {
            example: {
                success: true,
                data: {
                    uri: 'at://u_8f3k2m9q/dev.antiphony.audio.post/3mi5a5dynk2n3',
                    cid: 'bafyreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy',
                    kind: 'prompt',
                    authorId: 'u_8f3k2m9q',
                    record: {
                        title: 'What should we cover next season?',
                        text: 'Tell us the one topic you want a whole episode on, and why.',
                        createdAt: '2026-10-12T15:04:05.000Z',
                    },
                    embed: {
                        $type: 'dev.antiphony.embed.audio#view',
                        url: 'https://media.example.com/signed/3mi5a5dynk2n3.webm?expires=1760630700&sig=c2lnbmF0dXJl',
                        durationMs: 18400,
                        waveform: [4, 18, 52, 71, 40, 12],
                    },
                    viewer: { isAuthor: false, canReply: true },
                    author: { id: 'u_8f3k2m9q', handle: 'myshow', displayName: 'My Show' },
                    replyCount: 12,
                    lastReplyAt: '2026-10-15T18:42:07.000Z',
                    status: 'live',
                },
            },
        }),
        401: errorResponse('The read was refused upstream', {
            example: errorExample('unauthenticated', 'Authentication required'),
        }),
        404: errorResponse('Prompt not found', {
            example: errorExample('not_found', 'Prompt not found'),
        }),
        502: errorResponse('A service this read depends on failed', {
            example: errorExample('service_unavailable', 'Upstream service unavailable'),
        }),
        503: errorResponse('A service this read depends on is not available'),
    },
});

/**
 * Our answer for each upstream status this read can relay: the registry code
 * (`lib/error-codes.ts`) and our own message.
 *
 * Neither is the upstream's. This is a public operation, so it may return only
 * the codes it declares, and the upstream's messages and request ids are
 * written for us: relaying them verbatim published whatever an internal service
 * chose to say (`Post not found`, a stack-trace-ish `boom`) under a contract
 * that never promised it. The upstream's own text is logged instead, against
 * our requestId, for the 5xx cases where someone will need it.
 */
const GET_PROMPT_UPSTREAM_ERRORS = {
    401: { code: 'unauthenticated', message: 'Authentication required' },
    404: { code: 'not_found', message: 'Prompt not found' },
    502: { code: 'service_unavailable', message: 'Upstream service unavailable' },
    503: { code: 'service_unavailable', message: 'Upstream service unavailable' },
} as const satisfies Record<401 | 404 | 502 | 503, { code: ErrorCode; message: string }>;

app.openapi(getByIdRoute, async (c) => {
    // Anonymous is a supported caller here (optionalAuth) — no acting-actor is
    // forwarded, and Antiphony returns the signed-out viewer state.
    const uid = c.get('viewerUid');
    const { postId } = c.req.valid('param');

    const result = await callAntiphonyJson<AntiphonyPostView>(
        c,
        'GET',
        `/api/v1/posts/${encodeURIComponent(postId)}`,
        { actingActor: uid ?? undefined },
    );
    if (!result.ok || !result.data) {
        const status = narrowUpstreamStatus(result.status, [401, 404, 503] as const);
        if (status >= 500) {
            logger.warn(
                {
                    requestId: c.get('requestId'),
                    postId,
                    upstreamStatus: result.status,
                    upstreamError: result.errorBody?.error,
                    upstreamRequestId: result.errorBody?.requestId,
                },
                '[prompts/getPrompt] upstream read failed',
            );
        }
        const { code, message } = GET_PROMPT_UPSTREAM_ERRORS[status];
        return c.json(errorEnvelope(c, message, { code }), status);
    }

    if (result.data.kind !== 'prompt') {
        return c.json(errorEnvelope(c, 'Prompt not found', { code: 'not_found' satisfies ErrorCode }), 404);
    }

    const isAuthor = result.data.viewer?.isAuthor === true;
    // The engagement rollup is the author's alone (it is AI enrichment of
    // replies addressed to them), so a public read never pays for the query.
    //
    // The author is a one-post batch. This read is what the public capture
    // page, the OG card renderer and the oEmbed route all resolve, so it is the
    // one that most needs a real handle on the author.
    const [state, rollups, authors] = await Promise.all([
        getPromptAppState(postId),
        isAuthor ? getPromptEnrichmentRollups([postId]) : Promise.resolve(undefined),
        resolvePromptAuthors([result.data.authorId]),
    ]);

    // An archived prompt is gone for everyone but its author. This read is what
    // the public capture page renders, so this 404 IS the "stop accepting
    // replies" half of archiving — without it, archive would only hide the
    // prompt from its owner's dashboard while every shared link kept working.
    //
    // An operator's takedown is the same answer for the same audience: gone for
    // everyone but the author. The author still sees it so their own dashboard
    // does not lose a record they may need to ask about.
    if (isPromptGoneToPublic(state) && !isAuthor) {
        return c.json(errorEnvelope(c, 'Prompt not found', { code: 'not_found' satisfies ErrorCode }), 404);
    }

    const author = authors.get(result.data.authorId) ?? unknownPromptAuthor(result.data.authorId);
    const { authorDid, ...post } = result.data;
    const did = visibleAuthorDid(authorDid, author, isAuthor);

    return c.json(
        {
            success: true as const,
            data: {
                ...post,
                ...(did ? { authorDid: did } : {}),
                author,
                replyCount: state.replyCount,
                lastReplyAt: state.lastReplyAt,
                status: state.status,
                // Reach is the author's, like the rollup. The beacon that feeds
                // it is public, so the counts are advisory and inflatable
                // (`specs/prompt-reach-analytics.md`): publishing them to every
                // reader would invite exactly the ranking-by-reach that spec
                // rules out, for numbers nobody but the author has a use for.
                ...(isAuthor
                    ? { views: state.viewCount, listens: state.listenCount, engagement: rollups?.get(postId) }
                    : {}),
            },
        },
        200,
    );
});

// ---------------------------------------------------------------------------
// PATCH /{postId}/status — archive / re-activate (Stream 4 F7 H)
// ---------------------------------------------------------------------------

const StatusUpdateSchema = z.object({ status: z.enum(['live', 'archived']) });

const patchStatusRoute = createAppRoute({
    method: 'patch',
    path: '/{postId}/status',
    tags: ['Prompts'],
    operationId: 'updatePromptStatus',
    summary: "Archive or re-activate the viewer's own prompt",
    description:
        'Sets the app-layer lifecycle status. `archived` hides the prompt from the public read (`GET /prompts/:id` ' +
        "404s for everyone but the author, which is what closes it to new replies) while leaving it in the owner's " +
        'own list. The Antiphony post is NOT mutated — archiving is Vox Pop policy, not a protocol fact.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: {
        params: z.object({ postId: z.string().openapi({ description: 'The prompt post id' }) }),
        body: { content: { 'application/json': { schema: StatusUpdateSchema } } },
    },
    responses: {
        200: jsonResponse(z.object({ status: z.enum(['live', 'archived']) }), 'Status updated'),
        400: errorResponse('Invalid status, or the id names a reply rather than a prompt'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not your prompt'),
        404: errorResponse('Prompt not found'),
    },
});

app.openapi(patchStatusRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { postId } = c.req.valid('param');
    const { status } = c.req.valid('json');

    const owned = await checkPromptOwnership(c, postId, uid);
    if (!owned.ok) {
        const message = {
            not_found: 'Prompt not found',
            not_author: 'You can only change the status of your own prompts',
            not_a_prompt: 'Only a prompt can be archived, not a reply',
        }[owned.reason];
        return c.json(errorEnvelope(c, message), owned.status);
    }

    await setPromptStatus(postId, status);
    return c.json({ success: true as const, data: { status } }, 200);
});

// ---------------------------------------------------------------------------
// GET /by-author/:authorId — a user's public prompt list (Stream 4 F5.5)
// ---------------------------------------------------------------------------
//
// Powers the public creator profile (`voxpop.audio/@<handle>`): "list
// the live prompts authored by <user>", rendered to anonymous visitors so they
// can pick one to reply to. Same composition as `GET /` (Antiphony post +
// `prompt_app_state` reply counter), but scoped to an ARBITRARY author instead
// of the viewer's own posts.
//
// How the scoping works — and why it's safe: Antiphony's `GET /posts` has no
// author filter; it lists "the acting-actor's own posts" (see the live
// OpenAPI: params are `limit,cursor,kind,rootAuthor` only). Asserting
// `X-Antiphony-Acting-Actor: <authorId>` on a service-token read is therefore
// Antiphony's *documented* mechanism for "list author X's posts". This is not
// over-exposure: every post is already public-by-id (the `GET /:postId` read
// above is `optionalAuth`), so enumerating a user's public prompts grants no
// capability their profile page doesn't already imply. The per-item `viewer`
// state comes back computed as if <authorId> were the viewer (isAuthor=true);
// the profile list ignores it. Public route — no viewer session required.

const byAuthorRoute = createAppRoute({
    method: 'get',
    path: '/by-author/{authorId}',
    tags: ['Prompts'],
    operationId: 'listPromptsByAuthor',
    summary: "List a user's prompts (public)",
    description:
        "Paginated list of the live root posts (kind=prompt) authored by `authorId`, composed with the " +
        "BFF's own `replyCount`/`lastReplyAt` app-enrichment. Public — this is what the creator's public " +
        'profile renders to anonymous visitors. Cursor-paginated by post id.',
    middleware: [optionalAuth(), rateLimit(RATE_LIMITS.read)] as const,
    request: {
        params: z.object({
            authorId: z.string().openapi({ description: 'The author uid whose prompts to list' }),
        }),
        query: z.object({
            limit: z.coerce.number().int().min(1).max(100).optional().openapi({ description: '1–100 (default 100)' }),
            cursor: z.string().optional().openapi({ description: 'Pagination cursor — the last post id from the prior page' }),
        }),
    },
    responses: {
        200: jsonResponse(ListResponseSchema, "Paginated, composed list of the author's prompts"),
        400: errorResponse('Invalid query parameters'),
        502: errorResponse('Antiphony upstream error'),
        503: errorResponse('Antiphony client not configured'),
    },
});

app.openapi(byAuthorRoute, async (c) => {
    const { authorId } = c.req.valid('param');
    const { limit, cursor } = c.req.valid('query');
    const effectiveLimit = limit ?? 100;

    const qs = new URLSearchParams({ kind: 'prompt', limit: String(effectiveLimit) });
    if (cursor) qs.set('cursor', cursor);

    // actingActor = the requested author — Antiphony's list-by-author mechanism
    // (see the block comment above). NOT the viewer: this is a public read.
    const result = await callAntiphonyJson<{ items: AntiphonyPostView[]; nextCursor: string | null }>(
        c,
        'GET',
        `/api/v1/posts?${qs.toString()}`,
        { actingActor: authorId },
    );
    if (!result.ok || !result.data) {
        return c.json(
            result.errorBody ?? errorEnvelope(c, 'Antiphony upstream error'),
            narrowUpstreamStatus(result.status, [400, 503] as const),
        );
    }

    const { items, nextCursor } = result.data;
    const [appStates, authors] = await Promise.all([
        getPromptAppStates(items.map((item) => postIdFromUri(item.uri))),
        resolvePromptAuthors(items.map((item) => item.authorId)),
    ]);
    const composed = items
        .map((item) => {
            const state = appStates.get(postIdFromUri(item.uri));
            const author = authors.get(item.authorId) ?? unknownPromptAuthor(item.authorId);
            // Never the author's view, whatever `viewer` says: Antiphony computes
            // it as if the listed author were reading (see the block comment
            // above), so `isAuthor` is true on every item of this public list.
            const { authorDid, ...post } = item;
            const did = visibleAuthorDid(authorDid, author, false);
            return {
                item: {
                    ...post,
                    ...(did ? { authorDid: did } : {}),
                    author,
                    replyCount: state?.replyCount ?? 0,
                    lastReplyAt: state?.lastReplyAt,
                    status: state?.status ?? 'live',
                },
                hidden: state?.moderationHidden === true,
            };
        })
        // This is the PUBLIC profile list, so archived prompts are dropped —
        // consistent with `GET /:postId` 404ing them for non-authors. Filtering
        // after composition (not before) means `nextCursor` still refers to the
        // upstream page we actually fetched; a page can therefore come back
        // short, which is normal for a cursor-paginated feed and is what the
        // caller's `nextCursor` loop already handles.
        //
        // A prompt an operator hid is dropped for the same reason. `hidden`
        // rides beside the item rather than on it so the wire shape is unchanged.
        .filter(({ item, hidden }) => item.status === 'live' && !hidden)
        .map(({ item }) => item);

    return c.json({ success: true as const, data: { items: composed, nextCursor } }, 200);
});

// ---------------------------------------------------------------------------
// GET /{postId}/audio — the author's own prompt audio, as bytes
// ---------------------------------------------------------------------------
//
// Exists for the dashboard's share-video render (`apps/web/src/lib/share-video/`),
// which decodes the prompt's audio in the browser and so needs to READ the
// bytes, not just play them. `embed.url` is Antiphony's `/api/v1/audio` route,
// which deliberately sends no CORS headers: it serves playback to `<audio>`
// elements and nothing else. So the bytes come through here instead — fetched
// by this service, as this app, and handed to the one viewer entitled to them.
//
// ## Not an open proxy
//
// The request names a prompt id and nothing else — no URL, no blob path, no
// format. Which bytes are served is decided entirely server-side:
//
//   1. `checkPromptOwnership` reads the post from Antiphony with the viewer as
//      the acting actor; only `viewer.isAuthor === true` on a `kind: 'prompt'`
//      post gets further.
//   2. The blob path is lifted out of THAT post's `embed.url` (Antiphony
//      composes the URL) and checked against the `blobs/{app}/{cid}` shape.
//   3. `fetchAntiphonyAudio` dials the BFF's own configured Antiphony base with
//      that path. The embed URL's host is discarded, so not even a record can
//      choose where this service connects.
//
// Registered after `GET /by-author/{authorId}` so that route keeps
// `/by-author/audio` (an author whose id is literally `audio`).
//
// ## Why a binary body here does not break the envelope rule
//
// Success is the bytes (`c.body`), like `GET /media/{token}` — the envelope
// rules police `.json(...)` object literals, and every failure below is still an
// `errorEnvelope`. The 200 is declared as a binary `audio/*` body in OpenAPI.

const promptAudioRoute = createAppRoute({
    method: 'get',
    path: '/{postId}/audio',
    tags: ['Prompts'],
    operationId: 'getPromptAudio',
    summary: "Stream the viewer's own prompt audio",
    description:
        "Serves the stored audio of one of the viewer's own prompts, fetched from Antiphony by this service. " +
        'For clients that must read the bytes (the dashboard renders a share video from them in the browser); ' +
        "playback should keep using `embed.url`. Antiphony's audio route sends no CORS headers, so a browser " +
        'cannot read those bytes directly.\n\n' +
        '**Author only.** The caller must be the prompt\'s author; the route takes no URL or blob reference, only ' +
        'the prompt id, and resolves which blob to serve from the prompt itself.\n\n' +
        'Responds with the upstream content type (an `audio/*` type), `Content-Length` when Antiphony sent one, ' +
        'and `Cache-Control: private, no-store`. Capped at 25 MB, the same ceiling as uploads. `Range` is not ' +
        'supported. Errors are the standard envelope; `error.code` is one of `NO_AUDIO`, `AUDIO_NOT_FOUND`, ' +
        '`AUDIO_TOO_LARGE`, `UPSTREAM_UNAVAILABLE`, `UPSTREAM_NOT_CONFIGURED`.',
    // `standard` (10/min), not `read` (60/min): each call can move up to 25 MB
    // through the Worker, and the one caller renders a video on a button press.
    // Ten a minute is generous for "Make it again" and a tight bound on egress.
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.standard)] as const,
    request: {
        params: z.object({ postId: z.string().openapi({ description: 'The prompt post id' }) }),
    },
    responses: {
        200: {
            description: "The prompt's audio bytes.",
            content: { 'audio/*': { schema: { type: 'string', format: 'binary' } } },
        },
        400: errorResponse('The id names a reply rather than a prompt'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not your prompt'),
        404: errorResponse('Prompt not found, it carries no servable audio, or Antiphony has no such blob'),
        502: errorResponse("Antiphony upstream error, or the audio exceeds the 25 MB cap"),
        503: errorResponse('Antiphony client not configured'),
    },
});

app.openapi(promptAudioRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { postId } = c.req.valid('param');

    const owned = await checkPromptOwnership(c, postId, uid);
    if (!owned.ok) {
        const message = {
            not_found: 'Prompt not found',
            not_author: "You can only load your own prompts' audio",
            not_a_prompt: 'This is a reply, not a prompt',
        }[owned.reason];
        return c.json(errorEnvelope(c, message), owned.status);
    }

    // No embed, or a legacy (pre-0.5.0) signed-storage URL that is not an
    // Antiphony blob reference: either way there is nothing this route will
    // fetch. 404, as the reply download does for a reply with no audio.
    const embedUrl = owned.post.embed?.url;
    const source = embedUrl ? antiphonyAudioSource(embedUrl) : null;
    if (!source) {
        return c.json(errorEnvelope(c, 'This prompt has no audio to load', { code: 'NO_AUDIO' }), 404);
    }

    const audio = await fetchAntiphonyAudio(c, source, { actingActor: uid, maxBytes: MAX_AUDIO_SIZE });
    if (!audio.ok) {
        return c.json(errorEnvelope(c, audio.message, { code: audio.code }), audio.status);
    }

    // Set, never copied from upstream. `private, no-store`: the response is
    // addressed by a bearer, so no shared cache may hold it, and the one client
    // reads it once into memory.
    c.header('Content-Type', audio.contentType);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Cache-Control', 'private, no-store');
    if (audio.contentLength !== null) c.header('Content-Length', String(audio.contentLength));
    return c.body(audio.body, 200);
});

// ---------------------------------------------------------------------------
// POST /{postId}/transcribe — ask Antiphony to transcribe an existing prompt
// ---------------------------------------------------------------------------
//
// `POST /prompts` only started opting prompts into transcription on
// 2026-11-07, so every older prompt has no transcript, and the dashboard's
// share video has no captions to burn in. This is how its author asks for one.
//
// We only ASK. A transcript is a fact about the audio bytes, so Antiphony's
// service produces it (CLAUDE.md § What belongs to Antiphony); this route
// calls `dev.antiphony.audio.reprocessPost` and reports the stage's status.
// The caller polls `GET /prompts/{postId}` (`PromptView.transcriptStatus`) for
// the result. Free to the creator (`enrichment.transcription`), so no gate.
//
// Not `actingIdentity(uid)`: that asserts an author DID and exists for the two
// calls that CREATE a post (`acting-identity.ts`). This one only identifies who
// is asking, so the bare `actingActor` is the whole assertion.
//
// ## Only `transcribe`, never `trim`
//
// Create-time opts every prompt into `trim`, and it is tempting to send the
// same set here. Not for a prompt that is already published: trimming rewrites
// which audio `embed.url` resolves to and shifts every timestamp, so a link
// somebody already shared would play different audio from the one they heard.
// A stage that only DERIVES metadata (the transcript) is safe to add later; a
// stage that mutates bytes is not.
//
// ## Idempotent, not 409
//
// A `pending` or `ready` stage is returned as it stands, without calling
// upstream: a double press or a second tab should not spend one of Antiphony's
// 10 reprocess calls per 15 minutes per user, and "already on its way" is the
// answer the client wanted. `failed` and `skipped` are retried; that is the
// point of the route.

const TranscribeStatusSchema = z.enum(['pending', 'ready', 'failed', 'skipped']);
const TranscribeResponseSchema = z.object({
    transcriptStatus: TranscribeStatusSchema.openapi({
        description:
            "Where Antiphony's transcribe stage stands after this call: `pending` while it runs, `ready` when the " +
            'transcript exists. Poll `GET /api/v1/prompts/{postId}` for the transcript itself.',
    }),
});

/** What Antiphony's `reprocessPost` answers with: the post view, of which only the stage state is read here. */
const ReprocessedPostSchema = z.object({
    embed: z.object({ processing: z.object({ transcribe: TranscribeStatusSchema.optional() }).optional() }).optional(),
});

const transcribePromptRoute = createAppRoute({
    method: 'post',
    path: '/{postId}/transcribe',
    tags: ['Prompts'],
    operationId: 'transcribePrompt',
    summary: "Request a transcript for the viewer's own prompt",
    description:
        "Asks Antiphony to transcribe one of the viewer's own prompts, so its share video can carry captions. " +
        'For prompts recorded before transcription was requested at creation. Only the transcribe stage is ' +
        'requested: the audio is never trimmed or otherwise changed.\n\n' +
        '**Author only.** Idempotent: when the stage is already `pending` or `ready` nothing is sent upstream and ' +
        'the current status is returned. A `failed` or `skipped` stage is requested again. The transcript arrives ' +
        'asynchronously; read `transcriptStatus` on `GET /api/v1/prompts/{postId}`.\n\n' +
        'Limited to 20 requests an hour, and Antiphony allows 10 reprocess calls per 15 minutes per user.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.hourly)] as const,
    request: {
        params: z.object({ postId: z.string().openapi({ description: 'The prompt post id' }) }),
    },
    responses: {
        200: jsonResponse(TranscribeResponseSchema, 'Transcription requested, or already under way or done'),
        400: errorResponse('The id names a reply rather than a prompt, or Antiphony rejected the request'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not your prompt'),
        404: errorResponse('Prompt not found, or it has no audio to transcribe (`NO_AUDIO`)'),
        // Two sources, as on `createPrompt`: the local `hourly` limit and an
        // upstream 429 passed through.
        429: errorResponse('Rate limit exceeded (20 per hour), or Antiphony is rate limiting reprocessing'),
        502: errorResponse('Antiphony upstream error'),
        503: errorResponse('Antiphony client not configured'),
    },
});

app.openapi(transcribePromptRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { postId } = c.req.valid('param');

    const owned = await checkPromptOwnership(c, postId, uid);
    if (!owned.ok) {
        const message = {
            not_found: 'Prompt not found',
            not_author: 'You can only request a transcript for your own prompts',
            not_a_prompt: 'This is a reply, not a prompt',
        }[owned.reason];
        return c.json(errorEnvelope(c, message), owned.status);
    }

    // A prompt with no recorded audio has nothing to transcribe; say so here
    // rather than spend an upstream call to learn it.
    if (!owned.post.embed) {
        return c.json(errorEnvelope(c, 'This prompt has no audio to transcribe', { code: 'NO_AUDIO' }), 404);
    }

    const current = owned.post.embed.processing?.transcribe;
    if (current === 'pending' || current === 'ready') {
        return c.json({ success: true as const, data: { transcriptStatus: current } }, 200);
    }

    const result = await callAntiphonyXrpc(
        c,
        {
            type: 'procedure',
            nsid: XRPC_NSID.ReprocessPost,
            // `transcribe` alone. See the block comment above for why never `trim`.
            input: { id: postId, processing: { transcribe: true } },
        },
        ReprocessedPostSchema,
        { actingActor: uid },
    );

    if (!result.ok) {
        const { status, message } = transcribeFailure(result);
        if (status >= 500 || status === 429) {
            logger.warn(
                {
                    requestId: c.get('requestId'),
                    postId,
                    kind: result.kind,
                    upstreamStatus: result.status,
                    upstreamError: result.kind === 'xrpc' ? result.error : undefined,
                },
                '[prompts/transcribePrompt] reprocessPost failed',
            );
        }
        return c.json(errorEnvelope(c, message), status);
    }

    // The upstream view says where the stage landed. Absent would be a contract
    // slip (the stage was just requested), so report `pending`: the truthful
    // state of a request that was accepted and has not yet been seen to finish.
    const transcriptStatus = result.data.embed?.processing?.transcribe ?? 'pending';
    return c.json({ success: true as const, data: { transcriptStatus } }, 200);
});

/**
 * Our answer for each way `reprocessPost` can fail. Upstream's messages are
 * written for us, not for a creator, so the text here is ours and upstream's
 * goes to the log.
 */
function transcribeFailure(
    result: Exclude<Awaited<ReturnType<typeof callAntiphonyXrpc>>, { ok: true }>,
): { status: 400 | 403 | 404 | 429 | 502 | 503; message: string } {
    if (result.kind === 'transport') {
        return result.status === 503
            ? { status: 503, message: 'Captions are not available right now' }
            : { status: 502, message: 'Could not reach the transcription service' };
    }
    if (result.kind === 'invalid') return { status: 502, message: 'The transcription service answered unexpectedly' };
    if (result.status === 429) {
        return { status: 429, message: 'Too many caption requests. Wait a few minutes, then try again.' };
    }
    switch (result.error) {
        case 'Forbidden':
            return { status: 403, message: 'You can only request a transcript for your own prompts' };
        case 'RecordNotFound':
            return { status: 404, message: 'Prompt not found' };
        case 'InvalidRequest':
            return { status: 400, message: 'This prompt cannot be transcribed' };
        default:
            return { status: 502, message: 'The transcription service failed' };
    }
}

// ---------------------------------------------------------------------------
// GET /:postId/replies — thread reads (Stream 4 F2, "read composition")
// ---------------------------------------------------------------------------

const ThreadRepliesResponseSchema = z.object({
    items: z.array(ComposedReplyViewSchema),
    nextCursor: z.string().nullable(),
});

const repliesRoute = createAppRoute({
    method: 'get',
    path: '/{postId}/replies',
    tags: ['Prompts'],
    operationId: 'listPromptReplies',
    summary: 'List replies to a prompt (or another reply) — thread order',
    description:
        "Returns the post's direct replies (posts whose `reply.parent` is this post), oldest first, " +
        'cursor-paginated. Works for any post id, not only prompts — a reply can itself have replies, ' +
        "same as Antiphony's own thread endpoint. Each item is a `ComposedReplyView` (Antiphony post + " +
        'hydrated replier identity + app-enrichment + read-state); the owner-tier private cluster (notes, ' +
        'sentiment/AI, PII, read-state, inbox status) is populated only when the viewer owns the thread root. ' +
        'A viewer who does not own the thread root gets only the replies they recorded themselves.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    request: {
        params: z.object({
            postId: z.string().openapi({ description: 'The parent post id' }),
        }),
        query: z.object({
            limit: z.coerce.number().int().min(1).max(100).optional().openapi({ description: '1–100 (default 50)' }),
            cursor: z.string().optional().openapi({ description: 'Pagination cursor — the last reply id from the prior page' }),
        }),
    },
    responses: {
        200: jsonResponse(ThreadRepliesResponseSchema, 'Paginated replies in thread order'),
        400: errorResponse('Invalid query parameters'),
        401: errorResponse('Not authenticated'),
        404: errorResponse('Parent post not found'),
        502: errorResponse('Antiphony upstream error'),
        503: errorResponse('Antiphony client not configured'),
    },
});

app.openapi(repliesRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { postId } = c.req.valid('param');
    const { limit, cursor } = c.req.valid('query');
    const effectiveLimit = limit ?? 50;

    const qs = new URLSearchParams({ limit: String(effectiveLimit) });
    if (cursor) qs.set('cursor', cursor);

    const result = await callAntiphonyJson<{ items: AntiphonyPostView[]; nextCursor: string | null }>(
        c,
        'GET',
        `/api/v1/posts/${encodeURIComponent(postId)}/replies?${qs.toString()}`,
        { actingActor: uid },
    );
    if (!result.ok || !result.data) {
        return c.json(
            result.errorBody ?? errorEnvelope(c, 'Antiphony upstream error'),
            narrowUpstreamStatus(result.status, [401, 404, 503] as const),
        );
    }

    // Owner-tier gating (see `ComposedReplyView`): resolve once per page whether
    // the viewer owns the THREAD ROOT — that's what unlocks the private
    // enrichment cluster + author PII. Every reply carries its thread root in
    // `record.reply.root`, so we read Antiphony's own `viewer.isAuthor` on that
    // root post (not a uid compare — actor↔author mapping stays Antiphony's
    // concern). Any failure ⇒ treated as non-owner: withhold the private
    // cluster, never over-share.
    let isRootAuthor = false;
    const rootUri = result.data.items[0]?.record.reply?.root?.uri;
    if (rootUri) {
        const rootPostId = postIdFromUri(rootUri);
        const rootResult = await callAntiphonyJson<AntiphonyPostView>(
            c,
            'GET',
            `/api/v1/posts/${encodeURIComponent(rootPostId)}`,
            { actingActor: uid },
        );
        isRootAuthor = rootResult.ok && rootResult.data?.viewer?.isAuthor === true;
    }

    // Hearing replies is the prompt author's (`specs/organizations.md` § Who
    // hears replies). Reply spaces are `managing-app`, so Antiphony returns the
    // whole thread to the BFF's tenant read whoever the viewer is, and this is
    // the only place the rule is applied. A non-owner keeps the replies they
    // recorded themselves and nothing else — filtered rather than refused, so a
    // replier's own thread view still works and an outsider learns only that
    // the page was empty. Each reply's `viewer.isAuthor` is Antiphony's answer
    // for the acting actor; a reply without one is withheld.
    const visible = isRootAuthor
        ? result.data.items
        : result.data.items.filter((reply) => reply.viewer?.isAuthor === true);

    const items = await composeRepliesForView(visible, { isRootAuthor });
    return c.json({ success: true as const, data: { items, nextCursor: result.data.nextCursor } }, 200);
});

// Referenced only from an `x-voxpop-public-response`, which the generator
// cannot follow, so it is registered by hand.
app.openAPIRegistry.register('PromptViewPublic', PromptViewPublic);

export { app as promptsRoute };
