import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Tests for `POST /api/v1/system/audio/upload` (Stream 4 F7 C) — the system-auth
 * twin of the authenticated upload, for channels whose caller can hold no bearer
 * (telephony voicemail; the Android app next).
 */

vi.mock('../../../lib/antiphony-client.js', () => ({
    uploadBlobToAntiphony: vi.fn(),
}));

vi.mock('../../../lib/reply-space.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/reply-space.js')>()),
    replySpaceForParent: vi.fn(),
}));

vi.mock('../../../lib/auth/session-verifier.js', () => ({
    sessionVerifier: { verifyToken: vi.fn() },
}));


process.env.LOG_LEVEL = 'silent';

const { app } = await import('../../../app.js');
const { uploadBlobToAntiphony } = await import('../../../lib/antiphony-client.js');
const { replySpaceForParent } = await import('../../../lib/reply-space.js');

const SYSTEM_TOKEN = 'test-system-token-1234567890abcd'; // 32 chars
const sysAuth = { authorization: `Bearer ${SYSTEM_TOKEN}` };

const BLOB = {
    $type: 'blob' as const,
    ref: { $link: 'bafyCID' },
    mimeType: 'audio/mpeg',
    size: 3,
};

function form(over: { file?: Blob | null; filename?: string; authorUid?: string | null } = {}) {
    const fd = new FormData();
    const file = over.file === undefined
        ? new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/mpeg' })
        : over.file;
    if (file) fd.append('file', file, over.filename ?? 'voicemail.mp3');
    const uid = over.authorUid === undefined ? 'uid_caller' : over.authorUid;
    if (uid) fd.append('authorUid', uid);
    return fd;
}

const post = (fd: FormData, headers: Record<string, string> = sysAuth) =>
    app().request('/api/v1/system/audio/upload', { method: 'POST', headers, body: fd });

const originalToken = process.env.SYSTEM_AUTH_TOKEN;
beforeEach(() => {
    vi.resetAllMocks();
    process.env.SYSTEM_AUTH_TOKEN = SYSTEM_TOKEN;
    vi.mocked(uploadBlobToAntiphony).mockResolvedValue({ ok: true, status: 200, data: { blob: BLOB } });
});
afterEach(() => {
    process.env.SYSTEM_AUTH_TOKEN = originalToken;
});

describe('POST /system/audio/upload', () => {
    it("stores a voicemail in its prompt's reply space, acting as the caller", async () => {
        const space = { type: 'audio.voxpop.space.replies', skey: 'post_ext' };
        vi.mocked(replySpaceForParent).mockResolvedValue(space);
        const fd = form();
        fd.append('parentPostId', 'post_ext');

        const res = await post(fd);

        expect(res.status).toBe(200);
        expect(replySpaceForParent).toHaveBeenCalledWith(expect.anything(), 'post_ext', 'uid_caller');
        expect(uploadBlobToAntiphony).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ actingActor: 'uid_caller', space }),
        );
    });

    it('400s a malformed parentPostId', async () => {
        const fd = form();
        fd.append('parentPostId', 'a/b');

        const res = await post(fd);

        expect(res.status).toBe(400);
        expect(uploadBlobToAntiphony).not.toHaveBeenCalled();
    });

    it('401s without system-auth — and never touches Antiphony', async () => {
        const res = await post(form(), {});
        expect(res.status).toBe(401);
        expect(uploadBlobToAntiphony).not.toHaveBeenCalled();
    });

    it('uploads as the asserted author and returns the blob ref', async () => {
        const res = await post(form());
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.data.blob).toEqual(BLOB);
        expect(vi.mocked(uploadBlobToAntiphony).mock.calls[0][1]).toMatchObject({
            actingActor: 'uid_caller',
            filename: 'voicemail.mp3',
        });
    });

    it('400s without an authorUid — Antiphony 401s a service token asserting no actor', async () => {
        const res = await post(form({ authorUid: null }));
        expect(res.status).toBe(400);
        expect(uploadBlobToAntiphony).not.toHaveBeenCalled();
    });

    it('400s without a file', async () => {
        const res = await post(form({ file: null }));
        expect(res.status).toBe(400);
        expect(uploadBlobToAntiphony).not.toHaveBeenCalled();
    });

    it('rejects an unsupported audio type before streaming it upstream', async () => {
        const res = await post(form({ file: new Blob([new Uint8Array([1])], { type: 'application/zip' }) }));

        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({
            error: { message: expect.stringContaining('Unsupported audio type') },
        });
        expect(uploadBlobToAntiphony).not.toHaveBeenCalled();
    });

    it('relays an Antiphony failure rather than reporting a success it did not get', async () => {
        vi.mocked(uploadBlobToAntiphony).mockResolvedValue({ ok: false, status: 503, errorBody: undefined });

        const res = await post(form());

        expect(res.status).toBe(503);
    });
});
