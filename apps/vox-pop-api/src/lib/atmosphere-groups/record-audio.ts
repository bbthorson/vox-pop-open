import type { OAuthSession } from '@bbthorson/atproto-cf-auth/server';
import type { Context } from 'hono';
import { AudioEmbedSchema } from 'shared/types/audio';
import { fetchAntiphonyAudio } from '../antiphony-client.js';
import { MAX_AUDIO_SIZE } from '../audio-validation.js';
import { uploadGroupBlob, type GroupHostResult } from './client.js';

/**
 * Put a record's audio on the group host before the record that names it.
 *
 * A listener's audio is uploaded to Antiphony, and a host refuses a record
 * whose blob wasn't uploaded to its own account. So the BFF reads the bytes
 * back from Antiphony by CID and uploads them; both sides name a blob by the
 * hash of its bytes, so the record's reference holds for either.
 *
 * Safe to repeat: the same bytes are the same blob. The host drops an upload no
 * record takes within a day, so a queued write uploads again on each attempt.
 */
export async function uploadRecordAudio(input: {
    c: Context | null;
    session: OAuthSession;
    orgId: string;
    /** The record's `embed`. */
    embed: unknown;
    /** Whose request this is; Antiphony rate-limits reads per actor. */
    actingActor: string;
}): Promise<GroupHostResult<void>> {
    const fail = (status: number, error: string, message: string): GroupHostResult<void> => ({
        ok: false,
        status,
        error,
        message,
        sessionBroken: false,
    });

    const embed = AudioEmbedSchema.safeParse(input.embed);
    if (!embed.success) return fail(422, 'NoAudio', 'The record has no audio');
    const { ref, mimeType } = embed.data.audio;

    const audio = await fetchAntiphonyAudio(
        input.c,
        { blobPath: ref.$link, cid: ref.$link },
        { actingActor: input.actingActor, maxBytes: MAX_AUDIO_SIZE },
    );
    if (!audio.ok) return fail(audio.status, audio.code, audio.message);

    let bytes: ArrayBuffer;
    try {
        bytes = await new Response(audio.body).arrayBuffer();
    } catch (err) {
        return fail(502, 'AudioReadFailed', err instanceof Error ? err.message : 'Could not read the audio');
    }

    return uploadGroupBlob({ session: input.session, orgId: input.orgId, bytes, mimeType, cid: ref.$link });
}
