import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

/**
 * `reply_enrichments`.
 *
 * Three things here earn real tests rather than round-trip assertions:
 *
 *  - **The three-state patch.** `setEnrichment` must tell "field omitted" from
 *    "field explicitly null", because the port's `null` means *clear*. Getting
 *    it wrong in either direction is a live bug: a lost note, or a "mark
 *    unread" that silently does nothing.
 *  - **`listByAiStatus` ordering.** The contract is least-recently-attempted
 *    first, with never-attempted rows at the front. Firestore could not do the
 *    second half at all, so this is the assertion that the port *fixed*
 *    something rather than merely moved it.
 *  - **The batch read.** `= ANY(…)` replacing `db.getAll()` — that missing ids
 *    are absent rather than null-valued, and that a repeated id does not
 *    produce a repeated entry.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const { postgresReplyAppEnrichmentDependencies: deps } = await import('./reply-app-enrichment.js');

beforeEach(() => harness.reset());
afterAll(() => harness.close());

describe('getEnrichment', () => {
    it('returns null when no row exists', async () => {
        expect(await deps.getEnrichment('post-1')).toBeNull();
    });

    it('returns null for a blank id without querying', async () => {
        expect(await deps.getEnrichment('   ')).toBeNull();
    });
});

describe('setEnrichment', () => {
    it('inserts a row on first write and reads the whole AI blob back', async () => {
        const attemptedAt = new Date('2026-08-01T10:00:00.000Z');
        await deps.setEnrichment('post-1', {
            notes: 'call this person back',
            aiStatus: 'complete',
            aiAttemptedAt: attemptedAt,
            aiSummary: 'a warm message about the show',
            aiLabels: ['fan-mail', 'question'],
            transcription: 'hey, loved the episode',
            sentiment: 'Positive',
            energyLevel: 'High',
            engagementScore: 8,
        });

        const read = await deps.getEnrichment('post-1');

        expect(read).toMatchObject({
            id: 'post-1',
            notes: 'call this person back',
            aiStatus: 'complete',
            aiSummary: 'a warm message about the show',
            aiLabels: ['fan-mail', 'question'],
            transcription: 'hey, loved the episode',
            sentiment: 'Positive',
            energyLevel: 'High',
            engagementScore: 8,
        });
        expect(read?.aiAttemptedAt).toEqual(attemptedAt);
    });

    it('writes nothing for an empty patch', async () => {
        await deps.setEnrichment('post-1', {});
        expect(await deps.getEnrichment('post-1')).toBeNull();
    });

    it('ignores a blank post id', async () => {
        await deps.setEnrichment('  ', { notes: 'orphan' });
        const { rows } = await harness.db.query('SELECT count(*)::int AS n FROM reply_enrichments');
        expect(rows[0]).toEqual({ n: 0 });
    });

    it('leaves omitted fields untouched on a later merge-write', async () => {
        await deps.setEnrichment('post-1', {
            notes: 'the original note',
            aiSummary: 'the original summary',
            sentiment: 'Positive',
        });

        // A second, unrelated app action touching only triage state.
        await deps.setEnrichment('post-1', { status: 'archived' });

        const read = await deps.getEnrichment('post-1');
        expect(read).toMatchObject({
            notes: 'the original note',
            aiSummary: 'the original summary',
            sentiment: 'Positive',
            status: 'archived',
        });
    });

    it('clears a field written as null, rather than leaving it or storing null', async () => {
        const readAt = new Date('2026-08-02T12:00:00.000Z');
        await deps.setEnrichment('post-1', { readAt, status: 'archived' });
        expect((await deps.getEnrichment('post-1'))?.readAt).toEqual(readAt);

        // "Mark unread" / "un-archive" — the case the Firebase binding needed
        // `FieldValue.delete()` for.
        await deps.setEnrichment('post-1', { readAt: null, status: null });

        const read = await deps.getEnrichment('post-1');
        // Absent, not present-and-null: the record's vocabulary for "unread".
        expect(read?.readAt).toBeUndefined();
        expect(read?.status).toBeUndefined();

        // And the column really is NULL, so nothing accumulated a dead value.
        const { rows } = await harness.db.query(
            'SELECT read_at, status FROM reply_enrichments WHERE post_id = $1',
            ['post-1'],
        );
        expect(rows[0]).toEqual({ read_at: null, status: null });
    });

    it('distinguishes clearing a field from never having set it', async () => {
        await deps.setEnrichment('post-1', { notes: 'kept', readAt: new Date() });
        // `notes` is omitted here, `readAt` is explicitly nulled. If the patch
        // could not tell those apart, one of the two assertions below fails.
        await deps.setEnrichment('post-1', { readAt: null });

        const read = await deps.getEnrichment('post-1');
        expect(read?.notes).toBe('kept');
        expect(read?.readAt).toBeUndefined();
    });

    it('replaces the label array wholesale rather than appending', async () => {
        await deps.setEnrichment('post-1', { aiLabels: ['first', 'second'] });
        await deps.setEnrichment('post-1', { aiLabels: ['third'] });
        expect((await deps.getEnrichment('post-1'))?.aiLabels).toEqual(['third']);
    });

    it('keeps a fractional engagement score intact', async () => {
        // The schema is `z.number().min(1).max(10)`, not `.int()`, which is why
        // the column is `double precision`. An integer column would round this
        // and nothing would notice.
        await deps.setEnrichment('post-1', { engagementScore: 7.5 });
        expect((await deps.getEnrichment('post-1'))?.engagementScore).toBe(7.5);
    });
});

describe('getEnrichments', () => {
    it('returns an empty map for no ids without querying', async () => {
        expect((await deps.getEnrichments([])).size).toBe(0);
    });

    it('reads a page in one round trip and omits ids with no row', async () => {
        await deps.setEnrichment('post-1', { notes: 'one' });
        await deps.setEnrichment('post-3', { notes: 'three' });

        const found = await deps.getEnrichments(['post-1', 'post-2', 'post-3']);

        expect(found.size).toBe(2);
        expect(found.get('post-1')?.notes).toBe('one');
        expect(found.get('post-3')?.notes).toBe('three');
        // Absent, not a null entry — callers check `.get()` for undefined.
        expect(found.has('post-2')).toBe(false);
    });

    it('tolerates duplicate and blank ids in the requested page', async () => {
        await deps.setEnrichment('post-1', { notes: 'one' });
        const found = await deps.getEnrichments(['post-1', 'post-1', '', '  ']);
        expect(found.size).toBe(1);
        expect(found.get('post-1')?.notes).toBe('one');
    });
});

describe('listByAiStatus', () => {
    /** Insert directly so `ai_attempted_at` can be set to an exact value or NULL. */
    async function seed(postId: string, aiStatus: string, attemptedAt: string | null) {
        await harness.db.query(
            `INSERT INTO reply_enrichments (post_id, ai_status, ai_attempted_at)
             VALUES ($1, $2, $3::timestamptz)`,
            [postId, aiStatus, attemptedAt],
        );
    }

    it('returns nothing for a non-positive limit without querying', async () => {
        await seed('post-1', 'pending', null);
        expect(await deps.listByAiStatus('pending', 0)).toEqual([]);
    });

    it('filters by status', async () => {
        await seed('pending-1', 'pending', '2026-08-01T00:00:00Z');
        await seed('complete-1', 'complete', '2026-08-01T00:00:00Z');

        const queue = await deps.listByAiStatus('pending', 10);
        expect(queue.map((r) => r.id)).toEqual(['pending-1']);
    });

    it('orders least-recently-attempted first', async () => {
        await seed('newest', 'pending', '2026-08-03T00:00:00Z');
        await seed('oldest', 'pending', '2026-08-01T00:00:00Z');
        await seed('middle', 'pending', '2026-08-02T00:00:00Z');

        const queue = await deps.listByAiStatus('pending', 10);
        expect(queue.map((r) => r.id)).toEqual(['oldest', 'middle', 'newest']);
    });

    it('puts never-attempted rows at the FRONT of the queue, not out of it', async () => {
        // This is the assertion that Firestore could not satisfy. `orderBy` on a
        // field excludes documents lacking it, so `never-attempted` would have
        // been invisible to the sweep permanently. Here it sorts first, which is
        // what the port's contract says should happen.
        await seed('attempted', 'pending', '2026-08-01T00:00:00Z');
        await seed('never-attempted', 'pending', null);

        const queue = await deps.listByAiStatus('pending', 10);
        expect(queue.map((r) => r.id)).toEqual(['never-attempted', 'attempted']);
    });

    it('respects the limit', async () => {
        await seed('a', 'pending', '2026-08-01T00:00:00Z');
        await seed('b', 'pending', '2026-08-02T00:00:00Z');
        await seed('c', 'pending', '2026-08-03T00:00:00Z');

        const queue = await deps.listByAiStatus('pending', 2);
        expect(queue.map((r) => r.id)).toEqual(['a', 'b']);
    });

    it('skips a drifted row instead of failing the whole sweep', async () => {
        await seed('good', 'pending', '2026-08-01T00:00:00Z');
        // `sentiment` is not in the schema's enum. The read must treat this row
        // as absent and keep going — one bad record must not stop the queue.
        await harness.db.query(
            `INSERT INTO reply_enrichments (post_id, ai_status, ai_attempted_at, sentiment)
             VALUES ('drifted', 'pending', '2026-08-02T00:00:00Z', 'Ecstatic')`,
        );

        const queue = await deps.listByAiStatus('pending', 10);
        expect(queue.map((r) => r.id)).toEqual(['good']);
    });
});

