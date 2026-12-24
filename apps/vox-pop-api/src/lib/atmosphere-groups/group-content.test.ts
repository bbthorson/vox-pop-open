import type { Context } from 'hono';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { XRPC_NSID } from 'shared/nsid';
import { RegisterRemotePostRequestSchema, RemoteAudioPostRecordSchema } from 'shared/types/remote-posts';
import { createPgHarness } from '../../adapters/outbound/postgres/testing/harness.js';
import { blobCid, FakeGroupHost } from '../../testing/fake-group-host.js';

/**
 * Org prompts and replies on a group host, end to end: the real client, queue
 * and Postgres code, against a host that enforces the released lexicons
 * (`testing/fake-group-host.ts`) and an Antiphony that applies its published
 * contract. Only the HTTP on either side is faked.
 */

const harness = await createPgHarness();
vi.mock('../neon.js', () => harness.neonModule());

const mockCallAntiphonyXrpc = vi.fn();
vi.mock('../antiphony-xrpc.js', () => ({ callAntiphonyXrpc: mockCallAntiphonyXrpc }));

const AUDIO = new TextEncoder().encode('forty seconds of a listener talking');
const AUDIO_CID = blobCid(AUDIO);
vi.mock('../antiphony-client.js', async (orig) => ({
    ...(await orig<typeof import('../antiphony-client.js')>()),
    getAntiphonyPost: vi.fn(async () => ({ ok: false, status: 404 })),
    fetchAntiphonyAudio: vi.fn(async (_c: unknown, source: { cid: string }) =>
        source.cid === AUDIO_CID
            ? { ok: true, body: new Blob([AUDIO]).stream(), contentType: 'audio/webm', contentLength: AUDIO.length }
            : { ok: false, status: 404, code: 'AUDIO_NOT_FOUND', message: 'Audio not found' },
    ),
}));

const mockRestoreGroupSession = vi.fn();
const mockHasStoredGroupSession = vi.fn();
vi.mock('./oauth.js', async (orig) => ({
    ...(await orig<typeof import('./oauth.js')>()),
    restoreGroupSession: mockRestoreGroupSession,
    hasStoredGroupSession: mockHasStoredGroupSession,
}));

const mockRunReplyFollowUps = vi.fn(async () => undefined);
vi.mock('../reply-follow-ups.js', () => ({ runReplyFollowUps: mockRunReplyFollowUps }));
vi.mock('../denoise-class.js', () => ({
    denoiseClassForOrg: async () => 'standard',
    denoiseClassForUser: async () => 'standard',
}));
vi.mock('../acting-identity.js', () => ({ actingIdentity: async (uid: string) => ({ actingActor: uid }) }));

const store = await import('../ports/bindings.js');
const { createReplyOrchestrated } = await import('../reply-creation.js');
const { deleteOwnReply } = await import('../reply-deletion.js');
const { deleteOrgGroupPrompt, disconnectOrgGroupByOwner, removeOrgGroupContent } = await import('../org-group-teardown.js');
const { drainAllOrgGroupWriteQueues, drainOrgGroupWriteQueue } = await import('./queue.js');

const ORG = 'org-1';
const GROUP = 'did:plc:abcdefghijklmnopqrstuvwx';
const PROMPT = '3mabcdefghi22';
const PROMPT_URI = `at://${GROUP}/dev.antiphony.audio.post/${PROMPT}`;
const SPACE = `at:space/${GROUP}/audio.voxpop.space.replies/${PROMPT}`;
const LISTENER = 'u-listener';

let host: FakeGroupHost;
/** What Antiphony has registered: URI → CID. */
let registered: Map<string, string>;
/** Statuses to refuse the next registrations with. */
let registerFailures: number[];

const context = {
    req: { url: 'https://api.voxpop.audio/api/v1/replies' },
    get: (key: string) => (key === 'requestId' ? 'req-1' : undefined),
} as unknown as Context;

const embed = {
    $type: 'dev.antiphony.embed.audio' as const,
    audio: {
        $type: 'blob' as const,
        ref: { $link: AUDIO_CID },
        mimeType: 'audio/webm;codecs=opus',
        size: AUDIO.length,
    },
    durationMs: 40_000,
};

