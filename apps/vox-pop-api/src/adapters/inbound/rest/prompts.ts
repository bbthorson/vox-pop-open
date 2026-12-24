import { OpenAPIHono, z } from '@hono/zod-openapi';
import { CreateAudioPostRequestSchema } from 'shared/api-codecs';
import { XRPC_NSID } from 'shared/nsid';
import { StrongRefSchema } from 'shared/types/audio';
import { resolvePromptAuthors, unknownPromptAuthor, visibleAuthorDid } from '../../../lib/prompt-author.js';
import { PromptViewPublic } from '../../../lib/public-views.js';
import { logger } from '../../../lib/logger.js';
import {
    AntiphonyPromptSummarySchema,
    postIdFromUri,
} from '../../../lib/antiphony-post-view.js';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { optionalAuth, requireAuth } from '../../../middleware/auth.js';
import { getAntiphonyPost, listAntiphonyPosts } from '../../../lib/antiphony-client.js';
import {
    buildRemoteAudioPostRecord,
    getRemotePost,
    registerRemotePost,
    remotePostViewToAntiphonyPostView,
} from '../../../lib/antiphony-remote-posts.js';
import { callAntiphonyXrpc } from '../../../lib/antiphony-xrpc.js';
import {
    createGroupPromptRecord,
    deleteGroupPromptRecord,
    ensureGroupReplySpace,
} from '../../../lib/atmosphere-groups/client.js';
import { recordGroupWriteError, restoreGroupSession } from '../../../lib/atmosphere-groups/oauth.js';
import { uploadRecordAudio } from '../../../lib/atmosphere-groups/record-audio.js';
import { ensureReplySpace } from '../../../lib/reply-space.js';
import { actingIdentity } from '../../../lib/acting-identity.js';
import { checkPromptManagement } from '../../../lib/reply-access.js';
import { isPromptGoneToPublic } from '../../../lib/public-prompt.js';
import {
    getOrgGroup,
    getPromptAppState,
    getPromptAppStates,
    getPromptEnrichmentRollups,
    setPromptStatus,
    setPromptUnlisted,
    recordOrgPrompt,
    getOrgPromptOwnership,
    getOrgSettings,
} from '../../../lib/ports/bindings.js';
import { organizationService } from '../../../lib/ports/bindings-identity.js';
import { denoiseClassForOrg, denoiseClassForUser } from '../../../lib/denoise-class.js';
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
import { registerPromptAudioRoute } from './prompts-audio.js';
import { registerPromptTranscribeRoute } from './prompts-transcribe.js';
import { registerPromptRepliesRoute } from './prompts-replies.js';
import { registerPromptBlueskyRoute } from './prompts-bluesky.js';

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
 * Org-owned prompts: an optional `orgId` in the body (a Vox Pop field beside
 * the Antiphony request) makes the prompt the org's. The caller must be a
 * member; the post is still authored by the caller under Vox Pop's DID, and
 * ownership is the `org_prompts` index row written right after Antiphony
 * accepts the post (`specs/organizations.md` § 6, phase 1). An org prompt
 * cannot be unlisted yet: the org decides whether its prompts may be hidden,
 * and that control is not built.
 *
 * **GET / and GET /:postId** compose Antiphony's `AudioPostView` with that
 * same `prompt_app_state` counter into `PromptSummaryView`. **GET
 * /:postId/replies** (thread reads) is a straight relay of Antiphony's own
 * `AudioPostView` — no per-reply app-enrichment merge yet, see that route's
 * comment for why. See the route declarations below for what's deliberately
 * NOT merged yet (the F4-scoped CRM/AI enrichment cluster).
 */

/**
 * `public` | `unlisted` (`docs/decisions/unlisted-prompts.md`). Declared up here
 * because the create route takes it too, and route definitions are evaluated
 * top to bottom.
 */
const VisibilitySchema = z.enum(['public', 'unlisted']);

