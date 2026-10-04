import { describe, expect, it } from 'vitest';
import { engagementState } from './prompt-engagement';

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