const refuse = (status: number, error: string) => ({ ok: false, kind: 'xrpc', status, error, message: `${error} (${status})` });

const remoteView = (uri: string, cid: string) => ({
    uri,
    cid,
    kind: 'prompt',
    authorDid: GROUP,
    verified: 'fetched',
    deletionCheck: 'sweep',
    record: { text: 'What do you think?', createdAt: new Date() },
    available: true,
    registeredAt: new Date().toISOString(),
});

/** Antiphony's remote-post methods, with the rules its contract states. */
async function antiphony(_c: unknown, call: { nsid: string; input?: Record<string, unknown>; params?: Record<string, unknown> }) {
    switch (call.nsid) {
        case XRPC_NSID.RegisterPost: {
            const failure = registerFailures.shift();
            if (failure) return refuse(failure, 'UpstreamFailure');
            const input = RegisterRemotePostRequestSchema.parse(call.input);
            if (input.uri.startsWith('at://') && input.record) return refuse(400, 'RecordRefusedForRepoRecord');
            if (input.record && !RemoteAudioPostRecordSchema.safeParse(input.record).success) return refuse(422, 'RemoteRecordInvalid');
            if (registered.has(input.uri)) return refuse(409, 'AlreadyRegistered');
            registered.set(input.uri, input.cid);
            return { ok: true, status: 200, data: remoteView(input.uri, input.cid) };
        }
        case XRPC_NSID.UnregisterPost: {
            const uri = String(call.input?.uri);
            if (!registered.delete(uri)) return refuse(404, 'RemotePostNotFound');
            return { ok: true, status: 200, data: { uri, deleted: true } };
        }
        case XRPC_NSID.GetRemotePost: {
            const uri = String(call.params?.uri);
            const cid = registered.get(uri);
            return cid ? { ok: true, status: 200, data: remoteView(uri, cid) } : refuse(404, 'RemotePostNotFound');
        }
        default:
            throw new Error(`unexpected Antiphony call ${call.nsid}`);
    }
}

async function setSession(status: 'active' | 'needs_reauth'): Promise<void> {
    await store.updateOrgGroupSessionStatus(ORG, status);
}

const reply = () =>
    createReplyOrchestrated(context, { authorUid: LISTENER, parentPostId: PROMPT, text: 'My answer', embed });

/** A reply the org accepted while its session was broken. */
async function queuedReply(): Promise<string> {
    await setSession('needs_reauth');
    const res = await reply();
    await setSession('active');
    expect(res.ok).toBe(true);
    expect(host.records.size).toBe(0);
    return res.data!.postId;
}

const queueRow = async (id: string) => store.getOrgGroupWrite(id);

beforeEach(async () => {
    await harness.reset();
    host = new FakeGroupHost(GROUP);
    registered = new Map([[PROMPT_URI, 'bafyprompt']]);
    registerFailures = [];
    mockRunReplyFollowUps.mockClear();
    mockRestoreGroupSession.mockImplementation(async () => host.session);
    mockHasStoredGroupSession.mockResolvedValue(true);
    mockCallAntiphonyXrpc.mockImplementation(antiphony);
    await harness.db.query(
        `INSERT INTO organizations (id, name, slug, owner_id, created_at) VALUES ($1, 'Acme', 'acme', 'u-owner', now())`,
        [ORG],
    );
    await store.upsertOrgGroup({
        orgId: ORG,
        groupDid: GROUP,
        groupHostUrl: 'https://groups.example',
        authorizedByUserId: 'u-owner',
    });
    await store.recordOrgPrompt({
        orgId: ORG,
        postId: PROMPT,
        authorUid: 'u-owner',
        groupDid: GROUP,
        remoteUri: PROMPT_URI,
        remoteCid: 'bafyprompt',
    });
});
afterAll(() => harness.close());

