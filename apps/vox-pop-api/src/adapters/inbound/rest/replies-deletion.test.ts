import { describe, it, expect, vi, beforeEach } from 'vitest';
import { XRPC_NSID } from 'shared/nsid';
import { antiphonyError, antiphonyOk, antiphonyPage, makeAntiphonyPost, makeAntiphonyReply } from '../../../testing/factories.js';
import { asResponder, asUser, jsonRequest } from '../../../testing/requests.js';

/**
 * `DELETE /api/v1/replies/{replyId}` and `GET /api/v1/replies/mine`: a listener
 * finds and deletes what they recorded (partner-readiness § 2.4).
 *
 * Driven through the real route and the real `reply-deletion.ts`, with only
 * the Antiphony HTTP call and the Postgres writes faked, so the ownership
 * decision under test is the code's, not a stub's.
 */

vi.mock('../../../lib/antiphony-client.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/antiphony-client.js')>()),
    getAntiphonyPost: vi.fn(),
    listAntiphonyPosts: vi.fn(),
}));

vi.mock('../../../lib/antiphony-xrpc.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/antiphony-xrpc.js')>()),
    callAntiphonyXrpc: vi.fn(),
}));

vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    deletePostAppState: vi.fn(async () => undefined),
    detachKeptReplies: vi.fn(async () => undefined),
    detachPrivatePromptReply: vi.fn(async () => undefined),
    forgetReplyCounters: vi.fn(async () => undefined),
    getOrgRemoteReply: vi.fn(async () => null),
    deleteOrgRemoteReply: vi.fn(async () => undefined),
    getOrgGroupWrite: vi.fn(async () => null),
    getOrgGroup: vi.fn(async () => null),
}));

vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

const { app } = await import('../../../app.js');
const { getAntiphonyPost, listAntiphonyPosts } = await import('../../../lib/antiphony-client.js');
const { callAntiphonyXrpc } = await import('../../../lib/antiphony-xrpc.js');
const store = await import('../../../lib/ports/bindings.js');

const OWNER = 'owner-uid';
const LISTENER = 'listener-uid';

const reply = (viewer: string) =>
    makeAntiphonyReply({ id: 'r1', parentId: 'p1', authorId: LISTENER, viewer: { isAuthor: viewer === LISTENER, canReply: false } });
const prompt = makeAntiphonyPost({ id: 'p1', authorId: OWNER });

const deleteResult = (status: 'deleted' | 'already-deleted') => ({
    ok: true as const,
    status: 200,
    data: {
        status,
        complete: true,
        deleted: status === 'deleted' ? [{ postId: 'r1', uri: reply(LISTENER).uri, kind: 'reply' as const }] : [],
        kept: [],
    },
});

/** Antiphony answering as `viewer`, with the reply live. */
function antiphonyAs(viewer: string) {
    vi.mocked(getAntiphonyPost).mockImplementation(async (_c, postId) => {
        if (postId === 'r1') return antiphonyOk(reply(viewer));
        if (postId === 'p1') return antiphonyOk(prompt);
        return antiphonyError(404);
    });
    vi.mocked(callAntiphonyXrpc).mockResolvedValue(deleteResult('deleted'));
}

const del = (uid: string, headers = asResponder(uid)) =>
    app().request('/api/v1/replies/r1', jsonRequest('DELETE', undefined, headers));

beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(store.getOrgRemoteReply).mockResolvedValue(null);
    vi.mocked(store.getOrgGroupWrite).mockResolvedValue(null);
});

