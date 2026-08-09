import {
    resolveVoicemailTarget as resolveTarget,
    voicemailExtensionRows as extensionRows,
    voicemailPromptChoices as promptChoices,
    type ExtensionMap,
    type VoicemailExtensionRow,
    type VoicemailRoutingLike,
    type VoicemailTarget as VoicemailTargetOf,
} from '@vox-pop/shared/types/voicemail';
import { z } from 'zod';
import type { PromptItem } from './prompt-wire';

/**
 * Voicemail routing — the wire shapes, and mobile's binding of the shared rules.
 *
 * Split from `voicemail.ts` for the usual reason: that module imports
 * `apiClient`, which reaches `@react-native-firebase/auth`, and vitest has no
 * React Native transform.
 *
 * The *rules* — what a caller reaches, which prompts may be pinned — moved to
 * `@vox-pop/shared/types/voicemail` when the picker stopped being mobile-only.
 * What stays here is the parsing (a client concern) and the `PromptItem`
 * binding, so the screens keep calling one-argument-shaped helpers rather than
 * naming the generic at every call site.
 */

export const VoicemailRoutingSchema = z.object({
    /** Where an un-targeted voicemail lands. `null` = newest-prompt fallback. */
    defaultPromptId: z.string().nullable(),
    /** Keypad code → prompt id. Empty until the IVR item ships. */
    extensions: z.record(z.string()).default({}),
});
export type VoicemailRouting = z.infer<typeof VoicemailRoutingSchema>;

/**
 * `PUT /users/me/voicemail/default` echoes the new default back.
 *
 * Parsed rather than trusted so the value written into the query cache is the
 * server's answer in the server's shape — the cache is what the readout then
 * renders, and a silent shape drift there would show the wrong greeting.
 */
export const VoicemailDefaultSchema = z.object({
    defaultPromptId: z.string().nullable(),
});

/** The routing shape the shared rules read, satisfied by {@link VoicemailRouting}. */
export type { VoicemailRoutingLike };

/** {@link VoicemailTargetOf} bound to mobile's prompt shape. */
export type VoicemailTarget = VoicemailTargetOf<PromptItem>;

/** See `@vox-pop/shared/types/voicemail`. */
export function resolveVoicemailTarget(
    routing: VoicemailRouting | null | undefined,
    prompts: readonly PromptItem[],
): VoicemailTarget {
    return resolveTarget(routing, prompts);
}

/** See `@vox-pop/shared/types/voicemail`. */
export function voicemailPromptChoices(
    prompts: readonly PromptItem[],
    defaultPromptId: string | null | undefined,
): PromptItem[] {
    return promptChoices(prompts, defaultPromptId);
}

/** See `@vox-pop/shared/types/voicemail`. */
export function voicemailExtensionRows(
    prompts: readonly PromptItem[],
    extensions: ExtensionMap,
): VoicemailExtensionRow<PromptItem>[] {
    return extensionRows(prompts, extensions);
}

/**
 * `PUT /users/me/voicemail/extension` echoes the pairing it just stored.
 *
 * Parsed rather than trusted for the same reason as the default: the echo is
 * what the cached extension map is rebuilt from, and a shape drift there would
 * put the wrong code in front of the user — and eventually in the IVR menu.
 */
export const VoicemailExtensionSchema = z.object({
    promptId: z.string(),
    extension: z.string().nullable(),
});

/**
 * The picker's "no pin" option.
 *
 * `SheetPicker` speaks strings, and the wire value for *unpinned* is `null`, so
 * the two need a sentinel between them. Empty string is safe as one because a
 * prompt id is `min(1)` server-side.
 */
export const FOLLOW_LATEST = '';

/** Sentinel ⇄ wire. */
export function promptIdFromPickerValue(value: string): string | null {
    return value === FOLLOW_LATEST ? null : value;
}