describe('replying to a prompt on a group host', () => {
    it('uploads the audio, makes the space, writes the reply and registers it', async () => {
        const res = await reply();

        expect(res.ok).toBe(true);
        const postId = res.data!.postId;
        expect(host.calls).toEqual([
            'com.atproto.repo.uploadBlob',
            'com.atproto.space.createSpace',
            'com.atproto.space.createRecord',
        ]);
        expect(host.recordKeys()).toEqual([postId]);
        expect(registered.has(`${SPACE}/${GROUP}/dev.antiphony.audio.post/${postId}`)).toBe(true);
        expect(await store.getOrgRemoteReply(postId)).toMatchObject({ authorUid: LISTENER, spaceUri: SPACE });
        expect(await store.countOrgGroupWrites(ORG)).toBe(0);
        expect(mockRunReplyFollowUps).toHaveBeenCalledTimes(1);
    });

    it('refuses a reply with no audio, which Antiphony could never register', async () => {
        const res = await createReplyOrchestrated(context, { authorUid: LISTENER, parentPostId: PROMPT, text: 'Just text' });

        expect(res).toMatchObject({ ok: false, status: 400 });
        expect(host.calls).toEqual([]);
    });

    it.each([
        ['com.atproto.repo.uploadBlob', 503],
        ['com.atproto.space.createSpace', 502],
        ['com.atproto.space.createRecord', 429],
        ['com.atproto.space.createRecord', 403],
    ])('accepts and queues the reply when %s answers %i', async (method, status) => {
        host.failNext.set(method, { status, error: 'Nope', message: 'not now' });

        const res = await reply();

        expect(res.ok).toBe(true);
        expect(await queueRow(res.data!.postId)).toMatchObject({ kind: 'reply' });
    });

    it('queues the reply when Antiphony is down after the host took it, and finishes later', async () => {
        registerFailures = [503];

        const res = await reply();
        const postId = res.data!.postId;
        expect(res.ok).toBe(true);
        expect(host.recordKeys()).toEqual([postId]);

        expect(await drainOrgGroupWriteQueue(ORG)).toEqual({ drained: 1, failed: 0, remaining: 0 });
        expect(host.recordKeys()).toEqual([postId]);
        expect(await store.getOrgRemoteReply(postId)).not.toBeNull();
    });

    it('leaves nothing on the host when Antiphony refuses the reply for good', async () => {
        registerFailures = [422];

        const res = await reply();

        expect(res).toMatchObject({ ok: false, status: 422 });
        expect(host.records.size).toBe(0);
        expect(await store.countOrgGroupWrites(ORG)).toBe(0);
    });

    it('does not write to a different group the org has linked since', async () => {
        const other = 'did:plc:zyxwvutsrqponmlkjihgfedc';
        await store.upsertOrgGroup({
            orgId: ORG,
            groupDid: other,
            groupHostUrl: 'https://groups.example',
            authorizedByUserId: 'u-owner',
        });

        const res = await reply();

        expect(res.ok).toBe(true);
        expect(await drainOrgGroupWriteQueue(ORG)).toEqual({ drained: 0, failed: 1, remaining: 1 });
        expect(host.calls).toEqual([]);
    });
});

