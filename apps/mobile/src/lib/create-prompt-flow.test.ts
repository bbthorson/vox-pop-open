import { describe, it, expect } from 'vitest';
import type { BlobRef } from '@vox-pop/shared/types/blob';
import { ApiError } from './api-error';
import {
    canSubmitPrompt,
    createPromptReducer,
    DENOISE_REFUSED_MESSAGE,
    isDenoiseRefusal,
    describeCreatePromptError,
    initialCreatePromptState,
    isSubmitting,
    needsUpload,
    type CreatePromptState,
} from './create-prompt-flow';

const BLOB: BlobRef = {
    $type: 'blob',
    ref: { $link: 'bafkreiexample' },
    mimeType: 'audio/mp4',
    size: 42_000,
};

const start = () => initialCreatePromptState('key-1');

/** Drive the machine through a successful upload to the `creating` stage. */
function afterUpload(): CreatePromptState {
    let state = createPromptReducer(start(), { type: 'SUBMIT' });
    state = createPromptReducer(state, { type: 'UPLOADED', blob: BLOB });
    return state;
}

describe('createPromptReducer', () => {
    it('starts idle with nothing uploaded', () => {
        const state = start();
        expect(state.stage).toBe('idle');
        expect(needsUpload(state)).toBe(true);
        expect(isSubmitting(state)).toBe(false);
    });

    it('a first SUBMIT goes to uploading', () => {
        const state = createPromptReducer(start(), { type: 'SUBMIT' });
        expect(state.stage).toBe('uploading');
        expect(state.attempts).toBe(1);
    });

    it('walks upload → create → done', () => {
        let state = createPromptReducer(start(), { type: 'SUBMIT' });
        state = createPromptReducer(state, { type: 'UPLOADED', blob: BLOB });
        expect(state.stage).toBe('creating');
        state = createPromptReducer(state, { type: 'CREATED', postId: 'post-1' });
        expect(state.stage).toBe('done');
        expect(state.postId).toBe('post-1');
    });

    describe('retry', () => {
        it('re-uploads when the UPLOAD is what failed', () => {
            let state = createPromptReducer(start(), { type: 'SUBMIT' });
            state = createPromptReducer(state, { type: 'FAILED', message: 'offline' });
            expect(state.stage).toBe('idle');
            expect(state.blob).toBeNull();

            state = createPromptReducer(state, { type: 'SUBMIT' });
            expect(state.stage).toBe('uploading');
        });

        it('does NOT re-upload when only the POST failed', () => {
            // The expensive half already landed; retrying it would resend
            // megabytes Antiphony has already content-addressed.
            let state = createPromptReducer(afterUpload(), {
                type: 'FAILED',
                message: 'upstream error',
            });
            expect(state.blob).toEqual(BLOB);
            expect(needsUpload(state)).toBe(false);

            state = createPromptReducer(state, { type: 'SUBMIT' });
            expect(state.stage).toBe('creating');
            expect(state.attempts).toBe(2);
        });

        it('keeps one idempotency key across every retry', () => {
            // A POST that timed out may still have created the post. Reusing the
            // key is what makes the retry return the cached response instead of
            // publishing a second prompt.
            let state = afterUpload();
            state = createPromptReducer(state, { type: 'FAILED', message: 'timeout' });
            state = createPromptReducer(state, { type: 'SUBMIT' });
            state = createPromptReducer(state, { type: 'FAILED', message: 'timeout again' });
            state = createPromptReducer(state, { type: 'SUBMIT' });
            expect(state.idempotencyKey).toBe('key-1');
        });

        it('clears the previous error when the retry starts', () => {
            let state = createPromptReducer(afterUpload(), { type: 'FAILED', message: 'boom' });
            expect(state.error).toBe('boom');
            state = createPromptReducer(state, { type: 'SUBMIT' });
            expect(state.error).toBeNull();
        });
    });

    describe('guards', () => {
        it('ignores a second SUBMIT while uploading', () => {
            const uploading = createPromptReducer(start(), { type: 'SUBMIT' });
            const again = createPromptReducer(uploading, { type: 'SUBMIT' });
            expect(again).toBe(uploading);
            expect(again.attempts).toBe(1);
        });

        it('ignores SUBMIT after success', () => {
            const done = createPromptReducer(afterUpload(), { type: 'CREATED', postId: 'p' });
            expect(createPromptReducer(done, { type: 'SUBMIT' })).toBe(done);
        });

        it('ignores an UPLOADED that arrives after the attempt was abandoned', () => {
            // A slow upload resolving post-discard must not walk the machine
            // into `creating` with no recording behind it.
            const abandoned = createPromptReducer(
                createPromptReducer(start(), { type: 'SUBMIT' }),
                { type: 'FAILED', message: 'cancelled' },
            );
            const late = createPromptReducer(abandoned, { type: 'UPLOADED', blob: BLOB });
            expect(late).toBe(abandoned);
        });

        it('ignores a FAILED after the post already exists', () => {
            const done = createPromptReducer(afterUpload(), { type: 'CREATED', postId: 'p' });
            const stray = createPromptReducer(done, { type: 'FAILED', message: 'late error' });
            expect(stray).toBe(done);
            expect(stray.error).toBeNull();
        });

        it('ignores a CREATED that is not the current attempt', () => {
            const idle = start();
            expect(createPromptReducer(idle, { type: 'CREATED', postId: 'p' })).toBe(idle);
        });
    });

    it('RESET drops the uploaded ref and takes a fresh key', () => {
        const state = createPromptReducer(afterUpload(), {
            type: 'RESET',
            idempotencyKey: 'key-2',
        });
        expect(state).toEqual(initialCreatePromptState('key-2'));
        expect(state.blob).toBeNull();
    });
});

