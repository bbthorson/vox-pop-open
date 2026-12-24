import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OAuthSession } from '@bbthorson/atproto-cf-auth/server';
import { blobCid, FakeGroupHost } from '../../testing/fake-group-host.js';

const mockRecordGroupWriteError = vi.fn();
const mockHasStoredGroupSession = vi.fn();

vi.mock('./oauth.js', () => ({
    recordGroupWriteError: mockRecordGroupWriteError,
    hasStoredGroupSession: mockHasStoredGroupSession,
}));

const {
    createGroupPromptRecord,
    createGroupReplyRecord,
    deleteGroupPromptRecord,
    deleteGroupReplyRecord,
    deleteGroupReplySpace,
    ensureGroupReplySpace,
    putGroupReplyRecord,
    replySpaceUriForGroup,
    uploadGroupBlob,
} = await import('./client.js');

function makeSession(handler: (url: string, init?: RequestInit) => Promise<Response>): OAuthSession {
    return { fetchHandler: vi.fn(handler) } as unknown as OAuthSession;
}

describe('atmosphere-groups/client', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('builds at:space reply space URI for org.atgrp dialect', () => {
        expect(replySpaceUriForGroup('did:plc:grp1', '3kabc')).toBe(
            'at:space/did:plc:grp1/audio.voxpop.space.replies/3kabc',
        );
    });

    it('creates a public prompt record in the group repo', async () => {
        const session = makeSession(async () =>
            new Response(
                JSON.stringify({ uri: 'at://did:plc:grp1/dev.antiphony.audio.post/3k1', cid: 'bafy1' }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
        );

        const res = await createGroupPromptRecord({
            session,
            orgId: 'org-1',
            groupDid: 'did:plc:grp1',
            record: { $type: 'dev.antiphony.audio.post', text: 'Hello' },
        });

        expect(res).toEqual({
            ok: true,
            data: { uri: 'at://did:plc:grp1/dev.antiphony.audio.post/3k1', cid: 'bafy1' },
        });
        expect(session.fetchHandler).toHaveBeenCalledWith(
            '/xrpc/com.atproto.repo.createRecord',
            expect.objectContaining({
                method: 'POST',
                body: JSON.stringify({
                    repo: 'did:plc:grp1',
                    collection: 'dev.antiphony.audio.post',
                    record: { $type: 'dev.antiphony.audio.post', text: 'Hello' },
                }),
            }),
        );
    });

    it('includes repo alongside space on createGroupReplyRecord (group-host 0.9.0 requirement)', async () => {
        const spaceUri = 'at:space/did:plc:grp1/audio.voxpop.space.replies/3k1';
        const session = makeSession(async () =>
            new Response(
                JSON.stringify({ uri: `${spaceUri}/did:plc:grp1/dev.antiphony.audio.post/3r1`, cid: 'bafyr1' }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
        );

        const res = await createGroupReplyRecord({
            session,
            orgId: 'org-1',
            groupDid: 'did:plc:grp1',
            spaceUri,
            rkey: '3r1',
            record: { $type: 'dev.antiphony.audio.post', text: 'Reply' },
        });

        expect(res.ok).toBe(true);
        const [, init] = vi.mocked(session.fetchHandler).mock.calls[0];
        const sent = JSON.parse(String(init?.body));
        expect(sent.repo).toBe('did:plc:grp1');
        expect(sent.space).toBe(spaceUri);
        expect(sent.rkey).toBe('3r1');
    });

    it('treats SpaceAlreadyExists / 409 as idempotent success in ensureGroupReplySpace', async () => {
        const session = makeSession(async () =>
            new Response(JSON.stringify({ error: 'SpaceAlreadyExists', message: 'Space already exists' }), {
                status: 409,
            }),
        );

        const res = await ensureGroupReplySpace({
            session,
            orgId: 'org-1',
            groupDid: 'did:plc:grp1',
            promptRkey: '3k1',
        });

        expect(res).toEqual({
            ok: true,
            data: { spaceUri: 'at:space/did:plc:grp1/audio.voxpop.space.replies/3k1' },
        });
        expect(mockRecordGroupWriteError).not.toHaveBeenCalled();
    });

    it('marks session broken and calls recordGroupWriteError on 403 Forbidden', async () => {
        const session = makeSession(async () =>
            new Response(JSON.stringify({ error: 'Forbidden', message: 'Admin role revoked' }), { status: 403 }),
        );

        const res = await createGroupPromptRecord({
            session,
            orgId: 'org-1',
            groupDid: 'did:plc:grp1',
            record: { $type: 'dev.antiphony.audio.post', text: 'Hello' },
        });

        expect(res).toEqual({
            ok: false,
            status: 403,
            error: 'Forbidden',
            message: 'Admin role revoked',
            sessionBroken: true,
        });
        expect(mockRecordGroupWriteError).toHaveBeenCalledWith('org-1', 403, 'Admin role revoked');
    });

    it('marks session broken and calls recordGroupWriteError on 401 Unauthorized', async () => {
        const session = makeSession(async () =>
            new Response(JSON.stringify({ error: 'invalid_token', message: 'Token revoked' }), { status: 401 }),
        );

        const res = await ensureGroupReplySpace({
            session,
            orgId: 'org-1',
            groupDid: 'did:plc:grp1',
            promptRkey: '3k1',
        });

        expect(res.ok).toBe(false);
        if (!res.ok) {
            expect(res.sessionBroken).toBe(true);
            expect(res.status).toBe(401);
        }
        expect(mockRecordGroupWriteError).toHaveBeenCalledWith('org-1', 401, 'Token revoked');
    });

    it.each([
        ['kept: the refresh only failed on the way', true, { status: 503, sessionBroken: false }, 0],
        ['deleted: the host refused it', false, { status: 401, sessionBroken: true }, 1],
    ])('reads an expired token by what became of the session (%s)', async (_name, stored, expected, recorded) => {
        mockHasStoredGroupSession.mockResolvedValue(stored);
        const session = makeSession(async () =>
            Response.json(
                { error: 'invalid_token', message: 'expired' },
                { status: 401, headers: { 'WWW-Authenticate': 'DPoP error="invalid_token"' } },
            ),
        );

        const res = await ensureGroupReplySpace({ session, orgId: 'org-1', groupDid: 'did:plc:grp1', promptRkey: '3k1' });

        expect(res).toMatchObject({ ok: false, ...expected });
        expect(mockRecordGroupWriteError).toHaveBeenCalledTimes(recorded);
    });

    it('supports delete helpers with repo and space fields', async () => {
        const session = makeSession(async () => new Response('', { status: 200 }));
        const spaceUri = 'at:space/did:plc:grp1/audio.voxpop.space.replies/3k1';

        expect((await deleteGroupPromptRecord({ session, orgId: 'org-1', groupDid: 'did:plc:grp1', rkey: '3k1' })).ok).toBe(true);
        expect((await deleteGroupReplyRecord({ session, orgId: 'org-1', groupDid: 'did:plc:grp1', spaceUri, rkey: '3r1' })).ok).toBe(true);
        expect((await deleteGroupReplySpace({ session, orgId: 'org-1', spaceUri })).ok).toBe(true);
        expect(session.fetchHandler).toHaveBeenCalledTimes(3);
    });

    describe('against a host that checks the released lexicons', () => {
        const groupDid = 'did:plc:grp1';
        const bytes = new TextEncoder().encode('audio');
        const embed = (cid: string) => ({
            $type: 'dev.antiphony.audio.post',
            embed: { audio: { $type: 'blob', ref: { $link: cid }, mimeType: 'audio/webm', size: 5 } },
        });

        it('sends every call in a form the host accepts', async () => {
            const host = new FakeGroupHost(groupDid);
            const base = { session: host.session, orgId: 'org-1', groupDid };
            const cid = blobCid(bytes);

            const upload = await uploadGroupBlob({
                session: host.session,
                orgId: 'org-1',
                bytes: bytes.buffer,
                mimeType: 'audio/webm',
                cid,
            });
            expect(upload.ok).toBe(true);
            const prompt = await createGroupPromptRecord({ ...base, record: embed(cid) });
            expect(prompt.ok).toBe(true);

            const space = await ensureGroupReplySpace({ ...base, promptRkey: '3k1' });
            if (!space.ok) throw new Error(space.message);
            const reply = { ...base, spaceUri: space.data.spaceUri, rkey: '3r1' };
            expect((await createGroupReplyRecord({ ...reply, record: embed(cid) })).ok).toBe(true);
            expect((await putGroupReplyRecord({ ...reply, record: embed(cid) })).ok).toBe(true);
            expect(host.records.size).toBe(2);

            expect((await deleteGroupReplyRecord(reply)).ok).toBe(true);
            expect((await deleteGroupReplySpace({ ...base, spaceUri: space.data.spaceUri })).ok).toBe(true);
            expect(host.records.size).toBe(1);
            expect(host.spaces.size).toBe(0);
        });

        it('counts deleting what is already gone as done', async () => {
            const host = new FakeGroupHost(groupDid);
            const base = { session: host.session, orgId: 'org-1', groupDid };
            const spaceUri = replySpaceUriForGroup(groupDid, '3k1');

            expect((await deleteGroupReplyRecord({ ...base, spaceUri, rkey: '3r1' })).ok).toBe(true);
            expect((await deleteGroupReplySpace({ ...base, spaceUri })).ok).toBe(true);
            await ensureGroupReplySpace({ ...base, promptRkey: '3k1' });
            expect((await deleteGroupReplyRecord({ ...base, spaceUri, rkey: '3r1' })).ok).toBe(true);
        });

        it('fails an upload whose CID is not the one the record will name', async () => {
            const host = new FakeGroupHost(groupDid);
            const res = await uploadGroupBlob({
                session: host.session,
                orgId: 'org-1',
                bytes: bytes.buffer,
                mimeType: 'audio/webm',
                cid: blobCid(new TextEncoder().encode('something else')),
            });
            expect(res).toMatchObject({ ok: false, status: 422 });
        });
    });
});
