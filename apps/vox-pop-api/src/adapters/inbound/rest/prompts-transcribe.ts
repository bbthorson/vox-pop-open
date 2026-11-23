import { type OpenAPIHono, z } from '@hono/zod-openapi';
import { XRPC_NSID } from 'shared/nsid';
import { logger } from '../../../lib/logger.js';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { callAntiphonyXrpc } from '../../../lib/antiphony-xrpc.js';
import { checkPromptOwnership } from '../../../lib/prompt-ownership.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse } from '../../../lib/openapi-envelopes.js';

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

export function registerPromptTranscribeRoute(app: OpenAPIHono): void {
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
}
