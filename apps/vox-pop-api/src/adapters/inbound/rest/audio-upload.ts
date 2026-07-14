import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import { BlobRefSchema } from 'shared/types/blob';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { uploadBlobToAntiphony } from '../../../lib/antiphony-client.js';
import { errorEnvelope, narrowUpstreamStatus } from '../../../lib/error-envelope.js';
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
 * have it bounced, and the client gets the same message it always did.
 */

const ALLOWED_TYPES = new Set([
    'audio/m4a',
    'audio/x-m4a',
    'audio/mp4',
    'audio/mpeg',
    'audio/webm',
    'audio/ogg',
    'audio/wav',
]);

const MAX_SIZE = 25 * 1024 * 1024; // 25 MB

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

const UploadResponseSchema = z.object({
    blob: BlobRefSchema.openapi({
        description:
            "Canonical AT Protocol blob ref for the stored audio — pass verbatim as the post embed's `audio`.",
    }),
});

// The body is multipart/form-data, parsed manually in the handler (Web `File`)
// rather than via a Zod body schema: binary form fields don't round-trip
// cleanly through zod-openapi, and the handler keeps its specific size/MIME
// error messages. The field contract lives in the description instead.
const uploadRoute = createRoute({
    method: 'post',
    path: '/',
    tags: ['Audio'],
    summary: 'Upload audio (authenticated)',
    description:
        'Authenticated multipart/form-data upload with a single `file` field (max 25MB; types: m4a, ' +
        'mp4, mpeg, webm, ogg, wav). Stores the bytes content-addressed in Antiphony and returns the ' +
        'blob ref to embed on a post.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.hourly)] as const,
    responses: {
        200: jsonResponse(UploadResponseSchema, 'Stored audio blob ref'),
        400: errorResponse('Missing/oversized file or unsupported audio type'),
        401: errorResponse('Not authenticated'),
        502: errorResponse('Antiphony upstream error'),
        503: errorResponse('Antiphony client not configured'),
    },
});

app.openapi(uploadRoute, async (c) => {
    const uid = c.get('viewerUid')!;

    let formData: FormData;
    try {
        formData = await c.req.formData();
    } catch {
        return c.json(errorEnvelope(c, 'Expected multipart/form-data'), 400);
    }

    const file = formData.get('file');
    if (!file || !(file instanceof File)) {
        return c.json(errorEnvelope(c, 'Missing "file" field'), 400);
    }

    if (file.size > MAX_SIZE) {
        return c.json(errorEnvelope(c, 'File too large (max 25MB)'), 400);
    }

    const mimeType = file.type || 'audio/mp4';
    if (!ALLOWED_TYPES.has(mimeType)) {
        return c.json(errorEnvelope(c, `Unsupported audio type: ${mimeType}`), 400);
    }

    // The `File` is forwarded as-is rather than buffered: `arrayBuffer()` would
    // pull the whole (up to 25MB) upload into memory on a service that fields
    // many of these. Antiphony derives the MIME from the blob's own type, which
    // is the value we just validated.
    const result = await uploadBlobToAntiphony(c, {
        file,
        filename: file.name || 'audio',
        actingActor: uid,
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
