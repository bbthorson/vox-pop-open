import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

/**
 * The prompt `analytics` rollup over `reply_enrichments` (migration 0011).
 *
 * The aggregate is the whole feature, so the cases are the ones a creator would
 * notice being wrong: the average only over scored replies, a prompt whose
 * replies are all gated, archived replies still counting, and one prompt's
 * replies never leaking into another's numbers.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

process.env.LOG_LEVEL = 'silent';

const {
    postgresReplyAppEnrichmentDependencies: deps,
    setReplyRootPostId,
    getPromptEnrichmentRollups,
    listReplyIdsMissingRoot,
} = await import('./reply-app-enrichment.js');

beforeEach(() => harness.reset());
afterAll(() => harness.close());

async function scored(postId: string, root: string, sentiment: 'Positive' | 'Neutral' | 'Negative', score: number) {
    await deps.setEnrichment(postId, { aiStatus: 'complete', sentiment, engagementScore: score });
    await setReplyRootPostId(postId, root);
}

describe('setReplyRootPostId', () => {
    it('creates the row when it lands before the enrichment seed', async () => {
        await setReplyRootPostId('reply-1', 'prompt-1');
        await deps.setEnrichment('reply-1', { aiStatus: 'pending' });

        const { rows } = await harness.db.query(
            `SELECT root_post_id, ai_status FROM reply_enrichments WHERE post_id = 'reply-1'`,
        );
        expect(rows).toEqual([{ root_post_id: 'prompt-1', ai_status: 'pending' }]);
    });

    it('leaves the enrichment alone when it lands after it', async () => {
        await deps.setEnrichment('reply-1', { aiStatus: 'complete', sentiment: 'Positive', engagementScore: 7 });
        await setReplyRootPostId('reply-1', 'prompt-1');

        expect(await deps.getEnrichment('reply-1')).toMatchObject({
            aiStatus: 'complete',
            sentiment: 'Positive',
            engagementScore: 7,
        });
    });
});

describe('getPromptEnrichmentRollups', () => {
    it('returns an empty map for no ids', async () => {
        expect((await getPromptEnrichmentRollups([])).size).toBe(0);
    });

    it('averages and tallies only scored replies, and counts the rest by state', async () => {
        await scored('r1', 'prompt-1', 'Positive', 8);
        await scored('r2', 'prompt-1', 'Positive', 6);
        await scored('r3', 'prompt-1', 'Negative', 4);
        await deps.setEnrichment('r4', { aiStatus: 'pending' });
        await setReplyRootPostId('r4', 'prompt-1');
        await deps.setEnrichment('r5', { aiStatus: 'error', aiError: 'boom' });
        await setReplyRootPostId('r5', 'prompt-1');

        const rollup = (await getPromptEnrichmentRollups(['prompt-1'])).get('prompt-1');

        expect(rollup).toEqual({
            avgEngagementScore: 6,
            sentimentBreakdown: { positive: 2, neutral: 0, negative: 1 },
            scored: 3,
            pending: 1,
            gated: 0,
        });
    });

    it('reports a null average, not zero, when every reply is gated', async () => {
        for (const id of ['r1', 'r2']) {
            await deps.setEnrichment(id, { aiStatus: 'gated' });
            await setReplyRootPostId(id, 'prompt-1');
        }

        expect((await getPromptEnrichmentRollups(['prompt-1'])).get('prompt-1')).toEqual({
            avgEngagementScore: null,
            sentimentBreakdown: { positive: 0, neutral: 0, negative: 0 },
            scored: 0,
            pending: 0,
            gated: 2,
        });
    });

    it('still counts replies the owner archived in the inbox', async () => {
        await scored('r1', 'prompt-1', 'Neutral', 5);
        await deps.setEnrichment('r1', { status: 'archived' });

        expect((await getPromptEnrichmentRollups(['prompt-1'])).get('prompt-1')?.scored).toBe(1);
    });

    it('keeps prompts apart and leaves out prompts with no rows', async () => {
        await scored('r1', 'prompt-1', 'Positive', 9);
        await scored('r2', 'prompt-2', 'Negative', 2);
        // A legacy row with no root is in nobody's rollup.
        await deps.setEnrichment('r3', { aiStatus: 'complete', sentiment: 'Positive', engagementScore: 10 });

        const rollups = await getPromptEnrichmentRollups(['prompt-1', 'prompt-2', 'prompt-3', 'prompt-1']);

        expect(rollups.get('prompt-1')?.avgEngagementScore).toBe(9);
        expect(rollups.get('prompt-2')?.sentimentBreakdown).toEqual({ positive: 0, neutral: 0, negative: 1 });
        expect(rollups.has('prompt-3')).toBe(false);
    });
});

describe('listReplyIdsMissingRoot', () => {
    it('pages through rows without a root, in id order', async () => {
        await deps.setEnrichment('b', { aiStatus: 'complete' });
        await deps.setEnrichment('a', { aiStatus: 'complete' });
        await deps.setEnrichment('c', { aiStatus: 'complete' });
        await setReplyRootPostId('c', 'prompt-1');

        expect(await listReplyIdsMissingRoot(1)).toEqual(['a']);
        expect(await listReplyIdsMissingRoot(10, 'a')).toEqual(['b']);
    });
});
