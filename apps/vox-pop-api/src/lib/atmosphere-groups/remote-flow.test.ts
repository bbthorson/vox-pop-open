import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Context } from 'hono';
import { XRPC_NSID } from 'shared/nsid';
import type { OAuthSession } from '@bbthorson/atproto-cf-auth/server';
import { asUser } from '../../testing/requests.js';
import { makeProfile } from '../../testing/factories.js';

/**
 * End-to-end orchestration test for Atmosphere Groups Phase 6 Milestone 2:
 *
 *   - Org prompt create (`POST /api/v1/prompts` with `orgId`) on a connected group
 *   - Reply audio upload target resolution (`resolveReplyUploadTarget` → `remoteSpace`)
 *   - Reply creation (`createReplyOrchestrated`) onto group reply space + push register
 *   - Reply queueing into `org_group_write_queue` on `403 Forbidden` (spike finding #5)
 *   - Transparent prompt & thread reads (`GET /api/v1/prompts/:postId`, `/replies`)
 *   - Own-reply deletion (`deleteOwnReply`) unregister + best-effort group delete
 *   - Dual-mode fallback: an org without a connected group stays on hosted Antiphony
 */

const GROUP_DID = 'did:plc:grp-voxpop';
const PROMPT_RKEY = '3kprompt00001';
const PROMPT_URI = `at://${GROUP_DID}/dev.antiphony.audio.post/${PROMPT_RKEY}`;
const PROMPT_CID = 'bafypromptcid';
const SPACE_URI = `at:space/${GROUP_DID}/audio.voxpop.space.replies/${PROMPT_RKEY}`;
const ORG_GROUP_ID = 'org-with-group';
const ORG_HOSTED_ID = 'org-without-group';

const mockGetOrgGroup = vi.fn();
const mockRestoreGroupSession = vi.fn();
const mockRecordGroupWriteError = vi.fn(async () => null);
const mockRecordOrgPrompt = vi.fn(async () => undefined);
const mockGetOrgPromptOwnership = vi.fn();
const mockSetOrgPromptReplySpaceUri = vi.fn(async () => undefined);
const mockRecordOrgRemoteReply = vi.fn(async () => undefined);
const mockGetOrgRemoteReply = vi.fn();
const mockGetOrgRemoteRepliesByUris = vi.fn();
const mockDeleteOrgRemoteReply = vi.fn(async () => undefined);
const mockEnqueueOrgGroupWrite = vi.fn(async () => undefined);
const mockGetOrgSettings = vi.fn(async () => ({ allowMemberUnlisting: false }));
const mockGetPromptAppState = vi.fn();
const mockGetPromptEnrichmentRollups = vi.fn(async () => new Map());
const mockLoadUserProfiles = vi.fn();
const mockLoadUserProfile = vi.fn();
const mockDeletePostAppState = vi.fn(async () => undefined);
const mockForgetReplyCounters = vi.fn(async () => undefined);
const mockIncrementPromptReplyCount = vi.fn(async () => undefined);
const mockSetReplyRootPostId = vi.fn(async () => undefined);
const mockRecordPersonReply = vi.fn(async () => undefined);
const mockRecordOrgPersonReply = vi.fn(async () => undefined);
const mockListOrgPromptFollowers = vi.fn(async () => []);
const mockCallAntiphonyXrpc = vi.fn();
const mockGetAntiphonyPost = vi.fn();
const mockPutAntiphonySpace = vi.fn();
const mockComposeRepliesForView = vi.fn();
const mockGetMemberRole = vi.fn();
const mockGetOrganization = vi.fn();

vi.mock('../antiphony-client.js', async (orig) => ({
    ...(await orig<typeof import('../antiphony-client.js')>()),
    getAntiphonyPost: mockGetAntiphonyPost,
    putAntiphonySpace: mockPutAntiphonySpace,
}));

vi.mock('../antiphony-xrpc.js', () => ({
    callAntiphonyXrpc: mockCallAntiphonyXrpc,
}));

vi.mock('./oauth.js', async (orig) => ({
    ...(await orig<typeof import('./oauth.js')>()),
    restoreGroupSession: mockRestoreGroupSession,
    recordGroupWriteError: mockRecordGroupWriteError,
}));

vi.mock('../idempotency.js', () => ({
    checkIdempotency: vi.fn(async () => null),
    saveIdempotencyResult: vi.fn(async () => undefined),
    failIdempotency: vi.fn(async () => undefined),
    IdempotencyInProgressError: class extends Error {},
}));