describe('the write queue', () => {
    it('publishes a queued reply with its audio, and runs the follow-ups', async () => {
        const postId = await queuedReply();
        expect(mockRunReplyFollowUps).not.toHaveBeenCalled();

        expect(await drainAllOrgGroupWriteQueues()).toEqual({ orgs: 1, drained: 1, failed: 0 });

        expect(host.recordKeys()).toEqual([postId]);
        expect(host.blobs.has(AUDIO_CID)).toBe(true);
        expect(mockRunReplyFollowUps).toHaveBeenCalledWith({
            postId,
            promptPostId: PROMPT,
            promptUri: PROMPT_URI,
            promptAuthorUid: 'u-owner',
            authorUid: LISTENER,
        });
    });

    it('recovers from a registration that failed after the record was written', async () => {
        const postId = await queuedReply();
        registerFailures = [503];

        expect(await drainOrgGroupWriteQueue(ORG)).toEqual({ drained: 0, failed: 1, remaining: 1 });
        expect(await drainOrgGroupWriteQueue(ORG)).toEqual({ drained: 1, failed: 0, remaining: 0 });
        expect(host.recordKeys()).toEqual([postId]);
    });

    it('recovers from a run that registered the reply and died', async () => {
        const postId = await queuedReply();
        const item = (await queueRow(postId))!;
        expect(await drainOrgGroupWriteQueue(ORG)).toMatchObject({ drained: 1 });
        await store.deleteOrgRemoteReply(postId);
        await store.enqueueOrgGroupWrite({ id: postId, orgId: ORG, promptPostId: PROMPT, kind: 'reply', payload: item.payload });

        expect(await drainOrgGroupWriteQueue(ORG)).toEqual({ drained: 1, failed: 0, remaining: 0 });
        expect(await store.getOrgRemoteReply(postId)).not.toBeNull();
    });

    it('stops at a broken session, and leaves the org for an admin to re-authorize', async () => {
        await queuedReply();
        await queuedReply();
        host.failNext.set('com.atproto.space.createSpace', { status: 403, error: 'Forbidden', message: 'Role removed' });

        expect(await drainOrgGroupWriteQueue(ORG)).toEqual({ drained: 0, failed: 1, remaining: 2 });
        expect(await store.getOrgGroup(ORG)).toMatchObject({ sessionStatus: 'needs_reauth', sessionError: 'Role removed' });
        expect(await drainAllOrgGroupWriteQueues()).toEqual({ orgs: 0, drained: 0, failed: 0 });
    });

    it('keeps retrying while the host is unreachable, and gives up on a session it refused', async () => {
        await queuedReply();
        mockRestoreGroupSession.mockResolvedValue(null);

        await drainAllOrgGroupWriteQueues();
        expect(await store.getOrgGroup(ORG)).toMatchObject({ sessionStatus: 'active' });

        mockHasStoredGroupSession.mockResolvedValue(false);
        await drainAllOrgGroupWriteQueues();
        expect(await store.getOrgGroup(ORG)).toMatchObject({ sessionStatus: 'revoked' });
    });

    it('never has two runs working on one reply', async () => {
        const postId = await queuedReply();

        const results = await Promise.all([drainOrgGroupWriteQueue(ORG), drainOrgGroupWriteQueue(ORG)]);

        expect(results.reduce((sum, r) => sum + r.drained, 0)).toBe(1);
        expect(host.recordKeys()).toEqual([postId]);
        expect(mockRunReplyFollowUps).toHaveBeenCalledTimes(1);
    });
});

describe('deleting a reply on a group host', () => {
    it('takes it off the host and out of Antiphony', async () => {
        const postId = (await reply()).data!.postId;

        expect(await deleteOwnReply(context, postId, LISTENER)).toEqual({ ok: true, status: 'deleted' });

        expect(host.records.size).toBe(0);
        expect([...registered.keys()]).toEqual([PROMPT_URI]);
        expect(await store.countOrgGroupWrites(ORG)).toBe(0);
    });

    it('finishes on the host once a broken session is fixed', async () => {
        const postId = (await reply()).data!.postId;
        await setSession('needs_reauth');

        expect(await deleteOwnReply(context, postId, LISTENER)).toEqual({ ok: true, status: 'deleted' });
        expect(await store.getOrgRemoteReply(postId)).toBeNull();
        expect(host.recordKeys()).toEqual([postId]);

        await setSession('active');
        expect(await drainAllOrgGroupWriteQueues()).toEqual({ orgs: 1, drained: 1, failed: 0 });
        expect(host.records.size).toBe(0);
    });

    it('never publishes a queued reply that was deleted, and drops its content at once', async () => {
        await setSession('needs_reauth');
        const postId = (await reply()).data!.postId;

        expect(await deleteOwnReply(context, postId, LISTENER)).toEqual({ ok: true, status: 'deleted' });
        const row = await queueRow(postId);
        expect(row?.kind).toBe('delete_reply');
        expect(JSON.stringify(row?.payload)).not.toContain('My answer');
        expect(JSON.stringify(row?.payload)).not.toContain(LISTENER);

        await setSession('active');
        expect(await drainOrgGroupWriteQueue(ORG)).toEqual({ drained: 1, failed: 0, remaining: 0 });
        expect(host.records.size).toBe(0);
        expect(mockRunReplyFollowUps).not.toHaveBeenCalled();
    });

    it("refuses to delete somebody else's queued reply", async () => {
        const postId = await queuedReply();

        expect(await deleteOwnReply(context, postId, 'u-stranger')).toMatchObject({ ok: false, status: 403 });
        expect(await queueRow(postId)).toMatchObject({ kind: 'reply' });
    });

    it('undoes a reply deleted while the queue was writing it', async () => {
        const postId = await queuedReply();
        host.onCall = async (method) => {
            if (method !== 'com.atproto.space.putRecord') return;
            host.onCall = null;
            expect(await deleteOwnReply(context, postId, LISTENER)).toEqual({ ok: true, status: 'deleted' });
        };

        expect(await drainOrgGroupWriteQueue(ORG)).toEqual({ drained: 1, failed: 0, remaining: 0 });

        expect(host.records.size).toBe(0);
        expect([...registered.keys()]).toEqual([PROMPT_URI]);
        expect(await store.getOrgRemoteReply(postId)).toBeNull();
        expect(mockRunReplyFollowUps).not.toHaveBeenCalled();
    });
});

