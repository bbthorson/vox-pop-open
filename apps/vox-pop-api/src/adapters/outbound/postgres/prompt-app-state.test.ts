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

const {
    getPromptAppState,
    getPromptAppStates,
    setPromptStatus,
    setPromptStatuses,
    incrementPromptReplyCount,
    bumpPromptReach,
    startPromptReach,
    setPromptModeration,
    setPromptUnlisted,
    getPromptStateRow,
    listPromptStates,
} = await import('./prompt-app-state.js');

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

describe('setPromptStatuses', () => {
    it('archives many prompts at once, creating rows and keeping counters', async () => {
        await seedState('p1', 4);

        await setPromptStatuses(['p1', 'p2', 'p2'], 'archived');

        expect(await getPromptAppState('p1')).toMatchObject({ replyCount: 4, status: 'archived' });
        expect(await getPromptAppState('p2')).toMatchObject({ replyCount: 0, status: 'archived' });
    });

    it('does nothing for an empty list', async () => {
        await setPromptStatuses([], 'archived');
        expect(await getPromptAppStates(['p1'])).toEqual(new Map());
    });

    it('leaves prompts it was not given alone', async () => {
        await seedState('other', 1);
        await setPromptStatuses(['p1'], 'archived');
        expect((await getPromptAppState('other')).status).toBe('live');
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

/**
 * Reach counters — `specs/prompt-reach-analytics.md` phase 1.
 *
 * The cases that matter here are all about the columns being NULLABLE, which
 * `reply_count` is not. That difference is deliberate (0 and "never observed"
 * are different facts) and it is exactly what a `NULL + 1` would silently
 * destroy, so it is asserted rather than assumed.
 */
describe('reach counters', () => {
    it('reports no row to bump, so the caller knows to verify the post first', async () => {
        expect(await bumpPromptReach('nope', 'view')).toBe(false);
        // Critically: nothing was written. This is the whole defence against a
        // public endpoint creating rows keyed by an attacker-supplied string.
        expect((await harness.db.query('SELECT 1 FROM prompt_app_state')).rows).toHaveLength(0);
    });

    it('starts the counter at 1 and leaves the other counter absent', async () => {
        await startPromptReach('p1', 'view');
        expect(await getPromptAppState('p1')).toMatchObject({ viewCount: 1, listenCount: undefined });
    });

    it('reads absent counters as undefined rather than 0', async () => {
        // A row created by a reply, before any reach event. The distinction is
        // what lets the panel say "not tracked" instead of "seen zero times".
        await seedState('p1', 3);
        const state = await getPromptAppState('p1');
        expect(state.replyCount).toBe(3);
        expect(state.viewCount).toBeUndefined();
        expect(state.listenCount).toBeUndefined();
    });

    it('COALESCEs a NULL counter on a row that already exists', async () => {
        // `NULL + 1` is NULL. Without the COALESCE this counter would never
        // leave zero on any prompt that got a reply before it got a view — and
        // it would fail silently, which is the reason for this test.
        await seedState('p1', 3);
        expect(await bumpPromptReach('p1', 'view')).toBe(true);
        expect((await getPromptAppState('p1')).viewCount).toBe(1);
    });

    it('keeps views and listens independent', async () => {
        await startPromptReach('p1', 'view');
        await startPromptReach('p1', 'listen');
        await bumpPromptReach('p1', 'listen');
        expect(await getPromptAppState('p1')).toMatchObject({ viewCount: 1, listenCount: 2 });
    });

    it('does not clobber reply_count or status', async () => {
        await seedState('p1', 7, 'archived');
        await bumpPromptReach('p1', 'view');
        expect(await getPromptAppState('p1')).toMatchObject({
            replyCount: 7,
            status: 'archived',
            viewCount: 1,
        });
    });

    it('is atomic under concurrent views', async () => {
        await startPromptReach('p1', 'view');
        await Promise.all(Array.from({ length: 10 }, () => bumpPromptReach('p1', 'view')));
        expect((await getPromptAppState('p1')).viewCount).toBe(11);
    });

    it('does not lose an event when two first views race', async () => {
        // Both find no row, both verify, both call start. The loser's
        // ON CONFLICT increments instead of raising.
        await Promise.all([startPromptReach('p1', 'view'), startPromptReach('p1', 'view')]);
        expect((await getPromptAppState('p1')).viewCount).toBe(2);
    });

    it('surfaces the counters through the batched read', async () => {
        await startPromptReach('p1', 'view');
        const states = await getPromptAppStates(['p1', 'p2']);
        expect(states.get('p1')).toMatchObject({ viewCount: 1 });
        expect(states.has('p2')).toBe(false);
    });
});

describe('moderation', () => {
    it('hides a prompt with no row yet, and reads back as hidden', async () => {
        await setPromptModeration('p1', { hidden: true, reason: 'spam', by: 'did:plc:op' });

        expect((await getPromptAppState('p1')).moderationHidden).toBe(true);
        expect(await getPromptStateRow('p1')).toMatchObject({
            postId: 'p1',
            replyCount: 0,
            status: 'live',
            hiddenReason: 'spam',
            hiddenBy: 'did:plc:op',
        });
    });

    it("leaves the owner's status and the counters alone, both ways", async () => {
        await seedState('p1', 4, 'archived');

        await setPromptModeration('p1', { hidden: true, reason: 'spam', by: 'did:plc:op' });
        await setPromptModeration('p1', { hidden: false });

        const state = await getPromptAppState('p1');
        expect(state).toMatchObject({ replyCount: 4, status: 'archived' });
        expect(state.moderationHidden).toBeUndefined();
        expect((await getPromptStateRow('p1'))?.hiddenAt).toBeNull();
    });

    it('lists hidden prompts only, and recent ones by activity', async () => {
        await seedState('p1', 1);
        await seedState('p2', 2);
        await setPromptModeration('p2', { hidden: true, reason: 'x', by: 'did:plc:op' });

        expect((await listPromptStates('hidden', 10)).map((r) => r.postId)).toEqual(['p2']);
        expect((await listPromptStates('recent', 10)).map((r) => r.postId).sort()).toEqual(['p1', 'p2']);
    });

    it('carries the reach counts and the activity time a reply-less row is listed for', async () => {
        // A prompt with views but no replies is on the recent list; the row
        // has to say why, or the console renders "0 replies · last —".
        await startPromptReach('p1', 'view');

        const [row] = await listPromptStates('recent', 10);
        expect(row).toMatchObject({ postId: 'p1', replyCount: 0, lastReplyAt: null, viewCount: 1, listenCount: null });
        expect(row?.updatedAt).toBeInstanceOf(Date);
    });

    it('unhiding a prompt that was never touched writes nothing', async () => {
        await setPromptModeration('p9', { hidden: false });
        expect(await getPromptStateRow('p9')).toBeNull();
    });
});

describe('unlisted', () => {
    it('unlists a prompt with no row yet, and reads back as unlisted and still live', async () => {
        await setPromptUnlisted('p1', true);

        const state = await getPromptAppState('p1');
        expect(state).toMatchObject({ unlisted: true, status: 'live', replyCount: 0 });
        expect(state.moderationHidden).toBeUndefined();
    });

    it("leaves the owner's status, the counters and a takedown alone, both ways", async () => {
        await seedState('p1', 4, 'archived');
        await setPromptModeration('p1', { hidden: true, reason: 'spam', by: 'did:plc:op' });

        await setPromptUnlisted('p1', true);
        expect(await getPromptAppState('p1')).toMatchObject({ replyCount: 4, status: 'archived', moderationHidden: true, unlisted: true });

        await setPromptUnlisted('p1', false);
        const state = await getPromptAppState('p1');
        expect(state).toMatchObject({ replyCount: 4, status: 'archived', moderationHidden: true });
        expect(state.unlisted).toBeUndefined();
    });

    it('reads unlisted in the batched lookup too', async () => {
        await seedState('p1', 1);
        await setPromptUnlisted('p2', true);

        const states = await getPromptAppStates(['p1', 'p2']);
        expect(states.get('p1')?.unlisted).toBeUndefined();
        expect(states.get('p2')?.unlisted).toBe(true);
    });

    it('listing a prompt that was never touched writes nothing', async () => {
        await setPromptUnlisted('p9', false);
        expect(await getPromptStateRow('p9')).toBeNull();
    });
});
