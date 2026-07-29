import { OpenAPIHono, z } from '@hono/zod-openapi';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { callAntiphonyJson } from '../../../lib/antiphony-client.js';
import type { AntiphonyPostView } from '../../../lib/antiphony-post-view.js';
import { createPendingUpload, hashIp, extractClientIp } from '../../../lib/pending-uploads.js';
import { validateAudioFile } from '../../../lib/audio-validation.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';
import { logger } from '../../../lib/logger.js';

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
 *   - `promptId` must resolve to a real post — no staging bytes against a
 *     nonexistent parent.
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
    middleware: [rateLimit(RATE_LIMITS.sensitive)] as const,
    responses: {
        200: jsonResponse(PendingResponseSchema, 'Pending upload id'),
        400: errorResponse('Missing/oversized/undersized file, missing promptId, or unsupported type'),
        404: errorResponse('Prompt not found'),
        500: errorResponse('Staging failure'),
    },
});

app.openapi(uploadPendingRoute, async (c) => {
    let formData: FormData;
    try {
        formData = await c.req.formData();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid multipart body'), 400);
    }

    const fileField = formData.get('file');
    const promptId = formData.get('promptId');

    if (!fileField || !(fileField instanceof File)) {
        return c.json(errorEnvelope(c, 'Missing "file" field'), 400);
    }
    if (typeof promptId !== 'string' || !promptId) {
        return c.json(errorEnvelope(c, 'Missing "promptId" field'), 400);
    }

    if (fileField.size < MIN_SIZE) {
        return c.json(errorEnvelope(c, 'File too small'), 400);
    }

    // Shared gate — same ceiling, same allowlist, same messages as the
    // authenticated and system-auth uploads. Previously copied inline here,
    // which is exactly the drift `audio-validation.ts` was extracted to stop.
    const valid = validateAudioFile(fileField);
    if (!valid.ok) {
        return c.json(errorEnvelope(c, valid.message), 400);
    }
    const { mimeType } = valid;

    // Verify the parent post exists BEFORE taking the bytes — otherwise anyone
    // can fill the staging area with uploads against ids that will never bind.
    // Anonymous read (no acting actor): the embed is off-domain and has no user.
    // Encoded: `promptId` is unvalidated multipart input, and a `/`, `?` or `#`
    // in it would otherwise reshape the upstream path rather than 404.
    const parent = await callAntiphonyJson<AntiphonyPostView>(
        c,
        'GET',
        `/api/v1/posts/${encodeURIComponent(promptId)}`,
    );
    if (!parent.ok || !parent.data) {
        return c.json(errorEnvelope(c, 'Prompt not found'), 404);
    }

    let pendingId: string;
    try {
        ({ pendingId } = await createPendingUpload({
            bytes: new Uint8Array(await fileField.arrayBuffer()),
            mimeType,
            parentPostId: promptId,
            ipHash: hashIp(extractClientIp(c.req.header('x-forwarded-for'))),
        }));
    } catch (err) {
        // Storage / Firestore write failure. Log with the requestId + postId —
        // without this the throw surfaces to the embed as a bare "Upload failed"
        // with no way to find the cause.
        logger.error(
            { err, requestId: c.get('requestId'), promptId },
            '[audio/upload-pending] createPendingUpload failed',
        );
        return c.json(errorEnvelope(c, 'Upload failed'), 500);
    }

    return c.json({ success: true as const, data: { pendingId } }, 200);
});

export { app as audioUploadPendingRoute };
