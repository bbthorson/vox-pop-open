import { Hono } from 'hono';
import { z } from 'zod';
import { requireSystemAuth } from '../../../middleware/system-auth.js';
import { uploadBlobToAntiphony } from '../../../lib/antiphony-client.js';
import { readParentPostIdField, resolveReplyUploadTarget } from '../../../lib/reply-space.js';
import { AUDIO_TOO_LARGE_MESSAGE, MAX_AUDIO_SIZE, validateAudioFile } from '../../../lib/audio-validation.js';
import { readUploadForm } from '../../../lib/upload-form.js';
import { errorEnvelope, narrowUpstreamStatus } from '../../../lib/error-envelope.js';

/**
 * `POST /api/v1/system/audio/upload` — audio upload for a caller who can hold
 * no user session bearer (Stream 4 F7 C). Multipart: `file` + `authorUid`, and
 * `parentPostId` for a reply's audio, which stores it in the prompt's reply
 * space (see `audio-upload.ts` for why that has to happen at upload).
 *
 *   → { success: true, data: { blob: { $type:'blob', ref:{ $link:<cid> }, … } } }
 *
 * The system-auth twin of `audio-upload.ts`: same gate, same broker-to-Antiphony
 * hop, same blob-ref response. The only difference is where the acting actor
 * comes from — the caller asserts it as `authorUid` (having resolved it
 * out-of-band, e.g. telephony turning the inbound phone number into a uid via
 * `POST /system/users/by-phone`) instead of it coming from a verified session.
 *
 * ## Why the bytes come to us rather than us fetching a URL
 *
 * The obvious shortcut is to let the caller hand over a provider recording URL
 * and have the BFF fetch it. We deliberately don't:
 *
 *   - it would put an authenticated fetch-any-URL primitive inside the BFF
 *     (an SSRF-shaped capability, guarded only by an allowlist we'd have to
 *     keep correct forever), and
 *   - it would move Twilio's credentials out of the one service that has any
 *     business holding them, and
 *   - it doesn't generalize. The planned Android voicemail app *has bytes*. It
 *     has no URL anyone else could fetch. A bytes-in contract serves both
 *     callers; a URL-in contract serves only the one that happens to be Twilio.
 *
 * So the channel does the provider-specific fetch (where the provider creds
 * already live) and posts the bytes here.
 */

const AuthorUidSchema = z.string().min(1).max(128).regex(/^[^/]+$/, 'authorUid must not contain slashes');

const app = new Hono();

// No IP-keyed rateLimit here: server-to-server calls from apps/telephony share
// one Worker egress IP, and telephony rate-limits per caller at its own edge.
app.post('/', requireSystemAuth({ callers: ['telephony'] }), async (c) => {
    const received = await readUploadForm(c, MAX_AUDIO_SIZE);
    if (!received.ok) {
        if (received.reason === 'too-large') return c.json(errorEnvelope(c, AUDIO_TOO_LARGE_MESSAGE), 400);
        return c.json(errorEnvelope(c, 'Expected multipart/form-data'), 400);
    }
    const formData = received.form;

    const parsedUid = AuthorUidSchema.safeParse(formData.get('authorUid'));
    if (!parsedUid.success) {
        return c.json(errorEnvelope(c, 'Missing or invalid "authorUid" field'), 400);
    }

    const file = formData.get('file');
    if (!file || !(file instanceof File)) {
        return c.json(errorEnvelope(c, 'Missing "file" field'), 400);
    }

    const valid = validateAudioFile(file);
    if (!valid.ok) {
        return c.json(errorEnvelope(c, valid.message), 400);
    }

    const parentPostId = readParentPostIdField(formData);
    if (!parentPostId.ok) {
        return c.json(errorEnvelope(c, 'Invalid "parentPostId" field'), 400);
    }
    let uploadTarget: Awaited<ReturnType<typeof resolveReplyUploadTarget>> = null;
    if (parentPostId.value) {
        uploadTarget = await resolveReplyUploadTarget(c, parentPostId.value, parsedUid.data);
        if (!uploadTarget) {
            return c.json(errorEnvelope(c, 'Reply space unavailable'), 502);
        }
    }

    const result = await uploadBlobToAntiphony(c, {
        file,
        filename: file.name || 'audio',
        actingActor: parsedUid.data,
        contentType: valid.mimeType,
        ...(uploadTarget?.kind === 'hosted' ? { space: uploadTarget.space } : {}),
        ...(uploadTarget?.kind === 'remote' ? { remoteSpace: uploadTarget.remoteSpace } : {}),
    });

    if (!result.ok || !result.data) {
        return c.json(
            result.errorBody ?? errorEnvelope(c, 'Audio upload failed'),
            narrowUpstreamStatus(result.status, [400, 401, 503] as const),
        );
    }

    return c.json({ success: true as const, data: { blob: result.data.blob } }, 200);
});

export { app as systemAudioUploadRoute };
