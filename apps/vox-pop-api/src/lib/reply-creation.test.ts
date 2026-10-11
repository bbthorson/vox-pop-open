import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Context } from 'hono';
import type { AntiphonyPostView } from './antiphony-post-view.js';

vi.mock('./antiphony-client.js', () => ({
    callAntiphonyJson: vi.fn(),
}));

vi.mock('../adapters/outbound/postgres/user-profile-read.js', () => ({
    loadUserProfile: vi.fn(),
    // Reached via `actingIdentity` on the create. Must be declared here: a
    // missing export would make the DID read throw, `actingIdentity` would
    // swallow it, and every DID assertion below would pass vacuously.
    getLinkedDid: vi.fn(),
}));

vi.mock('../adapters/outbound/fcm/reply-notifications.js', () => ({
    notifyNewReply: vi.fn(),
}));

// Mocked at `lib/ports/bindings.js` — the seam the route imports — rather than
// at either binding, so the test says nothing about whether Firebase or
// Postgres is live. Spread rather than replaced: `app.ts` mounts every router,
// and they all read this module.
vi.mock('./ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('./ports/bindings.js')>()),
    incrementPromptReplyCount: vi.fn(),
    setReplyRootPostId: vi.fn(),
    recordPersonReply: vi.fn(),
    getPromptAppState: vi.fn(),
}));

vi.mock('./enrichment-queue.js', () => ({
    enqueueReplyEnrichment: vi.fn(),
}));

// The space itself is `reply-space.test.ts`'s business. Mocked here so the
// sequenced `callAntiphonyJson` answers below line up with the parent read and
// the create, and so no test depends on another having warmed the space cache.
vi.mock('./reply-space.js', () => ({
    ensureReplySpace: vi.fn(),
}));

process.env.LOG_LEVEL = 'silent';

