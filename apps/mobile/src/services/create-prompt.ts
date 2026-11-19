import type { BlobRef } from '@vox-pop/shared/types/blob';
import { apiClient } from '@/lib/api-client';
import { ApiError } from '@/lib/api-error';

/**
 * Create-prompt writes.
 *
 * The upload half lives in `lib/upload-audio.ts`; this is step 2 — the post that
 * embeds the ref the upload returned. They are separate modules because they are
 * separately retryable (see `lib/create-prompt-flow.ts`).
 *
 * The wire body is Antiphony's `CreateAudioPostRequest`, unchanged from what
 * apps/web sends: `title` is the prompt's title, `description` is the post's
 * `text`, and the audio rides as a `dev.antiphony.embed.audio`. A prompt is a
 * thread root, so there is deliberately no `reply` — the BFF rejects a body
 * carrying one with a 400.
 */

export interface CreatePromptInput {
    title: string;
    description: string;
    blob: BlobRef;
    /** Duration from the recorder, in ms. Omitted when the recorder didn't report one. */
    durationMs?: number | null;
    /**
     * Stable across retries of the same draft. The BFF returns the cached
     * response for a repeated key rather than creating a second post, which is
     * what makes retrying an ambiguous failure safe.
     */
    idempotencyKey: string;
    /**
     * Ask Antiphony to strip background noise (`audio.voice-isolation`,
     * Creator Pro). The BFF refuses it for a free account with a 403
     * `TIER_REQUIRED`; the toggle that sets this is copy, not the gate.
     */
    denoise?: boolean;
}

/**
 * `POST /api/v1/prompts`. Returns the new post's id.
 *
 * Typed as optional on the wire so a misbehaving response (envelope present,
 * payload malformed) surfaces as an error the user can act on rather than
 * navigating them to a prompt id of `undefined` — the same guard apps/web keeps
 * in `use-prompt-creation.ts`.
 */
export async function createPrompt(input: CreatePromptInput): Promise<string> {
    const { postId } = await apiClient.postData<{ postId?: string }>(
        '/prompts',
        {
            title: input.title,
            text: input.description,
            embed: {
                $type: 'dev.antiphony.embed.audio' as const,
                audio: input.blob,
                // Sent when the recorder measured it, so the prompt list and the
                // player can show a total before the audio loads. Antiphony's
                // enrichment pipeline is still the authority — it recomputes
                // duration and waveform from the bytes it stored.
                ...(input.durationMs != null && input.durationMs > 0
                    ? { durationMs: Math.round(input.durationMs) }
                    : {}),
            },
            // Only sent when asked for, exactly as apps/web sends it — an
            // explicit `false` would be a no-op the server still has to parse.
            ...(input.denoise ? { processing: { denoise: true } } : {}),
        },
        { 'Idempotency-Key': input.idempotencyKey },
    );

    if (!postId) {
        throw new ApiError('The server accepted the prompt but returned no id.', 502);
    }
    return postId;
}
