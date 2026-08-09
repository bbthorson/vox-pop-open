import AsyncStorage from '@react-native-async-storage/async-storage';
import {
    parsePromptDraft,
    PROMPT_DRAFT_STORAGE_KEY,
    serializePromptDraft,
    type PromptDraft,
} from '@/lib/prompt-draft';

/**
 * Persistence for the one unpublished prompt recording.
 *
 * Backed by AsyncStorage rather than the SQLite core: this is a single
 * key-value pair with no queries, no sync, and no history — a table plus a
 * migration would be more machinery than the fact deserves. It is also the same
 * reasoning `prompt-wire.ts` gives for prompts having no table at all.
 *
 * **The invariant this file exists to hold: the draft is erased only after the
 * server confirms the post.** Every failure path leaves it in place. See
 * `lib/prompt-draft.ts` for what is stored and why.
 *
 * Reads never throw. A storage failure while restoring means "no draft", which
 * is recoverable; a storage failure that stopped the create screen from opening
 * would not be.
 */

/** The stored draft, or null if there isn't a usable one. */
export async function loadPromptDraft(now: number = Date.now()): Promise<PromptDraft | null> {
    try {
        const raw = await AsyncStorage.getItem(PROMPT_DRAFT_STORAGE_KEY);
        return parsePromptDraft(raw, now);
    } catch {
        return null;
    }
}

/**
 * Write the draft.
 *
 * Also non-throwing: a failed save costs the crash-recovery copy, but the
 * recording is still in memory on the screen the user is looking at, so raising
 * here would break a working flow to report the loss of a safety net.
 */
export async function savePromptDraft(draft: PromptDraft): Promise<void> {
    try {
        await AsyncStorage.setItem(PROMPT_DRAFT_STORAGE_KEY, serializePromptDraft(draft));
    } catch {
        // Intentionally swallowed — see above.
    }
}

/**
 * Erase the draft. Called on a confirmed publish, and on an explicit discard.
 *
 * The recorded file itself is left in the app cache. Deleting it would need
 * `expo-file-system`, which is not a dependency here, and adding a native module
 * for a housekeeping nicety is not worth a prebuild — Android reclaims the cache
 * directory on its own.
 */
export async function clearPromptDraft(): Promise<void> {
    try {
        await AsyncStorage.removeItem(PROMPT_DRAFT_STORAGE_KEY);
    } catch {
        // Intentionally swallowed — see above.
    }
}
