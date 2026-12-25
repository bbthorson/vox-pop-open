import { OpenAPIHono, z } from '@hono/zod-openapi';
import { BlobRefSchema } from 'shared/types/blob';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { uploadBlobToAntiphony } from '../../../lib/antiphony-client.js';
import { readParentPostIdField, resolveReplyUploadTarget } from '../../../lib/reply-space.js';
import { AUDIO_TOO_LARGE_MESSAGE, MAX_AUDIO_SIZE, validateAudioFile } from '../../../lib/audio-validation.js';
import { readUploadForm } from '../../../lib/upload-form.js';
import { errorEnvelope, narrowUpstreamStatus } from '../../../lib/error-envelope.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';

/**
 * `POST /api/v1/audio/upload` — authenticated audio upload (Stream 4 F7 D).
 *
 * Replaces core-api's identically-pathed route, with one load-bearing contract
 * change: it returns an **atproto blob ref**, not a storage URL.
 *
 *     { success: true, data: { blob: { $type:'blob', ref:{ $link:<cid> }, mimeType, size } } }
 *
 * The client passes that `blob` verbatim as the audio embed's `audio` field on
 * the following `POST /prompts` or `POST /replies`. This is what unbreaks
 * writes: core-api handed back a URL string, which Antiphony rejected with
 * `Expected object, received string` at `embed.audio.ref`.
 *
 * The BFF stores nothing — it validates and brokers a single hop to Antiphony,
 * which hashes the bytes to a CID and owns the object
 * (`specs/stream4-f7-execution.md` § Stream D).
 *
 * Validation is duplicated from Antiphony rather than delegated: rejecting an
 * oversized/wrong-typed file here means we don't stream 25MB upstream just to
 * have it bounced, and the client gets the same message it always did. The gate
 * itself lives in `lib/audio-validation.ts`, shared with the anonymous and
 * system-auth upload routes.
 *
 * **Reply audio names its parent.** A reply lives in its prompt's reply space
 * (`lib/reply-space.ts`), and Antiphony fixes a blob's visibility at its first
 * upload, so audio for a reply must be stored in that space now, not moved
 * there later. A `parentPostId` field (the post the reply answers) does that:
 * the BFF finds the thread's prompt, creates its reply space if needed, and
 * uploads into it. Without the field the audio is stored public, which is right
 * for a prompt.
 */

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

const UploadResponseSchema = z.object({
    blob: BlobRefSchema.openapi({
        description:
            "Canonical AT Protocol blob ref for the stored audio — pass verbatim as the post embed's `audio`.",
    }),
});

/**
 * The multipart body, for the DOCUMENT only. A plain JSON Schema object rather
 * than a Zod schema on purpose: `@hono/zod-openapi` attaches a form validator
 * only when the body schema is a `ZodType`, so this documents the fields
 * without putting a validator in front of the handler's own parsing and its
 * specific size/MIME error messages. Runtime behaviour is unchanged.
 */
const UPLOAD_AUDIO_BODY = {
    type: 'object' as const,
    required: ['file'],
    properties: {
        file: {
            type: 'string' as const,
            format: 'binary',
            description:
                'Audio recording up to 25 MB: audio/webm, audio/ogg, audio/mp4, audio/m4a, audio/mpeg, or audio/wav.',
        },
        parentPostId: {
            type: 'string' as const,
            description:
                "Optional post id being replied to. When set, the audio is stored privately in the prompt's reply space.",
        },
    },
};

