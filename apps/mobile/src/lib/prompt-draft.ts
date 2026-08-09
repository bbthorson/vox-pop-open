import { z } from 'zod';

/**
 * The on-disk shape of an unpublished prompt recording.
 *
 * **Why this exists at all.** `expo-audio` writes the recording into the app's
 * cache directory and hands back a `file://` URI — the bytes outlive the
 * process, but the URI does not. If the create screen is dismissed, the app is
 * backgrounded and evicted, or the phone dies mid-upload, the recording is still
 * sitting on disk with nothing pointing at it. Losing a recording is the worst
 * outcome in this flow, so the pointer is written down the moment recording
 * stops and erased only when the server confirms the post.
 *
 * The `idempotencyKey` travels with the draft rather than being re-minted on
 * restore, so resuming a draft after a crash still cannot publish a second copy
 * of a post the previous run may have already created.
 *
 * Pure by design — the AsyncStorage half is `services/prompt-draft.ts`. Parsing
 * is the part with rules worth testing, and the vitest suite here cannot import
 * a native module.
 */

export const PROMPT_DRAFT_STORAGE_KEY = 'voxpop.prompt-draft.v1';

/**
 * How long a draft is worth restoring.
 *
 * The cache directory is reclaimable by Android at any time, so an old draft
 * increasingly points at a file that is no longer there. Restoring a dead URI is
 * worse than a clean slate: the screen looks like it has a recording, and the
 * failure only surfaces at upload. A week is long enough to cover "I'll finish
 * this tomorrow" and short enough that eviction is unlikely.
 */
export const PROMPT_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const PromptDraftSchema = z.object({
    /** `file://` URI of the recording in the app cache. */
    uri: z.string().min(1),
    durationMs: z.number().int().min(0),
    title: z.string().default(''),
    description: z.string().default(''),
    /** Minted once per draft; reused across retries and across restores. */
    idempotencyKey: z.string().min(1),
    /** Epoch ms, for the TTL above. */
    createdAt: z.number().int().nonnegative(),
});

export type PromptDraft = z.infer<typeof PromptDraftSchema>;

export function serializePromptDraft(draft: PromptDraft): string {
    return JSON.stringify(draft);
}

/**
 * Parse a stored draft, or return null.
 *
 * Null covers every reason not to restore — absent, unparseable JSON, a shape
 * from an older build, expired. All of them mean the same thing to the caller
 * ("start fresh"), and none of them should throw: a corrupt draft must not be
 * able to keep the create screen from opening.
 */
export function parsePromptDraft(raw: string | null | undefined, now: number): PromptDraft | null {
    if (raw == null || raw === '') return null;

    let json: unknown;
    try {
        json = JSON.parse(raw);
    } catch {
        return null;
    }

    const parsed = PromptDraftSchema.safeParse(json);
    if (!parsed.success) return null;

    if (now - parsed.data.createdAt > PROMPT_DRAFT_TTL_MS) return null;
    return parsed.data;
}
