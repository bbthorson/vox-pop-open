import { logger } from './logger.js';

/**
 * Where the BFF gets an mp3 rendition of a stored reply.
 *
 * The canonical blob is webm/opus named after its content address, which is
 * unimportable in Premiere, Pro Tools, or Logic and unfindable in a bin. The
 * rendition is the download.
 *
 * The BFF does not transcode, and never re-encodes the canonical blob in place —
 * re-encoding changes the CID, and the atproto blob ref, dedup, and idempotency
 * all ride on it. So this module's job is to *name the URL a rendition lives at*
 * and confirm it is servable.
 *
 * ## Two providers, one flag
 *
 * `apps/audio-rendition` (Cloud Run, this repo) is what every deployment uses
 * today. Antiphony's own audio route now serves renditions from
 * `?format=mp3` — it adopted the same transcode service — and
 * `ANTIPHONY_RENDITIONS=true` on *this* service opts into it, falling through to
 * the old service for any source it can't serve.
 *
 * The flag is read per-deployable, so setting it here is independent of setting
 * it on `vox-pop-telephony` (PR #896, deliberately still dark). One concept, two
 * separate switches — which is the point: the telephony cutover changes a live
 * Twilio `<Play>` path and the download cutover changes a button, so they should
 * not have to move together.
 *
 * ## What changed when the BFF took the header (migration step 4e)
 *
 * The old service set `Content-Disposition` from a `filename` query parameter.
 * Antiphony's route sets no such header — it was adopted *without*
 * `buildContentDisposition`, deliberately, because it writes to R2 and serves no
 * browser. So the BFF now streams the bytes through `GET /api/v1/media/{token}`
 * and sets the header itself, which is the right side of the seam anyway: the
 * filename is composed from a prompt title and a replier handle, both Vox Pop's
 * data.
 *
 * That makes the URLs below **internal** — they are fetched by the BFF, never
 * handed to a browser. `filename` is still passed to the old service so a URL
 * dug out of a log still names its download correctly, but nothing depends on
 * it: the streaming route builds its own header and copies none of the
 * upstream's.
 */

/**
 * Base URL of the deployed rendition service (`apps/audio-rendition`).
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
 * Whether this deployment fetches renditions from Antiphony rather than from
 * `apps/audio-rendition`.
 *
 * Only the exact string `true` counts. `1`, `yes`, and `TRUE` all mean "not
 * set" — a half-set flag must not half-cut-over. Unsetting the var is the
 * rollback, and it needs no deploy: the vars live on the Cloud Run service.
 */
export function antiphonyServesRenditions(): boolean {
    return process.env.ANTIPHONY_RENDITIONS === 'true';
}

/**
 * Antiphony's rendition URL for a source blob, or null when the source is not
 * one of its audio-proxy URLs.
 *
 * ## Why this is a query-parameter append and not a translation
 *
 * Since Antiphony's contract `0.5.0`, `AudioEmbedView.url` *is* its audio proxy
 * — `…/api/v1/audio?url=blobs/{app}/{cid}` — rather than a signed storage URL.
 * So asking for an mp3 is `&format=mp3` on a URL we already hold. No CID to
 * extract, no bucket to know, no second service in the path.
 *
 * ## Why it validates instead of just appending
 *
 * `format` means nothing to any other host. An older record carrying a signed
 * GCS URL would take the parameter silently and serve the webm/opus original —
 * a file the creator cannot import, delivered under an `.mp3` name, which is
 * worse than the honest `original` fallback because it looks like it worked.
 * Anything not recognisably an Antiphony audio-proxy URL is refused so the
 * caller can fall through.
 *
 * ## Why the host is not pinned, and why that is not an SSRF
 *
 * This checks the scheme, the path, and the presence of a blob reference — not
 * that the origin is Antiphony's. The URL it validates is
 * `AudioEmbedView.url`, which **Antiphony composes** from its own
 * `ANTIPHONY_PUBLIC_BASE_URL`; clients only ever supply a `BlobRef` (see
 * `lib/pending-uploads.ts` and `lib/reply-creation.ts`), never a URL. So the
 * value is upstream-controlled, and trusting it is the same trust already
 * extended by calling Antiphony for every canonical read.
 *
 * Pinning the origin to `antiphonyBaseUrl()` was considered and rejected:
 * `ANTIPHONY_API_BASE_URL` (where we call) and `ANTIPHONY_PUBLIC_BASE_URL`
 * (what Antiphony embeds) are separate settings that may legitimately differ —
 * a `run.app` origin versus a custom domain — and a mismatch would silently fall
 * through to the old service, disabling the mp3 path with no error anywhere.
 * A check that can quietly turn the feature off is worse than a documented trust
 * boundary for a value no attacker supplies. Revisit if a client ever gains a
 * way to write an embed URL directly.
 *
 * Mirrors `apps/telephony/src/lib/config.ts`'s `antiphonyRenditionUrl`,
 * deliberately rather than sharing it: the two live in different deployables and
 * telephony's ESLint config bans cross-tier imports.
 */
