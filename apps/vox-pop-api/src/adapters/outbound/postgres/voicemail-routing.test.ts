import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_EXTENSIONS } from '@vox-pop/shared/types/voicemail';
import { createPgHarness } from './testing/harness.js';

/**
 * `user_app_state` + `voicemail_extensions`.
 *
 * This is the adapter that changed shape (a map on a document became a table),
 * so these tests are mostly about the two invariants that moved from JavaScript
 * into constraints:
 *
 *   1. An extension addresses exactly one prompt.
 *   2. A prompt answers to at most one extension — so re-assigning is a MOVE,
 *      not an accumulation.
 *
 * (2) is the one that had a comment in the Firestore version warning that a
 * plain `merge: true` would silently turn the move into an addition. Here it is
 * `UNIQUE (uid, post_id)`, and the "leaves a second key dangling" test below is
 * what would catch a regression.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const {
    getVoicemailRouting,
    setDefaultPrompt,
    setPromptExtension,
    ExtensionTakenError,
    TooManyExtensionsError,
} = await import('./voicemail-routing.js');

beforeEach(async () => {
    await harness.reset();
    // The cast of users this file addresses. `0005_wave4_foreign_keys.sql`
    // makes "the uid owning this row has a profile" a database fact, which
    // is what production has always guaranteed — the identity writer creates
    // the row before anything can be written on that uid's behalf.
    await harness.seedUsers('u-1', 'u-2');
});
afterAll(() => harness.close());

describe('getVoicemailRouting', () => {
    it('reads as unconfigured for a user with no state at all', async () => {
        expect(await getVoicemailRouting('u-1')).toEqual({
            defaultPromptId: undefined,
            extensions: {},
        });
    });

    it('returns the pinned default and the extension map in one read', async () => {
        await setDefaultPrompt('u-1', 'post-default');
        await setPromptExtension('u-1', 'post-a', '101');
        await setPromptExtension('u-1', 'post-b', '102');

        expect(await getVoicemailRouting('u-1')).toEqual({
            defaultPromptId: 'post-default',
            extensions: { '101': 'post-a', '102': 'post-b' },
        });
    });

    /**
     * The two halves are independent: extensions live in their own table and do
     * not need a `user_app_state` row to exist.
     */
    it('returns extensions for a user who has never pinned a default', async () => {
        await setPromptExtension('u-1', 'post-a', '7');

        expect(await getVoicemailRouting('u-1')).toEqual({
            defaultPromptId: undefined,
            extensions: { '7': 'post-a' },
        });
    });

    it('does not leak another user extensions', async () => {
        await setPromptExtension('u-2', 'post-x', '101');
        expect((await getVoicemailRouting('u-1')).extensions).toEqual({});
    });
});

describe('setDefaultPrompt', () => {
    it('pins a prompt, and re-pinning replaces it', async () => {
        await setDefaultPrompt('u-1', 'post-a');
        await setDefaultPrompt('u-1', 'post-b');
        expect((await getVoicemailRouting('u-1')).defaultPromptId).toBe('post-b');
    });

    /**
     * Clearing reverts to the newest-prompt fallback — it does not disable
     * voicemail. `undefined` (not `null`) is what `system-voicemail.ts` branches
     * on to reach that fallback.
     */
    it('clears the pin with null, reading back as undefined', async () => {
        await setDefaultPrompt('u-1', 'post-a');
        await setDefaultPrompt('u-1', null);
        expect((await getVoicemailRouting('u-1')).defaultPromptId).toBeUndefined();
    });

    it('leaves the extension map untouched', async () => {
        await setPromptExtension('u-1', 'post-a', '101');
        await setDefaultPrompt('u-1', 'post-b');
        expect((await getVoicemailRouting('u-1')).extensions).toEqual({ '101': 'post-a' });
    });
});