describe('canSubmitPrompt', () => {
    const base = { hasRecording: true, title: 'Ask me anything', state: start() };

    it('needs a recording and a title', () => {
        expect(canSubmitPrompt(base)).toBe(true);
        expect(canSubmitPrompt({ ...base, hasRecording: false })).toBe(false);
        expect(canSubmitPrompt({ ...base, title: 'ab' })).toBe(false);
        expect(canSubmitPrompt({ ...base, title: '   ' })).toBe(false);
    });

    it('is false while a submit is in flight and after it succeeds', () => {
        const uploading = createPromptReducer(start(), { type: 'SUBMIT' });
        expect(canSubmitPrompt({ ...base, state: uploading })).toBe(false);

        const done = createPromptReducer(afterUpload(), { type: 'CREATED', postId: 'p' });
        expect(canSubmitPrompt({ ...base, state: done })).toBe(false);
    });

    it('is true again after a failure, so the user can retry', () => {
        const failed = createPromptReducer(afterUpload(), { type: 'FAILED', message: 'boom' });
        expect(canSubmitPrompt({ ...base, state: failed })).toBe(true);
    });
});

describe('describeCreatePromptError', () => {
    it('quotes the server verbatim on 403 — whatever plan gate lands here', () => {
        // No gate exists today (docs/feature-gates.md), and which one will is
        // unsettled — a live-prompt cap, a paid-number requirement, something
        // else. The point of this branch is that it does not care: whatever
        // upsell copy the BFF writes must reach the user unedited. The message
        // below is a stand-in, deliberately not one the client knows about.
        const message = describeCreatePromptError(
            new ApiError('Voicemail needs an active number subscription.', 403),
            'create',
        );
        expect(message).toContain('Voicemail needs an active number subscription.');
    });

    it('falls back to prose when a 403 carries no message', () => {
        const message = describeCreatePromptError(new ApiError('Request failed: 403', 403), 'create');
        expect(message).not.toContain('Request failed');
        expect(message).toMatch(/can't publish/i);
    });

    it('explains a 409 as an in-flight duplicate rather than a failure', () => {
        const message = describeCreatePromptError(new ApiError('Already processing', 409), 'create');
        expect(message).toMatch(/already being published/i);
    });

    it('names the session on a 401', () => {
        expect(describeCreatePromptError(new ApiError('Unauthorized', 401), 'upload')).toMatch(
            /session expired/i,
        );
    });

    it('tells the user a post-upload failure will not re-upload', () => {
        const message = describeCreatePromptError(new ApiError('Bad gateway', 502), 'create');
        expect(message).toMatch(/won't re-upload/i);
    });

    it('treats a non-ApiError as an offline failure', () => {
        expect(describeCreatePromptError(new TypeError('Network request failed'), 'upload')).toMatch(
            /no connection/i,
        );
    });

    it('always says the recording was kept', () => {
        const cases: unknown[] = [
            new ApiError('Unauthorized', 401),
            new ApiError('not on your plan', 403),
            new ApiError('Too many requests', 429),
            new ApiError('File too large (max 25MB)', 400),
            new ApiError('Antiphony upstream error', 502),
            new ApiError('weird', 418),
            new TypeError('Network request failed'),
        ];
        for (const error of cases) {
            expect(describeCreatePromptError(error, 'upload')).toMatch(/saved on this phone/i);
        }
    });

    it('surfaces the size limit message the BFF actually sends', () => {
        expect(
            describeCreatePromptError(new ApiError('File too large (max 25MB)', 400), 'upload'),
        ).toContain('File too large (max 25MB)');
    });
});

describe('isDenoiseRefusal', () => {
    it('recognises the noise-removal gate by its code', () => {
        expect(isDenoiseRefusal(new ApiError('Creator Pro required', 403, 'TIER_REQUIRED'))).toBe(true);
    });

    it('ignores a 403 without the code, whatever its message says', () => {
        // The message is server prose; a different gate (or a reworded one)
        // must still reach `describeCreatePromptError` and be quoted.
        expect(isDenoiseRefusal(new ApiError('TIER_REQUIRED', 403))).toBe(false);
        expect(isDenoiseRefusal(new ApiError('Forbidden', 403, 'FORBIDDEN'))).toBe(false);
    });

    it('ignores the code on any other status, and non-API errors', () => {
        expect(isDenoiseRefusal(new ApiError('x', 400, 'TIER_REQUIRED'))).toBe(false);
        expect(isDenoiseRefusal(new Error('TIER_REQUIRED'))).toBe(false);
    });

    it('tells the creator the recording is safe and how to go on', () => {
        expect(DENOISE_REFUSED_MESSAGE).toMatch(/saved on this phone/);
        expect(DENOISE_REFUSED_MESSAGE).toMatch(/publish again/i);
    });
});
