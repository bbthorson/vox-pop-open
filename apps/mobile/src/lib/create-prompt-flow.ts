import type { BlobRef } from '@vox-pop/shared/types/blob';
import { TIER_REQUIRED } from '@vox-pop/shared/types/features';
import { ApiError } from './api-error';

/**
 * The create-prompt submit machine.
 *
 * Publishing a prompt is two network calls that must not be retried as a unit:
 *
 *   1. `POST /api/v1/audio/upload` — hands the bytes to Antiphony, which
 *      content-addresses them and returns a `BlobRef`. On a phone this is the
 *      slow, expensive, cellular-data half.
 *   2. `POST /api/v1/prompts` — writes the post that embeds that ref.
 *
 * If (2) fails, re-running (1) would re-upload megabytes that Antiphony already
 * has, on the connection that just proved unreliable. So the ref is held in
 * state and `SUBMIT` resumes at whichever step is actually outstanding. That is
 * the whole reason this is a machine and not a `try/catch` in a component.
 *
 * The second half of the same idea is `idempotencyKey`. It is minted once per
 * draft and reused across every retry, which is what makes retrying (2) safe
 * after an ambiguous failure — a request that timed out on the wire may well
 * have created the post, and the BFF returns the cached response for a repeated
 * key rather than creating a second prompt (`lib/idempotency.ts`). A rejected
 * request releases the key server-side, so editing the title and retrying still
 * works.
 *
 * **Pure on purpose.** No `apiClient`, no `expo-*`, no React — that is what lets
 * the retry rules be covered by the vitest suite, which cannot import any of
 * those (`vitest.config.ts`). The effects live in `hooks/use-create-prompt.ts`.
 */

/** Web enforces the same floor in `use-prompt-creation.ts`. */
export const MIN_TITLE_LENGTH = 3;
/** Matches the title `maxLength` on web's `CreatePromptForm`. */
export const MAX_TITLE_LENGTH = 80;
/** Matches the description `maxLength` on web's `CreatePromptForm`. */
export const MAX_DESCRIPTION_LENGTH = 200;

export type CreatePromptStage = 'idle' | 'uploading' | 'creating' | 'done';

export interface CreatePromptState {
    stage: CreatePromptStage;
    /**
     * The ref returned by a COMPLETED upload. Non-null means step 1 is done and
     * a retry must skip it. Cleared only by `RESET`.
     */
    blob: BlobRef | null;
    /** Stable for the life of one draft. See the module comment. */
    idempotencyKey: string;
    /** User-facing text for the last failure, or null. */
    error: string | null;
    /** Set once the server confirms the write. Terminal. */
    postId: string | null;
    /** How many times `SUBMIT` has been accepted. Surfaced as "Try again". */
    attempts: number;
}

export type CreatePromptAction =
    | { type: 'SUBMIT' }
    | { type: 'UPLOADED'; blob: BlobRef }
    | { type: 'CREATED'; postId: string }
    | { type: 'FAILED'; message: string }
    | { type: 'RESET'; idempotencyKey: string };

export function initialCreatePromptState(idempotencyKey: string): CreatePromptState {
    return {
        stage: 'idle',
        blob: null,
        idempotencyKey,
        error: null,
        postId: null,
        attempts: 0,
    };
}

/** In flight — the submit button is busy and the screen must not be dismissed. */
export function isSubmitting(state: CreatePromptState): boolean {
    return state.stage === 'uploading' || state.stage === 'creating';
}

/**
 * Whether the next `SUBMIT` has to upload.
 *
 * The hook reads this to decide which effect to run; it is not derived from
 * `stage`, because `stage` is where we ARE and this is what is MISSING.
 */
export function needsUpload(state: CreatePromptState): boolean {
    return state.blob === null;
}

export function createPromptReducer(
    state: CreatePromptState,
    action: CreatePromptAction,
): CreatePromptState {
    switch (action.type) {
        case 'SUBMIT':
            // Guard the double-tap and the tap-after-success. Without this a
            // second press during `uploading` starts a parallel upload, and a
            // press after `done` re-POSTs a prompt that already exists.
            if (isSubmitting(state) || state.stage === 'done') return state;
            return {
                ...state,
                // Resume at the outstanding step. This is the retry rule.
                stage: needsUpload(state) ? 'uploading' : 'creating',
                error: null,
                attempts: state.attempts + 1,
            };

        case 'UPLOADED':
            // Ignore a late resolution from an attempt the user already
            // abandoned — otherwise a slow upload finishing after a discard
            // walks the machine back into `creating` with no recording behind it.
            if (state.stage !== 'uploading') return state;
            return { ...state, stage: 'creating', blob: action.blob };

        case 'CREATED':
            if (state.stage !== 'creating') return state;
            return { ...state, stage: 'done', postId: action.postId, error: null };

        case 'FAILED':
            // `done` is terminal: the post exists, so a stray rejection from a
            // cleanup path must not present the screen as failed.
            if (state.stage === 'done') return state;
            // Note `blob` survives. That is the point — the next SUBMIT resumes
            // at `creating` if the upload had already landed.
            return { ...state, stage: 'idle', error: action.message };

        case 'RESET':
            return initialCreatePromptState(action.idempotencyKey);

        default:
            return state;
    }
}