describe('DELETE /api/v1/replies/{replyId}', () => {
    it('lets the listener who recorded it delete it, then removes its app state and counters', async () => {
        antiphonyAs(LISTENER);

        const res = await del(LISTENER);

        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ success: true, data: { replyId: 'r1', status: 'deleted' } });
        expect(callAntiphonyXrpc).toHaveBeenCalledWith(
            expect.anything(),
            { type: 'procedure', nsid: XRPC_NSID.DeletePost, input: { id: 'r1', replies: 'delete' } },
            expect.anything(),
            { actingActor: LISTENER },
        );
        expect(store.deletePostAppState).toHaveBeenCalledWith(['r1']);
        expect(store.forgetReplyCounters).toHaveBeenCalledWith({ rootPostId: 'p1', ownerUid: OWNER, replierUid: LISTENER });
    });

    it('accepts a creator session too: a creator who replied is that reply\'s listener', async () => {
        antiphonyAs(LISTENER);
        expect((await del(LISTENER, asUser(LISTENER))).status).toBe(200);
    });

    it.each([
        ['the prompt owner', OWNER],
        ['a stranger', 'stranger-uid'],
    ])('403s %s and deletes nothing', async (_name, uid) => {
        antiphonyAs(uid);

        const res = await del(uid, asUser(uid));

        expect(res.status).toBe(403);
        expect(callAntiphonyXrpc).not.toHaveBeenCalled();
        expect(store.deletePostAppState).not.toHaveBeenCalled();
    });

    it('404s a prompt id: this route deletes replies only', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue(antiphonyOk(makeAntiphonyPost({ id: 'r1', authorId: LISTENER })));

        expect((await del(LISTENER)).status).toBe(404);
    });

    it('404s an id Antiphony never had', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue(antiphonyError(404));

        expect((await del(LISTENER)).status).toBe(404);
    });

    it('answers 404 when Antiphony returns 410 POST_DELETED so non-authors cannot probe deleted post IDs', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue({
            ...antiphonyError(404, 'Post not found'),
            deleted: true,
        });

        const res = await del(LISTENER);

        expect(res.status).toBe(404);
        expect(store.detachKeptReplies).not.toHaveBeenCalled();
        expect(store.forgetReplyCounters).not.toHaveBeenCalled();
    });

    it('leaves the app state alone when the upstream delete fails, so the reply is never half-deleted', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue(antiphonyOk(reply(LISTENER)));
        vi.mocked(callAntiphonyXrpc).mockResolvedValue({
            ok: false,
            kind: 'transport',
            status: 503,
            message: 'Antiphony unavailable',
            timedOut: false,
        });

        const res = await del(LISTENER);

        expect(res.status).toBe(503);
        expect(store.deletePostAppState).not.toHaveBeenCalled();
        expect(store.forgetReplyCounters).not.toHaveBeenCalled();
    });

    it('still succeeds when the counter update fails: the reply is already gone', async () => {
        antiphonyAs(LISTENER);
        vi.mocked(store.forgetReplyCounters).mockRejectedValue(new Error('db down'));

        expect((await del(LISTENER)).status).toBe(200);
    });

    it('401s without a session', async () => {
        expect((await del(LISTENER, {})).status).toBe(401);
    });
});

describe('GET /api/v1/replies/mine', () => {
    it("lists the viewer's own replies, and is not swallowed by GET /{replyId}", async () => {
        vi.mocked(listAntiphonyPosts).mockResolvedValue(
            antiphonyPage([
                makeAntiphonyReply({
                    id: 'r1',
                    parentId: 'p1',
                    authorId: LISTENER,
                    viewer: { isAuthor: true, canReply: false },
                    embed: { $type: 'dev.antiphony.embed.audio#view', url: 'https://api.antiphony.dev/api/v1/audio?x=1', durationMs: 4200 },
                }),
                // Not theirs: dropped even if Antiphony ever returned it.
                makeAntiphonyReply({ id: 'r2', parentId: 'p1', authorId: 'someone-else' }),
            ], 'next-page'),
        );

        const res = await app().request('/api/v1/replies/mine?limit=10', { headers: asResponder(LISTENER) });

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
            success: true,
            data: {
                items: [
                    {
                        postId: 'r1',
                        promptId: 'p1',
                        createdAt: expect.any(String),
                        durationMs: 4200,
                        audioUrl: 'https://api.antiphony.dev/api/v1/audio?x=1',
                    },
                ],
                nextCursor: 'next-page',
            },
        });
        expect(listAntiphonyPosts).toHaveBeenCalledWith(expect.anything(), { kind: 'reply', limit: 10, cursor: undefined }, {
            actingActor: LISTENER,
            includePrivate: true,
        });
    });

    it('relays an unconfigured upstream as 503', async () => {
        vi.mocked(listAntiphonyPosts).mockResolvedValue(antiphonyError(503));

        const res = await app().request('/api/v1/replies/mine', { headers: asResponder(LISTENER) });
        expect(res.status).toBe(503);
    });
});
