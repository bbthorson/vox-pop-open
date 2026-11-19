import { apiClient } from '@/lib/api-client';
import {
    PromptListSchema,
    TranscribeResponseSchema,
    toPromptItems,
    type PromptItem,
    type TranscriptStatus,
} from './prompt-wire';

/**
 * Prompts service — the owner's own audio prompts.
 *
 * A prompt is the question a caller hears: the § 2 pipeline plays the owner's
 * live prompt as the voicemail greeting, and the caller's message lands as a
 * reply post on it. So this is not a "creator dashboard" feature bolted onto
 * mobile — it is the other half of the inbox, and the two are the same object
 * graph seen from opposite ends.
 *
 * Network-only (no SQLite table) — see the note in `prompt-wire.ts`.
 */

/** How many prompts one page pulls. The BFF caps this at 100 (default 20). */
const PAGE_SIZE = 50;

/** The viewer's own prompts, newest first, including archived ones. */
export async function listPrompts(): Promise<PromptItem[]> {
    const raw = await apiClient.getData<unknown>(`/prompts?limit=${PAGE_SIZE}`);
    // Validate at the boundary — a wire change should fail here, loudly, not
    // as an undefined three components deep.
    const list = PromptListSchema.parse(raw);
    return toPromptItems(list.items);
}

/**
 * Archive or restore a prompt.
 *
 * `status` is app-layer lifecycle held by the BFF; the Antiphony record is
 * never touched, so this is reversible and does not rewrite protocol history.
 */
export async function setPromptStatus(
    promptId: string,
    status: 'live' | 'archived',
): Promise<void> {
    await apiClient.patch(`/prompts/${encodeURIComponent(promptId)}/status`, { status });
}

/**
 * Ask Antiphony (through the BFF) to transcribe one of the viewer's own
 * prompts, so the public page can caption it.
 *
 * Author-only and idempotent: a prompt already `pending` or `ready` answers
 * with that status and starts nothing. The BFF asks for the transcribe stage
 * alone, never trim, so a link already shared keeps playing the same audio.
 * A prompt with no audio is a 404 `NO_AUDIO`.
 */
export async function requestTranscript(promptId: string): Promise<TranscriptStatus> {
    const raw = await apiClient.postData<unknown>(`/prompts/${encodeURIComponent(promptId)}/transcribe`);
    return TranscribeResponseSchema.parse(raw).transcriptStatus;
}
