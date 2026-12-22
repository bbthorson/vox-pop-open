import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Context } from 'hono';
import { makeProfile } from '../testing/factories.js';
import { XRPC_NSID } from 'shared/nsid';
import type { AntiphonyPostView } from './antiphony-post-view.js';

vi.mock('./antiphony-client.js', () => ({
    getAntiphonyPost: vi.fn(),
}));

vi.mock('./antiphony-xrpc.js', () => ({
    callAntiphonyXrpc: vi.fn(),
}));

vi.mock('../adapters/outbound/postgres/user-profile-read.js', () => ({
    loadUserProfile: vi.fn(),
    // Reached via `actingIdentity` on the create. Must be declared here: a
    // missing export would make the DID read throw, `actingIdentity` would
    // swallow it, and every DID assertion below would pass vacuously.
    getLinkedDid: vi.fn(),
}));

vi.mock('../adapters/outbound/push/reply-notifications.js', () => ({
    notifyNewReply: vi.fn(),
}));

// Mocked at `lib/ports/bindings.js` — the seam the route imports — rather than
// at the Postgres adapter, so the test stays about orchestration rather than
// storage. Spread rather than replaced: `app.ts` mounts every router,
// and they all read this module.
vi.mock('./ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('./ports/bindings.js')>()),
    incrementPromptReplyCount: vi.fn(),
    setReplyRootPostId: vi.fn(),
    recordPersonReply: vi.fn(),
    getPromptAppState: vi.fn(),
    getOrgPromptOwnership: vi.fn(async () => null),
    recordOrgPersonReply: vi.fn(),
    listOrgPromptFollowers: vi.fn(async () => []),
}));

vi.mock('./enrichment-queue.js', () => ({
    enqueueReplyEnrichment: vi.fn(),
}));

// The space itself is `reply-space.test.ts`'s business. Mocked here so the
// sequenced `getAntiphonyPost` answers below line up with the parent read and
// the create, and so no test depends on another having warmed the space cache.
vi.mock('./reply-space.js', () => ({
    ensureReplySpace: vi.fn(),
}));

const { getAntiphonyPost } = await import('./antiphony-client.js');
const { callAntiphonyXrpc } = await import('./antiphony-xrpc.js');
const createdPost = (id: string) => ({
    ok: true as const,
    status: 200,
    data: { uri: `at://responder/dev.antiphony.audio.post/${id}`, cid: `cid-${id}` },
});
const { loadUserProfile, getLinkedDid } = await import('../adapters/outbound/postgres/user-profile-read.js');
const { notifyNewReply } = await import('../adapters/outbound/push/reply-notifications.js');
const {
    incrementPromptReplyCount,
    setReplyRootPostId,
    recordPersonReply,
    getPromptAppState,
    getOrgPromptOwnership,
    recordOrgPersonReply,
    listOrgPromptFollowers,
} = await import('./ports/bindings.js');
const { enqueueReplyEnrichment } = await import('./enrichment-queue.js');
const { ensureReplySpace } = await import('./reply-space.js');

const REPLY_SPACE = { type: 'audio.voxpop.space.replies', skey: 'p1' };
const AUDIO_EMBED = {
    $type: 'dev.antiphony.embed.audio' as const,
    audio: { $type: 'blob' as const, ref: { $link: 'bafkreiaudio' }, mimeType: 'audio/webm', size: 1234 },
};
const { resolveReplyRefs, createReplyOrchestrated } = await import('./reply-creation.js');

function fakeContext(requestId = 'req-1'): Context {
    return { get: (key: string) => (key === 'requestId' ? requestId : undefined) } as unknown as Context;
}

function promptView(overrides: Partial<AntiphonyPostView> = {}): AntiphonyPostView {
    return {
        uri: 'at://prompt-author/dev.antiphony.audio.post/p1',
        cid: 'cid-p1',
        kind: 'prompt',
        authorId: 'prompt-author',
        record: { text: 'A prompt', createdAt: new Date('2026-06-26T00:00:00Z') },
        viewer: { isAuthor: false, canReply: true },
        ...overrides,
    };
}

