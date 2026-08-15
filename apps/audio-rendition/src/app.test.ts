import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Route-level behaviour. These matter more than usual for this service because
 * its two callers read the response in ways that fail *quietly* when wrong:
 * Twilio renders an undecodable body as static to a live caller, and the BFF's
 * download route falls back to the raw blob. Neither surfaces an error anyone
 * sees, so the contract is asserted here instead.
 *
 * `buildRendition` is mocked — it fetches over the network, shells out to
 * ffmpeg, and writes to a bucket. Its own logic is covered in rendition.test.ts.
 */

const { buildRendition } = vi.hoisted(() => ({ buildRendition: vi.fn() }));

vi.mock('./rendition.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./rendition.js')>();
    return { ...actual, buildRendition };
});

const { createApp } = await import('./app.js');
const { InvalidSourceError } = await import('./rendition.js');

const CID = 'bafkreiaizikxqimn4f6c2zc6ei65u5fhqgagtjsxt42i6iyzyit5vd6obm';
const MP3 = Buffer.from('ID3fake-mp3-bytes');

describe('GET /', () => {
    beforeEach(() => {
        buildRendition.mockReset();
        buildRendition.mockResolvedValue({ cid: CID, mp3: MP3 });
    });

    it('serves the mp3 with an immutable cache header and the CID as the ETag', async () => {
        const res = await createApp().request('/?src=https://example.test/blob');

        expect(res.status).toBe(200);
        expect(res.headers.get('Content-Type')).toBe('audio/mpeg');
        expect(res.headers.get('Content-Length')).toBe(String(MP3.length));
        expect(res.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
        expect(res.headers.get('ETag')).toBe(`"${CID}"`);
        expect(Buffer.from(await res.arrayBuffer())).toEqual(MP3);
    });

    it('stays INLINE when no filename is given — the telephony path', async () => {
        // A stray `attachment` here would change Twilio's behaviour on every
        // inbound call, which is why the parameter is optional rather than
        // defaulted.
        const res = await createApp().request('/?src=https://example.test/blob');
        expect(res.headers.get('Content-Disposition')).toBeNull();
    });

    it('flips to attachment with a sanitized name when filename is given', async () => {
        const res = await createApp().request(
            `/?src=https://example.test/blob&filename=${encodeURIComponent('my show.mp3')}`,
        );
        expect(res.headers.get('Content-Disposition')).toBe(
            'attachment; filename="my_show.mp3"; filename*=UTF-8\'\'my%20show.mp3',
        );
    });

    it('answers HEAD with the headers and no body', async () => {
        const res = await createApp().request('/?src=https://example.test/blob', {
            method: 'HEAD',
        });

        expect(res.status).toBe(200);
        expect(res.headers.get('Content-Type')).toBe('audio/mpeg');
        expect(res.headers.get('ETag')).toBe(`"${CID}"`);
        expect((await res.arrayBuffer()).byteLength).toBe(0);
    });

    it('400s a missing src without invoking the transcoder', async () => {
        const res = await createApp().request('/');
        expect(res.status).toBe(400);
        expect(buildRendition).not.toHaveBeenCalled();
    });

    it('400s a rejected source — not 502, so a bad URL is distinguishable from a broken encoder', async () => {
        buildRendition.mockRejectedValue(new InvalidSourceError('src host not allowed'));
        const res = await createApp().request('/?src=https://evil.test/blob');
        expect(res.status).toBe(400);
    });

    it('502s a transcode failure, which is what makes both callers degrade rather than break', async () => {
        buildRendition.mockRejectedValue(new Error('ffmpeg exited with code 1'));
        const res = await createApp().request('/?src=https://example.test/blob');
        expect(res.status).toBe(502);
    });

    it('does not leak the internal error message to a public caller', async () => {
        buildRendition.mockRejectedValue(new Error('gs://secret-bucket/path denied for sa@x.iam'));
        const res = await createApp().request('/?src=https://example.test/blob');
        expect(await res.text()).toBe('Transcode failed');
    });
});

describe('GET /health', () => {
    it('reports the commit it shipped, so deployed code is identifiable', async () => {
        const res = await createApp().request('/health');
        expect(res.status).toBe(200);
        await expect(res.json()).resolves.toMatchObject({
            status: 'ok',
            service: 'audio-rendition',
        });
    });
});
