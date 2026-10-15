import { describe, it, expect } from 'vitest';
import { summarizeReach, formatReplyRate, engagementState, describePromptPerformance, REPLY_RATE_MIN_VIEWS } from './prompt-performance';

/**
 * `specs/prompt-reach-analytics.md` § 10. Each case here is a rule about how a
 * number should be READ, which is why they are tested away from the JSX: the
 * risk is not that the panel renders wrong, it is that it renders a true number
 * a creator will draw a false conclusion from.
 */

const prompt = (analytics: { views?: number; listens?: number } | undefined, replyCount: number) =>
    ({ analytics, replyCount }) as Parameters<typeof summarizeReach>[0];

describe('summarizeReach', () => {
    it('says "untracked" for a prompt with replies but no counters', async () => {
        // The historical case: published before the counters existed. "0 views"
        // beside "12 replies" would be a falsehood sitting next to its own
        // refutation.
        expect(summarizeReach(prompt(undefined, 12))).toEqual({ state: 'untracked' });
    });

    it('says zero, not "untracked", when nothing has happened at all', async () => {
        // No counters AND no replies is a brand-new prompt, not a historical
        // one. "0 views" is simply true here.
        const r = summarizeReach(prompt(undefined, 0));
        expect(r).toMatchObject({ state: 'tracked', views: 0, replies: 0, replyRate: null });
        expect(r.state === 'tracked' && r.note).toMatch(/share the link/i);
    });

    it('withholds a reply rate below the floor', async () => {
        // 1 reply from 3 views is 33%, and rendering that would invite a
        // decision no sample this size supports.
        const r = summarizeReach(prompt({ views: 3 }, 1));
        expect(r).toMatchObject({ state: 'tracked', views: 3, replies: 1, replyRate: null });
        expect(r.state === 'tracked' && r.note).toMatch(/too few views/i);
    });

    it('computes a reply rate at the floor exactly', async () => {
        const r = summarizeReach(prompt({ views: REPLY_RATE_MIN_VIEWS }, 5));
        expect(r).toMatchObject({ replyRate: 5 / REPLY_RATE_MIN_VIEWS, note: null });
    });

    it('names the prompt problem when views are healthy and replies are zero', async () => {
        // The diagnosis the whole feature exists to enable: they saw it and did
        // not answer, so the ask is what needs changing — not the distribution.
        const r = summarizeReach(prompt({ views: 240 }, 0));
        expect(r).toMatchObject({ replyRate: 0 });
        expect(r.state === 'tracked' && r.note).toMatch(/not answering/i);
    });

    it('carries listens through only when they exist', async () => {
        expect(summarizeReach(prompt({ views: 30 }, 1))).toMatchObject({ listens: undefined });
        expect(summarizeReach(prompt({ views: 30, listens: 12 }, 1))).toMatchObject({ listens: 12 });
    });

    it('treats a missing replyCount as zero', async () => {
        expect(summarizeReach({ analytics: { views: 40 } } as Parameters<typeof summarizeReach>[0]))
            .toMatchObject({ replies: 0 });
    });
});

describe('formatReplyRate', () => {
    it('keeps a decimal below 10% so a small real rate is not rounded away', async () => {
        // 12 replies from 240 views. Rounding this to "5%" is fine; rounding
        // 0.4% to "0%" would read as "nobody replied", which is false.
        expect(formatReplyRate(12 / 240)).toBe('5.0%');
        expect(formatReplyRate(1 / 240)).toBe('0.4%');
    });

    it('drops the decimal at 10% and above', async () => {
        expect(formatReplyRate(0.25)).toBe('25%');
    });
});
const withEnrichment = (scored: number, pending: number, gated: number) => ({
    analytics: { enrichment: { scored, pending, gated } },
});

describe('engagementState', () => {
    it('is empty when the BFF sent no rollup (no replies, or not the author)', () => {
        expect(engagementState({ analytics: undefined })).toBe('empty');
        expect(engagementState({ analytics: { views: 10 } })).toBe('empty');
    });

    it('shows the numbers once anything is scored, even beside gated replies', () => {
        expect(engagementState(withEnrichment(1, 0, 5))).toBe('scored');
    });

    it('is gated, not pending, when every reply was skipped for the plan', () => {
        expect(engagementState(withEnrichment(0, 0, 3))).toBe('gated');
    });

    it('is pending while replies are still being scored', () => {
        expect(engagementState(withEnrichment(0, 2, 0))).toBe('pending');
        expect(engagementState(withEnrichment(0, 1, 4))).toBe('pending');
    });

    it('is empty when replies exist but none can be scored', () => {
        expect(engagementState(withEnrichment(0, 0, 0))).toBe('empty');
    });
});

describe('describePromptPerformance', () => {
    const base = (analytics: object | undefined, replyCount: number) =>
        ({ analytics, replyCount }) as Parameters<typeof describePromptPerformance>[0];

    it('explains an untracked prompt instead of printing zero views', () => {
        expect(describePromptPerformance(base(undefined, 4)).reach.kind).toBe('untracked');
    });

    it('shows a dash (null) for the reply rate under the view floor, and hides listens until counted', () => {
        const r = describePromptPerformance(base({ views: 3 }, 1)).reach;
        expect(r).toMatchObject({ kind: 'tracked' });
        if (r.kind !== 'tracked') throw new Error('unreachable');
        expect(r.stats).toEqual([
            { label: 'Views', value: '3' },
            { label: 'Reply rate', value: null },
        ]);
    });

    it('computes the reply rate and sentiment shares', () => {
        const d = describePromptPerformance(
            base(
                {
                    views: 50,
                    listens: 20,
                    avgEngagementScore: 7.25,
                    sentimentBreakdown: { positive: 3, neutral: 1, negative: 0 },
                    enrichment: { scored: 4, pending: 0, gated: 0 },
                },
                10,
            ),
        );
        expect(d.summary).toEqual({ replies: 10, avgEngagement: '7.3 / 10', avgEngagementHint: undefined });
        if (d.sentiment.kind !== 'chart') throw new Error('expected chart');
        expect(d.sentiment.segments.map((s) => s.percent)).toEqual([75, 25, 0]);
    });

    it('never promises scoring to a gated account', () => {
        const d = describePromptPerformance(base({ views: 1, enrichment: { scored: 0, pending: 0, gated: 2 } }, 2));
        expect(d.sentiment).toEqual({ kind: 'gated' });
        expect(d.summary.avgEngagementHint).toBe('Not included in your plan');
    });

    it('says scoring is pending only when replies are on their way', () => {
        const d = describePromptPerformance(base({ views: 1, enrichment: { scored: 0, pending: 1, gated: 0 } }, 1));
        expect(d.summary.avgEngagementHint).toBe('Scoring replies…');
        expect(d.sentiment).toMatchObject({ kind: 'empty', message: expect.stringContaining('AI enrichment') });
    });
});
