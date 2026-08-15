import { Hono } from 'hono';
import { logger } from './lib/logger.js';
import {
    InvalidSourceError,
    buildContentDisposition,
    buildRendition,
} from './rendition.js';

/**
 * `GET /?src=<encoded Antiphony blob URL>[&filename=<name>]` → mp3.
 *
 * Mounted at the ROOT path, not at `/audioRendition`. The Firebase Function this
 * replaces got its path from its export name; a Cloud Run service gets a
 * hostname instead, so the path carries no meaning and the shortest one is the
 * honest choice. Callers reach it through `TELEPHONY_AUDIO_FUNCTION_URL` and
 * `AUDIO_RENDITION_FUNCTION_URL`, which are full URLs — see README.md for the
 * cutover, which repoints those env vars rather than renaming anything.
 *
 * Two callers, one cache:
 *
 *  - **Twilio's `<Play>`** fetches this directly. apps/telephony builds the URL
 *    at call time from the signed blob URL the routing contract hands it, so
 *    what Twilio receives is always a format it can decode — instead of the
 *    webm/opus it would otherwise render as static. No `filename`; the response
 *    stays inline.
 *  - **The creator's browser**, via the BFF's `GET /api/v1/replies/{id}/download`,
 *    which authenticates and authorizes the request, composes the name, and
 *    hands back this URL with `filename` set. That flips the response to
 *    `Content-Disposition: attachment`, so the download lands as
 *    `show-prompt-replier.mp3` rather than a bare CID.
 *
 * ## Why this is public, and why that's acceptable
 *
 * Twilio fetches `<Play>` URLs anonymously, so this endpoint cannot require a
 * bearer. Three things keep it from being a useful open transcoding proxy:
 *
 *  1. **Host + bucket allowlist** (`rendition.parseSourceUrl`) — `src` must be
 *     an https URL on `storage.googleapis.com`, in the Antiphony blob bucket,
 *     under `blobs/`, ending in a content address. The bucket pin is the load-
 *     bearing part: the cache key is read off the source path, so allowing any
 *     bucket would let a caller host an object named with someone else's CID and
 *     poison that prompt's rendition with audio of their choosing.
 *  2. **The source must already be readable.** Antiphony blob URLs carry a GCS
 *     signature with a short TTL. Without one the fetch 403s, so a caller can
 *     only transcode bytes they could already download.
 *  3. **Cloud Run max-instances** caps what a determined caller can spend. That
 *     is deploy configuration now rather than `maxInstances` in code — see the
 *     `--max-instances` flag in `.github/workflows/deploy-audio-rendition.yml`.
 *     It moved from source to deploy flag in the port; if that flag is ever
 *     dropped, this defence silently goes with it.
 *
 * `filename` adds no new authority: it decorates a response the caller could
 * already fetch, and it is sanitized against header injection in
 * `buildContentDisposition` rather than trusted because the BFF sent it.
 *
 * Cached by content address, so a given prompt costs one ffmpeg run ever.
 */
export function createApp(): Hono {
    const app = new Hono();

    /**
     * Liveness + build identity. Mirrors the BFF and telephony: `/health`
     * reports the commit it shipped so "is what I merged what is running" is
     * answerable without guessing from a revision timestamp — the trap
     * documented in the migration spec § 9.
     */
    app.get('/health', (c) =>
        c.json({
            status: 'ok',
            service: 'audio-rendition',
            sha: process.env.COMMIT_SHA ?? 'dev',
            builtAt: process.env.BUILD_TIME ?? null,
        }),
    );

    app.on(['GET', 'HEAD'], '/', async (c) => {
        const src = c.req.query('src');
        if (!src) {
            return c.text('Missing src', 400);
        }

        // Optional, and absent on the telephony path: Twilio wants the audio
        // inline, and a stray `attachment` would be a behaviour change for it.
        const filename = c.req.query('filename') ?? null;

        try {
            const { cid, mp3 } = await buildRendition(src);

            const headers: Record<string, string> = {
                'Content-Type': 'audio/mpeg',
                'Content-Length': String(mp3.length),
                // Content-addressed: the bytes for a CID never change. `filename`
                // rides in the URL, so two names for one CID are two cache entries
                // in the browser but still a single transcode in the bucket.
                'Cache-Control': 'public, max-age=31536000, immutable',
                ETag: `"${cid}"`,
            };
            if (filename) {
                headers['Content-Disposition'] = buildContentDisposition(filename);
            }

            if (c.req.method === 'HEAD') {
                return c.body(null, 200, headers);
            }
            // `new Uint8Array(buf)` rather than the Buffer itself: Hono's body
            // type is `Uint8Array<ArrayBuffer>`, and Node's Buffer is
            // `Uint8Array<ArrayBufferLike>` — which may be backed by a
            // SharedArrayBuffer, so TypeScript rejects the assignment. The copy
            // is one voicemail-length mp3 (~150KB here) and only on a cache
            // miss's return path.
            return c.body(new Uint8Array(mp3), 200, headers);
        } catch (err) {
            if (err instanceof InvalidSourceError) {
                logger.warn({ message: err.message }, '[audioRendition] rejected source');
                return c.text('Invalid src', 400);
            }
            logger.error({ err }, '[audioRendition] transcode failed');
            // Telephony treats a non-2xx as "unplayable" and speaks the prompt
            // title instead, so failing loudly here degrades, not breaks. The
            // BFF's download route treats it the same way and falls back to the
            // raw blob.
            return c.text('Transcode failed', 502);
        }
    });

    // Anything else. The Firebase handler answered 405 for non-GET/HEAD on the
    // one path it had; Hono's router gives 404 for unknown paths and this keeps
    // the 405 for a wrong method on the real one.
    app.all('/', (c) => c.text('Method Not Allowed', 405));

    return app;
}
