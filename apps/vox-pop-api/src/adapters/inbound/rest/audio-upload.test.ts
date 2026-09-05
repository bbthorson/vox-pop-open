import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Tests for `POST /api/v1/audio/upload` (F7 D). The route's own concerns:
 * auth, multipart parsing, the size/MIME gate, and that it relays Antiphony's
 * blob ref (rather than a URL — the whole point of the stream).
 */

vi.mock('../../../lib/antiphony-client.js', () => ({
    uploadBlobToAntiphony: vi.fn(),
}));

vi.mock('../../../lib/auth/session-verifier.js', () => ({
    sessionVerifier: { verifyToken: vi.fn() },
}));


process.env.LOG_LEVEL = 'silent';

const { app } = await import('../../../app.js');
const { uploadBlobToAntiphony } = await import('../../../lib/antiphony-client.js');
const { sessionVerifier } = await import('../../../lib/auth/session-verifier.js');

const BLOB = {
    $type: 'blob' as const,
    ref: { $link: 'bafyreiaudio123' },
    mimeType: 'audio/webm',
    size: 2048,
};

/** A multipart POST carrying a single `file` part, as the browser sends it. */
const upload = (file: File | null, extra: Record<string, string> = {}) => {
    const form = new FormData();
    if (file) form.append('file', file);
    return app().request('/api/v1/audio/upload', {
        method: 'POST',
        headers: { authorization: 'Bearer t', ...extra },
        body: form,
    });
};

const audioFile = (bytes = 1024, type = 'audio/webm', name = 'reply.webm') =>
    new File([new Uint8Array(bytes)], name, { type });

beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-1', audience: 'creator' });
    vi.mocked(uploadBlobToAntiphony).mockResolvedValue({ ok: true, status: 200, data: { blob: BLOB } });
});

describe('POST /api/v1/audio/upload', () => {
    it('401s without auth, without touching Antiphony', async () => {
        const form = new FormData();
        form.append('file', audioFile());
        const res = await app().request('/api/v1/audio/upload', { method: 'POST', body: form });

        expect(res.status).toBe(401);
        expect(uploadBlobToAntiphony).not.toHaveBeenCalled();
    });

    it('accepts a responder — this is where apps/public puts the recorded reply', async () => {
        // One of the three routes the responder tier may reach. If this ever
        // starts 403ing, phone-verified replies stop working on apps/public and
        // nothing else in the suite would say so.
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({
            uid: 'u-responder',
            audience: 'responder',
        });

        const res = await upload(audioFile(2048));

        expect(res.status).toBe(200);
        expect(uploadBlobToAntiphony).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ actingActor: 'u-responder' }),
        );
    });

    it('returns the Antiphony blob ref (NOT a url) and acts as the viewer', async () => {
        const res = await upload(audioFile(2048));

        expect(res.status).toBe(200);
        await expect(res.json()).resolves.toEqual({ success: true, data: { blob: BLOB } });

        // The acting actor is what lets Antiphony's requireAuth admit the BFF's
        // service token; without it the upload 401s upstream. The `File` is
        // forwarded as-is (not buffered) — it carries its own MIME type.
        expect(uploadBlobToAntiphony).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ actingActor: 'u-1' }),
        );
        const [, arg] = vi.mocked(uploadBlobToAntiphony).mock.calls[0];
        expect(arg.file).toBeInstanceOf(File);
        expect((arg.file as File).type).toBe('audio/webm');
    });

    it('400s a missing file field', async () => {
        const res = await upload(null);

        expect(res.status).toBe(400);
        expect(uploadBlobToAntiphony).not.toHaveBeenCalled();
    });

    it('400s an unsupported audio type', async () => {
        const res = await upload(audioFile(1024, 'application/pdf', 'x.pdf'));

        expect(res.status).toBe(400);
        await expect(res.json()).resolves.toMatchObject({
            error: { message: expect.stringContaining('Unsupported audio type') },
        });
        expect(uploadBlobToAntiphony).not.toHaveBeenCalled();
    });

    it('400s an oversized file locally, rather than streaming 25MB+ upstream', async () => {
        const res = await upload(audioFile(25 * 1024 * 1024 + 1));

        expect(res.status).toBe(400);
        expect(uploadBlobToAntiphony).not.toHaveBeenCalled();
    });

    it('relays an upstream failure with its envelope', async () => {
        vi.mocked(uploadBlobToAntiphony).mockResolvedValue({
            ok: false,
            status: 503,
            errorBody: {
                success: false,
                error: { message: 'Antiphony client not configured' },
                requestId: 'r-1',
            },
        });

        const res = await upload(audioFile());

        expect(res.status).toBe(503);
        await expect(res.json()).resolves.toMatchObject({
            error: { message: 'Antiphony client not configured' },
        });
    });
});
