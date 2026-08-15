/**
 * Vox Pop audio-rendition service — Hono on Node, deployed to Cloud Run.
 *
 * **This is the one service that deliberately stays on Google Cloud.** It
 * shells out to ffmpeg, and no Workers runtime can spawn a subprocess — see
 * `specs/future/cloudflare-migration.md` § 9 for why that is a decision rather
 * than a gap, and why "keep one small Cloud Run service" is a different (and
 * acceptable) outcome from "keep `functions/`".
 */

import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { logger } from './lib/logger.js';
import { ffmpegAvailable } from './rendition.js';

const app = createApp();

/** Bind to the port Cloud Run injects via `PORT`. */
const port = Number(process.env.PORT) || 8080;

serve({ fetch: app.fetch, port }, (info) => {
    logger.info(
        { port: info.port, sha: process.env.COMMIT_SHA ?? 'dev' },
        '[audio-rendition] listening',
    );
});

/**
 * Probe for the ffmpeg binary once at startup, AFTER binding the port.
 *
 * Deliberately non-fatal, and deliberately not a startup gate. A container with
 * no ffmpeg can still serve every cache hit correctly — which on this workload
 * is very nearly all traffic (§ 9 measured one transcode in the endpoint's
 * lifetime). Refusing to boot would convert a partial degradation into a total
 * outage of the telephony `<Play>` path, which is the worse failure.
 *
 * What it buys is that the failure is *legible*: one loud line at startup
 * instead of a mystery 502 on some cache miss weeks later. The build-time
 * assertion in `Dockerfile.audio-rendition` is the half that actually prevents
 * shipping a broken image.
 */
void ffmpegAvailable().then((ok) => {
    if (ok) {
        logger.info('[audio-rendition] ffmpeg present');
        return;
    }
    logger.error(
        '[audio-rendition] NO FFMPEG ON PATH — cache hits will serve, every cache miss will 502. ' +
            'The image is missing its ffmpeg install; see Dockerfile.audio-rendition.',
    );
});

export { createApp };
