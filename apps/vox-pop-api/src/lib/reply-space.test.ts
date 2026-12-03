import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Context } from 'hono';
import type { AntiphonyPostView } from './antiphony-post-view.js';
import type { AntiphonyResult } from './antiphony-client.js';

vi.mock('./antiphony-client.js', () => ({
    putAntiphonySpace: vi.fn(),
    deleteAntiphonySpace: vi.fn(),
    getAntiphonyPost: vi.fn(),
}));

const { putAntiphonySpace, deleteAntiphonySpace, getAntiphonyPost } = await import('./antiphony-client.js');
const {
    deleteReplySpace,
    ensureReplySpace,
    readParentPostIdField,
    replySpaceForParent,
    replySpaceKey,
    resetEnsuredReplySpaces,
    rootPromptIdOf,
} = await import('./reply-space.js');

const ctx = { get: (key: string) => (key === 'requestId' ? 'req-1' : undefined) } as unknown as Context;

const PROMPT_URI = 'at://did:web:did.voxpop.audio/dev.antiphony.audio.post/p1';

function promptView(): AntiphonyPostView {
    return {
        uri: PROMPT_URI,
        cid: 'cid-p1',
        kind: 'prompt',
        authorId: 'creator',
        record: { text: '', createdAt: new Date('2026-10-11T00:00:00Z') },
        viewer: { isAuthor: false, canReply: true },
    };
}

function spacedReplyView(): AntiphonyPostView {
    return {
        uri: 'at:space/did:web:did.voxpop.audio/audio.voxpop.space.replies/p1/did:web:did.voxpop.audio/dev.antiphony.audio.post/r1',
        cid: 'cid-r1',
        kind: 'reply',
        authorId: 'caller',
        record: {
            text: '',
            createdAt: new Date('2026-10-11T01:00:00Z'),
            reply: { root: { uri: PROMPT_URI, cid: 'cid-p1' }, parent: { uri: PROMPT_URI, cid: 'cid-p1' } },
        },
        viewer: { isAuthor: false, canReply: true },
    };
}

beforeEach(() => {
    vi.resetAllMocks();
    resetEnsuredReplySpaces();
});

describe('replySpaceKey', () => {
    it('is the audio.voxpop replies type, keyed by the prompt rkey', () => {
        expect(replySpaceKey('p1')).toEqual({ type: 'audio.voxpop.space.replies', skey: 'p1' });
    });
});

describe('rootPromptIdOf', () => {
    it('is the prompt itself for a prompt', () => {
        expect(rootPromptIdOf(promptView())).toBe('p1');
    });

    it("is the thread root for a reply, even one whose own URI is a space URI", () => {
        expect(rootPromptIdOf(spacedReplyView())).toBe('p1');
    });
});

describe('ensureReplySpace', () => {
    it('PUTs the space over XRPC with managing-app read and write policies', async () => {
        vi.mocked(putAntiphonySpace).mockResolvedValue({ ok: true, status: 200, data: {} });

        expect(await ensureReplySpace(ctx, 'p1')).toEqual({ type: 'audio.voxpop.space.replies', skey: 'p1' });
        expect(putAntiphonySpace).toHaveBeenCalledWith(ctx, {
            type: 'audio.voxpop.space.replies',
            skey: 'p1',
            readPolicy: 'managing-app',
            writePolicy: 'managing-app',
        });
    });

    it('remembers a confirmed space, so the next reply costs no round trip', async () => {
        vi.mocked(putAntiphonySpace).mockResolvedValue({ ok: true, status: 200, data: {} });
        await ensureReplySpace(ctx, 'p1');
        await ensureReplySpace(ctx, 'p1');
        expect(putAntiphonySpace).toHaveBeenCalledTimes(1);
    });

    it('returns null when the space cannot be had, and tries again next time', async () => {
        vi.mocked(putAntiphonySpace).mockResolvedValueOnce({
            ok: false,
            status: 503,
            errorBody: { success: false, error: { message: 'Spaces unavailable', code: 'SpacesUnavailable' }, requestId: 'up' },
        });
        expect(await ensureReplySpace(ctx, 'p1')).toBeNull();

        vi.mocked(putAntiphonySpace).mockResolvedValueOnce({ ok: true, status: 200, data: {} });
        expect(await ensureReplySpace(ctx, 'p1')).not.toBeNull();
        expect(putAntiphonySpace).toHaveBeenCalledTimes(2);
    });
});

