import type { Context } from 'hono';
import type { ReplierForOwner } from 'shared/types/views';
import { buildAudioDownloadFilename, phoneLastFour } from 'shared/utils';
import { buildRenditionDownloadUrl, isRenditionReady } from './audio-rendition.js';
import { antiphonyAudioAuthHeaders } from './antiphony-client.js';
import { MEDIA_TOKEN_TTL_SECONDS, mediaDownloadUrl, mintMediaToken } from './media-token.js';
import { logger } from './logger.js';

/**
 * Resolving a reply's download: the name it lands under and the URL that serves
 * it. Shared by the single download (`GET /replies/{postId}/download`) and the
 * bulk export (`GET /exports/replies`), so an exported file and a one-off
 * download of the same reply come out with the same name and the same bytes.
 *
 * Callers run the author-tier gate first. Nothing here checks ownership; the
 * media token records who passed the gate, and the byte route re-checks it.
 */

/** The profile fields a download name is built from. */
type NamedProfile = Pick<ReplierForOwner, 'handle' | 'displayName' | 'phoneNumber'>;

/**
 * How a replier is named in a filename or an export manifest.
 *
 * Phone repliers have no handle, so they go by the last four digits of their
 * number — enough to tell two voicemails on one prompt apart. Never the full
 * number: downloaded files get handed to editors and co-hosts, and the name
 * travels with them. `||`, not `??`: a caller-ID identity is minted with
 * `handle: ''`, which `??` would stop at.
 */
export function replierLabel(replier: NamedProfile | undefined): string | undefined {
    const lastFour = phoneLastFour(replier?.phoneNumber);
    return replier?.handle || replier?.displayName || (lastFour ? `caller ${lastFour}` : undefined);
}

/** `show-prompt-replier.mp3`, from the prompt owner, the prompt, and the replier. */
export function replyDownloadFilename(parts: {
    owner: Pick<ReplierForOwner, 'handle' | 'displayName'> | undefined;
    promptTitle: string | undefined;
    replier: NamedProfile | undefined;
}): string {
    return buildAudioDownloadFilename({
        show: parts.owner?.handle ?? parts.owner?.displayName,
        prompt: parts.promptTitle,
        replier: replierLabel(parts.replier),
    });
}

export interface ResolvedReplyDownload {
    url: string;
    filename: string;
    format: 'mp3' | 'original';
    /**
     * When `url` stops working: the media token's expiry. Both formats are
     * `/api/v1/media/{token}` URLs now, so both expire five minutes after they
     * were resolved. Typed nullable because the wire schemas are: before the
     * `original` fallback went through the media route, an unsigned original
     * never expired.
     */
    expiresAt: string | null;
}

/**
 * The container extension for a stored original, from its `Content-Type`.
 *
 * Antiphony's `AudioEmbedView` carries no mime type, so the only way to know
 * what the original is, is to ask the server holding it. Without this the
 * fallback lands under the `.mp3` name the caller composed while its bytes are
 * webm/opus, which looks like it worked and then fails to import.
 *
 * Unknown or missing types fall back to `webm`, because the web recorder
 * (`MediaRecorder`) produces webm/opus and that is what most originals are.
 * The values come from this table, never from the header itself, so the
 * upstream cannot put arbitrary text into a filename.
 */
const ORIGINAL_EXTENSIONS: Record<string, string> = {
    'audio/webm': 'webm',
    'video/webm': 'webm',
    'audio/ogg': 'ogg',
    'audio/opus': 'opus',
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/mp4': 'm4a',
    'audio/x-m4a': 'm4a',
    'audio/aac': 'aac',
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
    'audio/wave': 'wav',
    'audio/flac': 'flac',
};
const DEFAULT_ORIGINAL_EXTENSION = 'webm';

/** `audio/webm;codecs=opus` → `audio/webm`. Null for an absent or empty header. */
export function baseMimeType(contentType: string | null | undefined): string | null {
    const base = contentType?.split(';')[0]?.trim().toLowerCase();
    return base ? base : null;
}

export function originalExtension(contentType: string | null | undefined): string {
    const base = baseMimeType(contentType);
    return (base && ORIGINAL_EXTENSIONS[base]) || DEFAULT_ORIGINAL_EXTENSION;
}

