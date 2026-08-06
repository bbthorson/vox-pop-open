import { logger } from './logger.js';

/**
 * Client for the audio-rendition Cloud Function (`functions/src/http/audioRendition.ts`),
 * which transcodes an Antiphony blob to mp3 and caches the result by content
 * address.
 *
 * The BFF does not transcode: ffmpeg lives in `functions/` and the canonical
 * blob must never be re-encoded in place (re-encoding changes the CID, and the
 * atproto blob ref, dedup, and idempotency all ride on it). So the download
 * route's job is to *authorize* a rendition and hand back its URL, not to move
 * the bytes — the browser fetches the mp3 straight from the function.
 *
 * Mirrors `apps/telephony/src/lib/config.ts`'s `buildRenditionUrl`, deliberately
 * rather than sharing it: the two live in different deployables, and telephony's
 * ESLint config bans cross-tier imports.
 */

/**
 * Base URL of the deployed rendition function.
 *
 * Returns null when unset rather than throwing. A missing rendition service
 * means downloads fall back to the raw stored blob — the pre-2026-08 behaviour,
 * which is degraded (webm with a CID for a name) but not broken. A hard throw
 * would turn a missing optional dependency into a 500 on a working feature.
 */
export function getRenditionServiceUrl(): string | null {
    const v = process.env.AUDIO_RENDITION_FUNCTION_URL;
    if (!v || v.trim().length === 0) return null;
    return v.replace(/\/+$/, '');
}

/**
 * The rendition URL for a source blob, carrying the download filename.
 *
 * `filename` is sanitized on the *function* side before it reaches a header —
 * see `buildContentDisposition` there. It is not trusted because we sent it.
 */
export function buildRenditionDownloadUrl(sourceAudioUrl: string, filename: string): string | null {
    const base = getRenditionServiceUrl();
    if (!base) return null;
    return `${base}?src=${encodeURIComponent(sourceAudioUrl)}&filename=${encodeURIComponent(filename)}`;
}

/** How long to wait for the rendition before giving up and serving the raw blob. */
const RENDITION_PROBE_TIMEOUT_MS = 20_000;

/**
 * Confirm the rendition exists, building it if this is the first request.
 *
 * **Why probe at all, instead of just handing the URL over?** The function
 * rejects sources outside the pinned Antiphony bucket, and it can fail to
 * transcode. Returning an unverified URL would hand the creator a link that
 * 400s or 502s *after* they click Download, with no way for the UI to fall
 * back. One `HEAD` turns that into a decision the route can make.
 *
 * The probe doubles as a **cache warm**: `HEAD` runs the same `buildRendition`
 * as `GET` and writes the cached object, so the browser's subsequent `GET` is a
 * cache hit rather than a second ffmpeg run. The same trick telephony uses
 * (`ivr-service.ts:resolvePromptAudio`), with a longer budget — nobody is
 * listening to silence on this path, and a first download may legitimately have
 * to transcode.
 *
 * Fails **closed** onto the raw blob: any timeout, non-2xx, or network error
 * returns false. A worse download beats a broken one.
 */
export async function isRenditionReady(renditionUrl: string): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), RENDITION_PROBE_TIMEOUT_MS);

    try {
        const res = await fetch(renditionUrl, { method: 'HEAD', signal: controller.signal });
        if (!res.ok) {
            logger.warn({ status: res.status }, '[rendition] probe failed; download falls back to the raw blob');
            return false;
        }
        return true;
    } catch (err) {
        logger.warn({ err }, '[rendition] probe errored; download falls back to the raw blob');
        return false;
    } finally {
        clearTimeout(timer);
    }
}
