import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Context } from 'hono';
import { XRPC_NSID } from 'shared/nsid';
import { asUser } from '../../testing/requests.js';
import { blobCid, FakeGroupHost } from '../../testing/fake-group-host.js';
import { makeProfile } from '../../testing/factories.js';

/**
 * End-to-end orchestration test for Atmosphere Groups Phase 6 Milestone 2:
 *
 *   - Org prompt create (`POST /api/v1/prompts` with `orgId`) on a connected group
 *   - Reply audio upload target resolution (`resolveReplyUploadTarget` → `remoteSpace`)
 *   - Transparent prompt & thread reads (`GET /api/v1/prompts/:postId`, `/replies`)
 *   - Dual-mode fallback: an org without a connected group stays on hosted Antiphony
 *
 * Writing, queueing and deleting replies is `group-content.test.ts`.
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
const mockFetchAntiphonyAudio = vi.fn();
const mockPutAntiphonySpace = vi.fn();
const mockComposeRepliesForView = vi.fn();
const mockGetMemberRole = vi.fn();
const mockGetOrganization = vi.fn();

vi.mock('../antiphony-client.js', async (orig) => ({
    ...(await orig<typeof import('../antiphony-client.js')>()),
    getAntiphonyPost: mockGetAntiphonyPost,
    fetchAntiphonyAudio: mockFetchAntiphonyAudio,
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
    const AUDIO = new TextEncoder().encode('an audio prompt');
    const embed = {
        $type: 'dev.antiphony.embed.audio',
        audio: { $type: 'blob', ref: { $link: blobCid(AUDIO) }, mimeType: 'audio/webm', size: AUDIO.length },
        durationMs: 1000,
    };
    const promptBody = { orgId: ORG_GROUP_ID, title: 'Group Question', text: 'What do you think?', embed };

    function connectHost(): FakeGroupHost {
        const host = new FakeGroupHost(GROUP_DID);
        mockRestoreGroupSession.mockResolvedValue(host.session);
        mockFetchAntiphonyAudio.mockResolvedValue({
            ok: true,
            body: new Blob([AUDIO]).stream(),
            contentType: 'audio/webm',
            contentLength: AUDIO.length,
        });
        return host;
    }

    it('creates a group-hosted org prompt, ensures its reply space, and registers with Antiphony', async () => {
        const host = connectHost();
        mockCallAntiphonyXrpc.mockResolvedValue({ ok: true, status: 200, data: makeRemotePromptView() });

        const res = await app().request('/api/v1/prompts', jsonInit(promptBody));

        expect(res.status).toBe(200);
        const [uri] = [...host.records.keys()];
        const postId = uri.slice(uri.lastIndexOf('/') + 1);
        expect(await res.json()).toEqual({
            success: true,
            data: { postId, visibility: 'public', orgId: ORG_GROUP_ID },
        });
        expect(host.calls).toEqual([
            'com.atproto.repo.uploadBlob',
            'com.atproto.repo.createRecord',
            'com.atproto.space.createSpace',
        ]);
        const replySpaceUri = `at:space/${GROUP_DID}/audio.voxpop.space.replies/${postId}`;
        expect([...host.spaces]).toEqual([replySpaceUri]);

        const { input } = mockCallAntiphonyXrpc.mock.calls[0][1];
        expect(input).toMatchObject({ uri, cid: expect.any(String) });
        // Antiphony refuses a `record` for one it can read itself.
        expect(input).not.toHaveProperty('record');
        expect(mockRecordOrgPrompt).toHaveBeenCalledWith({
            orgId: ORG_GROUP_ID,
            postId,
            authorUid: 'u-recorder',
            groupDid: GROUP_DID,
            remoteUri: uri,
            remoteCid: input.cid,
            replySpaceUri,
        });
        expect(mockPutAntiphonySpace).not.toHaveBeenCalled();
    });

    it('refuses a group-hosted prompt with no audio', async () => {
        const host = connectHost();
        const res = await app().request('/api/v1/prompts', jsonInit({ ...promptBody, embed: undefined }));

        expect(res.status).toBe(400);
        expect(host.calls).toEqual([]);
    });

    it('takes the prompt back off the host when Antiphony refuses it', async () => {
        const host = connectHost();
        mockCallAntiphonyXrpc.mockResolvedValue({ ok: false, kind: 'xrpc', status: 422, error: 'RecordFetchFailed', message: 'no' });

        const res = await app().request('/api/v1/prompts', jsonInit(promptBody));

        expect(res.status).toBeGreaterThanOrEqual(400);
        expect(host.records.size).toBe(0);
        expect(mockRecordOrgPrompt).not.toHaveBeenCalled();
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
