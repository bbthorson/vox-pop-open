import { describe, it, expect } from 'vitest';
import { getAudioProxyUrl, DASHBOARD_CONFIG } from './dashboard';

describe('getAudioProxyUrl', () => {
    it('encodes the audio URL as a query parameter', () => {
        const url = 'https://storage.googleapis.com/bucket/replies/p1/user_123.webm';
        const result = getAudioProxyUrl(url);
        expect(result).toBe(`/api/v1/audio?url=${encodeURIComponent(url)}`);
    });

    it('handles URLs with special characters', () => {
        const url = 'https://storage.googleapis.com/bucket/audio/file name (1).webm';
        const result = getAudioProxyUrl(url);
        expect(result).toContain('/api/v1/audio?url=');
        expect(decodeURIComponent(result.split('?url=')[1])).toBe(url);
    });
});

describe('DASHBOARD_CONFIG.ENGAGEMENT_SCORE', () => {
    it('has HIGH_THRESHOLD greater than LOW_THRESHOLD', () => {
        expect(DASHBOARD_CONFIG.ENGAGEMENT_SCORE.HIGH_THRESHOLD).toBeGreaterThan(
            DASHBOARD_CONFIG.ENGAGEMENT_SCORE.LOW_THRESHOLD
        );
    });

    it('thresholds are within the 1-10 engagement score range', () => {
        expect(DASHBOARD_CONFIG.ENGAGEMENT_SCORE.HIGH_THRESHOLD).toBeGreaterThanOrEqual(1);
        expect(DASHBOARD_CONFIG.ENGAGEMENT_SCORE.HIGH_THRESHOLD).toBeLessThanOrEqual(10);
        expect(DASHBOARD_CONFIG.ENGAGEMENT_SCORE.LOW_THRESHOLD).toBeGreaterThanOrEqual(1);
        expect(DASHBOARD_CONFIG.ENGAGEMENT_SCORE.LOW_THRESHOLD).toBeLessThanOrEqual(10);
    });
});
