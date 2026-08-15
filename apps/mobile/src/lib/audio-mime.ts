/**
 * MIME resolution for a locally recorded audio file.
 *
 * This is mobile's answer to `normalizeAudioMimeType` in
 * `packages/bff-client/upload-audio.ts`, and it is deliberately NOT the same
 * function. Web starts from a `Blob` that already carries a browser-assigned
 * `type` and only has to tidy it (strip `;codecs=opus`, replace a generic
 * `application/octet-stream`). React Native has no Blob: `expo-audio` hands back
 * a `file://` URI and nothing else, so the extension is the only evidence there
 * is, and the mapping has to be exhaustive rather than corrective.
 *
 * The allowed set is the BFF's, copied from
 * `apps/vox-pop-api/src/lib/audio-validation.ts`. Duplicating it means a bad
 * recording config fails here — with the extension named — instead of as an
 * opaque 400 after a multi-megabyte upload has already gone over cellular.
 *
 * **Why `.m4a` maps to `audio/mp4` and not `audio/m4a`.** Both are in the BFF's
 * allowed set, but `validateAudioFile` defaults a typeless upload to
 * `audio/mp4` precisely because "that's the shape the mobile/embed recorders
 * produce". Sending the same value keeps the mobile path on the branch that was
 * built for it rather than on web's `audio/m4a` alias.
 *
 * **Why `.3gp` is a hard failure and not a fallback.** `RecordingPresets.LOW_QUALITY`
 * on Android produces `.3gp`/AMR-NB, which the BFF rejects outright. Guessing a
 * type for it would send bytes that Antiphony cannot decode and would surface as
 * a broken prompt rather than a failed upload. See `RECORDING_OPTIONS` in
 * `src/hooks/use-audio-recorder.ts`, which is why we never produce one.
 */

/**
 * Extension → MIME, restricted to what the BFF accepts.
 *
 * `audio/mpeg` for `.mp3` is not a typo — that is the registered type for MPEG
 * layer III, and it is the spelling in the BFF's allowed set.
 */
const EXTENSION_MIME_TYPES: Readonly<Record<string, string>> = {
    m4a: 'audio/mp4',
    mp4: 'audio/mp4',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    webm: 'audio/webm',
    ogg: 'audio/ogg',
};

export type AudioMimeResult =
    | { ok: true; mimeType: string; extension: string }
    | { ok: false; message: string };

/**
 * The lowercased extension of a file URI, with no leading dot.
 *
 * Strips a query string and fragment first: expo-audio's URIs are plain
 * `file://` paths today, but a cache-busted or content:// URI would otherwise
 * yield an extension of `m4a?v=2`.
 */
export function fileExtensionFromUri(uri: string): string {
    const path = uri.split('?')[0].split('#')[0];
    const lastSegment = path.slice(path.lastIndexOf('/') + 1);
    const dot = lastSegment.lastIndexOf('.');
    // `dot <= 0` covers both "no extension" and a dotfile with no extension.
    if (dot <= 0) return '';
    return lastSegment.slice(dot + 1).toLowerCase();
}

/**
 * Resolve the MIME type the BFF should be told about for a recording URI.
 *
 * Returns a result rather than throwing, mirroring the BFF's own
 * `validateAudioFile`, so the caller decides whether an unsupported recording
 * is a toast or a crash.
 */
export function resolveRecordingMimeType(uri: string): AudioMimeResult {
    const extension = fileExtensionFromUri(uri);

    if (extension === '') {
        return {
            ok: false,
            message: 'That recording has no file extension, so its audio format is unknown.',
        };
    }

    const mimeType = EXTENSION_MIME_TYPES[extension];
    if (mimeType === undefined) {
        return {
            ok: false,
            message: `Recordings in .${extension} format can't be published. Try recording again.`,
        };
    }

    return { ok: true, mimeType, extension };
}

/**
 * The filename to send in the multipart body.
 *
 * The BFF forwards `file.name` to Antiphony, and Antiphony content-addresses the
 * bytes — so this is a label, not an identifier. It keeps the real extension so
 * anything downstream sniffing the name agrees with the `Content-Type` we set.
 */
export function recordingFileName(extension: string, stem = 'prompt'): string {
    return `${stem}.${extension}`;
}
