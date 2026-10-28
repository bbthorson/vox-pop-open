import { BlobRefSchema, type BlobRef } from 'shared/types/blob';
import { ApiError } from './client';

/**
 * Audio upload for the browser — one path, through the **Vox Pop BFF**.
 *
 * `uploadAudioViaCore` (core-api's `/audio/upload`, which returned a path-based
 * storage URL string) was deleted in Stream 4 F7 H along with its last caller.
 * It could not survive the move to Antiphony anyway: callers stuffed that URL
 * into an embed's `audio.ref`, and a real atproto PDS wants the
 * `{ $link: <cid> }` envelope there, not a URL — which is precisely what broke
 * every create-prompt and create-reply against Antiphony before F7 D.
 */

/**
 * Normalize a MediaRecorder blob MIME type to a bare, allowed audio type (codec
 * parameters stripped). Two MediaRecorder realities would otherwise 400 against
 * the upload route's exact-match allowed-types set:
 *   1. A generic/empty type (`application/octet-stream`, '') on some browsers.
 *   2. A codec-suffixed type (`audio/webm;codecs=opus`) — an exact-match check
 *      rejects it even though the base type is allowed.
 */
export function normalizeAudioMimeType(blobType: string | undefined, filename: string): string {
    const baseType = (blobType || '').split(';')[0].trim();
    if (baseType.startsWith('audio/')) return baseType;
    return filename.endsWith('.m4a') ? 'audio/m4a' : 'audio/webm';
}

/**
 * Upload audio through the BFF's `POST /audio/upload` and return the AT Protocol
 * **blob ref** to embed on the post.
 *
 * The BFF brokers the bytes to Antiphony, which content-addresses them and hands
 * back the ref. Callers embed what they're given and never construct a `BlobRef`
 * themselves — `mimeType`/`size` describe the bytes Antiphony actually stored,
 * so there is no MIME bookkeeping for the caller to keep in sync.
 *
 * **A reply's audio must pass `parentPostId`** (the post it answers). Replies
 * live in their prompt's private reply space, and Antiphony fixes a blob's
 * visibility at its first upload, so the BFF has to store it in that space now.
 * Audio uploaded without it is public, which is right for a prompt.
 */
export async function uploadAudioViaBff(
    blob: Blob,
    raw: (path: string, init?: RequestInit) => Promise<Response>,
    filename = 'audio.webm',
    opts: { parentPostId?: string } = {},
): Promise<BlobRef> {
    const mimeType = normalizeAudioMimeType(blob.type, filename);
    const uploadBlob = blob.type === mimeType ? blob : new Blob([blob], { type: mimeType });

    const formData = new FormData();
    formData.append('file', uploadBlob, filename);
    if (opts.parentPostId) formData.append('parentPostId', opts.parentPostId);

    const res = await raw('/audio/upload', { method: 'POST', body: formData });

    const body = (await res.json().catch(() => null)) as
        | { success?: boolean; data?: { blob?: unknown }; error?: { message?: string } }
        | null;

    if (!res.ok || !body?.data?.blob) {
        // ApiError, not Error: the status is what lets a caller tell "the
        // prompt is gone" (404) from a failure worth retrying.
        throw new ApiError(res.status, body?.error?.message || `Audio upload failed (${res.status})`);
    }

    // Parse rather than cast: this crosses a service boundary, and a malformed
    // ref would otherwise surface as an opaque Antiphony 400 on the *next* call
    // (the post write) instead of here, where the upload actually went wrong.
    return BlobRefSchema.parse(body.data.blob);
}
