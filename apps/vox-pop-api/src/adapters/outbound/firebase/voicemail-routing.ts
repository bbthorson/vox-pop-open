import { MAX_EXTENSIONS } from '@vox-pop/shared/types/voicemail';
import { getAdminDb, getAdmin } from '../../../lib/firebase-admin.js';

/**
 * Vox Pop app-state for **voicemail routing**, keyed by user —
 * `user_app_state/{uid}.voicemail` (Stream 4 F7 C).
 *
 * This is the "which prompt does a voicemail land on?" policy, and it is
 * app-layer by construction: Antiphony knows about posts, not about phone
 * extensions or which of your posts is the one a stranger reaches by default.
 *
 * Two knobs, both owner-configured:
 *
 *   - `defaultPromptId` — where a caller who dials nothing ends up. This
 *     replaces the legacy `inbox_<uid>` seeded prompt, which no longer exists:
 *     A2 stopped seeding it, and BFF prompts are Antiphony posts, so a legacy
 *     `prompts/` doc would be invisible to every read path. Unset falls back to
 *     the user's most recent live prompt (resolved in `system-voicemail.ts`),
 *     so voicemail works before anyone touches a settings screen.
 *
 *   - `extensions` — a `digits → postId` map, so a caller who knows the
 *     extension can answer one specific prompt ("press 101 to answer …").
 *
 * ## Why one user doc instead of a field on `prompt_app_state`
 *
 * The obvious alternative — `prompt_app_state/{postId}.extension` — needs a
 * reverse query (`where ownerUid == … and extension == …`) plus a composite
 * index just to answer the one question the IVR asks on every call, and it
 * can't enforce "one extension, one prompt" without a transaction. Holding the
 * map on the owner's doc makes the lookup a single point read, makes
 * per-owner uniqueness fall out of the map key, and lets the IVR fetch the
 * whole menu (default + every extension) in ONE Firestore round trip. The
 * inverse question ("what's this prompt's extension?"), which only the
 * dashboard asks, is a cheap invert of the same map.
 */

interface VoicemailRouting {
    /** The post a caller reaches by default. Undefined = fall back to the newest prompt. */
    defaultPromptId?: string;
    /** `digits → postId`. Digits are the keypad code the caller enters. */
    extensions: Record<string, string>;
}

/**
 * The extension format and cap now live in `@vox-pop/shared/types/voicemail`,
 * because both settings clients need them to validate a code as it is typed.
 *
 * This module stays the ENFORCING half — a client check is a courtesy, and the
 * transaction below is what actually holds the invariants — but there is one
 * definition of what "a valid extension" means rather than three.
 */
export { EXTENSION_PATTERN } from '@vox-pop/shared/types/voicemail';

function userAppStateCollection() {
    return getAdminDb().collection('user_app_state');
}

export async function getVoicemailRouting(uid: string): Promise<VoicemailRouting> {
    const snap = await userAppStateCollection().doc(uid).get();
    const voicemail = snap.data()?.voicemail as VoicemailRouting | undefined;
    return {
        defaultPromptId: voicemail?.defaultPromptId,
        extensions: voicemail?.extensions ?? {},
    };
}

/**
 * Point (or unpoint) the default voicemail target. Passing null clears it,
 * which reverts to the newest-prompt fallback rather than disabling voicemail —
 * there is no "reject all calls" state here, that's screening's job.
 */
export async function setDefaultPrompt(uid: string, postId: string | null): Promise<void> {
    const admin = getAdmin();
    await userAppStateCollection()
        .doc(uid)
        .set(
            {
                voicemail: {
                    defaultPromptId: postId ?? admin.firestore.FieldValue.delete(),
                },
            },
            { merge: true },
        );
}

/**
 * Assign `extension` to `postId` (or clear this prompt's extension with null).
 *
 * Runs in a transaction because both invariants it maintains are read-modify-
 * write on the same map: an extension addresses exactly one prompt, and a
 * prompt answers to at most one extension (so re-assigning a prompt to a new
 * extension has to drop its old key, not leave a second one dangling).
 *
 * Throws `ExtensionTakenError` when the extension already points at a
 * *different* prompt — the caller surfaces that as a 409 rather than silently
 * stealing another prompt's code.
 */
export class ExtensionTakenError extends Error {
    constructor(extension: string) {
        super(`Extension ${extension} is already assigned to another prompt`);
        this.name = 'ExtensionTakenError';
    }
}

export class TooManyExtensionsError extends Error {
    constructor() {
        super(`Cannot assign more than ${MAX_EXTENSIONS} extensions`);
        this.name = 'TooManyExtensionsError';
    }
}

export async function setPromptExtension(
    uid: string,
    postId: string,
    extension: string | null,
): Promise<void> {
    const db = getAdminDb();
    const ref = userAppStateCollection().doc(uid);

    await db.runTransaction(async (t) => {
        const snap = await t.get(ref);
        const current = (snap.data()?.voicemail as VoicemailRouting | undefined)?.extensions ?? {};

        if (extension && current[extension] && current[extension] !== postId) {
            throw new ExtensionTakenError(extension);
        }

        // Drop whatever key this prompt currently answers to — a prompt has at
        // most one extension, so an update is a move, not an addition.
        const next: Record<string, string> = Object.fromEntries(
            Object.entries(current).filter(([, id]) => id !== postId),
        );
        if (extension) {
            if (Object.keys(next).length >= MAX_EXTENSIONS) {
                throw new TooManyExtensionsError();
            }
            next[extension] = postId;
        }

        // `mergeFields`, NOT `merge: true`. A plain merge DEEP-merges maps, so a
        // key we just dropped from `next` would survive in the stored doc — the
        // move above would silently become an addition. `mergeFields` replaces
        // the value at `voicemail.extensions` wholesale while leaving
        // `voicemail.defaultPromptId` (and the rest of the doc) untouched.
        t.set(ref, { voicemail: { extensions: next } }, { mergeFields: ['voicemail.extensions'] });
    });
}
