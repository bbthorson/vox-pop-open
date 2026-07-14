import { describe, it, expect } from 'vitest';
import { DASHBOARD_CONFIG } from './dashboard';

// The `getAudioProxyUrl` suite is gone with the helper (Stream 4 F7 B): audio
// URLs now arrive from the BFF already signed and playable, so there is no
// proxy URL left to build.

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