describe('setPromptExtension', () => {
    it('assigns an extension', async () => {
        await setPromptExtension('u-1', 'post-a', '101');
        expect((await getVoicemailRouting('u-1')).extensions).toEqual({ '101': 'post-a' });
    });

    it('clears a prompt extension with null', async () => {
        await setPromptExtension('u-1', 'post-a', '101');
        await setPromptExtension('u-1', 'post-a', null);
        expect((await getVoicemailRouting('u-1')).extensions).toEqual({});
    });

    /**
     * Invariant 2. Re-assigning must drop the old key rather than leave a second
     * one pointing at the same prompt — a dangling code the IVR would still read
     * out to callers.
     */
    it('moves a prompt to a new extension rather than adding a second', async () => {
        await setPromptExtension('u-1', 'post-a', '101');
        await setPromptExtension('u-1', 'post-a', '202');

        expect((await getVoicemailRouting('u-1')).extensions).toEqual({ '202': 'post-a' });
    });

    it('is a no-op when the prompt is re-assigned the code it already holds', async () => {
        await setPromptExtension('u-1', 'post-a', '101');
        await expect(setPromptExtension('u-1', 'post-a', '101')).resolves.toBeUndefined();
        expect((await getVoicemailRouting('u-1')).extensions).toEqual({ '101': 'post-a' });
    });

    /** Invariant 1, enforced by `PRIMARY KEY (uid, extension)`. */
    it('throws ExtensionTakenError when the code addresses a different prompt', async () => {
        await setPromptExtension('u-1', 'post-a', '101');

        await expect(setPromptExtension('u-1', 'post-b', '101')).rejects.toBeInstanceOf(
            ExtensionTakenError,
        );
    });

    /**
     * The failed attempt must not have half-applied. `post-b` had no code, and
     * the transaction rolls back, so it still has none — and `post-a` keeps its.
     */
    it('rolls back cleanly when the code is taken', async () => {
        await setPromptExtension('u-1', 'post-a', '101');
        await setPromptExtension('u-1', 'post-b', '202');

        await expect(setPromptExtension('u-1', 'post-b', '101')).rejects.toBeInstanceOf(
            ExtensionTakenError,
        );

        expect((await getVoicemailRouting('u-1')).extensions).toEqual({
            '101': 'post-a',
            '202': 'post-b',
        });
    });

    it('scopes the taken-check per owner — two users may use the same code', async () => {
        await setPromptExtension('u-1', 'post-a', '101');
        await expect(setPromptExtension('u-2', 'post-z', '101')).resolves.toBeUndefined();
    });

    it('throws TooManyExtensionsError at the cap', async () => {
        for (let i = 0; i < MAX_EXTENSIONS; i++) {
            await setPromptExtension('u-1', `post-${i}`, String(1000 + i));
        }

        await expect(setPromptExtension('u-1', 'one-too-many', '999')).rejects.toBeInstanceOf(
            TooManyExtensionsError,
        );
    });

    /**
     * The count is taken AFTER dropping this prompt's current code, so a prompt
     * that already holds one is moving rather than adding and cannot trip the
     * cap. Same ordering as the Firestore transaction.
     */
    it('lets a prompt at the cap change its own extension', async () => {
        for (let i = 0; i < MAX_EXTENSIONS; i++) {
            await setPromptExtension('u-1', `post-${i}`, String(1000 + i));
        }

        await expect(setPromptExtension('u-1', 'post-0', '999')).resolves.toBeUndefined();
        expect((await getVoicemailRouting('u-1')).extensions['999']).toBe('post-0');
    });

    it('lets clearing an extension work at the cap', async () => {
        for (let i = 0; i < MAX_EXTENSIONS; i++) {
            await setPromptExtension('u-1', `post-${i}`, String(1000 + i));
        }

        await expect(setPromptExtension('u-1', 'post-0', null)).resolves.toBeUndefined();
        expect(Object.keys((await getVoicemailRouting('u-1')).extensions)).toHaveLength(
            MAX_EXTENSIONS - 1,
        );
    });

    /**
     * Text, not integer: '007' and '7' are different codes to a caller, and an
     * integer column would collapse them into one.
     */
    it('keeps leading zeros distinct', async () => {
        await setPromptExtension('u-1', 'post-a', '007');
        await setPromptExtension('u-1', 'post-b', '7');

        expect((await getVoicemailRouting('u-1')).extensions).toEqual({
            '007': 'post-a',
            '7': 'post-b',
        });
    });
});
