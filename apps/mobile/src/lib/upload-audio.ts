import { BlobRefSchema, type BlobRef } from '@vox-pop/shared/types/blob';
import { apiClient } from './api-client';
import { ApiError } from './api-error';
import { recordingFileName, resolveRecordingMimeType } from './audio-mime';
import { unwrapEnvelope } from './envelope';

/**
 * Audio upload from the device, through the BFF's `POST /api/v1/audio/upload`.
 *
 * The mobile counterpart to `packages/bff-client/upload-audio.ts`, which the import
 * firewall blocks from being reused here (`eslint.config.mjs`): that module
 * takes a `Blob`, and React Native has no Blob backed by a file. It has a URI.
 *
 * The BFF brokers the bytes to Antiphony, which content-addresses them and hands
 * back the ref. Callers embed what they are given — nothing here constructs a
 * `BlobRef`, so `mimeType`/`size` describe the bytes Antiphony actually stored
 * rather than what we guessed before sending.
 */

/**
 * React Native's `FormData` accepts a `{ uri, name, type }` object and streams
 * the file off disk — it never loads the bytes into JS. The DOM lib types
 * `append` as taking `string | Blob`, so the cast is unavoidable; it is narrowed
 * to this one shape rather than `any` so a typo in a field name still fails.
 */
interface ReactNativeFile {
    uri: string;
    name: string;
    type: string;
}

/**
 * Upload a recorded file and return the AT Protocol blob ref to embed.
 *
 * Throws `ApiError` — the same type `apiClient` throws — so callers have one
 * error shape to describe (`describeCreatePromptError`). The MIME check runs
 * first and locally: an unsupported container is a fact about the file that a
 * 25MB round trip cannot change.
 */
export async function uploadRecording(uri: string, stem = 'prompt'): Promise<BlobRef> {
    const mime = resolveRecordingMimeType(uri);
    if (!mime.ok) {
        // 400 rather than 0: this is the same rejection the BFF would issue,
        // just reached before the bytes leave the phone.
        throw new ApiError(mime.message, 400);
    }

    const file: ReactNativeFile = {
        uri,
        name: recordingFileName(mime.extension, stem),
        type: mime.mimeType,
    };

    const formData = new FormData();
    formData.append('file', file as unknown as Blob);

    const raw = await apiClient.postMultipart<unknown>('/audio/upload', formData);
    const data = unwrapEnvelope<{ blob?: unknown }>(raw);

    // Parse rather than cast: this crosses a service boundary, and a malformed
    // ref would otherwise surface as an opaque Antiphony 400 on the NEXT call
    // (the post write) instead of here, where the upload actually went wrong.
    const parsed = BlobRefSchema.safeParse(data?.blob);
    if (!parsed.success) {
        throw new ApiError('The audio service returned an unreadable upload result.', 502);
    }
    return parsed.data;
}