function replyView(overrides: Partial<AntiphonyPostView> = {}): AntiphonyPostView {
    return {
        uri: 'at://responder/dev.antiphony.audio.post/r1',
        cid: 'cid-r1',
        kind: 'reply',
        authorId: 'responder',
        record: {
            text: 'A reply',
            createdAt: new Date('2026-06-26T01:00:00Z'),
            reply: {
                root: { uri: 'at://prompt-author/dev.antiphony.audio.post/p1', cid: 'cid-p1' },
                parent: { uri: 'at://prompt-author/dev.antiphony.audio.post/p1', cid: 'cid-p1' },
            },
        },
        viewer: { isAuthor: false, canReply: true },
        ...overrides,
    };
}

// ---------------------------------------------------------------------------
// resolveReplyRefs — pure function
// ---------------------------------------------------------------------------

describe('resolveReplyRefs', () => {
    it('when the parent is a prompt: root === parent (both point at the prompt)', () => {
        const parent = promptView();
        const refs = resolveReplyRefs(parent);

        expect(refs.parent).toEqual({ uri: parent.uri, cid: parent.cid });
        expect(refs.root).toEqual({ uri: parent.uri, cid: parent.cid });
    });

    it('when the parent is itself a reply: root is inherited from the parent, parent points at the reply', () => {
        const parent = replyView();
        const refs = resolveReplyRefs(parent);

        expect(refs.parent).toEqual({ uri: parent.uri, cid: parent.cid });
        expect(refs.root).toEqual(parent.record.reply!.root);
        expect(refs.root).not.toEqual(refs.parent);
    });
});

// ---------------------------------------------------------------------------
// createReplyOrchestrated
// ---------------------------------------------------------------------------

