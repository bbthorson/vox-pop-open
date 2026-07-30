import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * The whole point of this module is that Twilio does NOT tell us when it can't
 * play something — it renders static and reports no error. So the cases worth
 * pinning down are the ones where a wrong `true` would put noise on a live call.
 */

process.env.LOG_LEVEL = 'silent';

const { isTwilioPlayable } = await import('./playable-audio.js');

const URL = 'https://storage.googleapis.com/blob?sig=abc';

function respondWith(contentType: string | null, status = 206): void {
    vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
            ok: status >= 200 && status < 300,
            status,
            headers: { get: (h: string) => (h.toLowerCase() === 'content-type' ? contentType : null) },
        }),
    );
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe('isTwilioPlayable', () => {
    it('accepts mp3', async () => {
        respondWith('audio/mpeg');
        expect(await isTwilioPlayable(URL)).toBe(true);
    });

    it('accepts wav', async () => {
        respondWith('audio/wav');
        expect(await isTwilioPlayable(URL)).toBe(true);
    });

    it('tolerates charset parameters and casing', async () => {
        respondWith('AUDIO/MPEG; charset=binary');
        expect(await isTwilioPlayable(URL)).toBe(true);
    });

    // The regression this module exists for.
    it('rejects webm — the format MediaRecorder produces', async () => {
        respondWith('audio/webm');
        expect(await isTwilioPlayable(URL)).toBe(false);
    });

    it('rejects ogg/opus', async () => {
        respondWith('audio/ogg');
        expect(await isTwilioPlayable(URL)).toBe(false);
    });

    it('probes with a ranged GET, not HEAD (GCS signs per-method)', async () => {
        respondWith('audio/mpeg');
        await isTwilioPlayable(URL);

        const [, init] = vi.mocked(fetch).mock.calls[0];
        expect(init?.method).toBe('GET');
        expect((init?.headers as Record<string, string>).Range).toBe('bytes=0-0');
    });

    it('fails closed on a non-2xx response', async () => {
        respondWith('audio/mpeg', 403);
        expect(await isTwilioPlayable(URL)).toBe(false);
    });

    it('fails closed when the server sends no content-type', async () => {
        respondWith(null);
        expect(await isTwilioPlayable(URL)).toBe(false);
    });

    it('fails closed when the probe throws', async () => {
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
        expect(await isTwilioPlayable(URL)).toBe(false);
    });
});