describe('replySpaceForParent', () => {
    it("reads the parent as the uploader and ensures its prompt's space", async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: true, status: 200, data: spacedReplyView() });
        vi.mocked(putAntiphonySpace).mockResolvedValueOnce({ ok: true, status: 200, data: {} });

        expect(await replySpaceForParent(ctx, 'r1', 'caller')).toEqual({
            type: 'audio.voxpop.space.replies',
            skey: 'p1',
        });
        expect(getAntiphonyPost).toHaveBeenCalledWith(ctx, 'r1', { actingActor: 'caller' });
        expect(putAntiphonySpace).toHaveBeenCalledWith(ctx, {
            type: 'audio.voxpop.space.replies',
            skey: 'p1',
            readPolicy: 'managing-app',
            writePolicy: 'managing-app',
        });
    });

    it('is null when the parent cannot be read', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: false, status: 404 });
        expect(await replySpaceForParent(ctx, 'gone', 'caller')).toBeNull();
        expect(putAntiphonySpace).not.toHaveBeenCalled();
    });
});

describe('readParentPostIdField', () => {
    const form = (value?: string) => {
        const f = new FormData();
        if (value !== undefined) f.append('parentPostId', value);
        return f;
    };

    it('is absent when the field is', () => {
        expect(readParentPostIdField(form())).toEqual({ ok: true, value: undefined });
    });

    it('reads a post id', () => {
        expect(readParentPostIdField(form('3l4abcxyz'))).toEqual({ ok: true, value: '3l4abcxyz' });
    });

    it('refuses anything that is not shaped like a post id', () => {
        expect(readParentPostIdField(form('')).ok).toBe(false);
        expect(readParentPostIdField(form('a/b')).ok).toBe(false);
        expect(readParentPostIdField(form('x'.repeat(129))).ok).toBe(false);
        const withFile = new FormData();
        withFile.append('parentPostId', new Blob(['x']), 'f');
        expect(readParentPostIdField(withFile).ok).toBe(false);
    });
});

describe('deleteReplySpace', () => {
    const ok = (data: unknown): AntiphonyResult<{ deleted: boolean }> => ({
        ok: true,
        status: 200,
        data: data as { deleted: boolean },
    });
    const fail = (status: number, code?: string): AntiphonyResult<{ deleted: boolean }> => ({
        ok: false,
        status,
        errorBody: { success: false, error: { message: 'x', ...(code ? { code } : {}) }, requestId: 'r' },
    });

    it.each([
        [ok({ deleted: true }), { ok: true, outcome: 'deleted' }],
        [ok({ deleted: false }), { ok: true, outcome: 'absent' }],
        [fail(409, 'SpaceNotEmpty'), { ok: true, outcome: 'not-empty' }],
        [fail(409, 'SPACE_NOT_EMPTY'), { ok: true, outcome: 'not-empty' }],
        [fail(503), { ok: false, status: 503 }],
        [ok({ nope: 1 }), { ok: false, status: 502 }],
    ])('maps %j to %j', async (upstream, expected) => {
        vi.mocked(deleteAntiphonySpace).mockResolvedValue(upstream);
        await expect(deleteReplySpace(null, 'p1')).resolves.toEqual(expected);
        expect(deleteAntiphonySpace).toHaveBeenCalledWith(null, {
            type: 'audio.voxpop.space.replies',
            skey: 'p1',
        });
    });

    it('stops vouching for the space, so a later reply re-creates it', async () => {
        vi.mocked(putAntiphonySpace).mockResolvedValue({ ok: true, status: 200, data: {} });
        await ensureReplySpace(ctx, 'p1');
        vi.mocked(deleteAntiphonySpace).mockResolvedValue(ok({ deleted: true }));
        await deleteReplySpace(null, 'p1');
        vi.mocked(putAntiphonySpace).mockClear();
        vi.mocked(putAntiphonySpace).mockResolvedValue({ ok: true, status: 200, data: {} });

        await ensureReplySpace(ctx, 'p1');

        expect(putAntiphonySpace).toHaveBeenCalledTimes(1);
    });
});