/**
 * Whether the draft is publishable, matching web's `canSubmit`.
 *
 * No plan limit is checked here, and deliberately none is named: gating is
 * server-side by design (`docs/feature-gates.md`) and the client ships ungated.
 * `describeCreatePromptError` is where the server's rejection — a prompt cap, a
 * paid-number requirement, whatever eventually lands — becomes something a
 * person can read.
 */
export function canSubmitPrompt(input: {
    hasRecording: boolean;
    title: string;
    state: CreatePromptState;
}): boolean {
    return (
        input.hasRecording &&
        input.title.trim().length >= MIN_TITLE_LENGTH &&
        !isSubmitting(input.state) &&
        input.state.stage !== 'done'
    );
}

/**
 * Turn a thrown error into something worth reading.
 *
 * Two rules run this function:
 *
 * 1. **Prefer the server's own message.** The BFF writes specific prose into
 *    `error.message` and `api-client.ts` already surfaces it verbatim. The
 *    unbuilt free-tier gate is the case that matters most: when
 *    `POST /api/v1/prompts` starts returning 403 for a second live prompt, its
 *    upsell copy reaches the user through this branch with no client change.
 *    Overwriting it with "Couldn't publish" would be a downgrade.
 * 2. **Always say the recording is safe.** The draft is on the phone
 *    (`services/prompt-draft.ts`) until the post is confirmed, and a person
 *    staring at a failure has no way to know that. Losing a recording is the
 *    worst outcome in this flow, so every message says it did not happen.
 */
export function describeCreatePromptError(error: unknown, phase: 'upload' | 'create'): string {
    const kept = 'Your recording is saved on this phone.';

    if (error instanceof ApiError) {
        const serverMessage = error.message.trim();
        // A generic transport message ("Request failed: 502") carries no more
        // information than the status does, so it is not worth quoting.
        const isSpecific = serverMessage !== '' && !/^Request failed: \d+$/.test(serverMessage);

        switch (error.status) {
            case 401:
                return `Your session expired. Sign in again to publish this prompt. ${kept}`;
            case 403:
                // The free-tier gate's landing spot. Quote it, don't paraphrase.
                return isSpecific ? `${serverMessage} ${kept}` : `You can't publish this prompt right now. ${kept}`;
            case 409:
                // The idempotency key is still in flight from a prior attempt.
                return 'This prompt is already being published. Give it a moment, then check your prompts.';
            case 429:
                return isSpecific
                    ? `${serverMessage} Wait a few minutes and try again. ${kept}`
                    : `You've published a lot recently. Wait a few minutes and try again. ${kept}`;
            case 400:
                // Size and audio-type rejections land here with real prose.
                return isSpecific ? `${serverMessage} ${kept}` : `That recording was rejected. ${kept}`;
            default:
                if (error.status >= 500) {
                    return phase === 'upload'
                        ? `Vox Pop couldn't reach the audio service. ${kept} Try again.`
                        : `Your audio uploaded, but publishing failed. ${kept} Try again — it won't re-upload.`;
                }
                return isSpecific ? `${serverMessage} ${kept}` : `Publishing failed. ${kept} Try again.`;
        }
    }

    // No status at all — a DNS failure, an aeroplane-mode fetch, a timeout.
    return `No connection. ${kept} Try again when you're back online.`;
}

/**
 * Whether a failed publish was the noise-removal gate turning it away.
 *
 * `POST /prompts` answers a free account that asked for `processing.denoise`
 * with a 403 `TIER_REQUIRED` (`audio.voice-isolation`). The toggle is only
 * offered to Creator Pro, so this is the stale-tier case: the plan changed, or
 * the profile read was old. Branches on `code`, never on the message — the
 * same rule apps/web's `use-prompt-creation.ts` follows.
 *
 * Nothing was created, and the request released its idempotency key, so the
 * same draft can publish again without noise removal and keep its upload.
 */
export function isDenoiseRefusal(error: unknown): boolean {
    return error instanceof ApiError && error.status === 403 && error.code === TIER_REQUIRED;
}

/**
 * What the screen says after {@link isDenoiseRefusal}. Not a failure in the
 * usual sense, so it names the way forward rather than quoting the server: the
 * upsell renders where the switch was, and pressing the button again publishes.
 */
export const DENOISE_REFUSED_MESSAGE =
    "Noise removal needs Creator Pro, so this prompt wasn't published yet. Publish again to post it without noise removal. Your recording is saved on this phone.";