export function antiphonyRenditionUrl(sourceAudioUrl: string, format = 'mp3'): string | null {
    let url: URL;
    try {
        url = new URL(sourceAudioUrl);
    } catch {
        return null;
    }
    if (url.protocol !== 'https:') return null;
    // The audio proxy, and nothing else on that host. Matching the path rather
    // than only the origin keeps a stray URL on the same domain from being
    // decorated with a parameter it does not understand.
    if (!url.pathname.endsWith('/api/v1/audio')) return null;
    // No `url` parameter means no blob to derive from.
    if (!url.searchParams.get('url')) return null;

    url.searchParams.set('format', format);
    return url.toString();
}

/**
 * The URL the BFF should fetch an mp3 rendition of `sourceAudioUrl` from, or
 * null when no provider can serve one.
 *
 * Prefers Antiphony's own `?format=` when this deployment has opted in AND the
 * source is one of its proxy URLs; otherwise the standalone rendition service,
 * which is what every deployment gets today. It falls *through* rather than
 * returning null on an Antiphony miss: a source Antiphony cannot serve a
 * rendition for is exactly when the old service is still worth asking, and it is
 * still deployed.
 */
export function buildRenditionDownloadUrl(sourceAudioUrl: string, filename: string): string | null {
    if (antiphonyServesRenditions()) {
        const direct = antiphonyRenditionUrl(sourceAudioUrl);
        if (direct) return direct;
    }

    const base = getRenditionServiceUrl();
    if (!base) return null;
    // `filename` no longer sets the header the creator sees — the media route
    // does. Kept because it costs nothing and makes a URL pulled from a log
    // behave sensibly on its own.
    return `${base}?src=${encodeURIComponent(sourceAudioUrl)}&filename=${encodeURIComponent(filename)}`;
}

/** How long to wait for the rendition before giving up and serving the raw blob. */
const RENDITION_PROBE_TIMEOUT_MS = 20_000;

/**
 * Confirm the rendition exists, building it if this is the first request.
 *
 * **Why probe at all, instead of just handing the URL over?** Both providers
 * reject sources they don't serve, and either can fail to transcode. The probe
 * is what lets the resolve route choose between `mp3` and the honest `original`
 * fallback *before* the creator clicks — without it there is no recovery path,
 * and `format` in the response would be a guess.
 *
 * The probe doubles as a **cache warm**, and that is still true on Antiphony:
 * its audio route runs the on-demand transcode (`renditionService.ensure`)
 * *before* it short-circuits `HEAD` to an empty body, so a `HEAD` on a miss
 * builds the rendition exactly as a `GET` would. Verified against that route,
 * not assumed — the transcode service was adopted from this repo and the
 * ordering could easily have gone the other way.
 *
 * ⚠️ **So a probe can start an ffmpeg run.** That is deliberate and it is the
 * same bargain the old service offered, but the budgets no longer line up:
 * Antiphony gives its transcode 8s (`RENDER_TIMEOUT_MS`) and 404s past that,
 * while this waits 20s. On a long first download the probe therefore returns
 * false and the creator gets `original` — even though the transcode usually
 * *lands* moments later, because Antiphony's budget elapsing does not cancel the
 * work. The second download gets the mp3. Degrading on the first attempt and
 * self-healing on the next is acceptable for a rare path; making it invisible
 * would take a poll, which is not worth it for a button nobody presses twice.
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