const uploadRoute = createAppRoute({
    method: 'post',
    path: '/',
    tags: ['Audio'],
    operationId: 'uploadAudio',
    summary: 'Upload audio (authenticated)',
    description:
        'Authenticated multipart/form-data upload with a `file` field (max 25MB; types: m4a, ' +
        'mp4, mpeg, webm, ogg, wav). Stores the bytes content-addressed in Antiphony and returns the ' +
        'blob ref to embed on a post.\n\n' +
        'For a reply, also send `parentPostId` (the post being replied to): the audio is then stored ' +
        "privately in the prompt's reply space, where the reply will live, and plays only from signed, " +
        'expiring URLs. Omit it for a prompt.',
    'x-voxpop-public-description':
        'Upload an audio file as `multipart/form-data` with a `file` field (max 25 MB; m4a, mp4, mpeg, webm, ogg, or wav). ' +
        'Returns a content-addressed `blob` reference you can embed when calling `POST /api/v1/replies`.\n\n' +
        'When uploading audio for a reply, include `parentPostId` so the audio is stored in the prompt’s reply space. ' +
        'Authenticate with the `accessToken` from `POST /api/v1/auth/token` as a Bearer token.',
    'x-voxpop-error-codes': ['validation_failed', 'service_unavailable'],
    // Responders and API scripts reach this.
    middleware: [
        requireAuth({ audiences: ['creator', 'responder', 'api'] }),
        rateLimit(RATE_LIMITS.hourly),
    ] as const,
    request: {
        body: {
            required: true,
            content: { 'multipart/form-data': { schema: UPLOAD_AUDIO_BODY } },
        },
    },
    responses: {
        200: jsonResponse(UploadResponseSchema, 'Stored audio blob ref', {
            example: {
                success: true,
                data: {
                    blob: {
                        $type: 'blob',
                        ref: { $link: 'bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku' },
                        mimeType: 'audio/mpeg',
                        size: 184320,
                    },
                },
            },
        }),
        400: errorResponse('Missing/oversized file, unsupported audio type, or malformed `parentPostId`'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Account disabled or token audience not permitted'),
        502: errorResponse('Audio service error'),
        503: errorResponse('Audio service unavailable'),
    },
});

app.openapi(uploadRoute, async (c) => {
    const uid = c.get('viewerUid')!;

    const received = await readUploadForm(c, MAX_AUDIO_SIZE);
    if (!received.ok) {
        if (received.reason === 'too-large') return c.json(errorEnvelope(c, AUDIO_TOO_LARGE_MESSAGE), 400);
        return c.json(errorEnvelope(c, 'Expected multipart/form-data'), 400);
    }
    const formData = received.form;

    const file = formData.get('file');
    if (!file || !(file instanceof File)) {
        return c.json(errorEnvelope(c, 'Missing "file" field'), 400);
    }

    const valid = validateAudioFile(file);
    if (!valid.ok) {
        return c.json(errorEnvelope(c, valid.message), 400);
    }

    const parentPostId = readParentPostIdField(formData);
    if (!parentPostId.ok) {
        return c.json(errorEnvelope(c, 'Invalid "parentPostId" field'), 400);
    }
    let uploadTarget: Awaited<ReturnType<typeof resolveReplyUploadTarget>> = null;
    if (parentPostId.value) {
        uploadTarget = await resolveReplyUploadTarget(c, parentPostId.value, uid);
        if (!uploadTarget) {
            return c.json(errorEnvelope(c, 'Reply space unavailable'), 502);
        }
    }

    // The `File` is forwarded as-is rather than buffered: `arrayBuffer()` would
    // pull the whole (up to 25MB) upload into memory on a service that fields
    // many of these. Pass `valid.mimeType` explicitly so empty `file.type`
    // defaults (`audio/mp4`) and stripped parameters (`audio/webm`) reach Antiphony.
    const result = await uploadBlobToAntiphony(c, {
        file,
        filename: file.name || 'audio',
        actingActor: uid,
        contentType: valid.mimeType,
        ...(uploadTarget?.kind === 'hosted' ? { space: uploadTarget.space } : {}),
        ...(uploadTarget?.kind === 'remote' ? { remoteSpace: uploadTarget.remoteSpace } : {}),
    });

    if (!result.ok || !result.data) {
        return c.json(
            result.errorBody ?? errorEnvelope(c, 'Audio upload failed'),
            narrowUpstreamStatus(result.status, [400, 401, 503] as const),
        );
    }

    return c.json({ success: true as const, data: { blob: result.data.blob } }, 200);
});

export { app as audioUploadRoute };
