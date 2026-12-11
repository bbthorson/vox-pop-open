import type { Context } from 'hono';
import { logger } from './logger.js';
import { fetchAntiphonyAudio, type AntiphonyAudioSource } from './antiphony-client.js';

/**
 * Whether the BFF can get an mp3 rendition of a stored reply.
 *
 * The canonical blob is webm/opus named after its content address, which is
 * unimportable in Premiere, Pro Tools, or Logic and unfindable in a bin. The
 * rendition is the download.
 *
 * The BFF does not transcode, and never re-encodes the canonical blob in place —
 * re-encoding changes the CID, and the atproto blob ref, dedup, and idempotency
 * all ride on it. Antiphony serves renditions: the BFF reads one with
 * `dev.antiphony.audio.getAudio` and `format: 'mp3'` (`fetchAntiphonyAudio`),
 * with its own service auth, for audio in a space as much as public audio.
 *
 * ## One provider
 *
 * There used to be a second: `apps/audio-rendition`, a Cloud Run transcoder in
 * this repo, reached through `AUDIO_RENDITION_FUNCTION_URL` whenever Antiphony
 * could not serve a source. **That service moved to Antiphony and was deleted
 * from this repo** (#914 removed the app, and the fallback plumbing went with
 * it). Antiphony adopted the same transcode service, so this is one provider in
 * a new home rather than a capability that was dropped.
 *
 * `ANTIPHONY_RENDITIONS` survives that deletion as the kill switch, not as a
 * chooser: set, renditions are served; unset, downloads degrade to the raw
 * stored blob. Both wrangler.jsonc files ship it as `"true"`.
 *
 * The flag is read per-deployable, so setting it here is independent of setting
 * it on `vox-pop-telephony`. One concept, two separate switches — which is the
 * point: telephony's is a live Twilio `<Play>` path and this one is a button, so
 * they never had to move together. (Telephony still hands Twilio a playback URL
 * with `format=mp3` appended, because there Twilio is the player.)
 *
 * ## Who names the file
 *
 * Antiphony sets no `Content-Disposition`. The BFF streams the bytes through
 * `GET /api/v1/media/{token}` and sets the header itself, which is the right
 * side of the seam: the filename is composed from a prompt title and a replier
 * handle, both Vox Pop's data.
 */

/**
 * Whether this deployment serves mp3 renditions at all.
 *
 * Only the exact string `true` counts. `1`, `yes`, and `TRUE` all mean "not
 * set" — a half-set flag must not half-cut-over.
 *
 * ⚠️ Unsetting it is not a free rollback. It selects between Antiphony and
 * nothing, so unsetting it degrades every download to the raw webm blob. And it
 * lives in a committed wrangler.jsonc, so changing it is a commit and a deploy.
 */
export function antiphonyServesRenditions(): boolean {
    return process.env.ANTIPHONY_RENDITIONS === 'true';
}

/** How long to wait for the rendition before giving up and serving the raw blob. */
const RENDITION_PROBE_TIMEOUT_MS = 20_000;

/**
 * Confirm the mp3 rendition exists, building it if this is the first request.
 * False when renditions are switched off here.
 *
 * **Why probe at all, instead of just minting the link?** Antiphony can fail a
 * transcode. The probe is what lets the resolve route choose between `mp3` and
 * the honest `original` fallback *before* the creator clicks — without it there
 * is no recovery path, and `format` in the response would be a guess.
 *
 * **How:** a one-byte read (`Range: bytes=0-0`). Antiphony runs the on-demand
 * transcode (`renditionService.ensure`) on a miss before it reads, so the probe
 * doubles as a **cache warm**: the media route's full read is a cache hit.
 *
 * ⚠️ **So a probe can start an ffmpeg run.** That is deliberate, but the budgets
 * don't line up: Antiphony gives its transcode 8s (`RENDER_TIMEOUT_MS`) and
 * 404s past that, while this waits 20s. On a long first download the probe
 * returns false and the creator gets `original`, even though the transcode
 * usually *lands* moments later, because Antiphony's budget elapsing does not
 * cancel the work. The second download gets the mp3. Degrading on the first
 * attempt and self-healing on the next is acceptable for a rare path.
 *
 * Fails **closed** onto the raw blob: any timeout, non-2xx, or network error
 * returns false. A worse download beats a broken one.
 */
export async function isRenditionReady(c: Context, source: AntiphonyAudioSource, actingActor: string): Promise<boolean> {
    if (!antiphonyServesRenditions()) return false;
    const probe = await fetchAntiphonyAudio(c, source, {
        actingActor,
        format: 'mp3',
        range: 'bytes=0-0',
        timeoutMs: RENDITION_PROBE_TIMEOUT_MS,
    });
    if (!probe.ok) {
        logger.warn({ status: probe.status, code: probe.code }, '[rendition] probe failed; download falls back to the raw blob');
        return false;
    }
    await probe.body.cancel().catch(() => undefined);
    return true;
}