describe('removeOrgGroupContent', () => {
    it("deletes the replies from the host and unregisters the org's audio", async () => {
        await reply();
        await reply();
        expect(host.records.size).toBe(2);

        expect(await removeOrgGroupContent(ORG)).toEqual({ ok: true });

        expect(host.spaces.size).toBe(0);
        expect(host.records.size).toBe(0);
        expect(registered.size).toBe(0);
        expect(await store.getOrgGroup(ORG)).toBeNull();
    });

    it('refuses while the session is broken, touching nothing', async () => {
        await reply();
        await setSession('needs_reauth');

        expect(await removeOrgGroupContent(ORG)).toMatchObject({ ok: false, status: 409 });
        expect(registered.size).toBe(2);
        expect(await store.listOrgRemoteReplies(ORG)).toHaveLength(1);
    });

    it('can be run again after Antiphony fails partway', async () => {
        await reply();
        mockCallAntiphonyXrpc.mockImplementationOnce(async () => refuse(503, 'UpstreamFailure'));

        expect(await removeOrgGroupContent(ORG)).toMatchObject({ ok: false, status: 502 });
        expect(await store.listOrgRemoteReplies(ORG)).toHaveLength(1);
        expect(await removeOrgGroupContent(ORG)).toEqual({ ok: true });
        expect(registered.size).toBe(0);
    });

    it('still takes the audio out of Antiphony when the group was disconnected', async () => {
        await reply();
        await store.deleteOrgGroup(ORG);

        expect(await removeOrgGroupContent(ORG)).toEqual({ ok: true });
        expect(registered.size).toBe(0);
        expect(host.records.size).toBe(1);
    });

    it('does nothing for an org with no group', async () => {
        await store.deleteOrgPrompts([PROMPT]);
        await store.deleteOrgGroup(ORG);

        expect(await removeOrgGroupContent(ORG)).toEqual({ ok: true });
        expect(mockCallAntiphonyXrpc).not.toHaveBeenCalled();
    });

    it("deletes the org's prompts from the host when asked to", async () => {
        host.records.set(PROMPT_URI, {});
        await reply();

        expect(await removeOrgGroupContent(ORG, { deletePrompts: true })).toEqual({ ok: true });
        expect(host.records.size).toBe(0);
        expect(registered.size).toBe(0);
    });

    it("leaves the org's prompts on the host unless asked", async () => {
        host.records.set(PROMPT_URI, {});

        expect(await removeOrgGroupContent(ORG)).toEqual({ ok: true });
        expect([...host.records.keys()]).toEqual([PROMPT_URI]);
    });

    it("won't claim to delete prompts on a group that is no longer linked", async () => {
        await store.deleteOrgGroup(ORG);

        expect(await removeOrgGroupContent(ORG, { deletePrompts: true })).toMatchObject({ ok: false, status: 409 });
        expect(registered.has(PROMPT_URI)).toBe(true);
    });
});