/**
 * What `POST /prompts` takes on top of Antiphony's create codec: Vox Pop app
 * state, which never reaches Antiphony. `CreateAudioPostRequestSchema` strips
 * unknown keys, so the upstream body cannot carry it by accident.
 */
const CreatePromptOptionsSchema = z.object({
    visibility: VisibilitySchema.optional().openapi({
        description:
            '`unlisted` keeps the new prompt off your public profile from the moment it exists. Defaults to `public`. ' +
            'Not available on an org prompt.',
    }),
    orgId: z.string().min(1).max(128).optional().openapi({
        description:
            'Post from this organization\'s account: the org owns the prompt, and you are its author. You must be ' +
            'a member. Omit for a personal prompt.',
    }),
});

const CreateResponseSchema = z.object({
    postId: z.string(),
    /** The org that owns the prompt, when it was posted from an org's account. */
    orgId: z.string().optional(),
    /**
     * The visibility the prompt actually has. Normally what was asked for; reads
     * `public` when `unlisted` was asked for and could not be recorded, so the
     * client can say so rather than leave the creator believing it is hidden.
     */
    visibility: VisibilitySchema,
});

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
        'Noise removal is free on every plan: Creator Pro gets ElevenLabs voice isolation, every other plan RNNoise ' +
        '(an org prompt follows the org\'s plan). ' +
        '`visibility: "unlisted"` keeps it off the creator\'s public profile from the start (see ' +
        '`PATCH /prompts/{postId}/visibility`). Supports `Idempotency-Key`.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: {
        headers: z.object({
            'idempotency-key': z.string().optional().openapi({
                description: 'Optional idempotency key — repeated requests with the same key return the cached response.',
            }),
        }),
        body: {
            content: { 'application/json': { schema: CreateAudioPostRequestSchema.and(CreatePromptOptionsSchema) } },
        },
    },
    responses: {
        200: jsonResponse(CreateResponseSchema, 'Prompt created'),
        400: errorResponse('Validation failed, or the body carries a reply reference'),
        401: errorResponse('Not authenticated'),
        403: errorResponse(
            'Not a member of the organization named, or Antiphony rejected the write',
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
    const input = c.req.valid('json');
    const { orgId, visibility: requestedVisibility, ...postInput } = input;

    if (postInput.reply) {
        return c.json(
            errorEnvelope(c, 'Prompts must not include a reply reference — use POST /api/v1/replies'),
            400,
        );
    }

    // Idempotency: a retry with the same key returns the cached response
    // (completed) or 409 (still processing). Doc id is per-user.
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

    // Org prompts (`specs/organizations.md` § 6, phase 1). Membership, not
    // ownership: any member may post from the org's account. Checked before the
    // Antiphony write, so a refused request leaves nothing behind.
    if (orgId) {
        const role = await organizationService.getMemberRole(orgId, uid);
        if (!role) {
            await failIdempotency(c, uid);
            return c.json(errorEnvelope(c, 'Not a member of this organization'), 403);
        }
        // Whether an org's prompts can be hidden is the org's call: its
        // `allowMemberUnlisting` setting, off by default (`specs/organizations.md`
        // § 3, "Unlisting org prompts").
        if (requestedVisibility === 'unlisted' && !(await getOrgSettings(orgId)).allowMemberUnlisting) {
            await failIdempotency(c, uid);
            return c.json(errorEnvelope(c, "This organization's prompts cannot be unlisted"), 400);
        }
    }

    // Noise removal is free; the denoiser is not. `processing.denoise` is
    // honoured on every plan, and the payer's plan picks the class Antiphony
    // runs (`lib/denoise-class.ts`): `premium` (ElevenLabs voice isolation,
    // `audio.voice-isolation`) only for a `creator_pro` account, `standard`
    // (RNNoise, `audio.noise-removal`) for everyone else, missing profile
    // included. An org prompt follows the org's plan, not the member's. The
    // spend is committed by the Antiphony write below, so this is where it is
    // decided. Replies follow the prompt owner's plan the same way
    // (`lib/reply-creation.ts`).
    const denoiseClass = postInput.processing?.denoise
        ? await (orgId ? denoiseClassForOrg(orgId) : denoiseClassForUser(uid))
        : undefined;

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
        ...postInput,
        processing: {
            ...postInput.processing,
            transcribe: true,
            trim: true,
            ...(denoiseClass ? { classes: { denoise: denoiseClass } } : {}),
        },
    };

    const orgGroup = orgId ? await getOrgGroup(orgId) : null;
    if (orgId && orgGroup) {
        if (orgGroup.sessionStatus !== 'active') {
            await failIdempotency(c, uid);
            return c.json(
                errorEnvelope(c, "Organization's Atmosphere Group session needs re-authorization"),
                503,
            );
        }
        // A remote post is a registration of audio; Antiphony refuses one without.
        if (!postInput.embed) {
            await failIdempotency(c, uid);
            return c.json(errorEnvelope(c, "This organization's prompts need audio"), 400);
        }
        const origin = new URL(c.req.url).origin;
        const groupSession = await restoreGroupSession(orgGroup.groupDid, { origin });
        if (!groupSession) {
            await recordGroupWriteError(orgId, 401, 'Group OAuth session missing or expired');
            await failIdempotency(c, uid);
            return c.json(
                errorEnvelope(c, "Organization's Atmosphere Group session needs re-authorization"),
                503,
            );
        }
        const record = buildRemoteAudioPostRecord(postInput);
        // Audio first: the host refuses a record whose blob it doesn't hold.
        const uploaded = await uploadRecordAudio({
            c,
            session: groupSession,
            orgId,
            embed: postInput.embed,
            actingActor: uid,
        });
        if (!uploaded.ok) {
            await failIdempotency(c, uid);
            return c.json(errorEnvelope(c, uploaded.message), uploaded.sessionBroken ? 503 : 502);
        }
        const created = await createGroupPromptRecord({
            session: groupSession,
            orgId,
            groupDid: orgGroup.groupDid,
            record,
        });
        if (!created.ok) {
            await failIdempotency(c, uid);
            return c.json(
                errorEnvelope(c, created.message),
                created.sessionBroken ? 503 : 502,
            );
        }
        const registered = await registerRemotePost(
            c,
            {
                uri: created.data.uri,
                cid: created.data.cid,
                // No `record`: Antiphony reads a public repo record from its
                // host itself, and refuses one that is sent along.
                processing: body.processing,
            },
            { idempotencyKey: c.req.header('idempotency-key') },
        );
        if (!registered.ok) {
            await failIdempotency(c, uid);
            // The member is told it failed, so don't leave it published.
            const undone = await deleteGroupPromptRecord({
                session: groupSession,
                orgId,
                groupDid: orgGroup.groupDid,
                rkey: postIdFromUri(created.data.uri),
            });
            if (!undone.ok) {
                logger.error(
                    { requestId: c.get('requestId'), orgId, uri: created.data.uri, reason: undone.message },
                    '[prompts/createPrompt] an unregistered prompt is still public on the group host',
                );
            }
            const status = (registered.kind === 'invalid' ? 502 : registered.status || 502) as
                | 400
                | 401
                | 403
                | 404
                | 409
                | 429
                | 500
                | 502
                | 503;
            const message = registered.kind === 'xrpc' ? registered.message : 'Antiphony upstream error';
            return c.json(errorEnvelope(c, message), status);
        }

        const postId = postIdFromUri(created.data.uri);
        const ensuredSpace = await ensureGroupReplySpace({
            session: groupSession,
            orgId,
            groupDid: orgGroup.groupDid,
            promptRkey: postId,
        });
        const replySpaceUri = ensuredSpace.ok ? ensuredSpace.data.spaceUri : undefined;
        if (!ensuredSpace.ok) {
            logger.warn(
                { requestId: c.get('requestId'), postId, orgId, error: ensuredSpace.message },
                '[prompts/createPrompt] group reply space creation failed; reply path will retry lazily',
            );
        }

        try {
            await recordOrgPrompt({
                orgId,
                postId,
                authorUid: uid,
                groupDid: orgGroup.groupDid,
                remoteUri: created.data.uri,
                remoteCid: created.data.cid,
                ...(replySpaceUri ? { replySpaceUri } : {}),
            });
        } catch (err) {
            logger.error(
                { requestId: c.get('requestId'), postId, orgId, err },
                "[prompts/createPrompt] org index write failed; the group prompt exists but is not the org's",
            );
            await failIdempotency(c, uid);
            return c.json(
                errorEnvelope(c, `The prompt was created (${postId}) but could not be added to the organization`),
                500,
            );
        }

        let visibility: 'public' | 'unlisted' = 'public';
        if (requestedVisibility === 'unlisted') {
            try {
                await setPromptUnlisted(postId, true);
                visibility = 'unlisted';
            } catch (err) {
                logger.error(
                    { requestId: c.get('requestId'), postId, err },
                    '[prompts/createPrompt] could not record unlisted; the prompt is public',
                );
            }
        }

        const responseBody = { success: true as const, data: { postId, visibility, orgId } };
        await saveIdempotencyResult(c, uid, responseBody);
        return c.json(responseBody, 200);
    }

    const result = await callAntiphonyXrpc(
        c,
        { type: 'procedure', nsid: XRPC_NSID.CreatePost, input: body },
        StrongRefSchema,
        {
            ...(await actingIdentity(uid)),
            idempotencyKey: c.req.header('idempotency-key'),
        },
    );

    if (!result.ok) {
        await failIdempotency(c, uid);
        const status = (result.kind === 'invalid' ? 502 : result.status || 502) as
            | 400
            | 401
            | 403
            | 404
            | 409
            | 429
            | 500
            | 502
            | 503;
        const message = result.kind === 'xrpc' ? result.message : 'Antiphony upstream error';
        return c.json(errorEnvelope(c, message), status);
    }

    const postId = postIdFromUri(result.data.uri);

    // Unlisting comes first, before anything else that can take time: from the
    // moment Antiphony has the post, the by-author list (the profile, the
    // sitemap) can see it, and only this row keeps it out.
    //
    // Not fatal. The post exists, so failing the request would invite a retry
    // that publishes a second copy. Instead the response says the prompt is
    // public, and the form tells the creator to unlist it by hand.
    // The org index row is what makes the prompt the org's: until phase 6 the
    // post itself is an ordinary one under Vox Pop's DID, authored by `uid`.
    //
    // A failure here fails the request (§ 6: a prompt that is real but
    // invisible to its org is a silent wrong answer). The post exists, so the
    // error names it; `recordOrgPrompt` is idempotent, which is what makes the
    // repair a single re-run of the write.
    if (orgId) {
        try {
            await recordOrgPrompt({ orgId, postId, authorUid: uid });
        } catch (err) {
            logger.error(
                { requestId: c.get('requestId'), postId, orgId, err },
                '[prompts/createPrompt] org index write failed; the prompt exists but is not the org\'s',
            );
            await failIdempotency(c, uid);
            return c.json(
                errorEnvelope(c, `The prompt was created (${postId}) but could not be added to the organization`),
                500,
            );
        }
    }

    let visibility: 'public' | 'unlisted' = 'public';
    if (requestedVisibility === 'unlisted') {
        try {
            await setPromptUnlisted(postId, true);
            visibility = 'unlisted';
        } catch (err) {
            logger.error(
                { requestId: c.get('requestId'), postId, err },
                '[prompts/createPrompt] could not record unlisted; the prompt is public',
            );
        }
    }

    // The prompt stays flat and public; its replies get a space of their own
    // (`lib/reply-space.ts`, `specs/organizations.md` § 6). Awaited so the space
    // is normally there before the first reply's upload, but never fatal: the
    // prompt already exists, and the reply path creates a missing space lazily,
    // as it does for every prompt from before reply spaces. `ensureReplySpace`
    // logs its own failure.
    await ensureReplySpace(c, postId);

    const responseBody = { success: true as const, data: { postId, visibility, ...(orgId ? { orgId } : {}) } };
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

    const result = await listAntiphonyPosts(
        c,
        { kind: 'prompt', limit: effectiveLimit, cursor },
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
            visibility: promptVisibility(state),
            ...(state?.blueskyPost ? { blueskyPost: state.blueskyPost } : {}),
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
                visibility: 'public',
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
                    visibility: 'public',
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
 * The org a prompt belongs to, as the reply page names it
 * (`specs/organizations.md` § 3): one point read, and a second only for an org
 * prompt. Not caught: a failure fails the read, as the app-state read beside it
 * does, rather than render a reply page that takes a reply for a whole team
 * without saying so.
 */
async function promptOrganization(postId: string): Promise<{ id: string; name: string; slug: string } | null> {
    const ownership = await getOrgPromptOwnership(postId);
    if (!ownership) return null;
    const org = await organizationService.getOrganization(ownership.orgId);
    return org ? { id: org.record.id, name: org.record.name, slug: org.record.slug } : null;
}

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

    const ownership = await getOrgPromptOwnership(postId);
    let result: Awaited<ReturnType<typeof getAntiphonyPost>>;
    if (ownership?.remoteUri) {
        const remoteRes = await getRemotePost(c, ownership.remoteUri);
        if (!remoteRes.ok) {
            const upstreamStatus = remoteRes.kind === 'invalid' ? 502 : remoteRes.status || 502;
            result = {
                ok: false,
                status: upstreamStatus,
                errorBody: errorEnvelope(c, remoteRes.kind === 'xrpc' ? remoteRes.message : 'Antiphony upstream error'),
            };
        } else {
            result = {
                ok: true,
                status: 200,
                data: remotePostViewToAntiphonyPostView(remoteRes.data, {
                    authorId: ownership.authorUid,
                    viewerUid: uid ?? undefined,
                }),
            };
        }
    } else {
        result = await getAntiphonyPost(c, postId, { actingActor: uid ?? undefined });
    }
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
    const [state, rollups, authors, organization] = await Promise.all([
        getPromptAppState(postId),
        isAuthor ? getPromptEnrichmentRollups([postId]) : Promise.resolve(undefined),
        resolvePromptAuthors([result.data.authorId]),
        promptOrganization(postId),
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
                // Sent to everyone, the anonymous reader included: the capture
                // page reads it to ask search engines not to index the prompt.
                visibility: promptVisibility(state),
                ...(state.blueskyPost ? { blueskyPost: state.blueskyPost } : {}),
                // Every member of an org hears its prompts' replies, so the
                // reply page must say whose team that is (§ 3).
                ...(organization ? { organization } : {}),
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
    summary: "Archive or re-activate the viewer's own prompt, or any of their org's as its admin",
    description:
        'Sets the app-layer lifecycle status. `archived` hides the prompt from the public read (`GET /prompts/:id` ' +
        "404s for everyone but the author, which is what closes it to new replies) while leaving it in the owner's " +
        'own list. The Antiphony post is NOT mutated — archiving is Vox Pop policy, not a protocol fact. An org ' +
        "prompt belongs to the org, so the org's owners and admins may change it as well as its author.",
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: {
        params: z.object({ postId: z.string().openapi({ description: 'The prompt post id' }) }),
        body: { content: { 'application/json': { schema: StatusUpdateSchema } } },
    },
    responses: {
        200: jsonResponse(z.object({ status: z.enum(['live', 'archived']) }), 'Status updated'),
        400: errorResponse('Invalid status, or the id names a reply rather than a prompt'),
        401: errorResponse('Not authenticated'),
        403: errorResponse("Not your prompt, and not an admin of its organization"),
        404: errorResponse('Prompt not found'),
    },
});

app.openapi(patchStatusRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { postId } = c.req.valid('param');
    const { status } = c.req.valid('json');

    // "The org owns it" (`specs/organizations.md` § 3): the recorder, or an
    // owner or admin of the prompt's org.
    const owned = await checkPromptManagement(c, postId, uid);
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
// PATCH /{postId}/visibility — unlist / list (docs/decisions/unlisted-prompts.md)
// ---------------------------------------------------------------------------

const VisibilityUpdateSchema = z.object({ visibility: VisibilitySchema });

/** `prompt_app_state.unlisted` as the wire spells it. */
function promptVisibility(state: { unlisted?: true } | undefined): 'public' | 'unlisted' {
    return state?.unlisted ? 'unlisted' : 'public';
}

const patchVisibilityRoute = createAppRoute({
    method: 'patch',
    path: '/{postId}/visibility',
    tags: ['Prompts'],
    operationId: 'updatePromptVisibility',
    summary: "List or unlist the viewer's own prompt, or any of their org's as its admin",
    description:
        '`unlisted` keeps the prompt off its author\'s public profile, and out of every list a stranger can read ' +
        '(`GET /prompts/by-author/:authorId`, and the sitemap and profile card built from it). It is NOT private: ' +
        'anyone with the link can still open it, play it and reply, and `GET /prompts/:id` answers as before, ' +
        'with `visibility: "unlisted"` so the page can ask search engines not to index it. `public` puts it back. ' +
        'The Antiphony post is not mutated. An org prompt can be unlisted only while its org allows it ' +
        '(`allowMemberUnlisting`, off by default), by its author or an owner or admin of the org; it then stays off ' +
        "the org's public profile, and every member still sees it. Listing is never refused.",
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: {
        params: z.object({ postId: z.string().openapi({ description: 'The prompt post id' }) }),
        body: { content: { 'application/json': { schema: VisibilityUpdateSchema } } },
    },
    responses: {
        200: jsonResponse(VisibilityUpdateSchema, 'Visibility updated'),
        400: errorResponse("Invalid visibility, the id names a reply, or the prompt's org does not allow unlisting"),
        401: errorResponse('Not authenticated'),
        403: errorResponse("Not your prompt, and not an admin of its organization"),
        404: errorResponse('Prompt not found'),
    },
});

app.openapi(patchVisibilityRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { postId } = c.req.valid('param');
    const { visibility } = c.req.valid('json');

    const owned = await checkPromptManagement(c, postId, uid);
    if (!owned.ok) {
        const message = {
            not_found: 'Prompt not found',
            not_author: 'You can only change the visibility of your own prompts',
            not_a_prompt: 'Only a prompt can be unlisted, not a reply',
        }[owned.reason];
        return c.json(errorEnvelope(c, message), owned.status);
    }
    // Whether an org's prompts can be hidden is the org's call
    // (`specs/organizations.md` § 3, "Unlisting org prompts"). Until phase 6 an
    // org prompt is authored by its recorder like a personal one, so the org
    // index (read by `checkPromptManagement`) is what tells them apart. An org
    // prompt whose viewer is no longer a member reads as `org: null` there; the
    // index row still exists, so ask it again rather than treat it as personal.
    if (visibility === 'unlisted') {
        const orgId = owned.org?.orgId ?? (await getOrgPromptOwnership(postId))?.orgId;
        if (orgId) {
            if (!(await getOrgSettings(orgId)).allowMemberUnlisting) {
                return c.json(errorEnvelope(c, "This organization's prompts cannot be unlisted"), 400);
            }
        } else if (owned.post.authorId !== uid) {
            // Authored under an identity other than the caller's, and in no org's
            // index (a group-authored prompt, after phase 6): a public record on
            // its host, listable there, so the app won't promise "unlisted".
            return c.json(errorEnvelope(c, 'Only a personal prompt can be unlisted'), 400);
        }
    }

    await setPromptUnlisted(postId, visibility === 'unlisted');
    return c.json({ success: true as const, data: { visibility } }, 200);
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
// capability their profile page doesn't already imply. That holds because this
// list leaves out the prompts their author UNLISTED (`PATCH /:postId/visibility`):
// an unlisted prompt is public to whoever has its link, and this route is the
// only way a stranger could otherwise learn its id. Antiphony's own list refuses
// an anonymous caller, so the filter below is the whole of the guarantee. The per-item `viewer`
// state comes back computed as if <authorId> were the viewer (isAuthor=true);
// the profile list ignores it. Public route — no viewer session required.

const byAuthorRoute = createAppRoute({
    method: 'get',
    path: '/by-author/{authorId}',
    tags: ['Prompts'],
    operationId: 'listPromptsByAuthor',
    summary: "List a user's prompts (public)",
    description:
        "Paginated list of the live, listed root posts (kind=prompt) authored by `authorId`, composed with the " +
        "BFF's own `replyCount`/`lastReplyAt` app-enrichment. Public — this is what the creator's public " +
        'profile renders to anonymous visitors. Unlisted prompts are left out for every caller, the author ' +
        "included; the author's complete list is `GET /prompts`. Cursor-paginated by post id, so a page can " +
        'come back short of `limit` while `nextCursor` is still set.',
    middleware: [optionalAuth(), rateLimit(RATE_LIMITS.read)] as const,
    request: {
        params: z.object({
            authorId: z
                .string()
                .min(1)
                .max(128)
                .regex(/^[a-zA-Z0-9._:-]+$/, 'Invalid authorId format')
                .openapi({ description: 'The author uid whose prompts to list' }),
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

    // actingActor = the requested author — Antiphony's list-by-author mechanism
    // (see the block comment above). NOT the viewer: this is a public read.
    const result = await listAntiphonyPosts(
        c,
        { kind: 'prompt', limit: effectiveLimit, cursor },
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
    const viewerUid = c.get('viewerUid');
    const composed = items
        .map((item) => {
            const state = appStates.get(postIdFromUri(item.uri));
            const author = authors.get(item.authorId) ?? unknownPromptAuthor(item.authorId);
            // Antiphony computes `viewer` as if the listed author were reading,
            // so recompute `isAuthor` against the actual caller.
            const { authorDid, ...post } = item;
            const did = visibleAuthorDid(authorDid, author, false);
            return {
                item: {
                    ...post,
                    viewer: {
                        ...post.viewer,
                        isAuthor: viewerUid !== null && viewerUid === item.authorId,
                    },
                    ...(did ? { authorDid: did } : {}),
                    author,
                    replyCount: state?.replyCount ?? 0,
                    lastReplyAt: state?.lastReplyAt,
                    status: state?.status ?? 'live',
                    visibility: promptVisibility(state),
                    ...(state?.blueskyPost ? { blueskyPost: state.blueskyPost } : {}),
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
        //
        // An unlisted prompt is dropped for EVERY caller, its author included:
        // the author's full list is `GET /`. Letting the author's session see
        // it here would make their own profile page show prompts a visitor's
        // does not, which is the confusion unlisting exists to avoid.
        .filter(({ item, hidden }) => item.status === 'live' && !hidden && item.visibility === 'public')
        .map(({ item }) => item);

    return c.json({ success: true as const, data: { items: composed, nextCursor } }, 200);
});

// Sub-resource routes live beside their test suites (`prompts-audio.ts`,
// `prompts-transcribe.ts`, `prompts-replies.ts`, `prompts-bluesky.ts`) and register after
// `GET /by-author/{authorId}` so `/by-author/audio` stays unambiguous.
registerPromptAudioRoute(app);
registerPromptTranscribeRoute(app);
registerPromptRepliesRoute(app);
registerPromptBlueskyRoute(app);

// Referenced only from an `x-voxpop-public-response`, which the generator
// cannot follow, so it is registered by hand.
app.openAPIRegistry.register('PromptViewPublic', PromptViewPublic);

export { app as promptsRoute };
