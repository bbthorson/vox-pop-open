import { type OpenAPIHono, z } from '@hono/zod-openapi';
import { httpsUrl } from 'shared/types/records';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { loadHearableThreadContext } from '../../../lib/reply-ownership.js';
import { resolveReplierIdentities } from '../../../lib/reply-identity.js';
import { replyDownloadFilename, resolveReplyDownload } from '../../../lib/reply-download.js';
import { errorEnvelope, narrowUpstreamStatus } from '../../../lib/error-envelope.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse } from '../../../lib/openapi-envelopes.js';

// ---------------------------------------------------------------------------
// GET /{postId}/download — a named, editor-importable copy of a reply
// ---------------------------------------------------------------------------

const PostIdParamSchema = z.object({ postId: z.string().openapi({ description: 'The reply post id' }) });

const DownloadResponseSchema = z.object({
    /**
     * Where the client should fetch the audio from: a `/api/v1/media/{token}`
     * URL on this service, for both formats. It streams the bytes and sets
     * `Content-Disposition`. It carries its credential in the URL, because
     * neither consumer can attach a bearer: web builds an `<a href>` and mobile
     * hands the URL to the OS download manager.
     *
     * `original` used to be the stored blob's own URL. That did not download on
     * web: the blob is cross-origin and has no `Content-Disposition`, so the
     * browser navigated to it (`docs/ux-audit-2026-07.md` R11).
     */
    url: httpsUrl(),
    /**
     * The name the download lands under, e.g. `my-show-best-take-alice.mp3`.
     * An `original` keeps the stem and takes its real extension, usually `.webm`.
     */
    filename: z.string(),
    /** `mp3` when a rendition was served; `original` when falling back to the stored upload. */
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
        "Whoever hears the reply may download it: the PROMPT owner, and a member of the prompt's organization. " +
        'Degrades ' +
        "rather than fails — if no rendition is configured or ready, the response has `format: 'original'`: the " +
        'same kind of `/api/v1/media/{token}` URL, streaming the stored upload instead, named with its real ' +
        'extension (usually `.webm`).',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    request: { params: PostIdParamSchema },
    responses: {
        200: jsonResponse(DownloadResponseSchema, 'The resolved download'),
        400: errorResponse('Validation failed'),
        401: errorResponse('Not authenticated'),
        403: errorResponse("Neither the prompt owner nor a member of the prompt's organization"),
        404: errorResponse('Reply not found, or it carries no audio'),
        502: errorResponse('Antiphony upstream error'),
        503: errorResponse('Antiphony client not configured'),
    },
});

export function registerReplyDownloadRoute(app: OpenAPIHono): void {
    app.openapi(downloadRoute, async (c) => {
        const uid = c.get('viewerUid')!;
        const { postId } = c.req.valid('param');

        // Who hears the reply may download it (`lib/reply-access.ts`): the prompt
        // owner and the prompt's org. Keeps the posts it read on the way: the
        // reply carries the audio, the root carries the prompt title.
        const ctx = await loadHearableThreadContext(c, postId, uid);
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
        const filename = replyDownloadFilename({
            owner: identities.get(ctx.root.authorId),
            promptTitle: ctx.root.record.title ?? ctx.root.record.text,
            replier: identities.get(ctx.target.authorId),
        });

        // The resolved name, not the composed one: an `original` comes back with
        // its real extension (`.webm`, usually) in place of the `.mp3` composed above.
        const resolved = await resolveReplyDownload(c, { postId, uid, sourceUrl, filename });
        return c.json(
            {
                success: true as const,
                data: { url: resolved.url, filename: resolved.filename, format: resolved.format },
            },
            200,
        );
    });
}