describe('deleteOrgGroupPrompt', () => {
    beforeEach(() => host.records.set(PROMPT_URI, {}));

    it('deletes the prompt and its replies, waiting ones included, everywhere', async () => {
        await reply();
        await setSession('needs_reauth');
        await reply();
        await setSession('active');
        expect(await store.countOrgGroupWrites(ORG)).toBe(1);

        expect(await deleteOrgGroupPrompt(ORG, PROMPT)).toEqual({ ok: true });

        expect(host.records.size).toBe(0);
        expect(host.spaces.size).toBe(0);
        expect(registered.size).toBe(0);
        expect(await store.countOrgGroupWrites(ORG)).toBe(0);
        expect(await store.listOrgRemoteReplies(ORG)).toEqual([]);
        expect(await store.getOrgPromptOwnership(PROMPT)).toBeNull();
        expect(await store.getOrgGroup(ORG)).not.toBeNull();
    });

    it('stays archived after a failure, and finishes when called again', async () => {
        await reply();
        host.failNext.set('com.atproto.repo.deleteRecord', { status: 502, error: 'Down', message: 'down' });

        expect(await deleteOrgGroupPrompt(ORG, PROMPT)).toMatchObject({ ok: false, status: 502 });
        expect(await store.getPromptAppState(PROMPT)).toMatchObject({ status: 'archived' });
        expect((await reply()).status).toBe(404);

        expect(await deleteOrgGroupPrompt(ORG, PROMPT)).toEqual({ ok: true });
        expect(host.records.size).toBe(0);
        expect(registered.size).toBe(0);
    });

    it('refuses, changing nothing, while the session is broken', async () => {
        await setSession('needs_reauth');

        expect(await deleteOrgGroupPrompt(ORG, PROMPT)).toMatchObject({ ok: false, status: 409 });
        expect(await store.getPromptAppState(PROMPT)).toMatchObject({ status: 'live' });
        expect(host.records.size).toBe(1);
    });
});

describe('disconnectOrgGroupByOwner', () => {
    /** A deleted reply whose removal can't reach the host yet. */
    async function strandedRemoval(): Promise<void> {
        const postId = (await reply()).data!.postId;
        await setSession('needs_reauth');
        await deleteOwnReply(context, postId, LISTENER);
    }

    it('finishes what is waiting, then disconnects', async () => {
        await strandedRemoval();
        await setSession('active');

        expect(await disconnectOrgGroupByOwner(ORG)).toEqual({ ok: true });
        expect(host.records.size).toBe(0);
        expect(await store.getOrgGroup(ORG)).toBeNull();
    });

    it('refuses while a deleted reply is still on the host', async () => {
        await strandedRemoval();

        expect(await disconnectOrgGroupByOwner(ORG)).toEqual({
            ok: false,
            reason: 'writes_pending',
            replies: 0,
            removals: 1,
        });
        expect(await store.getOrgGroup(ORG)).not.toBeNull();
    });

    it('disconnects anyway when forced, keeping the removal for a later link', async () => {
        await strandedRemoval();

        expect(await disconnectOrgGroupByOwner(ORG, { force: true })).toEqual({ ok: true });
        expect(await store.getOrgGroup(ORG)).toBeNull();
        expect(await store.countOrgGroupWrites(ORG)).toBe(1);

        await store.upsertOrgGroup({
            orgId: ORG,
            groupDid: GROUP,
            groupHostUrl: 'https://groups.example',
            authorizedByUserId: 'u-owner',
        });
        expect(await drainAllOrgGroupWriteQueues()).toMatchObject({ drained: 1 });
        expect(host.records.size).toBe(0);
    });

    it('says when there is nothing linked', async () => {
        await store.deleteOrgGroup(ORG);
        expect(await disconnectOrgGroupByOwner(ORG)).toEqual({ ok: false, reason: 'not_linked' });
    });
});