const { callAntiphonyJson } = await import('./antiphony-client.js');
const { loadUserProfile, getLinkedDid } = await import('../adapters/outbound/postgres/user-profile-read.js');
const { notifyNewReply } = await import('../adapters/outbound/fcm/reply-notifications.js');
const { incrementPromptReplyCount, setReplyRootPostId, recordPersonReply, getPromptAppState } = await import(
    './ports/bindings.js'
);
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
        vi.mocked(callAntiphonyJson)
            .mockResolvedValueOnce({ ok: true, status: 200, data: promptView() })
            .mockResolvedValueOnce({ ok: true, status: 200, data: { postId: 'r-new' } });

        await createReplyOrchestrated(fakeContext(), {
            authorUid: 'responder-uid',
            parentPostId: 'p1',
            text: 'here is my answer',
            embed: AUDIO_EMBED,
        });

        expect(ensureReplySpace).toHaveBeenCalledWith(expect.anything(), 'p1');
        const createOpts = vi.mocked(callAntiphonyJson).mock.calls[1][3] as { body: Record<string, unknown> };
        expect(createOpts.body.space).toEqual(REPLY_SPACE);
    });

    it('keys a reply-to-a-reply on the THREAD ROOT, so it lands in the same space as its parent', async () => {
        vi.mocked(callAntiphonyJson)
            .mockResolvedValueOnce({ ok: true, status: 200, data: replyView() })
            .mockResolvedValueOnce({ ok: true, status: 200, data: { postId: 'r-nested' } });

        await createReplyOrchestrated(fakeContext(), {
            authorUid: 'u-2',
            parentPostId: 'r1',
            text: 'jumping in',
        });

        expect(ensureReplySpace).toHaveBeenCalledWith(expect.anything(), 'p1');
        expect(ensureReplySpace).not.toHaveBeenCalledWith(expect.anything(), 'r1');
    });

    it('writes the reply flat when the space cannot be had, rather than dropping it', async () => {
        vi.mocked(ensureReplySpace).mockResolvedValue(null);
        vi.mocked(callAntiphonyJson)
            .mockResolvedValueOnce({ ok: true, status: 200, data: promptView() })
            .mockResolvedValueOnce({ ok: true, status: 200, data: { postId: 'r-new' } });

        const result = await createReplyOrchestrated(fakeContext(), {
            authorUid: 'caller-uid',
            parentPostId: 'p1',
            text: '',
            embed: AUDIO_EMBED,
        });

        expect(result.ok).toBe(true);
        const createOpts = vi.mocked(callAntiphonyJson).mock.calls[1][3] as { body: Record<string, unknown> };
        expect('space' in createOpts.body).toBe(false);
    });

    it('retries flat, under its own idempotency key, when audio uploaded outside the space is refused', async () => {
        vi.mocked(callAntiphonyJson)
            .mockResolvedValueOnce({ ok: true, status: 200, data: promptView() })
            .mockResolvedValueOnce({
                ok: false,
                status: 400,
                errorBody: {
                    success: false,
                    error: { message: 'This audio was uploaded as public; upload it into the space to post it there' },
                    requestId: 'up',
                },
            })
            .mockResolvedValueOnce({ ok: true, status: 200, data: { postId: 'r-flat' } });

        const result = await createReplyOrchestrated(fakeContext(), {
            authorUid: 'caller-uid',
            parentPostId: 'p1',
            text: '',
            embed: AUDIO_EMBED,
            idempotencyKey: 'RE123',
        });

        expect(result).toEqual({ ok: true, status: 200, data: { postId: 'r-flat' } });
        const [, spaced, flat] = vi.mocked(callAntiphonyJson).mock.calls.map((call) => call[3] as {
            body: Record<string, unknown>;
            idempotencyKey?: string;
        });
        expect(spaced.body.space).toEqual(REPLY_SPACE);
        expect(spaced.idempotencyKey).toBe('RE123');
        expect('space' in flat.body).toBe(false);
        expect(flat.idempotencyKey).toBe('RE123:flat');
    });

    it('relays the spaced refusal, not the flat one, when the flat retry fails too', async () => {
        const refusal = (message: string) => ({
            ok: false,
            status: 400,
            errorBody: { success: false as const, error: { message }, requestId: 'up' },
        });
        vi.mocked(callAntiphonyJson)
            .mockResolvedValueOnce({ ok: true, status: 200, data: promptView() })
            .mockResolvedValueOnce(refusal('reply.parent.cid does not match the parent'))
            .mockResolvedValueOnce(refusal("This audio was uploaded into a space; a public post can't use it"));

        const result = await createReplyOrchestrated(fakeContext(), {
            authorUid: 'caller-uid',
            parentPostId: 'p1',
            text: '',
            embed: AUDIO_EMBED,
        });

        expect(result.status).toBe(400);
        expect(result.errorBody?.error.message).toBe('reply.parent.cid does not match the parent');
    });

    it('does not retry a refused text-only reply: no audio, so placement is not why', async () => {
        vi.mocked(callAntiphonyJson)
            .mockResolvedValueOnce({ ok: true, status: 200, data: promptView() })
            .mockResolvedValueOnce({
                ok: false,
                status: 400,
                errorBody: { success: false, error: { message: 'Validation failed' }, requestId: 'up' },
            });

        const result = await createReplyOrchestrated(fakeContext(), {
            authorUid: 'responder-uid',
            parentPostId: 'p1',
            text: 'words only',
        });

        expect(result.ok).toBe(false);
        expect(result.status).toBe(400);
        expect(callAntiphonyJson).toHaveBeenCalledTimes(2);
    });

    it('refuses a reply to a prompt an operator hid, before writing anything', async () => {
        vi.mocked(callAntiphonyJson).mockResolvedValueOnce({ ok: true, status: 200, data: replyView() });
        vi.mocked(getPromptAppState).mockResolvedValue({ replyCount: 1, status: 'live', moderationHidden: true });

        const result = await createReplyOrchestrated(fakeContext(), {
            authorUid: 'prompt-author',
            parentPostId: 'r1',
            text: 'a reply deeper in the thread',
        });

        expect(result.ok).toBe(false);
        expect(result.status).toBe(404);
        // Checked against the thread ROOT, so depth does not get around it.
        expect(getPromptAppState).toHaveBeenCalledWith('p1');
        expect(callAntiphonyJson).toHaveBeenCalledTimes(1);
    });

    it('lets the reply through when the moderation check itself fails', async () => {
        vi.mocked(callAntiphonyJson)
            .mockResolvedValueOnce({ ok: true, status: 200, data: promptView() })
            .mockResolvedValueOnce({ ok: true, status: 200, data: { postId: 'r-new' } });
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
        vi.mocked(callAntiphonyJson)
            .mockResolvedValueOnce({ ok: true, status: 200, data: parent }) // GET parent
            .mockResolvedValueOnce({ ok: true, status: 200, data: { postId: 'r-new' } }); // POST create

        const result = await createReplyOrchestrated(fakeContext(), {
            authorUid: 'responder-uid',
            parentPostId: 'p1',
            text: 'here is my answer',
        });

        expect(result).toEqual({ ok: true, status: 200, data: { postId: 'r-new' } });

        // GET call resolved the parent with the acting actor asserted.
        expect(callAntiphonyJson).toHaveBeenNthCalledWith(
            1,
            expect.anything(),
            'GET',
            '/api/v1/posts/p1',
            expect.objectContaining({ actingActor: 'responder-uid' }),
        );
        // POST call carries the derived StrongRefs + acting actor.
        expect(callAntiphonyJson).toHaveBeenNthCalledWith(
            2,
            expect.anything(),
            'POST',
            '/api/v1/posts',
            expect.objectContaining({
                actingActor: 'responder-uid',
                body: expect.objectContaining({
                    reply: { root: { uri: parent.uri, cid: parent.cid }, parent: { uri: parent.uri, cid: parent.cid } },
                }),
            }),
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
        vi.mocked(callAntiphonyJson)
            .mockResolvedValueOnce({ ok: true, status: 200, data: promptView() })
            .mockResolvedValueOnce({ ok: true, status: 200, data: { postId: 'r-new' } });

        await createReplyOrchestrated(fakeContext(), {
            authorUid: 'caller-uid',
            parentPostId: 'p1',
            text: 'left you a voicemail',
        });

        const createOpts = vi.mocked(callAntiphonyJson).mock.calls[1][3] as Record<string, unknown>;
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
        vi.mocked(callAntiphonyJson)
            .mockResolvedValueOnce({ ok: true, status: 200, data: promptView() })
            .mockResolvedValueOnce({ ok: true, status: 200, data: { postId: 'r-new' } });

        await createReplyOrchestrated(fakeContext(), {
            authorUid: 'responder-uid',
            parentPostId: 'p1',
            text: 'here is my answer',
        });

        expect(getLinkedDid).toHaveBeenCalledWith('responder-uid');
        expect(callAntiphonyJson).toHaveBeenNthCalledWith(
            2,
            expect.anything(),
            'POST',
            '/api/v1/posts',
            expect.objectContaining({ actingActor: 'responder-uid', actingActorDid: 'did:plc:responder' }),
        );
        // The parent GET is a viewer-scoped read, not an authorship claim — it
        // must NOT carry the DID.
        const parentOpts = vi.mocked(callAntiphonyJson).mock.calls[0][3] as Record<string, unknown>;
        expect('actingActorDid' in parentOpts).toBe(false);
    });

    it('opts into BOTH transcription and denoising on the created post', async () => {
        // These flags are the only thing that makes Antiphony process the audio,
        // and nothing else in the system compensates if they are wrong: without
        // `transcribe` every downstream AI field stays empty forever, and without
        // `denoise` there is no noise reduction anywhere in the product. They were
        // previously unasserted, which is how `denoise` stayed off unnoticed.
        vi.mocked(callAntiphonyJson)
            .mockResolvedValueOnce({ ok: true, status: 200, data: promptView() })
            .mockResolvedValueOnce({ ok: true, status: 200, data: { postId: 'r-new' } });

        await createReplyOrchestrated(fakeContext(), {
            authorUid: 'responder-uid',
            parentPostId: 'p1',
            text: 'here is my answer',
        });

        expect(callAntiphonyJson).toHaveBeenNthCalledWith(
            2,
            expect.anything(),
            'POST',
            '/api/v1/posts',
            expect.objectContaining({
                body: expect.objectContaining({ processing: { transcribe: true, denoise: true } }),
            }),
        );
    });

    it('increments the THREAD ROOT app-state, not the immediate parent, for a reply-to-a-reply', async () => {
        const parent = replyView(); // parent is itself a reply; root points at the original prompt "p1"
        vi.mocked(callAntiphonyJson)
            .mockResolvedValueOnce({ ok: true, status: 200, data: parent })
            .mockResolvedValueOnce({ ok: true, status: 200, data: { postId: 'r-nested' } });

        await createReplyOrchestrated(fakeContext(), {
            authorUid: 'u-2',
            parentPostId: 'r1',
            text: 'jumping in on the reply, not the prompt',
        });

        // parent.uri's last segment is "r1" — must NOT be what's incremented.
        await vi.waitFor(() => expect(incrementPromptReplyCount).toHaveBeenCalledWith('p1'));
        expect(incrementPromptReplyCount).not.toHaveBeenCalledWith('r1');
    });

    it('ties the new reply to the THREAD ROOT for the analytics rollup', async () => {
        const parent = replyView(); // parent is itself a reply; root is the prompt "p1"
        vi.mocked(callAntiphonyJson)
            .mockResolvedValueOnce({ ok: true, status: 200, data: parent })
            .mockResolvedValueOnce({ ok: true, status: 200, data: { postId: 'r-nested' } });

        await createReplyOrchestrated(fakeContext(), {
            authorUid: 'u-2',
            parentPostId: 'r1',
            text: 'jumping in on the reply, not the prompt',
        });

        await vi.waitFor(() => expect(setReplyRootPostId).toHaveBeenCalledWith('r-nested', 'p1'));
    });

    // ---- People projection (F5). Maintained here because this orchestrator is
    // the one place every reply — user-auth and telephony system-auth alike —
    // passes through exactly once. Replaces the `trackNewReplier` Cloud Function,
    // which fired on `replies/{replyId}` writes that no longer happen.

    it('records the replier against the PROMPT AUTHOR audience on a direct reply', async () => {
        const parent = promptView(); // authored by "prompt-author"
        vi.mocked(callAntiphonyJson)
            .mockResolvedValueOnce({ ok: true, status: 200, data: parent })
            .mockResolvedValueOnce({ ok: true, status: 200, data: { postId: 'r-new' } });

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

    it('attributes a reply-to-a-reply to the THREAD ROOT author, not the parent author', async () => {
        // parent is itself a reply (authored by someone else); the audience this
        // belongs to is the ROOT prompt author's, so the root must be resolved.
        const parent = replyView();
        const root = promptView();
        vi.mocked(callAntiphonyJson)
            .mockResolvedValueOnce({ ok: true, status: 200, data: parent })
            .mockResolvedValueOnce({ ok: true, status: 200, data: { postId: 'r-nested' } })
            .mockResolvedValueOnce({ ok: true, status: 200, data: root }); // root fetch

        await createReplyOrchestrated(fakeContext(), {
            authorUid: 'u-2',
            parentPostId: 'r1',
            text: 'jumping in',
        });

        await vi.waitFor(() =>
            expect(recordPersonReply).toHaveBeenCalledWith(
                expect.objectContaining({ ownerUid: root.authorId, personUid: 'u-2' }),
            ),
        );
        expect(recordPersonReply).not.toHaveBeenCalledWith(
            expect.objectContaining({ ownerUid: parent.authorId }),
        );
    });

    it('does NOT add a self-reply to your own audience', async () => {
        const parent = promptView();
        vi.mocked(callAntiphonyJson)
            .mockResolvedValueOnce({ ok: true, status: 200, data: parent })
            .mockResolvedValueOnce({ ok: true, status: 200, data: { postId: 'r-self' } });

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
        vi.mocked(callAntiphonyJson)
            .mockResolvedValueOnce({ ok: true, status: 200, data: parent })
            .mockResolvedValueOnce({ ok: true, status: 200, data: { postId: 'r-new' } });
        vi.mocked(recordPersonReply).mockRejectedValue(new Error('Firestore is down'));

        const result = await createReplyOrchestrated(fakeContext(), {
            authorUid: 'responder-uid',
            parentPostId: 'p1',
            text: 'the reply must still succeed',
        });

        expect(result.ok).toBe(true);
    });

    it('an app-state increment failure does not surface as an orchestration failure', async () => {
        const parent = promptView();
        vi.mocked(callAntiphonyJson)
            .mockResolvedValueOnce({ ok: true, status: 200, data: parent })
            .mockResolvedValueOnce({ ok: true, status: 200, data: { postId: 'r-new' } });
        vi.mocked(incrementPromptReplyCount).mockRejectedValue(new Error('Firestore is down'));

        const result = await createReplyOrchestrated(fakeContext(), {
            authorUid: 'responder-uid',
            parentPostId: 'p1',
            text: 'hi',
        });

        expect(result).toEqual({ ok: true, status: 200, data: { postId: 'r-new' } });
    });

    it('does not notify when the recipient is the author themself (replying to your own prompt)', async () => {
        const parent = promptView({ authorId: 'same-uid' });
        vi.mocked(callAntiphonyJson)
            .mockResolvedValueOnce({ ok: true, status: 200, data: parent })
            .mockResolvedValueOnce({ ok: true, status: 200, data: { postId: 'r-new' } });

        await createReplyOrchestrated(fakeContext(), {
            authorUid: 'same-uid',
            parentPostId: 'p1',
            text: 'replying to myself',
        });

        expect(notifyNewReply).not.toHaveBeenCalled();
    });

    it('404s when the parent GET fails (e.g. Antiphony 404s a missing post)', async () => {
        vi.mocked(callAntiphonyJson).mockResolvedValueOnce({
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
        expect(callAntiphonyJson).toHaveBeenCalledTimes(1);
    });

    it('403s early using viewer.canReply without attempting the write', async () => {
        const parent = replyView({ viewer: { isAuthor: false, canReply: false, replyDisabledReason: 'not_a_participant' } });
        vi.mocked(callAntiphonyJson).mockResolvedValueOnce({ ok: true, status: 200, data: parent });

        const result = await createReplyOrchestrated(fakeContext(), {
            authorUid: 'outsider',
            parentPostId: 'r1',
            text: 'can I jump in?',
        });

        expect(result.ok).toBe(false);
        expect(result.status).toBe(403);
        expect(result.errorBody?.error.message).toMatch(/thread participants/);
        expect(callAntiphonyJson).toHaveBeenCalledTimes(1);
    });

    it('relays a write-time gating rejection (403) from the POST call verbatim', async () => {
        const parent = promptView();
        vi.mocked(callAntiphonyJson)
            .mockResolvedValueOnce({ ok: true, status: 200, data: parent })
            .mockResolvedValueOnce({
                ok: false,
                status: 403,
                errorBody: { success: false, error: { message: 'Only the thread participants can reply here' }, requestId: 'req-1' },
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
        vi.mocked(callAntiphonyJson)
            .mockResolvedValueOnce({ ok: true, status: 200, data: parent })
            .mockResolvedValueOnce({ ok: true, status: 200, data: { postId: 'r-new' } });
        vi.mocked(notifyNewReply).mockRejectedValue(new Error('FCM is down'));

        const result = await createReplyOrchestrated(fakeContext(), {
            authorUid: 'responder-uid',
            parentPostId: 'p1',
            text: 'hi',
        });

        expect(result).toEqual({ ok: true, status: 200, data: { postId: 'r-new' } });
    });
});
