import { describe, it, expect } from 'vitest';
import { summarizeReach, formatReplyRate, REPLY_RATE_MIN_VIEWS } from './prompt-reach';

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
