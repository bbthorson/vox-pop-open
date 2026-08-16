import { MAX_EXTENSIONS } from '@vox-pop/shared/types/voicemail';

/**
 * The voicemail-routing contract shared by the Firebase and Postgres bindings
 * (`specs/future/cloudflare-migration.md` § 6, Wave 1).
 *
 * ## Why the errors moved here, and why it is not cosmetic
 *
 * `voicemail-config.ts` distinguishes a 409 from a 400 with `instanceof`. If
 * each binding declared its own `ExtensionTakenError`, the class the route
 * checks against and the class the active binding throws would be two different
 * classes, `instanceof` would be false, and a taken extension would surface as
 * a 500. The failure would appear only under whichever binding the route did
 * *not* import from — that is, only after the cutover, and only on an error
 * path.
 *
 * One definition, imported by both. This is the kind of thing a port is for.
 */

/** The routing state for one owner. */
export interface VoicemailRouting {
    /** The post a caller reaches by default. Undefined = fall back to the newest prompt. */
    defaultPromptId?: string;
    /** `digits → postId`. Digits are the keypad code the caller enters. */
    extensions: Record<string, string>;
}

/**
 * The requested extension already addresses a *different* prompt.
 *
 * Surfaced as a 409 rather than silently stealing another prompt's code.
 * Re-assigning an extension to the prompt that already holds it is not this —
 * that is a no-op and succeeds.
 */
export class ExtensionTakenError extends Error {
    constructor(extension: string) {
        super(`Extension ${extension} is already assigned to another prompt`);
        this.name = 'ExtensionTakenError';
    }
}

/** The owner is at `MAX_EXTENSIONS` and this write would add one more. */
export class TooManyExtensionsError extends Error {
    constructor() {
        super(`Cannot assign more than ${MAX_EXTENSIONS} extensions`);
        this.name = 'TooManyExtensionsError';
    }
}
