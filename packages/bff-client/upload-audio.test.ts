import { describe, it, expect, vi } from 'vitest';
import { normalizeAudioMimeType, uploadAudioViaBff } from './upload-audio';

describe('normalizeAudioMimeType', () => {
    it('keeps a bare allowed audio type unchanged', () => {
        expect(normalizeAudioMimeType('audio/webm', 'prompt.webm')).toBe('audio/webm');
        expect(normalizeAudioMimeType('audio/m4a', 'prompt.m4a')).toBe('audio/m4a');
    });

    it('strips codec parameters MediaRecorder appends', () => {
        expect(normalizeAudioMimeType('audio/webm;codecs=opus', 'prompt.webm')).toBe('audio/webm');
        expect(normalizeAudioMimeType('audio/mp4; codecs="mp4a.40.2"', 'prompt.m4a')).toBe('audio/mp4');
    });

    it('falls back to the filename extension for a generic/empty type', () => {
        expect(normalizeAudioMimeType('application/octet-stream', 'reply.webm')).toBe('audio/webm');
        expect(normalizeAudioMimeType('', 'reply.m4a')).toBe('audio/m4a');
        expect(normalizeAudioMimeType(undefined, 'reply.webm')).toBe('audio/webm');
    });
});

describe('uploadAudioViaBff', () => {
    const BLOB = {
        $type: 'blob' as const,
        ref: { $link: 'bafyreiaudio123' },
        mimeType: 'audio/webm',
        size: 2048,
    };

    const ok = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), {
            status,
            headers: { 'content-type': 'application/json' },
        });

    it('POSTs multipart to /audio/upload and returns the parsed blob ref', async () => {
        const raw = vi.fn().mockResolvedValue(ok({ success: true, data: { blob: BLOB } }));
        const blob = new Blob(['audio-bytes'], { type: 'audio/webm' });

        await expect(uploadAudioViaBff(blob, raw, 'reply.webm')).resolves.toEqual(BLOB);

        const [path, init] = raw.mock.calls[0];
        expect(path).toBe('/audio/upload');
        expect(init.method).toBe('POST');
        expect(init.body).toBeInstanceOf(FormData);
        expect((init.body as FormData).get('file')).toBeInstanceOf(Blob);
    });

    it("sends parentPostId for a reply's audio, and nothing extra for a prompt's", async () => {
        const raw = vi.fn().mockImplementation(async () => ok({ success: true, data: { blob: BLOB } }));
        const blob = new Blob(['audio-bytes'], { type: 'audio/webm' });

        await uploadAudioViaBff(blob, raw, 'reply.webm', { parentPostId: 'p1' });
        await uploadAudioViaBff(blob, raw, 'prompt.webm');

        expect((raw.mock.calls[0][1].body as FormData).get('parentPostId')).toBe('p1');
        expect((raw.mock.calls[1][1].body as FormData).has('parentPostId')).toBe(false);
    });

    it('normalizes a codec-suffixed MIME so the upload passes the exact-match gate', async () => {
        const raw = vi.fn().mockResolvedValue(ok({ success: true, data: { blob: BLOB } }));
        const blob = new Blob(['x'], { type: 'audio/webm;codecs=opus' });

        await uploadAudioViaBff(blob, raw, 'reply.webm');

        const file = (raw.mock.calls[0][1].body as FormData).get('file') as File;
        expect(file.type).toBe('audio/webm');
    });

    it('throws with the server message on a failed upload', async () => {
        const raw = vi
            .fn()
            .mockResolvedValue(ok({ success: false, error: { message: 'File too large (max 25MB)' } }, 400));

        await expect(
            uploadAudioViaBff(new Blob(['x'], { type: 'audio/webm' }), raw),
        ).rejects.toThrow('File too large (max 25MB)');
    });

    it('rejects a malformed ref here, rather than letting the post write fail later', async () => {
        // A legacy-shaped (string) ref must not slip through into an embed —
        // Antiphony would bounce the *next* call with an opaque 400.
        const raw = vi.fn().mockResolvedValue(
            ok({
                success: true,
                data: { blob: { $type: 'blob', ref: 'https://storage/x.webm', mimeType: 'audio/webm', size: 1 } },
            }),
        );

        await expect(
            uploadAudioViaBff(new Blob(['x'], { type: 'audio/webm' }), raw),
        ).rejects.toThrow();
    });
});
