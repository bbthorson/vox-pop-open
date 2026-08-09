import { z } from 'zod';
import { findLivePrompt, type PromptItem } from './prompt-wire';

/**
 * Voicemail routing — the wire shape and the pure resolution rule.
 *
 * Split from `voicemail.ts` for the usual reason: that module imports
 * `apiClient`, which reaches `@react-native-firebase/auth`, and vitest has no
 * React Native transform. Everything worth testing lives here.
 */

export const VoicemailRoutingSchema = z.object({
    /** Where an un-targeted voicemail lands. `null` = newest-prompt fallback. */
    defaultPromptId: z.string().nullable(),
    /** Keypad code → prompt id. Empty until the IVR item ships. */
    extensions: z.record(z.string()).default({}),
});
export type VoicemailRouting = z.infer<typeof VoicemailRoutingSchema>;

/**
 * What a caller actually reaches, and why.
 *
 * The `why` is the point. "Callers respond to your latest prompt" is the
 * screen's headline claim and it is **false** in two of these four cases, so
 * collapsing them into a prompt-or-nothing would make the screen assert a
 * default instead of reporting state.
 */
export type VoicemailTarget =
    /** A specific prompt is pinned and still exists. */
    | { kind: 'pinned'; prompt: PromptItem }
    /** Nothing pinned — the newest live prompt, which is the normal case. */
    | { kind: 'latest'; prompt: PromptItem }
    /** A prompt was pinned and has since been deleted; callers get the newest live one. */
    | { kind: 'stale-pin'; prompt: PromptItem }
    /** No prompt to reach at all. */
    | { kind: 'none' };

/**
 * Resolve what an un-targeted caller reaches, mirroring the BFF's
 * `GET /system/voicemail/routing` rule: the configured `defaultPromptId`, or —
 * if unset **or no longer resolvable** — the owner's newest live prompt.
 *
 * Re-stating a server rule on the client is normally the wrong move. It is
 * right here because this screen's job is to *describe* that rule's outcome,
 * and the alternative is a second round-trip to a system-auth route this client
 * cannot call. Keeping the fallback identical is what stops the screen from
 * confidently naming a prompt the telephony service would never play.
 */
export function resolveVoicemailTarget(
    routing: VoicemailRouting | null | undefined,
    prompts: readonly PromptItem[],
): VoicemailTarget {
    const pinnedId = routing?.defaultPromptId ?? null;

    if (pinnedId) {
        // Resolved by id regardless of status: archiving a prompt does not
        // delete it, and the server resolves a pin the same way.
        const pinned = prompts.find((p) => p.id === pinnedId);
        if (pinned) return { kind: 'pinned', prompt: pinned };

        const fallback = findLivePrompt(prompts);
        return fallback ? { kind: 'stale-pin', prompt: fallback } : { kind: 'none' };
    }

    const live = findLivePrompt(prompts);
    return live ? { kind: 'latest', prompt: live } : { kind: 'none' };
}
