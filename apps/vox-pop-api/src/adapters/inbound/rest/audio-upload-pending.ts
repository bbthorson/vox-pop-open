import { OpenAPIHono, z } from '@hono/zod-openapi';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { getPostById } from '../../../lib/antiphony-remote-posts.js';
import { createPendingUpload, hashIp, extractClientIp } from '../../../lib/pending-uploads.js';
import { AUDIO_TOO_LARGE_MESSAGE, MAX_AUDIO_SIZE, validateAudioFile } from '../../../lib/audio-validation.js';
import { readUploadForm } from '../../../lib/upload-form.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import type { ErrorCode } from '../../../lib/error-codes.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, errorExample, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';
import { logger } from '../../../lib/logger.js';
import { getPromptAppState } from '../../../lib/ports/bindings.js';
import { isPromptGoneToPublic } from '../../../lib/public-prompt.js';

/**
 * `POST /api/v1/audio/upload-pending` — anonymous audio upload for the
 * embed-redirect flow (F7 D pt.2). Replaces core-api's route of the same name.
 *
 * An off-site iframe records a reply and POSTs `file` + `promptId` here. We
 * stage the bytes (see `lib/pending-uploads.ts` for why they can't go straight
 * to Antiphony) and return `{ pendingId }`; the iframe then redirects the top
 * frame to the prompt page with `?pending=<id>`, where OTP + the authenticated
 * `POST /replies` bind them.
 *
 * `promptId` is an **Antiphony post id** here, not a legacy prompt id — it's
 * validated against Antiphony, not Firestore. That is the reason this route has
 * to exist at all: the embed-redirect flow was already broken against the BFF
 * read path, where the id the embed carries is a post id that core-api's
 * `pending_uploads` validation (a legacy `prompts/` lookup) could never resolve.
 *
 * Abuse surface:
 *   - Unauthenticated → `RATE_LIMITS.sensitive` (5/hour/IP).
 *   - MIME allowlist + size bounds mirror the authenticated `/audio/upload`.
 *   - `promptId` must resolve to a prompt the public can reply to: a top-level
 *     prompt (not a reply) that is neither archived nor hidden. Anything else
 *     is the same 404 the public read `GET /prompts/{postId}` gives, so this
 *     route is no oracle for which archived or hidden prompts exist.
 *   - Rows are post-scoped at write time; the reply-bind refuses a mismatch.
 */

/**
 * Size FLOOR, local to this route: the anonymous embed recorder is the one
 * client that can hand us a zero-length "recording" when a user taps stop
 * instantly, and staging those fills the holding area with rows that will never
 * bind. The authenticated and system-auth uploads deliberately have no floor.
 * Everything else (type allowlist, 25MB ceiling) comes from the shared gate in
 * `lib/audio-validation.ts`.
 */
const MIN_SIZE = 512;

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

const PendingResponseSchema = z.object({
    pendingId: z.string().openapi({
        description: 'Opaque id to pass as `?pending=` when binding the reply',
    }),
});

/**
 * The multipart body, for the DOCUMENT only. A plain JSON Schema object rather
 * than a Zod schema on purpose: `@hono/zod-openapi` attaches a form validator
 * only when the body schema is a `ZodType`, so this documents the two fields
 * without putting a validator in front of the handler's own parsing and its
 * specific error messages. Runtime behaviour is exactly what it was.
 */
const UPLOAD_PENDING_BODY = {
    type: 'object' as const,
    required: ['file', 'promptId'],
    properties: {
        file: {
            type: 'string' as const,
            format: 'binary',
            description:
                'The recording, 512 bytes to 25 MB: audio/webm, audio/ogg, audio/mp4, audio/m4a, audio/mpeg or ' +
                'audio/wav. A part with no type is treated as audio/mp4.',
        },
        promptId: {
            type: 'string' as const,
            description: 'The id of the prompt being replied to: the last segment of its `uri`.',
            example: '3mi5a5dynk2n3',
        },
    },
};

/** Each 400 the handler returns, with the registry's code. */
const invalid = (c: Parameters<typeof errorEnvelope>[0], message: string) =>
    c.json(errorEnvelope(c, message, { code: 'validation_failed' satisfies ErrorCode }), 400);