/**
 * The `Content-Type` the media route should send for an original: the
 * upstream's, when it is one of the audio types above, and otherwise
 * `application/octet-stream`. Never relayed unchecked, for the same reason
 * `X-Content-Type-Options: nosniff` is set: a capability URL on this origin must
 * not render as anything but a download.
 */
export function originalContentType(contentType: string | null | undefined): string {
    const base = baseMimeType(contentType);
    return base && base in ORIGINAL_EXTENSIONS ? base : 'application/octet-stream';
}

/** How long the resolve route waits to learn an original's type. */
const ORIGINAL_PROBE_TIMEOUT_MS = 5_000;

/**
 * HEAD the stored original for its `Content-Type`. Null on any failure.
 *
 * A failed probe does not fail the download: the name falls back to `.webm`
 * and the media route tries the real fetch anyway. The probe only decides the
 * extension, and a wrong-but-likely extension beats refusing a download the
 * media route might still serve.
 */
async function probeOriginalContentType(sourceUrl: string): Promise<string | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ORIGINAL_PROBE_TIMEOUT_MS);
    try {
        const res = await fetch(sourceUrl, {
            method: 'HEAD',
            headers: await antiphonyAudioAuthHeaders(sourceUrl, 'HEAD'),
            redirect: 'manual',
            signal: controller.signal,
        });
        if (!res.ok) {
            logger.warn({ status: res.status }, '[download] original probe failed; naming it .webm');
            return null;
        }
        return res.headers.get('content-type');
    } catch (err) {
        logger.warn({ err }, '[download] original probe errored; naming it .webm');
        return null;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Swap the composed name's extension for the original's real one.
 *
 * Callers compose `….mp3` (`replyDownloadFilename`, plus the export's
 * discriminator, which keeps the extension last). `extension` comes from
 * {@link ORIGINAL_EXTENSIONS}, so this cannot introduce anything the slugger
 * would have rejected.
 */
function withExtension(filename: string, extension: string): string {
    const dot = filename.lastIndexOf('.');
    return `${dot === -1 ? filename : filename.slice(0, dot)}.${extension}`;
}

/**
 * Resolve where a reply's audio should be fetched from.
 *
 * Probing (rather than optimistically returning the URL) is what lets the
 * fallback exist at all: Antiphony rejects sources it does not serve, and a link
 * that 404s after the click has no recovery path in the UI. The HEAD also warms
 * the cache, so the streaming route's GET is a cache hit rather than a second
 * transcode — see `isRenditionReady` for why that is still true against
 * Antiphony, and what it costs.
 */
export async function resolveReplyDownload(
    c: Context,
    args: { postId: string; uid: string; sourceUrl: string; filename: string },
): Promise<ResolvedReplyDownload> {
    const { postId, uid, sourceUrl, filename } = args;
    const renditionUrl = buildRenditionDownloadUrl(sourceUrl);
    if (renditionUrl && (await isRenditionReady(renditionUrl))) {
        // The rendition URL is NOT what the client gets. It goes to
        // `/api/v1/media/{token}` on this service instead, which streams those
        // same bytes and sets `Content-Disposition` — the header no upstream sets
        // any more, carrying a filename only Vox Pop can compose. See
        // `rest/media.ts` for that argument and `lib/media-token.ts` for the
        // token's scope.
        const token = await mintMediaToken({ postId, uid, filename, format: 'mp3' });
        return {
            url: mediaDownloadUrl(c, token),
            filename,
            format: 'mp3',
            expiresAt: new Date(Date.now() + MEDIA_TOKEN_TTL_SECONDS * 1000).toISOString(),
        };
    }

    // The safety net: no rendition, so serve the stored original. It still goes
    // through the media route. Handing the browser the stored URL directly was
    // the old fallback, and it did not download: the blob is cross-origin and
    // carries no `Content-Disposition`, so the browser ignored `download` and
    // navigated the dashboard tab to the audio (`docs/ux-audit-2026-07.md`
    // R11). The media route sets the header, so both formats now save the same
    // way, under a name whose extension matches the bytes.
    const originalName = withExtension(filename, originalExtension(await probeOriginalContentType(sourceUrl)));
    const token = await mintMediaToken({ postId, uid, filename: originalName, format: 'original' });
    return {
        url: mediaDownloadUrl(c, token),
        filename: originalName,
        format: 'original',
        expiresAt: new Date(Date.now() + MEDIA_TOKEN_TTL_SECONDS * 1000).toISOString(),
    };
}
