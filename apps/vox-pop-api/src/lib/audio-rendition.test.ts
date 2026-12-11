import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Context } from 'hono';

/**
 * Tests for `lib/audio-rendition.ts`: the kill switch, and the probe that lets
 * the download route choose `mp3` or the honest `original` before the creator
 * clicks. The read itself (`fetchAntiphonyAudio`) is covered in
 * `antiphony-client.test.ts`; here it is mocked to its outcomes.
 */

const { fetchAntiphonyAudio } = vi.hoisted(() => ({ fetchAntiphonyAudio: vi.fn() }));
vi.mock('./antiphony-client.js', () => ({ fetchAntiphonyAudio }));

const { antiphonyServesRenditions, isRenditionReady } = await import('./audio-rendition.js');

const SOURCE = { blobPath: 'blobs/voxpop/bafkreiabc', cid: 'bafkreiabc' };
const c = {} as Context;

beforeEach(() => {
    // `AUDIO_RENDITION_FUNCTION_URL` was seeded here until `apps/audio-rendition`
    // was deleted. Nothing reads it now; a leftover value in a developer's shell
    // must not resurrect a provider that no longer exists.
    vi.stubEnv('AUDIO_RENDITION_FUNCTION_URL', undefined);
    vi.stubEnv('ANTIPHONY_RENDITIONS', undefined);
});

describe('antiphonyServesRenditions', () => {
    it('is off unless the flag is exactly "true"', () => {
        expect(antiphonyServesRenditions()).toBe(false);

        // A half-set flag must not half-cut-over, so every near-miss reads as off.
        for (const value of ['1', 'yes', 'TRUE', 'True', 'false', '']) {
            vi.stubEnv('ANTIPHONY_RENDITIONS', value);
            expect(antiphonyServesRenditions()).toBe(false);
        }

        vi.stubEnv('ANTIPHONY_RENDITIONS', 'true');
        expect(antiphonyServesRenditions()).toBe(true);
    });
});

describe('isRenditionReady', () => {
    it('serves nothing while the flag is unset, without calling Antiphony', async () => {
        // The flag is the only switch. Unset means no rendition at all, and the
        // download degrades to the raw stored blob rather than 500ing.
        await expect(isRenditionReady(c, SOURCE, 'u1')).resolves.toBe(false);
        expect(fetchAntiphonyAudio).not.toHaveBeenCalled();
    });

    it('ignores a stale AUDIO_RENDITION_FUNCTION_URL in the environment', async () => {
        // The deleted service's var must have no effect at all.
        vi.stubEnv('AUDIO_RENDITION_FUNCTION_URL', 'https://fn.example/audioRendition');
        await expect(isRenditionReady(c, SOURCE, 'u1')).resolves.toBe(false);
        expect(fetchAntiphonyAudio).not.toHaveBeenCalled();
    });

    it('probes one byte of the mp3 rendition as the viewer, and releases the body', async () => {
        vi.stubEnv('ANTIPHONY_RENDITIONS', 'true');
        const cancel = vi.fn().mockResolvedValue(undefined);
        fetchAntiphonyAudio.mockResolvedValue({
            ok: true,
            body: { cancel },
            contentType: 'audio/mpeg',
            contentLength: 1,
        });

        await expect(isRenditionReady(c, SOURCE, 'u-viewer')).resolves.toBe(true);
        expect(fetchAntiphonyAudio).toHaveBeenCalledWith(
            c,
            SOURCE,
            expect.objectContaining({ actingActor: 'u-viewer', format: 'mp3', range: 'bytes=0-0' }),
        );
        expect(cancel).toHaveBeenCalled();
    });

    it('fails closed onto the raw blob when the rendition cannot be read', async () => {
        // Antiphony can fail a transcode; a worse download beats a broken one.
        vi.stubEnv('ANTIPHONY_RENDITIONS', 'true');
        fetchAntiphonyAudio.mockResolvedValue({ ok: false, status: 404, code: 'AUDIO_NOT_FOUND', message: 'x' });
        await expect(isRenditionReady(c, SOURCE, 'u1')).resolves.toBe(false);
    });
});
