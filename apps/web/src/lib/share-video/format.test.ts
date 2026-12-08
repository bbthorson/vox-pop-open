// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { PROMPT_MAX_DURATION_MS } from 'shared/types/audio-limits';
import { SHARE_FORMATS } from './format';
import { SHARE_VIDEO } from './timeline';

/**
 * Bluesky's web composer re-encodes files of 25 MB or more (verified,
 * 2026-11-13), which would soften the burned-in captions.
 */
const BLUESKY_REENCODE_BYTES = 25_000_000;

describe('share video file size', () => {
    for (const format of SHARE_FORMATS) {
        it(`keeps ${format.id} under 25 MB at the prompt cap plus the end card`, () => {
            const seconds = PROMPT_MAX_DURATION_MS / 1000 + SHARE_VIDEO.outroSeconds;
            const bytes = ((format.videoBitrate + SHARE_VIDEO.audioBitrate) * seconds) / 8;
            expect(bytes).toBeLessThan(BLUESKY_REENCODE_BYTES);
        });
    }
});