vi.mock('../after-response.js', () => ({
    runAfterResponse: vi.fn(),
}));

vi.mock('../composed-reply-view.js', async (orig) => ({
    ...(await orig<typeof import('../composed-reply-view.js')>()),
    composeRepliesForView: mockComposeRepliesForView,
}));

vi.mock('../ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../ports/bindings.js')>()),
    getOrgGroup: mockGetOrgGroup,
    recordOrgPrompt: mockRecordOrgPrompt,
    getOrgPromptOwnership: mockGetOrgPromptOwnership,
    setOrgPromptReplySpaceUri: mockSetOrgPromptReplySpaceUri,
    recordOrgRemoteReply: mockRecordOrgRemoteReply,
    getOrgRemoteReply: mockGetOrgRemoteReply,
    getOrgRemoteRepliesByUris: mockGetOrgRemoteRepliesByUris,
    deleteOrgRemoteReply: mockDeleteOrgRemoteReply,
    enqueueOrgGroupWrite: mockEnqueueOrgGroupWrite,
    getOrgSettings: mockGetOrgSettings,
    getPromptAppState: mockGetPromptAppState,
    getPromptEnrichmentRollups: mockGetPromptEnrichmentRollups,
    loadUserProfiles: mockLoadUserProfiles,
    loadUserProfile: mockLoadUserProfile,
    deletePostAppState: mockDeletePostAppState,
    forgetReplyCounters: mockForgetReplyCounters,
    incrementPromptReplyCount: mockIncrementPromptReplyCount,
    setReplyRootPostId: mockSetReplyRootPostId,
    recordPersonReply: mockRecordPersonReply,
    recordOrgPersonReply: mockRecordOrgPersonReply,
    listOrgPromptFollowers: mockListOrgPromptFollowers,
}));

vi.mock('../ports/bindings-identity.js', async (orig) => ({
    ...(await orig<typeof import('../ports/bindings-identity.js')>()),
    organizationService: {
        getMemberRole: mockGetMemberRole,
        getOrganization: mockGetOrganization,
    },
}));

vi.mock('../../adapters/outbound/postgres/user-profile-read.js', async (orig) => ({
    ...(await orig<typeof import('../../adapters/outbound/postgres/user-profile-read.js')>()),
    getLinkedDid: vi.fn(async () => null),
}));

vi.mock('../auth/session-verifier.js', () =>
    import('../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

const { app } = await import('../../app.js');
const { resolveReplyUploadTarget } = await import('../reply-space.js');
const { createReplyOrchestrated } = await import('../reply-creation.js');
const { deleteOwnReply } = await import('../reply-deletion.js');

const makeContext = (requestId = 'req-flow') =>
    ({
        req: { url: 'https://api.voxpop.audio/api/v1/replies' },
        get: (key: string) => (key === 'requestId' ? requestId : undefined),
    }) as unknown as Context;

const makeRemotePromptView = (overrides: Record<string, unknown> = {}) => ({
    uri: PROMPT_URI,
    cid: PROMPT_CID,
    kind: 'prompt' as const,
    authorDid: GROUP_DID,
    verified: 'pushed' as const,
    deletionCheck: 'tenant' as const,
    available: true,
    registeredAt: '2026-12-20T12:00:00.000Z',
    record: {
        title: 'Group Question',
        text: 'What do you think?',
        createdAt: new Date('2026-12-20T12:00:00.000Z'),
    },
    ...overrides,
});

const makeRemoteReplyView = (rkey: string, overrides: Record<string, unknown> = {}) => ({
    uri: `${SPACE_URI}/${GROUP_DID}/dev.antiphony.audio.post/${rkey}`,
    cid: `bafy-${rkey}`,
    kind: 'reply' as const,
    authorDid: GROUP_DID,
    verified: 'pushed' as const,
    deletionCheck: 'tenant' as const,
    available: true,
    registeredAt: '2026-12-20T12:05:00.000Z',
    record: {
        text: 'Here is my reply',
        reply: {
            root: { uri: PROMPT_URI, cid: PROMPT_CID },
            parent: { uri: PROMPT_URI, cid: PROMPT_CID },
        },
        createdAt: new Date('2026-12-20T12:05:00.000Z'),
    },
    ...overrides,
});

const makeGroupSession = (handler: (path: string, init?: RequestInit) => Promise<Response>): OAuthSession =>
    ({ fetchHandler: vi.fn(handler) }) as unknown as OAuthSession;

const jsonInit = (body: unknown, uid = 'u-recorder') => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...asUser(uid) },
    body: JSON.stringify(body),
});