/**
 * The one 404, for every prompt the public cannot reply to: no such post, a
 * reply rather than a prompt, or an archived or hidden prompt. One message for
 * all of them on purpose: a different answer for "archived" would tell a
 * stranger the prompt exists, which the public read is careful not to do.
 */
const notTakingReplies = (c: Parameters<typeof errorEnvelope>[0]) =>
    c.json(errorEnvelope(c, 'Prompt not found', { code: 'not_found' satisfies ErrorCode }), 404);

/**
 * The 502: the prompt could not be checked, so nothing was held. Logged with
 * whichever cause is known (an upstream status from Antiphony, or the thrown
 * error from the app-state read) so the failure can be found from the
 * `requestId` the widget shows.
 */
function parentCheckFailed(
    c: Parameters<typeof errorEnvelope>[0],
    promptId: string,
    upstreamStatus: number | undefined,
    cause: unknown,
) {
    logger.warn(
        { requestId: c.get('requestId'), promptId, upstreamStatus, err: cause },
        '[audio/upload-pending] parent post check failed',
    );
    return c.json(
        errorEnvelope(c, 'Upstream service unavailable', { code: 'service_unavailable' satisfies ErrorCode }),
        502,
    );
}

// Multipart body (`file` + `promptId`) parsed manually in the handler — see the
// note on the sibling `/audio/upload` route.
const uploadPendingRoute = createAppRoute({
    method: 'post',
    path: '/',
    tags: ['Audio'],
    operationId: 'uploadPendingAudio',
    // Opt out of the document-level bearer requirement (see OPENAPI_INFO in
    // app.ts). This is the one genuinely anonymous app route: the off-site embed
    // iframe has no actor yet, so the bytes stage here until `POST /replies`
    // binds them.
    security: [],
    summary: 'Upload audio (anonymous, embed)',
    description:
        'Anonymous multipart/form-data upload for the embed-redirect flow. Fields: `file` ' +
        '(512B–25MB; types: m4a, mp4, mpeg, webm, ogg, wav) and `promptId` (the Antiphony post ' +
        'being replied to). Stages a post-scoped pending upload and returns its `pendingId`; the ' +
        'authenticated `POST /api/v1/replies` later binds it and moves the bytes to Antiphony. ' +
        'Rate-limited per IP.',
    // In the public spec: the embed widget's record button (brand-ui's
    // ReplyDot, rendered by apps/embed) posts here, and its source is published.
    'x-voxpop-public': true,
    'x-voxpop-public-description':
        'Hold a recorded reply to a prompt until the person who recorded it confirms their phone number. ' +
        'Takes no credential. This is what the embed widget does when a visitor finishes recording.\n\n' +
        'Send `multipart/form-data` with the recording in `file` and the prompt\'s id in `promptId`. The ' +
        'response is a `pendingId`. Nothing is published yet: the reply is sent only once the visitor opens ' +
        'the prompt\'s page with `?pending=<pendingId>` and confirms their phone number there. The embed ' +
        'widget moves the browser tab to that page itself. A held recording expires ten minutes after upload and ' +
        'can no longer be sent.\n\n' +
        'Limited to 5 uploads an hour per IP address. `promptId` must be a prompt that `getPrompt` returns to a ' +
        'caller with no credential; anything else, including the id of a reply or of a prompt that no longer ' +
        'takes replies, is a `404`. A `502` means the prompt could not be checked right now; nothing was held, ' +
        'and the same upload can be retried.',
    // The handler's own codes; rate-limit and server-error codes come from the
    // middleware via `createAppRoute`. The 500 below carries `internal_error`.
    'x-voxpop-error-codes': ['validation_failed', 'not_found', 'service_unavailable'],
    middleware: [rateLimit(RATE_LIMITS.sensitive)] as const,
    request: {
        body: {
            required: true,
            content: { 'multipart/form-data': { schema: UPLOAD_PENDING_BODY } },
        },
    },
    responses: {
        200: jsonResponse(PendingResponseSchema, 'Pending upload id', {
            example: { success: true, data: { pendingId: 'pend_0f8e6c1a-4b2d-4e9a-9c3f-5d7b2a1e8f60' } },
        }),
        400: errorResponse('Missing/oversized/undersized file, missing promptId, or unsupported type', {
            example: errorExample('validation_failed', 'File too small'),
        }),
        404: errorResponse('No prompt with this id is taking replies', {
            example: errorExample('not_found', 'Prompt not found'),
        }),
        502: errorResponse('The prompt could not be checked', {
            example: errorExample('service_unavailable', 'Upstream service unavailable'),
        }),
        500: errorResponse('Staging failure', {
            example: errorExample('internal_error', 'Upload failed'),
        }),
    },
});

