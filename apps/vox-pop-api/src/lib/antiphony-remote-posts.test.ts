import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemotePostView } from 'shared/types/remote-posts';
import type { AntiphonyPostView } from './antiphony-post-view.js';

const mockGetAntiphonyPost = vi.fn();
const mockCallAntiphonyXrpc = vi.fn();
const mockGetOrgPromptOwnership = vi.fn();
const mockGetOrgRemoteReply = vi.fn();

vi.mock('./antiphony-client.js', () => ({
    getAntiphonyPost: mockGetAntiphonyPost,
}));

vi.mock('./antiphony-xrpc.js', () => ({
    callAntiphonyXrpc: mockCallAntiphonyXrpc,
}));

vi.mock('./ports/bindings.js', () => ({
    getOrgPromptOwnership: mockGetOrgPromptOwnership,
    getOrgRemoteReply: mockGetOrgRemoteReply,
}));

const {
    buildRemoteAudioPostRecord,
    getPostById,
    getRemotePosts,
    remotePostViewToAntiphonyPostView,
} = await import('./antiphony-remote-posts.js');

describe('antiphony-remote-posts', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockGetOrgPromptOwnership.mockResolvedValue(null);
        mockGetOrgRemoteReply.mockResolvedValue(null);
    });

    it('builds a dev.antiphony.audio.post record with optional self labels', () => {
        const record = buildRemoteAudioPostRecord({
            title: 'Org Prompt',
            text: 'Ask us anything',
            langs: ['en'],
            selfLabels: ['nsfw'],
            createdAt: '2026-12-20T00:00:00.000Z',
        });

        expect(record).toEqual({
            $type: 'dev.antiphony.audio.post',
            title: 'Org Prompt',
            text: 'Ask us anything',
            langs: ['en'],
            labels: {
                $type: 'com.atproto.label.defs#selfLabels',
                values: [{ val: 'nsfw' }],
            },
            createdAt: '2026-12-20T00:00:00.000Z',
        });
    });

    describe('getRemotePosts', () => {
        const uris = Array.from({ length: 50 }, (_, i) => `at://did:plc:grp1/dev.antiphony.audio.post/p${i}`);
        type Call = { params: { uris: string[] } };

        it('sends a full 50-prompt org page as two batches of 25, in order', async () => {
            mockCallAntiphonyXrpc.mockImplementation(async (_c: unknown, call: Call) => ({
                ok: true,
                status: 200,
                data: { posts: call.params.uris.map((uri) => ({ uri })) },
            }));

            const result = await getRemotePosts(null, uris);

            expect(mockCallAntiphonyXrpc.mock.calls.map(([, call]) => call.params.uris)).toEqual([
                uris.slice(0, 25),
                uris.slice(25),
            ]);
            expect(result.ok && result.data.posts.map((p) => p.uri)).toEqual(uris);
        });

        it('fails the whole read when one batch fails, so nothing is pruned as missing', async () => {
            const failure = { ok: false, kind: 'transport', status: 502, message: 'down', timedOut: false };
            mockCallAntiphonyXrpc
                .mockResolvedValueOnce({ ok: true, status: 200, data: { posts: [] } })
                .mockResolvedValueOnce(failure);

            expect(await getRemotePosts(null, uris)).toEqual(failure);
        });

        it('makes no call for no URIs', async () => {
            expect(await getRemotePosts(null, [])).toEqual({ ok: true, status: 200, data: { posts: [] } });
            expect(mockCallAntiphonyXrpc).not.toHaveBeenCalled();
        });
    });

    it('adapts RemotePostView with Postgres attribution into AntiphonyPostView', () => {
        const createdAt = new Date('2026-12-20T12:00:00.000Z');
        const view: RemotePostView = {
            uri: 'at://did:plc:grp1/dev.antiphony.audio.post/3p1',
            cid: 'bafyp1',
            kind: 'prompt',
            authorDid: 'did:plc:grp1',
            verified: 'pushed',
            deletionCheck: 'tenant',
            available: true,
            registeredAt: '2026-12-20T12:00:01.000Z',
            record: {
                title: 'Town Hall',
                text: 'Share your feedback',
                createdAt,
            },
            embed: {
                $type: 'dev.antiphony.embed.audio#view',
                url: 'https://api.antiphony.dev/api/v1/audio?url=blobs/app/bafyblob',
                durationMs: 4200,
                processing: { transcribe: 'ready', denoise: 'skipped' },
            },
        };

        const adapted = remotePostViewToAntiphonyPostView(view, {
            authorId: 'u-recorder',
            viewerUid: 'u-recorder',
        });

        expect(adapted).toEqual({
            uri: 'at://did:plc:grp1/dev.antiphony.audio.post/3p1',
            cid: 'bafyp1',
            kind: 'prompt',
            authorId: 'u-recorder',
            authorDid: 'did:plc:grp1',
            record: {
                title: 'Town Hall',
                text: 'Share your feedback',
                createdAt,
            },
            embed: {
                $type: 'dev.antiphony.embed.audio#view',
                url: 'https://api.antiphony.dev/api/v1/audio?url=blobs/app/bafyblob',
                durationMs: 4200,
                processing: { transcribe: 'ready', denoise: 'skipped' },
            },
            viewer: {
                isAuthor: true,
                canReply: true,
            },
        });
    });

    it('sets viewer.isAuthor false for non-author viewers and preserves attributed DID', () => {
        const view: RemotePostView = {
            uri: 'at:space/did:plc:grp1/audio.voxpop.space.replies/3p1/did:plc:grp1/dev.antiphony.audio.post/3r1',
            cid: 'bafyr1',
            kind: 'reply',
            authorDid: 'did:plc:grp1',
            verified: 'pushed',
            deletionCheck: 'tenant',
            available: true,
            registeredAt: '2026-12-20T12:05:00.000Z',
            record: {
                text: 'My answer',
                createdAt: new Date('2026-12-20T12:04:59.000Z'),
            },
        };

        const adapted = remotePostViewToAntiphonyPostView(view, {
            authorId: 'u-listener',
            authorDid: 'did:plc:listener',
            viewerUid: 'u-other',
            canReply: false,
        });

        expect(adapted.authorId).toBe('u-listener');
        expect(adapted.authorDid).toBe('did:plc:listener');
        expect(adapted.viewer).toEqual({ isAuthor: false, canReply: false });
    });

    describe('getPostById', () => {
        it('resolves a group-hosted org prompt via getRemotePost with owner attribution', async () => {
            const promptUri = 'at://did:plc:grp1/dev.antiphony.audio.post/3p1';
            mockGetOrgPromptOwnership.mockResolvedValue({
                orgId: 'org-1',
                authorUid: 'u-recorder',
                groupDid: 'did:plc:grp1',
                remoteUri: promptUri,
            });
            mockCallAntiphonyXrpc.mockResolvedValue({
                ok: true,
                status: 200,
                data: {
                    uri: promptUri,
                    cid: 'bafyp1',
                    kind: 'prompt',
                    authorDid: 'did:plc:grp1',
                    verified: 'pushed',
                    deletionCheck: 'tenant',
                    available: true,
                    registeredAt: '2026-12-20T12:00:01.000Z',
                    record: { text: 'Question', createdAt: new Date('2026-12-20T12:00:00.000Z') },
                },
            });

            const res = await getPostById(null, '3p1', { actingActor: 'u-recorder' });

            expect(res.ok).toBe(true);
            expect(res.data?.uri).toBe(promptUri);
            expect(res.data?.authorId).toBe('u-recorder');
            expect(res.data?.viewer).toEqual({ isAuthor: true, canReply: true });
            expect(mockGetAntiphonyPost).not.toHaveBeenCalled();
            expect(mockGetOrgRemoteReply).not.toHaveBeenCalled();
        });

        it('resolves a group-hosted remote reply via getRemotePost with replier attribution', async () => {
            const replyUri =
                'at:space/did:plc:grp1/audio.voxpop.space.replies/3p1/did:plc:grp1/dev.antiphony.audio.post/3r1';
            mockGetOrgRemoteReply.mockResolvedValue({
                postId: '3r1',
                orgId: 'org-1',
                promptPostId: '3p1',
                groupDid: 'did:plc:grp1',
                spaceUri: 'at:space/did:plc:grp1/audio.voxpop.space.replies/3p1',
                remoteUri: replyUri,
                remoteCid: 'bafyr1',
                authorUid: 'u-listener',
                authorDid: 'did:plc:listener',
                createdAt: new Date('2026-12-20T12:05:00.000Z'),
            });
            mockCallAntiphonyXrpc.mockResolvedValue({
                ok: true,
                status: 200,
                data: {
                    uri: replyUri,
                    cid: 'bafyr1',
                    kind: 'reply',
                    authorDid: 'did:plc:grp1',
                    verified: 'pushed',
                    deletionCheck: 'tenant',
                    available: true,
                    registeredAt: '2026-12-20T12:05:01.000Z',
                    record: { text: 'Answer', createdAt: new Date('2026-12-20T12:05:00.000Z') },
                },
            });

            const res = await getPostById(null, '3r1', { actingActor: 'u-other' });

            expect(res.ok).toBe(true);
            expect(res.data?.authorId).toBe('u-listener');
            expect(res.data?.authorDid).toBe('did:plc:listener');
            expect(res.data?.viewer).toEqual({ isAuthor: false, canReply: false });
            expect(mockGetAntiphonyPost).not.toHaveBeenCalled();
        });

        it('falls back to getAntiphonyPost when postId is not a group-hosted prompt or reply', async () => {
            const hosted: AntiphonyPostView = {
                uri: 'at://u-1/dev.antiphony.audio.post/p-hosted',
                cid: 'bafy-hosted',
                kind: 'prompt',
                authorId: 'u-1',
                record: { text: 'Hosted', createdAt: new Date('2026-12-20T12:00:00.000Z') },
                viewer: { isAuthor: true, canReply: true },
            };
            mockGetAntiphonyPost.mockResolvedValue({ ok: true, status: 200, data: hosted });

            const res = await getPostById(null, 'p-hosted', { actingActor: 'u-1' });

            expect(res).toEqual({ ok: true, status: 200, data: hosted });
            expect(mockGetAntiphonyPost).toHaveBeenCalledWith(null, 'p-hosted', { actingActor: 'u-1' });
        });

        it('maps a remote 404 XRPC error cleanly', async () => {
            mockGetOrgPromptOwnership.mockResolvedValue({
                orgId: 'org-1',
                authorUid: 'u-recorder',
                groupDid: 'did:plc:grp1',
                remoteUri: 'at://did:plc:grp1/dev.antiphony.audio.post/3missing',
            });
            mockCallAntiphonyXrpc.mockResolvedValue({
                ok: false,
                kind: 'xrpc',
                status: 404,
                error: 'RemotePostNotFound',
                message: 'Remote post not found',
            });

            const res = await getPostById(null, '3missing');

            expect(res).toEqual({
                ok: false,
                status: 404,
                errorBody: {
                    success: false,
                    error: { message: 'Remote post not found' },
                    requestId: '',
                },
            });
        });
    });
});
