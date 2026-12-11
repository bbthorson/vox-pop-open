import { type OpenAPIHono, z } from '@hono/zod-openapi';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { antiphonyAudioSource, fetchAntiphonyAudio } from '../../../lib/antiphony-client.js';
import { MAX_AUDIO_SIZE } from '../../../lib/audio-validation.js';
import { checkPromptOwnership } from '../../../lib/prompt-ownership.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { errorResponse } from '../../../lib/openapi-envelopes.js';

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
//   2. The CID is lifted out of THAT post's `embed.url` (Antiphony composes
//      the URL) after checking it against the `blobs/{app}/{cid}` shape.
//   3. `fetchAntiphonyAudio` reads it with `dev.antiphony.audio.getAudio` from
//      the BFF's own configured Antiphony base, with this app's service auth,
//      and Antiphony scopes the read to this app's tenancy. The embed URL's
//      host is discarded, so not even a record can choose where this service
//      connects.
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
        "**Author only.** The caller must be the prompt's author; the route takes no URL or blob reference, only " +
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
        502: errorResponse('Antiphony upstream error, or the audio exceeds the 25 MB cap'),
        503: errorResponse('Antiphony client not configured'),
    },
});

export function registerPromptAudioRoute(app: OpenAPIHono): void {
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
}