app.openapi(uploadPendingRoute, async (c) => {
    const received = await readUploadForm(c, MAX_AUDIO_SIZE);
    if (!received.ok) {
        if (received.reason === 'too-large') return invalid(c, AUDIO_TOO_LARGE_MESSAGE);
        return invalid(c, 'Invalid multipart body');
    }
    const formData = received.form;

    const fileField = formData.get('file');
    const promptId = formData.get('promptId');

    if (!fileField || !(fileField instanceof File)) {
        return invalid(c, 'Missing "file" field');
    }
    if (typeof promptId !== 'string' || !promptId) {
        return invalid(c, 'Missing "promptId" field');
    }

    if (fileField.size < MIN_SIZE) {
        return invalid(c, 'File too small');
    }

    // Shared gate — same ceiling, same allowlist, same messages as the
    // authenticated and system-auth uploads. Previously copied inline here,
    // which is exactly the drift `audio-validation.ts` was extracted to stop.
    const valid = validateAudioFile(fileField);
    if (!valid.ok) {
        return invalid(c, valid.message);
    }
    const { mimeType } = valid;

    // Verify the parent post exists BEFORE taking the bytes — otherwise anyone
    // can fill the staging area with uploads against ids that will never bind.
    // Anonymous read (no acting actor): the embed is off-domain and has no user.
    // Encoded: `promptId` is unvalidated multipart input, and a `/`, `?` or `#`
    // in it would otherwise reshape the upstream path rather than 404.
    const parent = await getPostById(c, promptId);
    // Only a 404 means the prompt does not exist. Anything else is the check
    // failing, and calling that "not found" told the embed to give up on a
    // prompt that was there, with a recording the visitor would then lose.
    if (!parent.ok && parent.status === 404) {
        return notTakingReplies(c);
    }
    if (!parent.ok || !parent.data) {
        return parentCheckFailed(c, promptId, parent.status, parent.errorBody?.error);
    }

    // A post that exists is not necessarily one a stranger may answer. The rule
    // is the public read's, so the embed can upload to exactly the prompts it
    // can render: a reply id, or an archived or hidden prompt, is a 404 there
    // and is a 404 here. Without this, anyone could stage bytes against a
    // reply or a prompt its owner had closed.
    if (parent.data.kind !== 'prompt') {
        return notTakingReplies(c);
    }
    // Fails CLOSED, unlike the moderation check in `reply-creation.ts`. That
    // one fails open so a database blip cannot drop a voicemail; here nothing
    // has been taken yet, and the 502 tells the widget to retry the same upload.
    let gone: boolean;
    try {
        gone = isPromptGoneToPublic(await getPromptAppState(promptId));
    } catch (err) {
        return parentCheckFailed(c, promptId, undefined, err);
    }
    if (gone) {
        return notTakingReplies(c);
    }

    let pendingId: string;
    try {
        ({ pendingId } = await createPendingUpload({
            bytes: new Uint8Array(await fileField.arrayBuffer()),
            mimeType,
            parentPostId: promptId,
            ipHash: hashIp(extractClientIp(c.req.raw)),
        }));
    } catch (err) {
        // Storage / Firestore write failure. Log with the requestId + postId —
        // without this the throw surfaces to the embed as a bare "Upload failed"
        // with no way to find the cause.
        logger.error(
            { err, requestId: c.get('requestId'), promptId },
            '[audio/upload-pending] createPendingUpload failed',
        );
        return c.json(errorEnvelope(c, 'Upload failed', { code: 'internal_error' satisfies ErrorCode }), 500);
    }

    return c.json({ success: true as const, data: { pendingId } }, 200);
});

export { app as audioUploadPendingRoute };
