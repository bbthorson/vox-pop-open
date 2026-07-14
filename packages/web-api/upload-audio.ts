import { BlobRefSchema, type BlobRef } from 'shared/types/blob';

/**
 * Uploads an audio blob through core-api's authenticated
 * `POST /api/v1/audio/upload` endpoint and returns the stored, path-based
 * audio URL (`https://storage.googleapis.com/{bucket}/{path}` — no
 * download token).
 *
 * Step A of `specs/signed-url-migration.md`. Replaces the direct
 * Firebase-client upload (`@/lib/storage-client`'s `uploadAudio` +
 * `getDownloadURL`), which:
 *   1. Made apps/web reach into Firebase Storage directly — a violation
 *      of the post-Phase-4a "apps/web is a pure HTTP client of core-api"
 *      invariant (specs/decoupling-migration.md).
 *   2. Minted a bearer-capability `?token=` URL that bypasses
 *      storage.rules — blocking the eventual lockdown.
 *
 * core-api uploads via the Admin SDK and returns a path-based URL with no
 * token, so the storage lockdown (Phase 2 step D) can actually take
 * effect for new content.
 *
 * The endpoint is multipart-only (it takes the audio binary), so this
 * uses the raw fetch verb rather than `postData` — the one legitimate
 * remaining FormData caller (cf. the #489 prompt-create fix, which moved
 * the *metadata* POST to JSON; the binary upload genuinely needs
 * multipart).
 */
/**
 * Normalize a MediaRecorder blob MIME type to a bare, allowed audio type
 * (codec parameters stripped). Two MediaRecorder realities would 400 against
 * core-api `/audio/upload`'s exact-match ALLOWED_TYPES set if passed through
 * raw:
 *   1. A generic/empty type (`application/octet-stream`, '') on some browsers.
 *   2. A codec-suffixed type (`audio/webm;codecs=opus`) — exact-match rejects
 *      it even though the base type is allowed.
 *
 * `uploadAudioViaCore` stores the blob under THIS normalized type, so anything
 * describing the stored bytes (e.g. an Antiphony `BlobRef.mimeType`) must use
 * the same value, not the raw `blob.type` — hence this is exported and shared
 * by the create-prompt/create-reply embed builders (Stream 4 F3).
 */
export function normalizeAudioMimeType(blobType: string | undefined, filename: string): string {
    const baseType = (blobType || '').split(';')[0].trim();
    if (baseType.startsWith('audio/')) return baseType;
    return filename.endsWith('.m4a') ? 'audio/m4a' : 'audio/webm';
}

/**
 * Upload audio through the **Vox Pop BFF**'s `POST /audio/upload` and return the
 * AT Protocol **blob ref** to embed on the post — the Stream 4 F7 D replacement
 * for `uploadAudioViaCore`.
 *
 * The difference that matters: core-api returned a storage *URL string*, which
 * callers stuffed into the embed's `audio.ref`. Antiphony (a real atproto PDS)
 * rejects that — `ref` is the `{ $link: <cid> }` envelope — so every
 * create-prompt/create-reply failed. The BFF brokers the bytes to Antiphony,
 * which content-addresses them and hands back the ref verbatim. Callers embed
 * what they're given and never construct a `BlobRef` themselves.
 *
 * `mimeType`/`size` come from Antiphony (it describes the bytes it actually
 * stored), so unlike the core path there's no normalized-MIME bookkeeping for
 * the caller to keep in sync.
 */
export async function uploadAudioViaBff(
    blob: Blob,
    raw: (path: string, init?: RequestInit) => Promise<Response>,
    filename = 'audio.webm',
): Promise<BlobRef> {
    const mimeType = normalizeAudioMimeType(blob.type, filename);
    const uploadBlob = blob.type === mimeType ? blob : new Blob([blob], { type: mimeType });

    const formData = new FormData();
    formData.append('file', uploadBlob, filename);

    const res = await raw('/audio/upload', { method: 'POST', body: formData });

    const body = (await res.json().catch(() => null)) as
        | { success?: boolean; data?: { blob?: unknown }; error?: { message?: string } }
        | null;

    if (!res.ok || !body?.data?.blob) {
        throw new Error(body?.error?.message || `Audio upload failed (${res.status})`);
    }

    // Parse rather than cast: this crosses a service boundary, and a malformed
    // ref would otherwise surface as an opaque Antiphony 400 on the *next* call
    // (the post write) instead of here, where the upload actually went wrong.
    return BlobRefSchema.parse(body.data.blob);
}

export async function uploadAudioViaCore(
    blob: Blob,
    raw: (path: string, init?: RequestInit) => Promise<Response>,
    filename = 'audio.webm',
): Promise<string> {
    // The old Firebase-direct path didn't validate MIME, so routing through
    // core-api introduces the ALLOWED_TYPES check; normalize to a bare,
    // allowed audio type derived from the blob (codecs stripped) or filename.
    const mimeType = normalizeAudioMimeType(blob.type, filename);
    const uploadBlob = blob.type === mimeType ? blob : new Blob([blob], { type: mimeType });

    const formData = new FormData();
    formData.append('file', uploadBlob, filename);

    const res = await raw('/audio/upload', { method: 'POST', body: formData });

    // `/audio/upload` returns `{ success: true, data: { audioUrl } }`.
    const body = (await res.json().catch(() => null)) as
        | { success?: boolean; data?: { audioUrl?: string }; error?: { message?: string } }
        | null;

    const audioUrl = body?.data?.audioUrl;
    if (!res.ok || !audioUrl) {
        throw new Error(body?.error?.message || `Audio upload failed (${res.status})`);
    }
    return audioUrl;
}
