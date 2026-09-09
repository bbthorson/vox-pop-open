import { describe, it, expect } from 'vitest';
import {
    PROMPT_MAX_DURATION_MS,
    REPLY_MAX_DURATION_MS,
    REPLY_MAX_DURATION_SECONDS,
} from './audio-limits';

/**
 * These pin the *numbers*, which is the whole reason the module exists: five
 * surfaces that share no code read them, and a silent change to either one
 * changes what every recorder on every platform does.
 *
 * The Bluesky ceiling below is the only external constraint in here, and it is
 * asserted rather than commented because it is the reason the prompt cap is
 * ninety seconds instead of something rounder.
 */
describe('recording duration caps', () => {
    it('caps prompts at 90 seconds', () => {
        expect(PROMPT_MAX_DURATION_MS).toBe(90_000);
    });

    it('caps replies at 5 minutes', () => {
        expect(REPLY_MAX_DURATION_MS).toBe(300_000);
    });

    it('keeps a prompt postable as a single Bluesky video', () => {
        // `app.bsky.embed.video` tops out at ~3 minutes. A prompt has to fit
        // inside that WITH room left for a call-to-action outro, or the
        // shareable audiogram stops being one post.
        const BLUESKY_VIDEO_CEILING_MS = 3 * 60 * 1000;
        expect(PROMPT_MAX_DURATION_MS).toBeLessThan(BLUESKY_VIDEO_CEILING_MS);
    });

    it('gives a reply more room than a prompt', () => {
        // A prompt is a question and a reply is the answer. If this ever
        // inverts, one of the two numbers was edited without reading the other.
        expect(REPLY_MAX_DURATION_MS).toBeGreaterThan(PROMPT_MAX_DURATION_MS);
    });

    it('derives the seconds form from the milliseconds one', () => {
        // Twilio's `maxLength` is in seconds. Two literals for one limit is the
        // drift this module exists to prevent.
        expect(REPLY_MAX_DURATION_SECONDS).toBe(REPLY_MAX_DURATION_MS / 1000);
        expect(Number.isInteger(REPLY_MAX_DURATION_SECONDS)).toBe(true);
    });
});
