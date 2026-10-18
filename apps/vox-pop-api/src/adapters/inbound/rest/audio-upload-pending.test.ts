import { describe, it, expect, vi, beforeEach } from 'vitest';
import { antiphonyOk, antiphonyError } from '../../../testing/factories.js';

/**
 * Tests for `POST /api/v1/audio/upload-pending` (F7 D pt.2) — the anonymous
 * staging route the off-domain embed uploads to. Covers: no auth required, the
 * size/MIME gates, parent-post validation against Antiphony (NOT legacy
 * Firestore), and the staging failure path.
 */

vi.mock('../../../lib/pending-uploads.js', () => ({
    createPendingUpload: vi.fn(),
    hashIp: vi.fn(() => 'iphash'),
    extractClientIp: vi.fn(() => '1.2.3.4'),
}));

vi.mock('../../../lib/antiphony-client.js', () => ({
    callAntiphonyJson: vi.fn(),
}));

vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

const { app } = await import('../../../app.js');
const { createPendingUpload } = await import('../../../lib/pending-uploads.js');
const { callAntiphonyJson } = await import('../../../lib/antiphony-client.js');

const audioFile = (bytes = 4096, type = 'audio/webm') =>
    new File([new Uint8Array(bytes)], 'reply.webm', { type });

/** The embed's request: multipart `file` + `promptId`, no Authorization header. */
const post = (file: File | null, promptId: string | null) => {
    const form = new FormData();
    if (file) form.append('file', file);
    if (promptId !== null) form.append('promptId', promptId);
    return app().request('/api/v1/audio/upload-pending', { method: 'POST', body: form });
};

beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(callAntiphonyJson).mockResolvedValue(antiphonyOk({ uri: 'at://x/p1', cid: 'c1' }));
    vi.mocked(createPendingUpload).mockResolvedValue({ pendingId: 'pend_abc' });
});

describe('POST /api/v1/audio/upload-pending', () => {
    it('stages the audio anonymously — no auth header needed', async () => {
        const res = await post(audioFile(), 'post-1');

        expect(res.status).toBe(200);
        await expect(res.json()).resolves.toEqual({ success: true, data: { pendingId: 'pend_abc' } });

        // Scoped to the post being replied to, so the reply-bind can refuse a
        // rebinding attempt against a different prompt.
        expect(createPendingUpload).toHaveBeenCalledWith(
            expect.objectContaining({ parentPostId: 'post-1', mimeType: 'audio/webm' }),
        );
    });

    it('validates the parent against Antiphony, not legacy Firestore', async () => {
        await post(audioFile(), 'post-1');

        // The id the embed carries is an ANTIPHONY POST ID — a legacy `prompts/`
        // lookup (what core-api did) could never resolve it. This is the whole
        // reason the route had to move.
        expect(callAntiphonyJson).toHaveBeenCalledWith(
            expect.anything(),
            'GET',
            '/api/v1/posts/post-1',
        );
    });

    it('404s an unknown parent post without staging any bytes', async () => {
        vi.mocked(callAntiphonyJson).mockResolvedValue(antiphonyError(404, 'not found'));

        const res = await post(audioFile(), 'ghost');

        expect(res.status).toBe(404);
        expect(createPendingUpload).not.toHaveBeenCalled();
    });

    // A failed check is not a missing prompt. A 404 tells the embed the prompt
    // is gone; a 502 tells it to retry, so the visitor keeps their recording.
    it.each([500, 502, 503, 401])('502s, not 404s, when the parent check fails upstream with %i', async (status) => {
        vi.mocked(callAntiphonyJson).mockResolvedValue(antiphonyError(status, 'internal detail'));

        const res = await post(audioFile(), 'post-1');

        expect(res.status).toBe(502);
        expect((await res.json()).error).toEqual({
            message: 'Upstream service unavailable',
            code: 'service_unavailable',
        });
        expect(createPendingUpload).not.toHaveBeenCalled();
    });

    it('400s a missing promptId', async () => {
        const res = await post(audioFile(), null);

        expect(res.status).toBe(400);
        expect(createPendingUpload).not.toHaveBeenCalled();
    });

    it('400s an unsupported audio type', async () => {
        const res = await post(audioFile(4096, 'application/pdf'), 'post-1');

        expect(res.status).toBe(400);
        expect(createPendingUpload).not.toHaveBeenCalled();
    });

    it('400s a file below the minimum size (garbage/empty recordings)', async () => {
        const res = await post(audioFile(100), 'post-1');

        expect(res.status).toBe(400);
        expect(createPendingUpload).not.toHaveBeenCalled();
    });

    it('400s an oversized file', async () => {
        const res = await post(audioFile(25 * 1024 * 1024 + 1), 'post-1');

        expect(res.status).toBe(400);
        expect(createPendingUpload).not.toHaveBeenCalled();
    });

    it('500s (not an opaque throw) when staging fails', async () => {
        vi.mocked(createPendingUpload).mockRejectedValue(new Error('bucket down'));

        const res = await post(audioFile(), 'post-1');

        expect(res.status).toBe(500);
        await expect(res.json()).resolves.toMatchObject({
            error: { message: 'Upload failed', code: 'internal_error' },
        });
    });

    // Public operation (openapi.public.json): each documented failure carries
    // the registry code the reference promises.
    it('returns the documented error codes', async () => {
        const missing = await post(audioFile(), null);
        expect((await missing.json()).error).toEqual({ message: 'Missing "promptId" field', code: 'validation_failed' });

        vi.mocked(callAntiphonyJson).mockResolvedValue(antiphonyError(404, 'not found'));
        const ghost = await post(audioFile(), 'ghost');
        expect((await ghost.json()).error).toEqual({ message: 'Prompt not found', code: 'not_found' });
    });

    // The multipart body is documented with a plain JSON Schema precisely so
    // that @hono/zod-openapi attaches no form validator or media-type gate.
    // A non-multipart body must still reach the handler's own parsing, not a
    // library 415 or a different 400.
    it('documents the body without validating it: a JSON body still gets the handler\'s 400', async () => {
        const res = await app().request('/api/v1/audio/upload-pending', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
        });

        expect(res.status).toBe(400);
        expect((await res.json()).error).toEqual({ message: 'Invalid multipart body', code: 'validation_failed' });
    });
});