beforeEach(() => {
    vi.clearAllMocks();
    mockGetMemberRole.mockResolvedValue('member');
    mockGetOrganization.mockImplementation(async (orgId: string) => ({
        record: { id: orgId, name: 'Test Org', slug: 'test-org' },
    }));
    mockGetOrgSettings.mockResolvedValue({ allowMemberUnlisting: false });
    mockGetPromptAppState.mockResolvedValue({
        replyCount: 0,
        status: 'live',
        unlisted: false,
        moderationHidden: false,
    });
    const recorderProfile = makeProfile({ id: 'u-recorder', handle: 'recorder' });
    mockLoadUserProfiles.mockResolvedValue(new Map([['u-recorder', recorderProfile]]));
    mockLoadUserProfile.mockResolvedValue(recorderProfile);
    mockComposeRepliesForView.mockImplementation(async (items: unknown[]) => items);
    mockGetOrgGroup.mockImplementation(async (orgId: string) =>
        orgId === ORG_GROUP_ID
            ? { orgId, groupDid: GROUP_DID, sessionStatus: 'active' }
            : null,
    );
});

describe('Atmosphere Groups Phase 6 M2 remote flow', () => {
    it('creates a group-hosted org prompt, ensures its reply space, and registers with Antiphony', async () => {
        const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
        const session = makeGroupSession(async (path, init) => {
            calls.push({ path, body: JSON.parse(String(init?.body)) });
            if (path === '/xrpc/com.atproto.repo.createRecord') {
                return new Response(JSON.stringify({ uri: PROMPT_URI, cid: PROMPT_CID }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                });
            }
            if (path === '/xrpc/com.atproto.space.createSpace') {
                return new Response(JSON.stringify({ uri: SPACE_URI }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                });
            }
            return new Response('unexpected', { status: 500 });
        });
        mockRestoreGroupSession.mockResolvedValue(session);
        mockCallAntiphonyXrpc.mockResolvedValue({ ok: true, status: 200, data: makeRemotePromptView() });

        const res = await app().request(
            '/api/v1/prompts',
            jsonInit({ orgId: ORG_GROUP_ID, title: 'Group Question', text: 'What do you think?' }),
        );

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
            success: true,
            data: { postId: PROMPT_RKEY, visibility: 'public', orgId: ORG_GROUP_ID },
        });
        expect(calls.map((c) => c.path)).toEqual([
            '/xrpc/com.atproto.repo.createRecord',
            '/xrpc/com.atproto.space.createSpace',
        ]);
        expect(calls[0].body.repo).toBe(GROUP_DID);
        expect(calls[1].body).toMatchObject({
            repo: GROUP_DID,
            type: 'audio.voxpop.space.replies',
            skey: PROMPT_RKEY,
        });
        expect(mockCallAntiphonyXrpc).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({
                type: 'procedure',
                nsid: XRPC_NSID.RegisterPost,
                input: expect.objectContaining({ uri: PROMPT_URI, cid: PROMPT_CID, bytesFrom: 'upload' }),
            }),
            expect.anything(),
            expect.anything(),
        );
        expect(mockRecordOrgPrompt).toHaveBeenCalledWith({
            orgId: ORG_GROUP_ID,
            postId: PROMPT_RKEY,
            authorUid: 'u-recorder',
            groupDid: GROUP_DID,
            remoteUri: PROMPT_URI,
            remoteCid: PROMPT_CID,
            replySpaceUri: SPACE_URI,
        });
        expect(mockPutAntiphonySpace).not.toHaveBeenCalled();
    });

    it('routes reply audio uploads to remoteSpace for group-hosted prompts', async () => {
        mockGetOrgPromptOwnership.mockResolvedValue({
            orgId: ORG_GROUP_ID,
            authorUid: 'u-recorder',
            groupDid: GROUP_DID,
            remoteUri: PROMPT_URI,
            replySpaceUri: SPACE_URI,
        });

        const target = await resolveReplyUploadTarget(makeContext(), PROMPT_RKEY, 'u-listener');

        expect(target).toEqual({ kind: 'remote', remoteSpace: SPACE_URI });
        expect(mockGetAntiphonyPost).not.toHaveBeenCalled();
    });

    it('creates a reply in the group reply space (with repo) and records attribution', async () => {
        mockGetOrgPromptOwnership.mockResolvedValue({
            orgId: ORG_GROUP_ID,
            authorUid: 'u-recorder',
            groupDid: GROUP_DID,
            remoteUri: PROMPT_URI,
            replySpaceUri: SPACE_URI,
        });
        mockCallAntiphonyXrpc
            .mockResolvedValueOnce({ ok: true, status: 200, data: makeRemotePromptView() })
            .mockImplementationOnce(async (_c, call) => ({
                ok: true,
                status: 200,
                data: makeRemoteReplyView('r-reply', { uri: call.input.uri, cid: call.input.cid }),
            }));

        const session = makeGroupSession(async (path, init) => {
            const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
            expect(path).toBe('/xrpc/com.atproto.space.createRecord');
            expect(body.repo).toBe(GROUP_DID);
            expect(body.space).toBe(SPACE_URI);
            const rkey = String(body.rkey);
            return new Response(
                JSON.stringify({
                    uri: `${SPACE_URI}/${GROUP_DID}/dev.antiphony.audio.post/${rkey}`,
                    cid: `bafy-${rkey}`,
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
        });
        mockRestoreGroupSession.mockResolvedValue(session);

        const res = await createReplyOrchestrated(makeContext(), {
            authorUid: 'u-listener',
            parentPostId: PROMPT_RKEY,
            text: 'My remote reply',
        });

        expect(res.ok).toBe(true);
        expect(res.status).toBe(200);
        const postId = res.data!.postId;
        expect(mockRecordOrgRemoteReply).toHaveBeenCalledWith(
            expect.objectContaining({
                postId,
                orgId: ORG_GROUP_ID,
                promptPostId: PROMPT_RKEY,
                groupDid: GROUP_DID,
                spaceUri: SPACE_URI,
                authorUid: 'u-listener',
            }),
        );
        expect(mockEnqueueOrgGroupWrite).not.toHaveBeenCalled();
    });

    it('queues replies durably when group host returns 403 Forbidden', async () => {
        mockGetOrgPromptOwnership.mockResolvedValue({
            orgId: ORG_GROUP_ID,
            authorUid: 'u-recorder',
            groupDid: GROUP_DID,
            remoteUri: PROMPT_URI,
            replySpaceUri: SPACE_URI,
        });
        mockCallAntiphonyXrpc.mockResolvedValueOnce({ ok: true, status: 200, data: makeRemotePromptView() });
        const session = makeGroupSession(async () =>
            new Response(JSON.stringify({ error: 'Forbidden', message: 'Admin demoted' }), { status: 403 }),
        );
        mockRestoreGroupSession.mockResolvedValue(session);

        const res = await createReplyOrchestrated(makeContext(), {
            authorUid: 'u-listener',
            parentPostId: PROMPT_RKEY,
            text: 'Reply during outage',
        });

        expect(res.ok).toBe(true);
        expect(res.status).toBe(200);
        expect(mockRecordGroupWriteError).toHaveBeenCalledWith(ORG_GROUP_ID, 403, 'Admin demoted');
        expect(mockEnqueueOrgGroupWrite).toHaveBeenCalledWith(
            expect.objectContaining({
                id: res.data!.postId,
                orgId: ORG_GROUP_ID,
                promptPostId: PROMPT_RKEY,
                kind: 'reply',
            }),
        );
    });

    it('reads group-hosted prompt and replies transparently with Postgres attribution', async () => {
        const replyView = makeRemoteReplyView('3r1');
        mockGetOrgPromptOwnership.mockResolvedValue({
            orgId: ORG_GROUP_ID,
            authorUid: 'u-recorder',
            groupDid: GROUP_DID,
            remoteUri: PROMPT_URI,
            replySpaceUri: SPACE_URI,
        });
        mockGetOrgRemoteRepliesByUris.mockResolvedValue(
            new Map([
                [
                    replyView.uri,
                    {
                        postId: '3r1',
                        orgId: ORG_GROUP_ID,
                        promptPostId: PROMPT_RKEY,
                        groupDid: GROUP_DID,
                        spaceUri: SPACE_URI,
                        remoteUri: replyView.uri,
                        remoteCid: replyView.cid,
                        authorUid: 'u-listener',
                        authorDid: 'did:plc:listener',
                        createdAt: new Date(),
                    },
                ],
            ]),
        );

        mockCallAntiphonyXrpc.mockResolvedValueOnce({ ok: true, status: 200, data: makeRemotePromptView() });
        const promptRes = await app().request(`/api/v1/prompts/${PROMPT_RKEY}`);
        expect(promptRes.status).toBe(200);
        const promptBody = (await promptRes.json()) as { data: { authorId: string; uri: string } };
        expect(promptBody.data.uri).toBe(PROMPT_URI);
        expect(promptBody.data.authorId).toBe('u-recorder');

        mockCallAntiphonyXrpc.mockResolvedValueOnce({
            ok: true,
            status: 200,
            data: { replies: [replyView], cursor: null },
        });
        const repliesRes = await app().request(`/api/v1/prompts/${PROMPT_RKEY}/replies`, {
            headers: asUser('u-recorder'),
        });
        expect(repliesRes.status).toBe(200);
        const repliesBody = (await repliesRes.json()) as {
            data: { items: Array<{ authorId: string; authorDid: string }> };
        };
        expect(repliesBody.data.items).toHaveLength(1);
        expect(repliesBody.data.items[0].authorId).toBe('u-listener');
        expect(repliesBody.data.items[0].authorDid).toBe('did:plc:listener');
    });

    it('unregisters and deletes a listener own remote reply', async () => {
        const remoteUri = `${SPACE_URI}/${GROUP_DID}/dev.antiphony.audio.post/3r1`;
        mockGetOrgRemoteReply.mockResolvedValue({
            postId: '3r1',
            orgId: ORG_GROUP_ID,
            promptPostId: PROMPT_RKEY,
            groupDid: GROUP_DID,
            spaceUri: SPACE_URI,
            remoteUri,
            remoteCid: 'bafy-3r1',
            authorUid: 'u-listener',
            createdAt: new Date(),
        });
        mockGetOrgPromptOwnership.mockResolvedValue({
            orgId: ORG_GROUP_ID,
            authorUid: 'u-recorder',
            groupDid: GROUP_DID,
            remoteUri: PROMPT_URI,
            replySpaceUri: SPACE_URI,
        });
        mockCallAntiphonyXrpc.mockResolvedValueOnce({ ok: true, status: 200, data: { deleted: true } });
        const session = makeGroupSession(async (path, init) => {
            const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
            expect(path).toBe('/xrpc/com.atproto.space.deleteRecord');
            expect(body).toMatchObject({ repo: GROUP_DID, space: SPACE_URI, rkey: '3r1' });
            return new Response('', { status: 200 });
        });
        mockRestoreGroupSession.mockResolvedValue(session);

        const res = await deleteOwnReply(makeContext(), '3r1', 'u-listener');

        expect(res).toEqual({ ok: true, status: 'deleted' });
        expect(mockCallAntiphonyXrpc).toHaveBeenCalledWith(
            expect.anything(),
            { type: 'procedure', nsid: XRPC_NSID.UnregisterPost, input: { uri: remoteUri } },
            expect.anything(),
        );
        expect(mockDeleteOrgRemoteReply).toHaveBeenCalledWith('3r1');
        expect(mockDeletePostAppState).toHaveBeenCalledWith(['3r1']);
        expect(mockForgetReplyCounters).toHaveBeenCalledWith({
            rootPostId: PROMPT_RKEY,
            ownerUid: 'u-recorder',
            replierUid: 'u-listener',
        });
    });

    it('keeps orgs without a connected group on the hosted Antiphony path', async () => {
        mockCallAntiphonyXrpc.mockResolvedValueOnce({
            ok: true,
            status: 200,
            data: { uri: 'at://u-recorder/dev.antiphony.audio.post/p-hosted', cid: 'cid-hosted' },
        });
        mockPutAntiphonySpace.mockResolvedValueOnce({ ok: true, status: 200, data: {} });

        const res = await app().request(
            '/api/v1/prompts',
            jsonInit({ orgId: ORG_HOSTED_ID, title: 'Hosted Question', text: 'Still works!' }),
        );

        expect(res.status).toBe(200);
        expect(mockRestoreGroupSession).not.toHaveBeenCalled();
        expect(mockCallAntiphonyXrpc).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ type: 'procedure', nsid: XRPC_NSID.CreatePost }),
            expect.anything(),
            expect.anything(),
        );
        expect(mockRecordOrgPrompt).toHaveBeenCalledWith({
            orgId: ORG_HOSTED_ID,
            postId: 'p-hosted',
            authorUid: 'u-recorder',
        });
    });
});