describe('createReplyOrchestrated', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        vi.mocked(loadUserProfile).mockResolvedValue(null);
        vi.mocked(notifyNewReply).mockResolvedValue(undefined);
        vi.mocked(incrementPromptReplyCount).mockResolvedValue(undefined);
        vi.mocked(setReplyRootPostId).mockResolvedValue(undefined);
        vi.mocked(enqueueReplyEnrichment).mockResolvedValue(undefined);
        // The default for a replier: no linked AT Proto identity, ever.
        vi.mocked(getLinkedDid).mockResolvedValue(null);
        vi.mocked(getPromptAppState).mockResolvedValue({ replyCount: 0, status: 'live' });
        vi.mocked(ensureReplySpace).mockResolvedValue(REPLY_SPACE);
    });

    // ---- Reply spaces (specs/organizations.md § 5). Every reply goes in its
    // prompt's reply space, keyed by the thread root.

    it("places a direct reply in the prompt's reply space", async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: true, status: 200, data: promptView() });
        vi.mocked(callAntiphonyXrpc).mockResolvedValueOnce(createdPost('r-new'));

        await createReplyOrchestrated(fakeContext(), {
            authorUid: 'responder-uid',
            parentPostId: 'p1',
            text: 'here is my answer',
            embed: AUDIO_EMBED,
        });

        expect(ensureReplySpace).toHaveBeenCalledWith(expect.anything(), 'p1');
        const createCall = vi.mocked(callAntiphonyXrpc).mock.calls[0][1] as { input: Record<string, unknown> };
        expect(createCall.input.space).toEqual(REPLY_SPACE);
    });

    // ---- Only prompts can be replied to (relationship-prompt-depth.md § 8.2).

    it('refuses a reply to a reply with reply_to_reply_not_supported, before touching anything', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: true, status: 200, data: replyView() });

        const result = await createReplyOrchestrated(fakeContext(), {
            authorUid: 'u-2',
            parentPostId: 'r1',
            text: 'jumping in',
            embed: AUDIO_EMBED,
        });

        expect(result.ok).toBe(false);
        expect(result.status).toBe(403);
        expect(result.errorBody?.error.code).toBe('reply_to_reply_not_supported');
        // Only the parent read: no space, no write, no follow-ups.
        expect(getAntiphonyPost).toHaveBeenCalledTimes(1);
        expect(ensureReplySpace).not.toHaveBeenCalled();
        expect(notifyNewReply).not.toHaveBeenCalled();
        expect(incrementPromptReplyCount).not.toHaveBeenCalled();
        expect(recordPersonReply).not.toHaveBeenCalled();
    });

    it('refuses it even from a thread participant Antiphony would allow', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({
            ok: true,
            status: 200,
            data: replyView({ viewer: { isAuthor: false, canReply: true } }),
        });

        const result = await createReplyOrchestrated(fakeContext(), {
            authorUid: 'prompt-author',
            parentPostId: 'r1',
            text: 'answering back',
        });

        expect(result.status).toBe(403);
        expect(result.errorBody?.error.code).toBe('reply_to_reply_not_supported');
    });

    it('fails closed with 502 when the reply space cannot be had, rather than publishing flat', async () => {
        vi.mocked(ensureReplySpace).mockResolvedValue(null);
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: true, status: 200, data: promptView() });

        const result = await createReplyOrchestrated(fakeContext(), {
            authorUid: 'caller-uid',
            parentPostId: 'p1',
            text: '',
            embed: AUDIO_EMBED,
        });

        expect(result.ok).toBe(false);
        expect(result.status).toBe(502);
        expect(callAntiphonyXrpc).not.toHaveBeenCalled();
    });

    it('does not retry flat when Antiphony refuses a spaced reply with 400', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: true, status: 200, data: promptView() });
        vi.mocked(callAntiphonyXrpc).mockResolvedValueOnce({
            ok: false,
            kind: 'xrpc',
            status: 400,
            error: 'InvalidRequest',
            message: 'This audio was uploaded as public; upload it into the space to post it there',
        });

        const result = await createReplyOrchestrated(fakeContext(), {
            authorUid: 'caller-uid',
            parentPostId: 'p1',
            text: '',
            embed: AUDIO_EMBED,
            idempotencyKey: 'RE123',
        });

        expect(result.ok).toBe(false);
        expect(result.status).toBe(400);
        expect(callAntiphonyXrpc).toHaveBeenCalledTimes(1);
    });

    it('does not retry a refused text-only reply: no audio, so placement is not why', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: true, status: 200, data: promptView() });
        vi.mocked(callAntiphonyXrpc).mockResolvedValueOnce({
            ok: false,
            kind: 'xrpc',
            status: 400,
            error: 'InvalidRequest',
            message: 'Validation failed',
        });

        const result = await createReplyOrchestrated(fakeContext(), {
            authorUid: 'responder-uid',
            parentPostId: 'p1',
            text: 'words only',
        });

        expect(result.ok).toBe(false);
        expect(result.status).toBe(400);
        expect(callAntiphonyXrpc).toHaveBeenCalledTimes(1);
    });

    it('refuses a reply to a prompt an operator hid, before writing anything', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: true, status: 200, data: promptView() });
        vi.mocked(getPromptAppState).mockResolvedValue({ replyCount: 1, status: 'live', moderationHidden: true });

        const result = await createReplyOrchestrated(fakeContext(), {
            authorUid: 'responder-uid',
            parentPostId: 'p1',
            text: 'here is my answer',
        });

        expect(result.ok).toBe(false);
        expect(result.status).toBe(404);
        expect(getPromptAppState).toHaveBeenCalledWith('p1');
        expect(getAntiphonyPost).toHaveBeenCalledTimes(1);
    });

    it('refuses a reply to a prompt its owner archived, before writing anything', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: true, status: 200, data: promptView() });
        vi.mocked(getPromptAppState).mockResolvedValue({ replyCount: 1, status: 'archived' });

        const result = await createReplyOrchestrated(fakeContext(), {
            authorUid: 'responder-uid',
            parentPostId: 'p1',
            text: 'here is my answer',
        });

        expect(result.ok).toBe(false);
        expect(result.status).toBe(404);
        expect(getAntiphonyPost).toHaveBeenCalledTimes(1);
    });

    it('lets the reply through when the moderation check itself fails', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: true, status: 200, data: promptView() });
        vi.mocked(callAntiphonyXrpc).mockResolvedValueOnce(createdPost('r-new'));
        vi.mocked(getPromptAppState).mockRejectedValue(new Error('database blip'));

        const result = await createReplyOrchestrated(fakeContext(), {
            authorUid: 'responder-uid',
            parentPostId: 'p1',
            text: 'here is my answer',
        });

        expect(result.ok).toBe(true);
    });

    it('happy path: resolves the parent, writes the reply, notifies the recipient, enqueues enrichment', async () => {
        const parent = promptView();
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: true, status: 200, data: parent }); // GET parent
        vi.mocked(callAntiphonyXrpc).mockResolvedValueOnce(createdPost('r-new')); // XRPC createPost

        const result = await createReplyOrchestrated(fakeContext(), {
            authorUid: 'responder-uid',
            parentPostId: 'p1',
            text: 'here is my answer',
        });

        expect(result).toEqual({ ok: true, status: 200, data: { postId: 'r-new' } });

        // GET call resolved the parent with the acting actor asserted.
        expect(getAntiphonyPost).toHaveBeenNthCalledWith(
            1,
            expect.anything(),
            'p1',
            expect.objectContaining({ actingActor: 'responder-uid' }),
        );
        // XRPC call carries the derived StrongRefs + acting actor.
        expect(callAntiphonyXrpc).toHaveBeenCalledWith(
            expect.anything(),
            {
                type: 'procedure',
                nsid: XRPC_NSID.CreatePost,
                input: expect.objectContaining({
                    reply: { root: { uri: parent.uri, cid: parent.cid }, parent: { uri: parent.uri, cid: parent.cid } },
                }),
            },
            expect.anything(),
            expect.objectContaining({ actingActor: 'responder-uid' }),
        );

        // Best-effort follow-ups fired for a distinct recipient.
        await vi.waitFor(() => expect(notifyNewReply).toHaveBeenCalledWith('prompt-author', expect.any(Object)));
        await vi.waitFor(() => expect(enqueueReplyEnrichment).toHaveBeenCalledWith({
            postId: 'r-new',
            parentUri: parent.uri,
            authorId: 'responder-uid',
        }));
        // Root == parent here (replying directly to a prompt) — the app-state
        // counter is keyed by post id, recovered from the root's uri.
        await vi.waitFor(() => expect(incrementPromptReplyCount).toHaveBeenCalledWith('p1'));
    });

    /*
     * The voicemail / phone-OTP replier — the overwhelmingly common author on
     * this path, and the one that must not change. A caller's uid is minted from
     * their phone number (`ensureUserForPhone`) and they will never hold an AT
     * Proto account, so the create must go out exactly as it did before the DID
     * header existed.
     */
    it('sends no author DID for a replier with no linked identity', async () => {
        vi.mocked(getLinkedDid).mockResolvedValue(null);
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: true, status: 200, data: promptView() });
        vi.mocked(callAntiphonyXrpc).mockResolvedValueOnce(createdPost('r-new'));

        await createReplyOrchestrated(fakeContext(), {
            authorUid: 'caller-uid',
            parentPostId: 'p1',
            text: 'left you a voicemail',
        });

        const createOpts = vi.mocked(callAntiphonyXrpc).mock.calls[0][3] as Record<string, unknown>;
        expect(createOpts.actingActor).toBe('caller-uid');
        expect('actingActorDid' in createOpts).toBe(false);
    });

    /*
     * A replier who DOES hold a DID (someone with a creator account answering
     * another creator's prompt) gets it stamped — authorship is a property of
     * the author, not of which surface they came in through.
     */
    it('asserts the author DID on the create when the replier has one linked', async () => {
        vi.mocked(getLinkedDid).mockResolvedValue('did:plc:responder');
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: true, status: 200, data: promptView() });
        vi.mocked(callAntiphonyXrpc).mockResolvedValueOnce(createdPost('r-new'));

        await createReplyOrchestrated(fakeContext(), {
            authorUid: 'responder-uid',
            parentPostId: 'p1',
            text: 'here is my answer',
        });

        expect(getLinkedDid).toHaveBeenCalledWith('responder-uid');
        expect(callAntiphonyXrpc).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ type: 'procedure', nsid: XRPC_NSID.CreatePost }),
            expect.anything(),
            expect.objectContaining({ actingActor: 'responder-uid', actingActorDid: 'did:plc:responder' }),
        );
        // The parent GET is a viewer-scoped read, not an authorship claim — it
        // must NOT carry the DID.
        const parentOpts = vi.mocked(getAntiphonyPost).mock.calls[0][2] as Record<string, unknown>;
        expect('actingActorDid' in parentOpts).toBe(false);
    });

    it('opts into BOTH transcription and denoising on the created post', async () => {
        // These flags are the only thing that makes Antiphony process the audio,
        // and nothing else in the system compensates if they are wrong: without
        // `transcribe` every downstream AI field stays empty forever, and without
        // `denoise` there is no noise reduction anywhere in the product. They were
        // previously unasserted, which is how `denoise` stayed off unnoticed.
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: true, status: 200, data: promptView() });
        vi.mocked(callAntiphonyXrpc).mockResolvedValueOnce(createdPost('r-new'));

        await createReplyOrchestrated(fakeContext(), {
            authorUid: 'responder-uid',
            parentPostId: 'p1',
            text: 'here is my answer',
        });

        expect(callAntiphonyXrpc).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({
                type: 'procedure',
                nsid: XRPC_NSID.CreatePost,
                input: expect.objectContaining({
                    processing: { transcribe: true, denoise: true, classes: { denoise: 'standard' } },
                }),
            }),
            expect.anything(),
            expect.anything(),
        );
    });

    // The prompt owner pays for its replies, so their plan picks the denoiser
    // (lib/denoise-class.ts); the replier's plan never matters.
    it.each([
        ['creator_pro', 'premium'],
        ['free', 'standard'],
    ] as const)("denoises a reply to a %s owner's prompt with the %s class", async (tier, denoise) => {
        vi.mocked(loadUserProfile).mockImplementation(async (uid: string) =>
            uid === 'prompt-author' ? makeProfile({ id: uid, handle: 'owner', displayName: 'Owner', tier }) : null,
        );
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: true, status: 200, data: promptView() });
        vi.mocked(callAntiphonyXrpc).mockResolvedValueOnce(createdPost('r-new'));

        await createReplyOrchestrated(fakeContext(), {
            authorUid: 'responder-uid',
            parentPostId: 'p1',
            text: 'here is my answer',
        });

        const input = vi.mocked(callAntiphonyXrpc).mock.calls[0]![1] as { input?: { processing?: unknown } };
        expect(input.input?.processing).toEqual({ transcribe: true, denoise: true, classes: { denoise } });
    });

    // ---- People projection (F5). Maintained here because this orchestrator is
    // the one place every reply — user-auth and telephony system-auth alike —
    // passes through exactly once. Replaces the `trackNewReplier` Cloud Function,
    // which fired on `replies/{replyId}` writes that no longer happen.

    it('records the replier against the PROMPT AUTHOR audience on a direct reply', async () => {
        const parent = promptView(); // authored by "prompt-author"
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: true, status: 200, data: parent });
        vi.mocked(callAntiphonyXrpc).mockResolvedValueOnce(createdPost('r-new'));

        await createReplyOrchestrated(fakeContext(), {
            authorUid: 'responder-uid',
            parentPostId: 'p1',
            text: 'here is my answer',
        });

        await vi.waitFor(() =>
            expect(recordPersonReply).toHaveBeenCalledWith(
                expect.objectContaining({
                    ownerUid: parent.authorId,
                    personUid: 'responder-uid',
                }),
            ),
        );
    });

    it('also counts a reply to an ORG prompt toward the org audience, crediting the recorder', async () => {
        const parent = promptView();
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: true, status: 200, data: parent });
        vi.mocked(callAntiphonyXrpc).mockResolvedValueOnce(createdPost('r-org'));
        vi.mocked(getOrgPromptOwnership).mockResolvedValue({ orgId: 'org-1', authorUid: parent.authorId });

        await createReplyOrchestrated(fakeContext(), {
            authorUid: 'responder-uid',
            parentPostId: 'p1',
            text: 'for the team',
        });

        await vi.waitFor(() =>
            expect(recordOrgPersonReply).toHaveBeenCalledWith(
                expect.objectContaining({ orgId: 'org-1', personUid: 'responder-uid', memberUid: parent.authorId }),
            ),
        );
        // The personal row is still written: the recorder's inbox and People
        // list are theirs (`specs/organizations.md` § 3).
        expect(recordPersonReply).toHaveBeenCalled();
    });

    it("notifies an org prompt's followers, but not the replier or the recipient twice", async () => {
        const parent = promptView();
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: true, status: 200, data: parent });
        vi.mocked(callAntiphonyXrpc).mockResolvedValueOnce(createdPost('r-org'));
        vi.mocked(getOrgPromptOwnership).mockResolvedValue({ orgId: 'org-1', authorUid: parent.authorId });
        vi.mocked(listOrgPromptFollowers).mockResolvedValue(['u-follower', 'responder-uid', parent.authorId]);

        await createReplyOrchestrated(fakeContext(), {
            authorUid: 'responder-uid',
            parentPostId: 'p1',
            text: 'for the team',
        });

        await vi.waitFor(() =>
            expect(notifyNewReply).toHaveBeenCalledWith(
                'u-follower',
                expect.objectContaining({ reason: 'follower', postId: 'r-org', clickUrl: expect.stringContaining('org=org-1') }),
            ),
        );
        expect(listOrgPromptFollowers).toHaveBeenCalledWith('p1');
        // The recipient once, as the recipient; the follower once; nobody else.
        expect(vi.mocked(notifyNewReply).mock.calls.map(([uid]) => uid).sort()).toEqual([parent.authorId, 'u-follower']);
    });

    it('writes no org row for a personal prompt', async () => {
        const parent = promptView();
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: true, status: 200, data: parent });
        vi.mocked(callAntiphonyXrpc).mockResolvedValueOnce(createdPost('r-personal'));

        await createReplyOrchestrated(fakeContext(), {
            authorUid: 'responder-uid',
            parentPostId: 'p1',
            text: 'just for you',
        });

        await vi.waitFor(() => expect(getOrgPromptOwnership).toHaveBeenCalled());
        expect(recordOrgPersonReply).not.toHaveBeenCalled();
        // A personal prompt has no followers to ask about.
        expect(listOrgPromptFollowers).not.toHaveBeenCalled();
    });

    it('does NOT add a self-reply to your own audience', async () => {
        const parent = promptView();
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: true, status: 200, data: parent });
        vi.mocked(callAntiphonyXrpc).mockResolvedValueOnce(createdPost('r-self'));

        await createReplyOrchestrated(fakeContext(), {
            // The prompt's own author replying to their own prompt.
            authorUid: parent.authorId,
            parentPostId: 'p1',
            text: 'following up on my own prompt',
        });

        // Give the best-effort follow-ups a tick to run before asserting absence.
        await vi.waitFor(() => expect(incrementPromptReplyCount).toHaveBeenCalled());
        expect(recordPersonReply).not.toHaveBeenCalled();
    });

    it('a people-projection failure does not surface as an orchestration failure', async () => {
        const parent = promptView();
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: true, status: 200, data: parent });
        vi.mocked(callAntiphonyXrpc).mockResolvedValueOnce(createdPost('r-new'));
        vi.mocked(recordPersonReply).mockRejectedValue(new Error('database is down'));

        const result = await createReplyOrchestrated(fakeContext(), {
            authorUid: 'responder-uid',
            parentPostId: 'p1',
            text: 'the reply must still succeed',
        });

        expect(result.ok).toBe(true);
    });

    it('an app-state increment failure does not surface as an orchestration failure', async () => {
        const parent = promptView();
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: true, status: 200, data: parent });
        vi.mocked(callAntiphonyXrpc).mockResolvedValueOnce(createdPost('r-new'));
        vi.mocked(incrementPromptReplyCount).mockRejectedValue(new Error('database is down'));

        const result = await createReplyOrchestrated(fakeContext(), {
            authorUid: 'responder-uid',
            parentPostId: 'p1',
            text: 'hi',
        });

        expect(result).toEqual({ ok: true, status: 200, data: { postId: 'r-new' } });
    });

    it('does not notify when the recipient is the author themself (replying to your own prompt)', async () => {
        const parent = promptView({ authorId: 'same-uid' });
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: true, status: 200, data: parent });
        vi.mocked(callAntiphonyXrpc).mockResolvedValueOnce(createdPost('r-new'));

        await createReplyOrchestrated(fakeContext(), {
            authorUid: 'same-uid',
            parentPostId: 'p1',
            text: 'replying to myself',
        });

        expect(notifyNewReply).not.toHaveBeenCalled();
    });

    it('404s when the parent GET fails (e.g. Antiphony 404s a missing post)', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({
            ok: false,
            status: 404,
            errorBody: { success: false, error: { message: 'Post not found' }, requestId: 'req-1' },
        });

        const result = await createReplyOrchestrated(fakeContext(), {
            authorUid: 'u-1',
            parentPostId: 'missing',
            text: 'hi',
        });

        expect(result.ok).toBe(false);
        expect(result.status).toBe(404);
        // Only the GET happened — no write attempted.
        expect(getAntiphonyPost).toHaveBeenCalledTimes(1);
    });

    it('403s early using viewer.canReply without attempting the write', async () => {
        const parent = promptView({ viewer: { isAuthor: false, canReply: false, replyDisabledReason: 'unauthenticated' } });
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: true, status: 200, data: parent });

        const result = await createReplyOrchestrated(fakeContext(), {
            authorUid: 'outsider',
            parentPostId: 'p1',
            text: 'can I answer?',
        });

        expect(result.ok).toBe(false);
        expect(result.status).toBe(403);
        expect(result.errorBody?.error.message).toMatch(/signed in/);
        expect(getAntiphonyPost).toHaveBeenCalledTimes(1);
    });

    it('relays a write-time gating rejection (403) from the POST call verbatim', async () => {
        const parent = promptView();
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: true, status: 200, data: parent });
        vi.mocked(callAntiphonyXrpc).mockResolvedValueOnce({
            ok: false,
            kind: 'xrpc',
            status: 403,
            error: 'Forbidden',
            message: 'Only the thread participants can reply here',
        });

        const result = await createReplyOrchestrated(fakeContext(), {
            authorUid: 'u-1',
            parentPostId: 'p1',
            text: 'hi',
        });

        expect(result.ok).toBe(false);
        expect(result.status).toBe(403);
        expect(notifyNewReply).not.toHaveBeenCalled();
    });

    it('a notification failure does not surface as an orchestration failure', async () => {
        const parent = promptView();
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: true, status: 200, data: parent });
        vi.mocked(callAntiphonyXrpc).mockResolvedValueOnce(createdPost('r-new'));
        vi.mocked(notifyNewReply).mockRejectedValue(new Error('FCM is down'));

        const result = await createReplyOrchestrated(fakeContext(), {
            authorUid: 'responder-uid',
            parentPostId: 'p1',
            text: 'hi',
        });

        expect(result).toEqual({ ok: true, status: 200, data: { postId: 'r-new' } });
    });
});
