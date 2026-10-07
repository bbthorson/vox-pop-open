import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';
import type { OwnerBackfillPlan } from '../../../lib/reply-followups-backfill.js';

/**
 * The backfill's writes run against live data, so the property that matters is
 * that they only ever fill or raise: a value a newer reply already moved, or a
 * reply the pipeline already knows about, must come through untouched.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

process.env.LOG_LEVEL = 'silent';

const { applyOwnerBackfill, diffOwnerBackfill } = await import('./reply-followups-backfill.js');
const { recordPersonReply, listPeople } = await import('./people-projection.js');

const T1 = new Date('2026-08-01T10:00:00.000Z');
const T2 = new Date('2026-08-02T10:00:00.000Z');
const T3 = new Date('2026-08-03T10:00:00.000Z');

const plan: OwnerBackfillPlan = {
    ownerUid: 'owner-1',
    people: [
        { personUid: 'alice', totalReplies: 2, firstReplyAt: T1, lastReplyAt: T2 },
        { personUid: 'bob', totalReplies: 1, firstReplyAt: T2, lastReplyAt: T2 },
    ],
    prompts: [{ rootPostId: 'prompt-1', replyCount: 3, lastReplyAt: T2 }],
    replies: [
        { postId: 'r1', rootPostId: 'prompt-1' },
        { postId: 'r2', rootPostId: 'prompt-1' },
        { postId: 'r3', rootPostId: 'prompt-1' },
    ],
    skipped: [],
};

async function enrichment(postId: string) {
    const [row] = (await harness.db.query<{ root_post_id: string | null; ai_status: string | null; ai_attempted_at: Date | null }>(
        'SELECT root_post_id, ai_status, ai_attempted_at FROM reply_enrichments WHERE post_id = $1',
        [postId],
    )).rows;
    return row;
}

async function promptCount(postId: string) {
    const [row] = (await harness.db.query<{ reply_count: number }>(
        'SELECT reply_count FROM prompt_app_state WHERE post_id = $1',
        [postId],
    )).rows;
    return row?.reply_count;
}

beforeEach(async () => {
    await harness.reset();
    await harness.seedUsers('owner-1');
});
afterAll(() => harness.close());

describe('diffOwnerBackfill', () => {
    it('reports everything as missing on an empty database', async () => {
        expect(await diffOwnerBackfill(plan)).toEqual({
            missingPeople: ['alice', 'bob'],
            stalePeople: [],
            lowPrompts: [{ rootPostId: 'prompt-1', stored: 0, counted: 3 }],
            missingRoots: ['r1', 'r2', 'r3'],
            unmarked: ['r1', 'r2', 'r3'],
        });
    });

    it('reports nothing once the plan is applied', async () => {
        await applyOwnerBackfill(plan);
        expect(await diffOwnerBackfill(plan)).toEqual({
            missingPeople: [],
            stalePeople: [],
            lowPrompts: [],
            missingRoots: [],
            unmarked: [],
        });
    });
});

describe('applyOwnerBackfill', () => {
    it('adds the missing repliers to the Relationships rollup', async () => {
        await recordPersonReply({ ownerUid: 'owner-1', personUid: 'alice', at: T2 });

        await applyOwnerBackfill(plan);

        expect(await listPeople('owner-1')).toEqual([
            { personUid: 'alice', totalReplies: 2, firstReplyAt: T1.toISOString(), lastReplyAt: T2.toISOString() },
            { personUid: 'bob', totalReplies: 1, firstReplyAt: T2.toISOString(), lastReplyAt: T2.toISOString() },
        ]);
    });

    it('never lowers a count or pulls a date backwards that newer replies moved', async () => {
        for (const at of [T1, T2, T3]) await recordPersonReply({ ownerUid: 'owner-1', personUid: 'alice', at });
        await harness.db.query(
            'INSERT INTO prompt_app_state (post_id, reply_count, last_reply_at) VALUES ($1, 9, $2)',
            ['prompt-1', T3],
        );

        await applyOwnerBackfill(plan);

        const [alice] = await listPeople('owner-1');
        expect(alice).toEqual({
            personUid: 'alice',
            totalReplies: 3,
            firstReplyAt: T1.toISOString(),
            lastReplyAt: T3.toISOString(),
        });
        expect(await promptCount('prompt-1')).toBe(9);
    });

    it('queues never-marked replies for the sweep and links their root', async () => {
        await applyOwnerBackfill(plan);
        const row = await enrichment('r1');
        expect(row).toMatchObject({ root_post_id: 'prompt-1', ai_status: 'pending' });
        expect(row!.ai_attempted_at).toBeInstanceOf(Date);
    });

    it('leaves a reply the pipeline already knows about alone, but fills its missing root', async () => {
        await harness.db.query(
            `INSERT INTO reply_enrichments (post_id, ai_status, ai_attempted_at, sentiment) VALUES ('r1', 'complete', $1, 'Positive')`,
            [T1],
        );

        await applyOwnerBackfill(plan);

        expect(await enrichment('r1')).toEqual({ root_post_id: 'prompt-1', ai_status: 'complete', ai_attempted_at: T1 });
    });

    it('is a no-op the second time', async () => {
        await applyOwnerBackfill(plan);
        const before = await listPeople('owner-1');
        await applyOwnerBackfill(plan);
        expect(await listPeople('owner-1')).toEqual(before);
        expect(await promptCount('prompt-1')).toBe(3);
    });
});
