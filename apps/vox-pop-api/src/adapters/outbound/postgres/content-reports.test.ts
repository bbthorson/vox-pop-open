import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

/**
 * `content_reports` against the shipped schema: the per-subject cap that keeps
 * an anonymous write bounded, the grouped queue, and resolution.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const {
    createContentReport,
    listOpenReportGroups,
    resolveContentReports,
    countOpenReports,
    openReportsSummary,
    MAX_OPEN_REPORTS_PER_SUBJECT,
} = await import('./content-reports.js');
const { setPromptModeration } = await import('./prompt-app-state.js');

beforeEach(() => harness.reset());
afterAll(() => harness.close());

const report = (subjectId: string, reason: 'spam' | 'rude' | 'other' = 'spam', details?: string) =>
    createContentReport({ subjectType: 'prompt', subjectId, reason, ...(details ? { details } : {}) });

describe('createContentReport', () => {
    it('stores a report and counts it as open', async () => {
        expect(await report('p1')).toBe('opened');
        expect(await countOpenReports()).toBe(1);
    });

    it('says opened only for the first open report on a subject', async () => {
        expect(await report('p1')).toBe('opened');
        expect(await report('p1', 'rude')).toBe('added');
        expect(await report('p2')).toBe('opened');

        await resolveContentReports('prompt', 'p1', 'dismiss', 'did:plc:admin');
        expect(await report('p1')).toBe('opened');
    });

    it('drops reports past the per-subject cap, without touching other subjects', async () => {
        for (let i = 0; i < MAX_OPEN_REPORTS_PER_SUBJECT; i++) await report('p1');

        expect(await report('p1')).toBe('dropped');
        expect(await report('p2')).toBe('opened');
        expect(await countOpenReports()).toBe(MAX_OPEN_REPORTS_PER_SUBJECT + 1);
    });

    it('takes reports again once the open ones are resolved', async () => {
        for (let i = 0; i < MAX_OPEN_REPORTS_PER_SUBJECT; i++) await report('p1');
        await resolveContentReports('prompt', 'p1', 'dismiss', 'did:plc:admin');

        expect(await report('p1')).toBe('opened');
    });

    it('refuses a reason the schema does not know', async () => {
        await expect(
            // eslint-disable-next-line no-restricted-syntax -- the point: the CHECK constraint, not the type, must refuse it
            createContentReport({ subjectType: 'prompt', subjectId: 'p1', reason: 'boring' as never }),
        ).rejects.toThrow();
    });
});

describe('listOpenReportGroups', () => {
    it('folds a subject into one group with counts per reason and the newest details first', async () => {
        await report('p1', 'spam', 'first');
        await report('p1', 'spam');
        await report('p1', 'rude', 'second');
        await report('p1', 'other', 'third');
        await report('p1', 'other', 'fourth');
        // Five inserts can share a timestamp; spread them so "newest" is defined.
        await harness.db.query(`
            UPDATE content_reports r SET created_at = now() - make_interval(mins => 10 - o.n)
            FROM (
                SELECT id, CASE details WHEN 'first' THEN 1 WHEN 'second' THEN 3
                       WHEN 'third' THEN 4 WHEN 'fourth' THEN 5 ELSE 2 END AS n
                FROM content_reports
            ) o
            WHERE r.id = o.id
        `);

        const [group] = await listOpenReportGroups(10);

        expect(group).toMatchObject({
            subjectType: 'prompt',
            subjectId: 'p1',
            openCount: 5,
            reasons: { spam: 2, rude: 1, other: 2 },
            hidden: null,
        });
        // Three at most, newest first; reports without details are skipped.
        expect(group.details).toEqual(['fourth', 'third', 'second']);
        expect(group.firstReportedAt.getTime()).toBeLessThanOrEqual(group.lastReportedAt.getTime());
    });

    it('lists the subject reported longest ago first', async () => {
        await report('older');
        await harness.db.query(`UPDATE content_reports SET created_at = now() - interval '1 day'`);
        await report('newer');

        expect((await listOpenReportGroups(10)).map((g) => g.subjectId)).toEqual(['older', 'newer']);
    });

    it('shows a prompt that is already hidden as hidden', async () => {
        await report('p1');
        await setPromptModeration('p1', { hidden: true, reason: 'spam wave', by: 'did:plc:admin' });

        const [group] = await listOpenReportGroups(10);

        expect(group.hidden).toMatchObject({ reason: 'spam wave', by: 'did:plc:admin' });
    });

    it('leaves resolved reports out of the queue', async () => {
        await report('p1');
        await resolveContentReports('prompt', 'p1', 'hide', 'did:plc:admin');

        expect(await listOpenReportGroups(10)).toEqual([]);
        expect(await countOpenReports()).toBe(0);
    });
});

describe('resolveContentReports', () => {
    it('closes every open report on the subject and says how many', async () => {
        await report('p1');
        await report('p1', 'rude');
        await report('p2');

        expect(await resolveContentReports('prompt', 'p1', 'hide', 'did:plc:admin')).toBe(2);
        expect(await countOpenReports()).toBe(1);

        const { rows } = await harness.db.query<{ resolution: string; resolved_by: string }>(
            `SELECT resolution, resolved_by FROM content_reports WHERE subject_id = 'p1'`,
        );
        expect(rows).toEqual([
            { resolution: 'hide', resolved_by: 'did:plc:admin' },
            { resolution: 'hide', resolved_by: 'did:plc:admin' },
        ]);
    });

    it('answers 0 when nothing was open', async () => {
        expect(await resolveContentReports('prompt', 'p1', 'dismiss', 'did:plc:admin')).toBe(0);
    });
});

describe('openReportsSummary', () => {
    it('counts open reports and dates the oldest, ignoring resolved ones', async () => {
        expect(await openReportsSummary()).toEqual({ count: 0, oldest: null });

        await report('p1');
        await harness.db.query(`UPDATE content_reports SET created_at = '2026-12-01T00:00:00Z'`);
        await report('p2');
        await report('p3');
        await resolveContentReports('prompt', 'p1', 'dismiss', 'did:plc:admin');

        const summary = await openReportsSummary();
        expect(summary.count).toBe(2);
        expect(summary.oldest!.getTime()).toBeGreaterThan(Date.parse('2026-12-01T00:00:00Z'));
    });
});
