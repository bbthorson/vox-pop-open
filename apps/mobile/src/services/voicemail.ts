import { apiClient } from '@/lib/api-client';
import { VoicemailRoutingSchema, type VoicemailRouting } from './voicemail-wire';

/**
 * Voicemail routing — what a caller reaching the inbox by phone responds to.
 *
 * `GET /api/v1/users/me/voicemail` on the BFF. Read-only here: pinning a
 * specific prompt is the `voicemail-pick-prompt` item, still `comingSoon: true`
 * in the settings registry, and its writes are `PUT /voicemail/default` and
 * `PUT /voicemail/extension`.
 *
 * Reading it matters even while the write path is unbuilt — see
 * `resolveVoicemailTarget` in `voicemail-wire.ts` for what the screen would
 * otherwise be guessing at.
 */
export async function fetchVoicemailRouting(): Promise<VoicemailRouting> {
    const data = await apiClient.getData<unknown>('/users/me/voicemail');
    return VoicemailRoutingSchema.parse(data);
}

export type { VoicemailRouting };
