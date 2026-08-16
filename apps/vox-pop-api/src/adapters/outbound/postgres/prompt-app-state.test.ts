import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

/**
 * `prompt_app_state`.
 *
 * The Firestore version's tests are the reference for what must still be true;
 * this file keeps their cases and adds the two Postgres can now be asked
 * directly — that the counter increment is atomic under concurrency, and that
 * an upsert genuinely does not clobber its neighbour column.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const { getPromptAppState, getPromptAppStates, setPromptStatus, incrementPromptReplyCount } =
    await import('./prompt-app-state.js');

beforeEach(() => harness.reset());
afterAll(() => harness.close());

async function seedState(postId: string, replyCount: number, status = 'live'): Promise<void> {
    await harness.db.query(
        'INSERT INTO prompt_app_state (post_id, reply_count, status) VALUES ($1, $2, $3)',
        [postId, replyCount, status],
    );
}

describe('getPromptAppStates', () => {
    it('returns an empty map without querying for an empty input', async () => {
        expect((await getPromptAppStates([])).size).toBe(0);
    });

    it('omits prompts that have no row, so callers can default to replyCount 0', async () => {
        expect((await getPromptAppStates(['no-row'])).has('no-row')).toBe(false);
    });

    it('batches across ids in one round trip and hands back Dates', async () => {
        await harness.db.query(
            `INSERT INTO prompt_app_state (post_id, reply_count, last_reply_at)
             VALUES ('p1', 3, '2026-07-01T00:00:00Z'), ('p2', 0, NULL)`,
        );

        const result = await getPromptAppStates(['p1', 'p2', 'p3-missing']);

        expect(result.get('p1')).toEqual({
            replyCount: 3,
            lastReplyAt: new Date('2026-07-01T00:00:00Z'),
            status: 'live',
        });
        expect(result.get('p2')).toEqual({ replyCount: 0, lastReplyAt: undefined, status: 'live' });
        expect(result.has('p3-missing')).toBe(false);
    });

    it('tolerates repeated ids in the input', async () => {
        await seedState('p1', 2);
        const result = await getPromptAppStates(['p1', 'p1', 'p1']);
        expect(result.get('p1')?.replyCount).toBe(2);
    });
});

describe('getPromptAppState', () => {
    it('defaults to a live prompt with no replies when no row exists', async () => {
        // The row is created lazily (first reply, or first archive), so "no
        // state" is the NORM for a fresh prompt — not a missing-data error.
        expect(await getPromptAppState('missing')).toEqual({ replyCount: 0, status: 'live' });
    });

    it('reads back an archived prompt', async () => {
        await seedState('p1', 5, 'archived');
        expect((await getPromptAppState('p1')).status).toBe('archived');
    });

    /**
     * Forward-compatibility, and the reason the DDL puts no CHECK constraint on
     * `status`: a row written by a future version with a status this build has
     * never heard of must not make the prompt VANISH from its owner's list.
     */
    it('treats an unrecognised status as live', async () => {
        await seedState('p1', 0, 'quarantined');
        expect((await getPromptAppState('p1')).status).toBe('live');
    });
});

describe('setPromptStatus', () => {
    it('creates the row for a prompt that has never had one', async () => {
        await setPromptStatus('p1', 'archived');
        expect(await getPromptAppState('p1')).toMatchObject({ replyCount: 0, status: 'archived' });
    });

    it('does not clobber the reply counter beside it', async () => {
        await seedState('p1', 9);

        await setPromptStatus('p1', 'archived');

        expect(await getPromptAppState('p1')).toMatchObject({ replyCount: 9, status: 'archived' });
    });

    it('re-activates an archived prompt', async () => {
        await seedState('p1', 1, 'archived');
        await setPromptStatus('p1', 'live');
        expect((await getPromptAppState('p1')).status).toBe('live');
    });
});

describe('incrementPromptReplyCount', () => {
    it('creates the row on the first reply', async () => {
        await incrementPromptReplyCount('p1');

        const state = await getPromptAppState('p1');
        expect(state.replyCount).toBe(1);
        expect(state.lastReplyAt).toBeInstanceOf(Date);
    });

    it('increments an existing counter', async () => {
        await seedState('p1', 4);
        await incrementPromptReplyCount('p1');
        expect((await getPromptAppState('p1')).replyCount).toBe(5);
    });

    it('does not resurrect an archived prompt', async () => {
        // A reply to an archived prompt still counts toward engagement; it must
        // not quietly put the prompt back in the owner's default list.
        await seedState('p1', 1, 'archived');
        await incrementPromptReplyCount('p1');
        expect(await getPromptAppState('p1')).toMatchObject({ replyCount: 2, status: 'archived' });
    });

    /**
     * `SET reply_count = prompt_app_state.reply_count + 1` is read-and-write in
     * one statement, so concurrent replies cannot both read 4 and both write 5 —
     * the same guarantee `FieldValue.increment` gave. Ten concurrent increments
     * landing as 10 is what a naive read-then-write would fail.
     */
    it('is atomic under concurrent increments', async () => {
        await Promise.all(Array.from({ length: 10 }, () => incrementPromptReplyCount('p1')));
        expect((await getPromptAppState('p1')).replyCount).toBe(10);
    });
});
