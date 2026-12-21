import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockGetOrgGroup = vi.fn();
const mockRestoreGroupSession = vi.fn();
const mockListOrgGroupWrites = vi.fn();
const mockDeleteOrgGroupWrite = vi.fn();
const mockMarkOrgGroupWriteAttempt = vi.fn();
const mockCountOrgGroupWrites = vi.fn();
const mockRecordOrgRemoteReply = vi.fn();
const mockIncrementPromptReplyCount = vi.fn(async () => undefined);
const mockSetReplyRootPostId = vi.fn(async () => undefined);
const mockSetOrgPromptReplySpaceUri = vi.fn(async () => undefined);
const mockEnsureGroupReplySpace = vi.fn();
const mockCreateGroupReplyRecord = vi.fn();
const mockRegisterRemotePost = vi.fn();

vi.mock('../ports/bindings.js', () => ({
    getOrgGroup: mockGetOrgGroup,
    listOrgGroupWrites: mockListOrgGroupWrites,
    deleteOrgGroupWrite: mockDeleteOrgGroupWrite,
    markOrgGroupWriteAttempt: mockMarkOrgGroupWriteAttempt,
    countOrgGroupWrites: mockCountOrgGroupWrites,
    recordOrgRemoteReply: mockRecordOrgRemoteReply,
    incrementPromptReplyCount: mockIncrementPromptReplyCount,
    setReplyRootPostId: mockSetReplyRootPostId,
    setOrgPromptReplySpaceUri: mockSetOrgPromptReplySpaceUri,
}));

vi.mock('./oauth.js', () => ({
    restoreGroupSession: mockRestoreGroupSession,
}));

vi.mock('./client.js', () => ({
    ensureGroupReplySpace: mockEnsureGroupReplySpace,
    createGroupReplyRecord: mockCreateGroupReplyRecord,
}));

vi.mock('../antiphony-remote-posts.js', () => ({
    registerRemotePost: mockRegisterRemotePost,
}));

const { drainOrgGroupWriteQueue } = await import('./queue.js');

const SPACE_URI = 'at:space/did:plc:grp1/audio.voxpop.space.replies/3p1';
const REPLY_URI = `${SPACE_URI}/did:plc:grp1/dev.antiphony.audio.post/3r1`;

describe('drainOrgGroupWriteQueue', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockCountOrgGroupWrites.mockResolvedValue(0);
    });

    it('returns early when group session is not active', async () => {
        mockGetOrgGroup.mockResolvedValue({ groupDid: 'did:plc:grp1', sessionStatus: 'needs_reauth' });
        mockCountOrgGroupWrites.mockResolvedValue(2);

        const res = await drainOrgGroupWriteQueue('org-1');

        expect(res).toEqual({ drained: 0, failed: 0, remaining: 2 });
        expect(mockRestoreGroupSession).not.toHaveBeenCalled();
    });

    it('drains queued replies and records attribution on success', async () => {
        mockGetOrgGroup.mockResolvedValue({ groupDid: 'did:plc:grp1', sessionStatus: 'active' });
        mockRestoreGroupSession.mockResolvedValue({ fetchHandler: vi.fn() });
        mockListOrgGroupWrites.mockResolvedValue([
            {
                id: '3r1',
                orgId: 'org-1',
                promptPostId: '3p1',
                kind: 'reply',
                payload: {
                    rkey: '3r1',
                    authorUid: 'u-listener',
                    authorDid: 'did:plc:listener',
                    parentPostId: '3p1',
                    spaceUri: SPACE_URI,
                    record: { $type: 'dev.antiphony.audio.post', text: 'Queued reply' },
                    idempotencyKey: 'idem-1',
                },
                attempts: 0,
                lastError: null,
                createdAt: new Date(),
                updatedAt: new Date(),
            },
        ]);
        mockEnsureGroupReplySpace.mockResolvedValue({ ok: true, data: { spaceUri: SPACE_URI } });
        mockCreateGroupReplyRecord.mockResolvedValue({ ok: true, data: { uri: REPLY_URI, cid: 'bafy1' } });
        mockRegisterRemotePost.mockResolvedValue({ ok: true, status: 200, data: {} });

        const res = await drainOrgGroupWriteQueue('org-1');

        expect(res).toEqual({ drained: 1, failed: 0, remaining: 0 });
        expect(mockRecordOrgRemoteReply).toHaveBeenCalledWith({
            postId: '3r1',
            orgId: 'org-1',
            promptPostId: '3p1',
            groupDid: 'did:plc:grp1',
            spaceUri: SPACE_URI,
            remoteUri: REPLY_URI,
            remoteCid: 'bafy1',
            authorUid: 'u-listener',
            authorDid: 'did:plc:listener',
        });
        expect(mockDeleteOrgGroupWrite).toHaveBeenCalledWith('3r1');
    });

    it('stops draining immediately if group host signals sessionBroken', async () => {
        mockGetOrgGroup.mockResolvedValue({ groupDid: 'did:plc:grp1', sessionStatus: 'active' });
        mockRestoreGroupSession.mockResolvedValue({ fetchHandler: vi.fn() });
        mockListOrgGroupWrites.mockResolvedValue([
            {
                id: '3r1',
                orgId: 'org-1',
                promptPostId: '3p1',
                kind: 'reply',
                payload: {
                    rkey: '3r1',
                    authorUid: 'u-1',
                    parentPostId: '3p1',
                    spaceUri: SPACE_URI,
                    record: { $type: 'dev.antiphony.audio.post', text: 'First' },
                },
            },
            {
                id: '3r2',
                orgId: 'org-1',
                promptPostId: '3p1',
                kind: 'reply',
                payload: {
                    rkey: '3r2',
                    authorUid: 'u-2',
                    parentPostId: '3p1',
                    spaceUri: SPACE_URI,
                    record: { $type: 'dev.antiphony.audio.post', text: 'Second' },
                },
            },
        ]);
        mockEnsureGroupReplySpace.mockResolvedValue({ ok: true, data: { spaceUri: SPACE_URI } });
        mockCreateGroupReplyRecord.mockResolvedValue({
            ok: false,
            status: 403,
            error: 'Forbidden',
            message: 'Role removed',
            sessionBroken: true,
        });
        mockCountOrgGroupWrites.mockResolvedValue(2);

        const res = await drainOrgGroupWriteQueue('org-1');

        expect(res).toEqual({ drained: 0, failed: 1, remaining: 2 });
        expect(mockCreateGroupReplyRecord).toHaveBeenCalledTimes(1);
        expect(mockMarkOrgGroupWriteAttempt).toHaveBeenCalledWith('3r1', 'Role removed');
        expect(mockDeleteOrgGroupWrite).not.toHaveBeenCalled();
    });
});