describe('schema drift on a point read', () => {
    it('reads a drifted row as absent rather than throwing', async () => {
        await harness.db.query(
            `INSERT INTO reply_enrichments (post_id, engagement_score) VALUES ('post-1', 99)`,
        );
        // 99 is outside the schema's `.min(1).max(10)`.
        expect(await deps.getEnrichment('post-1')).toBeNull();
    });
});

describe('countPipeline', () => {
    const window = {
        stuckBefore: new Date('2026-10-01T09:00:00.000Z'),
        scoredSince: new Date('2026-10-01T00:00:00.000Z'),
    };
    const fresh = new Date('2026-10-01T10:00:00.000Z');

    it('counts a pending reply whose last attempt failed as retrying, not as stuck', async () => {
        // The shape a failing scorer leaves behind: re-attempted every pass, so
        // never old enough to be "stuck", with the failure reason recorded.
        await deps.setEnrichment('failing', { aiStatus: 'pending', aiAttemptedAt: fresh, aiError: 'Retrying: scoring failed' });
        await deps.setEnrichment('waiting', { aiStatus: 'pending', aiAttemptedAt: fresh });
        await deps.setEnrichment('old', { aiStatus: 'pending', aiAttemptedAt: new Date('2026-09-01T00:00:00.000Z') });
        // A terminal record carrying an aiError is not "retrying".
        await deps.setEnrichment('gated', { aiStatus: 'gated', aiAttemptedAt: fresh, aiError: 'AI enrichment requires Creator Pro' });

        expect(await deps.countPipeline(window)).toEqual({
            pending: 3,
            stuck: 1,
            retrying: 1,
            scoredRecently: 0,
            scored: 0,
            errors: 0,
            gated: 1,
            total: 4,
        });
    });

    it('counts every complete reply as scored, however long ago or with no attempt time', async () => {
        // The shape that made a settled pipeline read as all zeros: replies
        // scored outside the window (or seeded `complete` with no attempt time)
        // land in no windowed tile, only in the all-time count.
        await deps.setEnrichment('today', { aiStatus: 'complete', aiAttemptedAt: fresh });
        await deps.setEnrichment('last-month', { aiStatus: 'complete', aiAttemptedAt: new Date('2026-09-01T00:00:00.000Z') });
        await deps.setEnrichment('never-stamped', { aiStatus: 'complete' });

        const counts = await deps.countPipeline(window);
        expect(counts.scoredRecently).toBe(1);
        expect(counts.scored).toBe(3);
    });

    it('stops counting a reply as retrying once its next attempt clears the reason', async () => {
        await deps.setEnrichment('p', { aiStatus: 'pending', aiAttemptedAt: fresh, aiError: 'Retrying: scoring failed' });
        await deps.setEnrichment('p', { aiAttemptedAt: fresh, aiError: null });

        expect((await deps.countPipeline(window)).retrying).toBe(0);
        expect((await deps.getEnrichment('p'))?.aiError).toBeUndefined();
    });
});
