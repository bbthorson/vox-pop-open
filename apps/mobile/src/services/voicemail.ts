import { apiClient } from '@/lib/api-client';
import {
    VoicemailDefaultSchema,
    VoicemailExtensionSchema,
    VoicemailRoutingSchema,
    type VoicemailRouting,
} from './voicemail-wire';

/**
 * Voicemail routing — what a caller reaching the inbox by phone responds to.
 *
 * All three of the BFF's voicemail routes:
 *
 *   GET /api/v1/users/me/voicemail            — the current binding
 *   PUT /api/v1/users/me/voicemail/default    — pin a prompt, or clear the pin
 *   PUT /api/v1/users/me/voicemail/extension  — give a prompt a keypad code
 */
export async function fetchVoicemailRouting(): Promise<VoicemailRouting> {
    const data = await apiClient.getData<unknown>('/users/me/voicemail');
    return VoicemailRoutingSchema.parse(data);
}

/**
 * Pin the prompt that greets callers, or pass `null` to follow the newest live
 * prompt again.
 *
 * The server answers 403/404 for a prompt the viewer does not own and 400 for
 * an id that names a reply. None of those are reachable from this screen — the
 * options come from the viewer's own prompt list — so they surface as the
 * error message rather than as bespoke handling.
 */
export async function setDefaultVoicemailPrompt(promptId: string | null): Promise<string | null> {
    const data = await apiClient.putData<unknown>('/users/me/voicemail/default', { promptId });
    return VoicemailDefaultSchema.parse(data).defaultPromptId;
}

/**
 * Give `promptId` a keypad code callers can dial, or clear it with `null`.
 *
 * The server treats a reassignment as a *move* — a prompt answers to at most
 * one code — so the echo is the whole truth about this prompt, and the caller
 * rebuilds its cached map with `applyExtensionChange` rather than merging.
 *
 * 409 means the code belongs to another prompt. The editor predicts that with
 * `validateExtension`, but a write from the other client between render and
 * save can still lose the race, so the message is surfaced as-is.
 */
export async function setPromptExtension(
    promptId: string,
    extension: string | null,
): Promise<{ promptId: string; extension: string | null }> {
    const data = await apiClient.putData<unknown>('/users/me/voicemail/extension', {
        promptId,
        extension,
    });
    return VoicemailExtensionSchema.parse(data);
}

export type { VoicemailRouting };
