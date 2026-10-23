import type { Context } from 'hono';
import type { ReplierForOwner } from 'shared/types/views';
import { buildAudioDownloadFilename, phoneLastFour, playbackUrlExpiresAt } from 'shared/utils';
import { buildRenditionDownloadUrl, isRenditionReady } from './audio-rendition.js';
import { MEDIA_TOKEN_TTL_SECONDS, mediaDownloadUrl, mintMediaToken } from './media-token.js';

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
     * When `url` stops working: the media token's expiry for `mp3`, the playback
     * signature's for an `original` reply in a space (signed, about an hour).
     * Null only for unsigned audio, which never expires.
     */
    expiresAt: string | null;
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
        const token = await mintMediaToken({ postId, uid, filename });
        return {
            url: mediaDownloadUrl(c, token),
            filename,
            format: 'mp3',
            expiresAt: new Date(Date.now() + MEDIA_TOKEN_TTL_SECONDS * 1000).toISOString(),
        };
    }

    // The safety net: a webm blob named after its CID is a bad download, and a
    // bad download beats a broken one. No token is minted — there is nothing for
    // the media route to stream. A reply's source URL is Antiphony's signed
    // playback URL, so it expires on its own clock, and the caller is told when.
    const signedUntil = playbackUrlExpiresAt(sourceUrl);
    return { url: sourceUrl, filename, format: 'original', expiresAt: signedUntil?.toISOString() ?? null };
}
