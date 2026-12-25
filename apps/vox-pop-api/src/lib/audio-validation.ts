/**
 * The BFF's audio-upload gate, shared by every route that puts bytes into
 * Antiphony: the authenticated browser upload (`audio-upload.ts`), the
 * anonymous embed-redirect staging upload (`audio-upload-pending.ts`), and the
 * system-auth channel upload (`system-audio-upload.ts` — telephony voicemail,
 * and the Android app after it).
 *
 * Antiphony enforces its own limits; this duplicates them deliberately so we
 * don't stream a doomed 25MB upstream just to have it bounced, and so every
 * client gets the same message regardless of which door it came in.
 *
 * Extracted in Stream 4 F7 C — before that the constants were copied per route,
 * and the copies had already started to drift.
 */

const ALLOWED_AUDIO_TYPES = new Set([
    'audio/m4a',
    'audio/x-m4a',
    'audio/mp4',
    'audio/mpeg',
    'audio/webm',
    'audio/ogg',
    'audio/wav',
]);

/** The largest audio file the BFF will move in either direction (25 MB). */
export const MAX_AUDIO_SIZE = 25 * 1024 * 1024;

/** Said by `validateAudioFile`, and by the routes when the request itself is over the limit. */
export const AUDIO_TOO_LARGE_MESSAGE = 'File too large (max 25MB)';

type AudioValidation = { ok: true; mimeType: string } | { ok: false; message: string };

/**
 * Validate an uploaded audio file's size and MIME type.
 *
 * A `File` with no `type` (some multipart clients omit it) defaults to
 * `audio/mp4` rather than being rejected — that's the shape the mobile/embed
 * recorders produce, and it's the pre-existing behavior of the authenticated
 * route.
 */
export function validateAudioFile(file: File): AudioValidation {
    if (file.size === 0) {
        return { ok: false, message: 'Audio file is empty' };
    }
    if (file.size > MAX_AUDIO_SIZE) {
        return { ok: false, message: AUDIO_TOO_LARGE_MESSAGE };
    }

    // Mirror Antiphony's `normalizeAudioMimeType`: strip parameters such as
    // `;codecs=opus` (standard MediaRecorder output) and lowercase before
    // checking the allowlist. Empty `file.type` defaults to `audio/mp4`.
    const baseType = (file.type || 'audio/mp4').split(';', 1)[0]?.trim().toLowerCase() || 'audio/mp4';
    if (!ALLOWED_AUDIO_TYPES.has(baseType)) {
        return { ok: false, message: `Unsupported audio type: ${baseType}` };
    }

    return { ok: true, mimeType: baseType };
}
