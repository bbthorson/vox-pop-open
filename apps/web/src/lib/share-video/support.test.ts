// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
    detectShareVideoSupport,
    unsupportedMessage,
    videoEncoderConfig,
    type CodecEnvironment,
} from './support';

type Answer = boolean | 'throw';

function probe<C extends { codec: string }>(answers: Record<string, Answer>) {
    const seen: string[] = [];
    return {
        seen,
        api: {
            async isConfigSupported(config: C) {
                seen.push(config.codec);
                const a = answers[config.codec] ?? false;
                if (a === 'throw') throw new TypeError('unsupported config');
                return { supported: a };
            },
        },
    };
}

function env(video: Record<string, Answer>, audio: Record<string, Answer>): CodecEnvironment {
    return {
        VideoEncoder: probe<VideoEncoderConfig>(video).api,
        AudioEncoder: probe<AudioEncoderConfig>(audio).api,
        hasVideoFrame: true,
        hasAudioData: true,
    };
}

describe('detectShareVideoSupport', () => {
    it('is supported when H.264 and AAC both encode', async () => {
        await expect(
            detectShareVideoSupport(env({ 'avc1.42001f': true }, { 'mp4a.40.2': true })),
        ).resolves.toEqual({ ok: true });
    });

    it('reports missing WebCodecs', async () => {
        await expect(
            detectShareVideoSupport({ hasVideoFrame: false, hasAudioData: false }),
        ).resolves.toEqual({ ok: false, reason: 'no-webcodecs' });
        await expect(
            detectShareVideoSupport({ ...env({}, {}), hasVideoFrame: false }),
        ).resolves.toEqual({ ok: false, reason: 'no-webcodecs' });
    });

    it('reports no H.264, including when the probe throws', async () => {
        await expect(
            detectShareVideoSupport(env({ 'avc1.42001f': false }, { 'mp4a.40.2': true })),
        ).resolves.toEqual({ ok: false, reason: 'no-h264' });
        await expect(
            detectShareVideoSupport(env({ 'avc1.42001f': 'throw' }, { 'mp4a.40.2': true })),
        ).resolves.toEqual({ ok: false, reason: 'no-h264' });
    });

    it('does not fall back to Opus when AAC is missing', async () => {
        const audio = probe<AudioEncoderConfig>({ 'mp4a.40.2': false, opus: true });
        const result = await detectShareVideoSupport({
            ...env({ 'avc1.42001f': true }, {}),
            AudioEncoder: audio.api,
        });
        expect(result).toEqual({ ok: false, reason: 'no-aac' });
        expect(audio.seen).toEqual(['mp4a.40.2']);
    });

    it('probes the config actually used for the chosen format', async () => {
        const seen: VideoEncoderConfig[] = [];
        const video = {
            async isConfigSupported(config: VideoEncoderConfig) {
                seen.push(config);
                // A browser that takes the square frame but not the tall one.
                return { supported: config.height <= 720 };
            },
        };
        const base = { ...env({}, { 'mp4a.40.2': true }), VideoEncoder: video };
        await expect(detectShareVideoSupport(base)).resolves.toEqual({ ok: true });
        await expect(detectShareVideoSupport(base, 'portrait')).resolves.toEqual({ ok: false, reason: 'no-h264' });
        expect(seen.map((c) => [c.width, c.height])).toEqual([
            [720, 720],
            [720, 1280],
        ]);
    });

    it('keeps the spike config for square and fits portrait in the same level', () => {
        expect(videoEncoderConfig()).toMatchObject({ codec: 'avc1.42001f', width: 720, height: 720 });
        expect(videoEncoderConfig('portrait')).toMatchObject({ codec: 'avc1.42001f', width: 720, height: 1280 });
    });

    it('has a sentence for every reason', () => {
        for (const reason of ['no-webcodecs', 'no-h264', 'no-aac'] as const) {
            expect(unsupportedMessage(reason).length).toBeGreaterThan(10);
            // Bluesky also takes WebM; the reason for H.264 + AAC is every network.
            expect(unsupportedMessage(reason)).not.toMatch(/Bluesky/);
        }
    });
});
