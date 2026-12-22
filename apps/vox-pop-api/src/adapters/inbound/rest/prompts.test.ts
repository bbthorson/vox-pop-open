import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import { XRPC_NSID } from 'shared/nsid';
import { AntiphonyPromptSummarySchema } from '../../../lib/antiphony-post-view.js';
import { ViewerState } from '../../../lib/openapi-components.js';
import { ProfileViewPublic, PromptViewPublic } from '../../../lib/public-views.js';
import { asUser } from '../../../testing/requests.js';
import { composeWithoutAppState, makeAntiphonyPost, makeProfile, profileMap, wire } from '../../../testing/factories.js';

/**
 * Tests for `POST /api/v1/prompts` (create-prompt, F3 "write ops"). The
 * Antiphony reads/writes are mocked via `antiphony-client` / `antiphony-xrpc`
 * (unit-tested separately in `antiphony-client.test.ts`); idempotency is
 * mocked via its own module (unit-tested separately in `idempotency.test.ts`)
 * so these tests focus on the route's own orchestration: body validation, the
 * reply-rejection rule, and error-passthrough.
 */

vi.mock('../../../lib/antiphony-client.js', () => ({
    getAntiphonyPost: vi.fn(),
    listAntiphonyPosts: vi.fn(),
    getAntiphonyThread: vi.fn(),
    putAntiphonySpace: vi.fn(),
}));

vi.mock('../../../lib/antiphony-xrpc.js', () => ({
    callAntiphonyXrpc: vi.fn(),
}));

vi.mock('../../../lib/idempotency.js', () => ({
    checkIdempotency: vi.fn(async () => null),
    saveIdempotencyResult: vi.fn(async () => undefined),
    failIdempotency: vi.fn(async () => undefined),
    IdempotencyInProgressError: class extends Error {},
}));

vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);


// Mocked at `lib/ports/bindings.js` — the seam the route imports — rather than
// at the Postgres binding, so the test needs no
// database. Spread rather than replaced: `app.ts` mounts every router,
// and they all read this module.
vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    getPromptAppState: vi.fn(),
    getPromptAppStates: vi.fn(),
    getPromptEnrichmentRollups: vi.fn(),
    setPromptStatus: vi.fn(),
    setPromptUnlisted: vi.fn(),
    recordOrgPrompt: vi.fn(),
    getOrgPromptOwnership: vi.fn(),
    getOrgRemoteReply: vi.fn(async () => null),
    getOrgSettings: vi.fn(),
    getOrgGroup: vi.fn(async () => null),
    // Author hydration reads through here too (`lib/prompt-author.ts`). Mocked
    // at the same seam as the app-state reads rather than at `prompt-author.ts`,
    // so these tests still exercise the real PII-stripping projection.
    loadUserProfiles: vi.fn(),
    // The denoise gate's tier read (`checkCreatorPro` in require-tier.ts).
    loadUserProfile: vi.fn(),
}));

// The reply composition (identity + enrichment merge) has its own unit test
// (`composed-reply-view.test.ts`); stub it to a passthrough here so the thread
// route's own relay/paging/owner-resolution concerns stay isolated from the database.
vi.mock('../../../lib/composed-reply-view.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../lib/composed-reply-view.js')>();
    return { ...actual, composeRepliesForView: vi.fn() };
});

// Only `getLinkedDid` is stubbed (partial mock — the rest of the module is
// real). The create-prompt path resolves the author's DID through it, and the
// `getAdminDb` stub above has no `.get()` on a doc ref: without this the read
// would throw, `actingIdentity` would swallow it, and every assertion about the
// DID below would pass vacuously against a uid-only identity.
vi.mock('../../outbound/postgres/user-profile-read.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../outbound/postgres/user-profile-read.js')>();
    return { ...actual, getLinkedDid: vi.fn() };
});

const { app } = await import('../../../app.js');
const { getAntiphonyPost, listAntiphonyPosts, getAntiphonyThread, putAntiphonySpace } = await import(
    '../../../lib/antiphony-client.js'
);
const { callAntiphonyXrpc } = await import('../../../lib/antiphony-xrpc.js');
const createdPost = (id: string) => ({
    ok: true as const,
    status: 200,
    data: { uri: `at://u-1/dev.antiphony.audio.post/${id}`, cid: `cid-${id}` },
});
const { checkIdempotency, failIdempotency, IdempotencyInProgressError } = await import('../../../lib/idempotency.js');
const {
    getPromptAppState,
    getPromptAppStates,
    getPromptEnrichmentRollups,
    setPromptStatus,
    setPromptUnlisted,
    recordOrgPrompt,
    getOrgPromptOwnership,
    getOrgSettings,
    loadUserProfiles,
    loadUserProfile,
} = await import('../../../lib/ports/bindings.js');
const { organizationService } = await import('../../../lib/ports/bindings-identity.js');
const { composeRepliesForView } = await import('../../../lib/composed-reply-view.js');
const { getLinkedDid } = await import('../../outbound/postgres/user-profile-read.js');

const jsonInit = (body: unknown, extra: Record<string, string> = {}) => ({
    method: 'POST' as const,
    headers: {
        'content-type': 'application/json',
        ...asUser('u-1'),
        ...extra,
    },
    body: JSON.stringify(body),
});

const getInit = (extra: Record<string, string> = {}) => ({
    method: 'GET' as const,
    headers: { ...asUser('u-1'), ...extra },
});

beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(putAntiphonySpace).mockResolvedValue({ ok: true, status: 200, data: {} });
    vi.mocked(checkIdempotency).mockResolvedValue(null);
    vi.mocked(getPromptAppState).mockResolvedValue({ replyCount: 0, status: 'live' });
    vi.mocked(getPromptAppStates).mockResolvedValue(new Map());
    vi.mocked(getPromptEnrichmentRollups).mockResolvedValue(new Map());
    // The author row every prompt fixture below belongs to. `loadUserProfiles`
    // returns the FULL profile (PII included); asserting the composed output
    // has only the basic fields is what pins the stripping.
    vi.mocked(loadUserProfiles).mockResolvedValue(
        profileMap({ id: 'author-1', handle: 'author1', phoneNumber: '+15550100' }),
    );
    // No app state to merge, so the thread tests can assert relay/paging
    // without exercising the (separately-tested) merge.
    vi.mocked(composeRepliesForView).mockImplementation(composeWithoutAppState);
    // Default to the no-linked-identity case — the majority of users.
    vi.mocked(getLinkedDid).mockResolvedValue(null);
});

describe('POST /api/v1/prompts', () => {
    it('401s without auth', async () => {
        const res = await app().request('/api/v1/prompts', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text: 'hi' }),
        });
        expect(res.status).toBe(401);
        expect(callAntiphonyXrpc).not.toHaveBeenCalled();
    });

    it('creates a prompt: calls callAntiphonyXrpc with the acting actor and relays postId', async () => {
        vi.mocked(callAntiphonyXrpc).mockResolvedValue(createdPost('p1'));

        const res = await app().request('/api/v1/prompts', jsonInit({ text: 'What should we build next?' }));

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body).toEqual({ success: true, data: { postId: 'p1', visibility: 'public' } });
        expect(setPromptUnlisted).not.toHaveBeenCalled();

        expect(callAntiphonyXrpc).toHaveBeenCalledWith(
            expect.anything(),
            {
                type: 'procedure',
                nsid: XRPC_NSID.CreatePost,
                input: expect.objectContaining({ text: 'What should we build next?' }),
            },
            expect.anything(),
            expect.objectContaining({ actingActor: 'u-1' }),
        );
    });

    it("creates the prompt's reply space after the prompt, and keeps the prompt itself flat", async () => {
        vi.mocked(callAntiphonyXrpc).mockResolvedValue(createdPost('p-spaced'));
        vi.mocked(putAntiphonySpace).mockResolvedValue({ ok: true, status: 200, data: {} });

        const res = await app().request('/api/v1/prompts', jsonInit({ text: 'Who hears replies?' }));

        expect(res.status).toBe(200);
        const createCall = vi.mocked(callAntiphonyXrpc).mock.calls[0][1] as { input: object };
        expect('space' in createCall.input).toBe(false);
        expect(putAntiphonySpace).toHaveBeenCalledWith(expect.anything(), {
            type: 'audio.voxpop.space.replies',
            skey: 'p-spaced',
            readPolicy: 'managing-app',
            writePolicy: 'managing-app',
        });
    });

    it('drops a client-supplied space: a prompt is public, always', async () => {
        vi.mocked(callAntiphonyXrpc).mockResolvedValue(createdPost('p1'));
        vi.mocked(putAntiphonySpace).mockResolvedValue({ ok: true, status: 200, data: {} });

        await app().request(
            '/api/v1/prompts',
            jsonInit({ text: 'Hidden?', space: { type: 'audio.voxpop.space.replies', skey: 'x' } }),
        );

        const createCall = vi.mocked(callAntiphonyXrpc).mock.calls[0][1] as { nsid: string; input: object };
        expect(createCall.nsid).toBe(XRPC_NSID.CreatePost);
        expect('space' in createCall.input).toBe(false);
    });

    it('creates an unlisted prompt: records it before answering, and never sends visibility upstream', async () => {
        vi.mocked(callAntiphonyXrpc).mockResolvedValue(createdPost('p-quiet'));

        const res = await app().request('/api/v1/prompts', jsonInit({ text: 'Just for you', visibility: 'unlisted' }));

        expect(res.status).toBe(200);
        await expect(res.json()).resolves.toEqual({ success: true, data: { postId: 'p-quiet', visibility: 'unlisted' } });
        expect(setPromptUnlisted).toHaveBeenCalledWith('p-quiet', true);
        const createCall = vi.mocked(callAntiphonyXrpc).mock.calls[0][1] as { input: object };
        expect('visibility' in createCall.input).toBe(false);
    });

    // The post exists either way. Failing the request would invite a retry that
    // publishes a second copy, so the response tells the truth instead.
    it('answers public, not an error, when the unlisted write fails after the post exists', async () => {
        vi.mocked(callAntiphonyXrpc).mockResolvedValue(createdPost('p-loud'));
        vi.mocked(setPromptUnlisted).mockRejectedValueOnce(new Error('db down'));

        const res = await app().request('/api/v1/prompts', jsonInit({ text: 'Oops', visibility: 'unlisted' }));

        expect(res.status).toBe(200);
        await expect(res.json()).resolves.toEqual({ success: true, data: { postId: 'p-loud', visibility: 'public' } });
    });

    describe('for an organization', () => {
        it('records a member\'s prompt as the org\'s, and says so', async () => {
            vi.spyOn(organizationService, 'getMemberRole').mockResolvedValue('member');
            vi.mocked(callAntiphonyXrpc).mockResolvedValue(createdPost('p-org'));

            const res = await app().request('/api/v1/prompts', jsonInit({ text: 'Team question', orgId: 'org-1' }));

            expect(res.status).toBe(200);
            await expect(res.json()).resolves.toEqual({
                success: true,
                data: { postId: 'p-org', visibility: 'public', orgId: 'org-1' },
            });
            expect(organizationService.getMemberRole).toHaveBeenCalledWith('org-1', 'u-1');
            expect(recordOrgPrompt).toHaveBeenCalledWith({ orgId: 'org-1', postId: 'p-org', authorUid: 'u-1' });
            // The org is a Vox Pop fact: Antiphony never sees it.
            const createCall = vi.mocked(callAntiphonyXrpc).mock.calls[0][1] as { input: object };
            expect('orgId' in createCall.input).toBe(false);
        });

        it('403s a non-member before writing anything', async () => {
            vi.spyOn(organizationService, 'getMemberRole').mockResolvedValue(null);

            const res = await app().request('/api/v1/prompts', jsonInit({ text: 'Not mine', orgId: 'org-1' }));

            expect(res.status).toBe(403);
            expect(callAntiphonyXrpc).not.toHaveBeenCalled();
            expect(recordOrgPrompt).not.toHaveBeenCalled();
            expect(failIdempotency).toHaveBeenCalled();
        });

        it("400s an unlisted org prompt while the org doesn't allow unlisting", async () => {
            vi.spyOn(organizationService, 'getMemberRole').mockResolvedValue('owner');
            vi.mocked(getOrgSettings).mockResolvedValue({ allowMemberUnlisting: false });

            const res = await app().request(
                '/api/v1/prompts',
                jsonInit({ text: 'Quiet', orgId: 'org-1', visibility: 'unlisted' }),
            );

            expect(res.status).toBe(400);
            expect(getOrgSettings).toHaveBeenCalledWith('org-1');
            expect(callAntiphonyXrpc).not.toHaveBeenCalled();
            expect(setPromptUnlisted).not.toHaveBeenCalled();
            expect(failIdempotency).toHaveBeenCalled();
        });

        it('creates an unlisted org prompt once the org allows it', async () => {
            vi.spyOn(organizationService, 'getMemberRole').mockResolvedValue('member');
            vi.mocked(getOrgSettings).mockResolvedValue({ allowMemberUnlisting: true });
            vi.mocked(callAntiphonyXrpc).mockResolvedValue(createdPost('p-quiet'));

            const res = await app().request(
                '/api/v1/prompts',
                jsonInit({ text: 'Quiet', orgId: 'org-1', visibility: 'unlisted' }),
            );

            expect(res.status).toBe(200);
            expect(recordOrgPrompt).toHaveBeenCalledWith({ orgId: 'org-1', postId: 'p-quiet', authorUid: 'u-1' });
            expect(setPromptUnlisted).toHaveBeenCalledWith('p-quiet', true);
        });

        it('500s, naming the post, when the org index write fails', async () => {
            vi.spyOn(organizationService, 'getMemberRole').mockResolvedValue('member');
            vi.mocked(callAntiphonyXrpc).mockResolvedValue(createdPost('p-stray'));
            vi.mocked(recordOrgPrompt).mockRejectedValueOnce(new Error('db down'));

            const res = await app().request('/api/v1/prompts', jsonInit({ text: 'Lost', orgId: 'org-1' }));

            expect(res.status).toBe(500);
            expect((await res.json()).error.message).toContain('p-stray');
            expect(failIdempotency).toHaveBeenCalled();
        });
    });

    it('400s on a visibility outside the enum, before creating anything', async () => {
        const res = await app().request('/api/v1/prompts', jsonInit({ text: 'Hm', visibility: 'private' }));

        expect(res.status).toBe(400);
        expect(callAntiphonyXrpc).not.toHaveBeenCalled();
        expect(setPromptUnlisted).not.toHaveBeenCalled();
    });

    it('still creates the prompt when its reply space cannot be made (the first reply retries)', async () => {
        vi.mocked(callAntiphonyXrpc).mockResolvedValue(createdPost('p-nospace'));
        vi.mocked(putAntiphonySpace).mockResolvedValueOnce({
            ok: false,
            status: 503,
            errorBody: { success: false, error: { message: 'Spaces unavailable' }, requestId: 'up' },
        });

        const res = await app().request('/api/v1/prompts', jsonInit({ text: 'Still works?' }));

        expect(res.status).toBe(200);
        await expect(res.json()).resolves.toEqual({ success: true, data: { postId: 'p-nospace', visibility: 'public' } });
    });

    /*
     * Creating a prompt is one of only two calls in the BFF that Antiphony
     * stamps an `authorDid` from, so this is where the DID has to actually reach
     * the client. Asserted at the route rather than only in
     * `antiphony-client.test.ts` because the unit test proves the header is sent
     * when the option is set — it cannot prove this route sets it.
     */
    it('asserts the author DID on the create when the creator has a linked identity', async () => {
        vi.mocked(getLinkedDid).mockResolvedValue('did:plc:abc123');
        vi.mocked(callAntiphonyXrpc).mockResolvedValue(createdPost('p1'));

        await app().request('/api/v1/prompts', jsonInit({ text: 'What should we build next?' }));

        expect(getLinkedDid).toHaveBeenCalledWith('u-1');
        expect(callAntiphonyXrpc).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ type: 'procedure', nsid: XRPC_NSID.CreatePost }),
            expect.anything(),
            expect.objectContaining({ actingActor: 'u-1', actingActorDid: 'did:plc:abc123' }),
        );
    });

    it('omits the author DID for a creator who has not linked one', async () => {
        vi.mocked(getLinkedDid).mockResolvedValue(null);
        vi.mocked(callAntiphonyXrpc).mockResolvedValue(createdPost('p1'));

        await app().request('/api/v1/prompts', jsonInit({ text: 'What should we build next?' }));

        const opts = vi.mocked(callAntiphonyXrpc).mock.calls[0][3] as Record<string, unknown>;
        expect(opts.actingActor).toBe('u-1');
        expect('actingActorDid' in opts).toBe(false);
    });

    it('400s when the body carries a reply reference (prompts must be thread-roots)', async () => {
        const res = await app().request(
            '/api/v1/prompts',
            jsonInit({
                text: 'not a prompt',
                reply: {
                    root: { uri: 'at://u/dev.antiphony.audio.post/p1', cid: 'c1' },
                    parent: { uri: 'at://u/dev.antiphony.audio.post/p1', cid: 'c1' },
                },
            }),
        );

        expect(res.status).toBe(400);
        const body = await res.json();
        expect(body.error.message).toMatch(/reply reference/);
        expect(callAntiphonyXrpc).not.toHaveBeenCalled();
        expect(checkIdempotency).not.toHaveBeenCalled();
    });

    it('400s on an empty body (no text, no embed) — CreateAudioPostRequestSchema validation', async () => {
        const res = await app().request('/api/v1/prompts', jsonInit({ text: '' }));
        expect(res.status).toBe(400);
        expect(callAntiphonyXrpc).not.toHaveBeenCalled();
    });

    it('relays an Antiphony error envelope + status verbatim, and clears the idempotency key', async () => {
        vi.mocked(callAntiphonyXrpc).mockResolvedValue({
            ok: false,
            kind: 'xrpc',
            status: 502,
            error: 'UpstreamUnavailable',
            message: 'Upstream service unavailable',
        });

        const res = await app().request('/api/v1/prompts', jsonInit({ text: 'hi' }));

        expect(res.status).toBe(502);
        const body = await res.json();
        expect(body.error.message).toBe('Upstream service unavailable');
        expect(failIdempotency).toHaveBeenCalled();
    });

    it('409s when a concurrent request with the same idempotency key is in flight', async () => {
        vi.mocked(checkIdempotency).mockRejectedValue(new IdempotencyInProgressError());

        const res = await app().request(
            '/api/v1/prompts',
            jsonInit({ text: 'hi' }, { 'idempotency-key': 'k1' }),
        );

        expect(res.status).toBe(409);
        expect(callAntiphonyXrpc).not.toHaveBeenCalled();
    });

    it('replays the cached response on a repeated idempotency key', async () => {
        vi.mocked(checkIdempotency).mockResolvedValue({ cached: { success: true, data: { postId: 'p-cached' } } });

        const res = await app().request(
            '/api/v1/prompts',
            jsonInit({ text: 'hi' }, { 'idempotency-key': 'k1' }),
        );

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.postId).toBe('p-cached');
        expect(callAntiphonyXrpc).not.toHaveBeenCalled();
    });
});

/**
 * Tests for the composed reads (F2 "read composition"): `GET /api/v1/prompts`
 * and `GET /api/v1/prompts/:postId`. The Antiphony fetch is mocked via
 * `antiphony-client.ts` (as above); the app-enrichment merge is mocked via
 * `prompt-app-state.js` so these tests focus on the route's own composition
 * logic, not either dependency's internals.
 */

/**
 * An Antiphony post as Antiphony actually sends one: a flat `authorId`, and no
 * `author` object.
 *
 * This fixture used to carry `author: { id, handle }` and no `authorId` at all,
 * which is not a shape the platform emits — `AudioPostViewSchema` has
 * `authorId`/`authorDid` and no nested author. The invented field survived by
 * riding the route's `...item` spread into the response, so the tests asserted a
 * hydrated author the BFF was not producing while the real clients got none.
 * That fiction is exactly why the missing hydration went unnoticed until every
 * share link turned out to be built from a uid. `makeAntiphonyPost` parses
 * through `AntiphonyPostViewSchema`, so an invented field is now stripped
 * before the route ever sees it.
 */
function fakePost(overrides: Parameters<typeof makeAntiphonyPost>[0] = {}) {
    return makeAntiphonyPost({
        uri: 'at://author-1/dev.antiphony.audio.post/p1',
        cid: 'cid-p1',
        authorId: 'author-1',
        record: { text: 'What should we build next?', createdAt: '2026-06-26T00:00:00.000Z' },
        ...overrides,
    });
}

/** What the BFF composes onto every prompt once `users` is joined. */
const HYDRATED_AUTHOR = { id: 'author-1', handle: 'author1' };

/*
 * Noise removal is free on every plan; the plan picks Antiphony's processing
 * class (`lib/denoise-class.ts`): `premium` (ElevenLabs, `audio.voice-isolation`)
 * for Creator Pro, `standard` (RNNoise, `audio.noise-removal`) for everyone else.
 * Nothing is refused any more, so the pair of class assertions comes with a
 * third that matters as much: no denoise asked for means no tier read at all.
 */
describe('POST /api/v1/prompts — denoise class', () => {
    const denoiseBody = { text: 'What should we build next?', processing: { denoise: true } };
    const profile = (tier: 'free' | 'creator_pro') =>
        makeProfile({ id: 'u-1', handle: 'u1', displayName: 'U', tier });
    const sentProcessing = (processing: object) =>
        expect(callAntiphonyXrpc).toHaveBeenCalledWith(
            expect.anything(),
            {
                type: 'procedure',
                nsid: XRPC_NSID.CreatePost,
                input: expect.objectContaining({ processing }),
            },
            expect.anything(),
            expect.anything(),
        );

    it('denoises a free account with the standard class instead of refusing', async () => {
        vi.mocked(loadUserProfile).mockResolvedValue(profile('free'));
        vi.mocked(callAntiphonyXrpc).mockResolvedValue(createdPost('p1'));

        const res = await app().request('/api/v1/prompts', jsonInit(denoiseBody));

        expect(res.status).toBe(200);
        sentProcessing({ denoise: true, transcribe: true, trim: true, classes: { denoise: 'standard' } });
    });

    it('reads a missing profile as free: standard', async () => {
        vi.mocked(loadUserProfile).mockResolvedValue(null);
        vi.mocked(callAntiphonyXrpc).mockResolvedValue(createdPost('p1'));

        const res = await app().request('/api/v1/prompts', jsonInit(denoiseBody));

        expect(res.status).toBe(200);
        sentProcessing({ denoise: true, transcribe: true, trim: true, classes: { denoise: 'standard' } });
    });

    it('asks for the premium class for creator_pro', async () => {
        vi.mocked(loadUserProfile).mockResolvedValue(profile('creator_pro'));
        vi.mocked(callAntiphonyXrpc).mockResolvedValue(createdPost('p1'));

        const res = await app().request('/api/v1/prompts', jsonInit(denoiseBody));

        expect(res.status).toBe(200);
        sentProcessing({ denoise: true, transcribe: true, trim: true, classes: { denoise: 'premium' } });
    });

    it('refuses a client that names a class itself', async () => {
        const res = await app().request(
            '/api/v1/prompts',
            jsonInit({ text: 'hi', processing: { denoise: true, classes: { denoise: 'premium' } } }),
        );

        expect(res.status).toBe(400);
        expect(callAntiphonyXrpc).not.toHaveBeenCalled();
    });

    it('does not read the tier when denoise is not requested (prompt creation stays free)', async () => {
        vi.mocked(callAntiphonyXrpc).mockResolvedValue(createdPost('p1'));

        const res = await app().request(
            '/api/v1/prompts',
            jsonInit({ text: 'hi', processing: { denoise: false } }),
        );

        expect(res.status).toBe(200);
        expect(loadUserProfile).not.toHaveBeenCalled();
    });

    it('opts every prompt into transcription and silence trimming, with or without denoise', async () => {
        vi.mocked(callAntiphonyXrpc).mockResolvedValue(createdPost('p1'));

        const res = await app().request('/api/v1/prompts', jsonInit({ text: 'hi' }));

        expect(res.status).toBe(200);
        expect(callAntiphonyXrpc).toHaveBeenCalledWith(
            expect.anything(),
            {
                type: 'procedure',
                nsid: XRPC_NSID.CreatePost,
                input: expect.objectContaining({ processing: { transcribe: true, trim: true } }),
            },
            expect.anything(),
            expect.anything(),
        );
    });

    it('400s when the client asks for transcription itself — the BFF sets it, the client does not', async () => {
        const res = await app().request(
            '/api/v1/prompts',
            jsonInit({ text: 'hi', processing: { transcribe: false } }),
        );

        expect(res.status).toBe(400);
        expect(callAntiphonyXrpc).not.toHaveBeenCalled();
    });

    it('400s when the client names a stage itself — even one the BFF always sets', async () => {
        // `trim` is on for every prompt, but as policy: a client asking for it
        // (or for `trim: false`) is still outside the codec.
        const res = await app().request(
            '/api/v1/prompts',
            jsonInit({ text: 'hi', processing: { trim: false } }),
        );

        expect(res.status).toBe(400);
        expect(callAntiphonyXrpc).not.toHaveBeenCalled();
    });

    it('400s on a processing stage this app does not expose, rather than forwarding the spend', async () => {
        const res = await app().request(
            '/api/v1/prompts',
            jsonInit({ text: 'hi', processing: { waveform: true } }),
        );

        expect(res.status).toBe(400);
        expect(callAntiphonyXrpc).not.toHaveBeenCalled();
    });
});

/** A prompt's engagement rollup, as `getPromptEnrichmentRollups` returns it. */
const ROLLUP = {
    avgEngagementScore: 6.5,
    sentimentBreakdown: { positive: 2, neutral: 1, negative: 1 },
    scored: 4,
    pending: 1,
    gated: 0,
};

describe('GET /api/v1/prompts', () => {
    it('401s without auth', async () => {
        const res = await app().request('/api/v1/prompts', { method: 'GET' });
        expect(res.status).toBe(401);
        expect(listAntiphonyPosts).not.toHaveBeenCalled();
    });

    it('lists prompts, forcing kind=prompt and defaulting limit to 20, composing replyCount by post id', async () => {
        const post = fakePost();
        vi.mocked(listAntiphonyPosts).mockResolvedValue({
            ok: true,
            status: 200,
            data: { items: [post], nextCursor: null },
        });
        vi.mocked(getPromptAppStates).mockResolvedValue(new Map([['p1', { replyCount: 4, lastReplyAt: undefined, status: 'live' }]]));

        const res = await app().request('/api/v1/prompts', getInit());

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.items).toEqual([
            wire({ ...post, author: HYDRATED_AUTHOR, replyCount: 4, status: 'live', visibility: 'public' }),
        ]);
        expect(body.data.nextCursor).toBeNull();

        expect(listAntiphonyPosts).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ kind: 'prompt', limit: 20 }),
            expect.objectContaining({ actingActor: 'u-1' }),
        );
        expect(getPromptAppStates).toHaveBeenCalledWith(['p1']);
    });

    it('composes the engagement rollup onto each of the viewer\'s prompts in one batched read', async () => {
        vi.mocked(listAntiphonyPosts).mockResolvedValue({
            ok: true,
            status: 200,
            data: { items: [fakePost(), fakePost({ uri: 'at://author-1/dev.antiphony.audio.post/p2' })], nextCursor: null },
        });
        vi.mocked(getPromptEnrichmentRollups).mockResolvedValue(new Map([['p1', ROLLUP]]));

        const res = await app().request('/api/v1/prompts', getInit());

        const body = await res.json();
        expect(body.data.items[0].engagement).toEqual(ROLLUP);
        // No reply tied to p2 yet: absent, not a zeroed rollup.
        expect(body.data.items[1]).not.toHaveProperty('engagement');
        expect(getPromptEnrichmentRollups).toHaveBeenCalledTimes(1);
        expect(getPromptEnrichmentRollups).toHaveBeenCalledWith(['p1', 'p2']);
    });

    it('forwards a caller-supplied limit and cursor', async () => {
        vi.mocked(listAntiphonyPosts).mockResolvedValue({ ok: true, status: 200, data: { items: [], nextCursor: null } });

        await app().request('/api/v1/prompts?limit=5&cursor=abc', getInit());

        expect(listAntiphonyPosts).toHaveBeenCalledWith(
            expect.anything(),
            { kind: 'prompt', limit: 5, cursor: 'abc' },
            expect.anything(),
        );
    });

    it('relays an Antiphony error envelope + status verbatim', async () => {
        vi.mocked(listAntiphonyPosts).mockResolvedValue({
            ok: false,
            status: 502,
            errorBody: { success: false, error: { message: 'Upstream service unavailable' }, requestId: 'req-1' },
        });

        const res = await app().request('/api/v1/prompts', getInit());

        expect(res.status).toBe(502);
        const body = await res.json();
        expect(body.error.message).toBe('Upstream service unavailable');
        expect(getPromptAppStates).not.toHaveBeenCalled();
    });
});

describe('GET /api/v1/prompts/:postId', () => {
    // F5.5: this read is PUBLIC (optionalAuth) — it's what the capture surface
    // (prompts.voxpop.audio) renders to a visitor who has no session yet. An
    // anonymous caller must get the prompt, and must NOT assert an acting actor
    // upstream (Antiphony then computes the signed-out viewer state itself).
    it('serves an anonymous reader, forwarding no acting actor', async () => {
        const post = fakePost();
        vi.mocked(getAntiphonyPost).mockResolvedValue({ ok: true, status: 200, data: post });
        vi.mocked(getPromptAppState).mockResolvedValue({ replyCount: 0, lastReplyAt: undefined, status: 'live' });

        const res = await app().request('/api/v1/prompts/p1', { method: 'GET' });

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data).toEqual(
            wire({ ...post, author: HYDRATED_AUTHOR, replyCount: 0, status: 'live', visibility: 'public' }),
        );
        expect(getAntiphonyPost).toHaveBeenCalledWith(
            expect.anything(),
            'p1',
            expect.objectContaining({ actingActor: undefined }),
        );
    });

    // The capture-surface line (`specs/organizations.md` § 3): every member of
    // an org hears its prompts' replies, so the reply page has to name the org,
    // and an anonymous visitor is exactly who reads it.
    it("names an org prompt's organization, to an anonymous reader too", async () => {
        const post = fakePost();
        vi.mocked(getAntiphonyPost).mockResolvedValue({ ok: true, status: 200, data: post });
        vi.mocked(getPromptAppState).mockResolvedValue({ replyCount: 0, lastReplyAt: undefined, status: 'live' });
        vi.mocked(getOrgPromptOwnership).mockResolvedValue({ orgId: 'org-1', authorUid: 'author-1' });
        vi.spyOn(organizationService, 'getOrganization').mockResolvedValue({
            record: { id: 'org-1', name: 'Acme Radio', slug: 'acme', ownerId: 'o', createdAt: new Date(), domainVerified: false, tier: 'free' },
            memberCount: 1,
        });

        const res = await app().request('/api/v1/prompts/p1', { method: 'GET' });

        expect(res.status).toBe(200);
        expect((await res.json()).data.organization).toEqual({ id: 'org-1', name: 'Acme Radio', slug: 'acme' });
    });

    it('fails the read rather than render an org prompt without its line', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue({ ok: true, status: 200, data: fakePost() });
        vi.mocked(getPromptAppState).mockResolvedValue({ replyCount: 0, lastReplyAt: undefined, status: 'live' });
        vi.mocked(getOrgPromptOwnership).mockRejectedValue(new Error('db down'));

        const res = await app().request('/api/v1/prompts/p1', { method: 'GET' });

        expect(res.status).toBe(500);
    });

    it('composes the post with its app-state reply count', async () => {
        const post = fakePost();
        vi.mocked(getAntiphonyPost).mockResolvedValue({ ok: true, status: 200, data: post });
        const lastReplyAt = new Date('2026-07-01T00:00:00.000Z');
        vi.mocked(getPromptAppState).mockResolvedValue({ replyCount: 7, lastReplyAt, status: 'live' });

        const res = await app().request('/api/v1/prompts/p1', getInit());

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data).toEqual(
            wire({ ...post, author: HYDRATED_AUTHOR, replyCount: 7, lastReplyAt, status: 'live', visibility: 'public' }),
        );

        expect(getAntiphonyPost).toHaveBeenCalledWith(
            expect.anything(),
            'p1',
            expect.objectContaining({ actingActor: 'u-1' }),
        );
        expect(getPromptAppState).toHaveBeenCalledWith('p1');
    });

    it('composes the engagement rollup for the prompt\'s author', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue({ ok: true, status: 200, data: fakePost() });
        vi.mocked(getPromptEnrichmentRollups).mockResolvedValue(new Map([['p1', ROLLUP]]));

        const res = await app().request('/api/v1/prompts/p1', getInit());

        expect((await res.json()).data.engagement).toEqual(ROLLUP);
        expect(getPromptEnrichmentRollups).toHaveBeenCalledWith(['p1']);
    });

    it('never reads or returns the engagement rollup for anyone but the author', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue({
            ok: true,
            status: 200,
            data: fakePost({ viewer: { isAuthor: false, canReply: true } }),
        });
        vi.mocked(getPromptEnrichmentRollups).mockResolvedValue(new Map([['p1', ROLLUP]]));

        const res = await app().request('/api/v1/prompts/p1', { method: 'GET' });

        expect(res.status).toBe(200);
        expect((await res.json()).data).not.toHaveProperty('engagement');
        expect(getPromptEnrichmentRollups).not.toHaveBeenCalled();
    });

    it('404s when the fetched post is a reply, not a prompt', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue({ ok: true, status: 200, data: fakePost({ kind: 'reply' }) });

        const res = await app().request('/api/v1/prompts/r1', getInit());

        expect(res.status).toBe(404);
        const body = await res.json();
        expect(body.error.message).toMatch(/not found/i);
        expect(getPromptAppState).not.toHaveBeenCalled();
    });

    it('relays an Antiphony 404 verbatim', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue({
            ok: false,
            status: 404,
            errorBody: { success: false, error: { message: 'Post not found' }, requestId: 'req-1' },
        });

        const res = await app().request('/api/v1/prompts/missing', getInit());

        expect(res.status).toBe(404);
        const body = await res.json();
        // Public operation: the message and code are ours, not the upstream's.
        expect(body.error).toEqual({ message: 'Prompt not found', code: 'not_found' });
        expect(body.requestId).not.toBe('req-1');
    });

    it('maps any other upstream failure to 502 service_unavailable, without relaying its text', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue({
            ok: false,
            status: 500,
            errorBody: { success: false, error: { message: 'boom', code: 'UPSTREAM_INTERNAL' }, requestId: 'req-1' },
        });

        const res = await app().request('/api/v1/prompts/p1', { method: 'GET' });

        expect(res.status).toBe(502);
        const body = await res.json();
        expect(body.error).toEqual({ message: 'Upstream service unavailable', code: 'service_unavailable' });
        expect(body.requestId).not.toBe('req-1');
    });
});

/**
 * The anonymous read is the public contract (`openapi.public.json` publishes
 * `PromptViewPublic` for it), and apps/embed's source, which calls it, is
 * published. These pin the wire to that schema from both sides: everything the
 * contract promises is there, and nothing reaches an anonymous caller beyond
 * it except the fields `lib/public-views.ts` leaves out by name.
 */
describe('GET /api/v1/prompts/:postId — the public contract', () => {
    /**
     * The anonymous response, exactly: the published schema plus the fields it
     * deliberately does not promise. `.strict()` at both levels, so a new field
     * on the wire fails here rather than reaching strangers unreviewed.
     */
    const AnonymousWire = PromptViewPublic.extend({
        viewer: ViewerState,
        author: ProfileViewPublic.extend({
            stats: z.object({ followers: z.number(), following: z.number(), prompts: z.number() }).strict(),
            isVerified: z.boolean().optional(),
            createdAt: z.iso.datetime().optional(),
        }).strict(),
    }).strict();

    const SIGNED_OUT = { isAuthor: false, canReply: false, replyDisabledReason: 'unauthenticated' as const };

    /** A recorded prompt whose author linked Bluesky, with every app-state counter set. */
    function arrange(opts: { viewer?: z.input<typeof ViewerState>; linked?: boolean } = {}) {
        vi.mocked(getAntiphonyPost).mockResolvedValue({
            ok: true,
            status: 200,
            data: fakePost({
                authorDid: 'did:plc:creator',
                viewer: opts.viewer ?? SIGNED_OUT,
                embed: {
                    $type: 'dev.antiphony.embed.audio#view',
                    url: 'https://media.example.com/p1.webm',
                    durationMs: 18400,
                    waveform: [4, 52, 12],
                },
            }),
        });
        vi.mocked(getPromptAppState).mockResolvedValue({
            replyCount: 3,
            lastReplyAt: new Date('2026-10-15T18:42:07.000Z'),
            status: 'live',
            viewCount: 40,
            listenCount: 9,
        });
        vi.mocked(getPromptEnrichmentRollups).mockResolvedValue(new Map([['p1', ROLLUP]]));
        vi.mocked(loadUserProfiles).mockResolvedValue(
            profileMap({
                id: 'author-1',
                handle: 'author1',
                displayName: 'Author One',
                phoneNumber: '+15550100',
                ...(opts.linked === false ? {} : { bluesky: { handle: 'author.bsky.social', did: 'did:plc:creator' } }),
                stats: { followers: 0, following: 0, prompts: 0 },
                createdAt: new Date('2026-01-02T03:04:05.000Z'),
            }),
        );
    }

    it('gives an anonymous caller exactly the published shape, and no more', async () => {
        arrange();

        const res = await app().request('/api/v1/prompts/p1', { method: 'GET' });

        expect(res.status).toBe(200);
        const data = (await res.json()).data;
        expect(() => AnonymousWire.parse(data)).not.toThrow();
        // And everything the contract promises is really there.
        expect(PromptViewPublic.parse(data)).toMatchObject({
            kind: 'prompt',
            authorId: 'author-1',
            author: { id: 'author-1', handle: 'author1', displayName: 'Author One' },
            embed: { url: 'https://media.example.com/p1.webm', waveform: [4, 52, 12] },
            replyCount: 3,
            lastReplyAt: '2026-10-15T18:42:07.000Z',
            status: 'live',
        });
    });

    it('keeps reach counts and the engagement rollup from a reader who is not the author', async () => {
        arrange();

        const data = (await (await app().request('/api/v1/prompts/p1', { method: 'GET' })).json()).data;

        expect(data).not.toHaveProperty('views');
        expect(data).not.toHaveProperty('listens');
        expect(data).not.toHaveProperty('engagement');
        expect(getPromptEnrichmentRollups).not.toHaveBeenCalled();
    });

    it("withholds the author's DID when their profile shows no linked identity", async () => {
        arrange({ linked: false });

        const data = (await (await app().request('/api/v1/prompts/p1', { method: 'GET' })).json()).data;

        expect(data).not.toHaveProperty('authorDid');
        expect(data.author).not.toHaveProperty('bluesky');
        expect(JSON.stringify(data)).not.toContain('did:plc:creator');
    });

    it("shows the author's DID with their linked identity", async () => {
        arrange();

        const data = (await (await app().request('/api/v1/prompts/p1', { method: 'GET' })).json()).data;

        expect(() => AnonymousWire.parse(data)).not.toThrow();
        expect(data.authorDid).toBe('did:plc:creator');
        expect(data.author.bluesky).toEqual({ handle: 'author.bsky.social', did: 'did:plc:creator' });
    });

    it('leaves the author tier unaffected: reach, rollup and DID, in the internal shape', async () => {
        arrange({ viewer: { isAuthor: true, canReply: true }, linked: false });

        const res = await app().request('/api/v1/prompts/p1', getInit());

        expect(res.status).toBe(200);
        const data = (await res.json()).data;
        expect(() => AntiphonyPromptSummarySchema.parse(data)).not.toThrow();
        expect(data).toMatchObject({
            authorDid: 'did:plc:creator',
            views: 40,
            listens: 9,
            engagement: ROLLUP,
            viewer: { isAuthor: true },
        });
        // Still the basic projection: an author reading their own prompt gets
        // their PII from /users/me, never from here.
        expect(data.author).not.toHaveProperty('phoneNumber');
    });
});

describe('GET /api/v1/prompts/by-author/:authorId', () => {
    // F5.5: PUBLIC list powering the creator's public profile. It must scope to
    // the PATH author (not the viewer) via the acting-actor header — that's
    // Antiphony's list-by-author mechanism — and must work with no session.
    it('lists a specific author\'s prompts anonymously, asserting acting-actor = the path author', async () => {
        const post = fakePost();
        vi.mocked(listAntiphonyPosts).mockResolvedValue({
            ok: true,
            status: 200,
            data: { items: [post], nextCursor: null },
        });
        vi.mocked(getPromptAppStates).mockResolvedValue(new Map([['p1', { replyCount: 4, lastReplyAt: undefined, status: 'live' }]]));

        // No Authorization header — anonymous visitor.
        const res = await app().request('/api/v1/prompts/by-author/author-1', { method: 'GET' });

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.items).toEqual([
            wire({
                ...post,
                viewer: { ...post.viewer, isAuthor: false },
                author: HYDRATED_AUTHOR,
                replyCount: 4,
                status: 'live',
                visibility: 'public',
            }),
        ]);
        expect(body.data.nextCursor).toBeNull();

        expect(listAntiphonyPosts).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ kind: 'prompt', limit: 100 }),
            // The requested author, NOT the viewer — this is the whole point.
            expect.objectContaining({ actingActor: 'author-1' }),
        );
        expect(getPromptAppStates).toHaveBeenCalledWith(['p1']);
    });

    // Antiphony computes `viewer` here as if the listed author were reading, so
    // `isAuthor` is true on every item. The DID gate must not trust it.
    it("withholds the author's DID unless their profile shows a linked identity, whatever `viewer` says", async () => {
        const items = [fakePost({ authorDid: 'did:plc:creator', viewer: { isAuthor: true, canReply: true } })];
        vi.mocked(listAntiphonyPosts).mockResolvedValue({ ok: true, status: 200, data: { items, nextCursor: null } });
        vi.mocked(loadUserProfiles).mockResolvedValue(
            profileMap({
                id: 'author-1',
                handle: 'author1',
            }),
        );

        const hidden = await (await app().request('/api/v1/prompts/by-author/author-1', { method: 'GET' })).json();
        expect(hidden.data.items[0]).not.toHaveProperty('authorDid');

        vi.mocked(loadUserProfiles).mockResolvedValue(
            profileMap({
                id: 'author-1',
                handle: 'author1',
                bluesky: { handle: 'author.bsky.social', did: 'did:plc:creator' },
            }),
        );
        const shown = await (await app().request('/api/v1/prompts/by-author/author-1', { method: 'GET' })).json();
        expect(shown.data.items[0].authorDid).toBe('did:plc:creator');
    });

    it('forwards a caller-supplied limit and cursor', async () => {
        vi.mocked(listAntiphonyPosts).mockResolvedValue({ ok: true, status: 200, data: { items: [], nextCursor: null } });

        await app().request('/api/v1/prompts/by-author/author-1?limit=5&cursor=abc', { method: 'GET' });

        expect(listAntiphonyPosts).toHaveBeenCalledWith(
            expect.anything(),
            { kind: 'prompt', limit: 5, cursor: 'abc' },
            expect.objectContaining({ actingActor: 'author-1' }),
        );
    });

    it('relays an Antiphony error envelope + status verbatim, without composing', async () => {
        vi.mocked(listAntiphonyPosts).mockResolvedValue({
            ok: false,
            status: 502,
            errorBody: { success: false, error: { message: 'Upstream service unavailable' }, requestId: 'req-1' },
        });

        const res = await app().request('/api/v1/prompts/by-author/author-1', { method: 'GET' });

        expect(res.status).toBe(502);
        const body = await res.json();
        expect(body.error.message).toBe('Upstream service unavailable');
        expect(getPromptAppStates).not.toHaveBeenCalled();
    });
});

describe('GET /api/v1/prompts/:postId/replies', () => {
    it('401s without auth', async () => {
        const res = await app().request('/api/v1/prompts/p1/replies', { method: 'GET' });
        expect(res.status).toBe(401);
        expect(getAntiphonyThread).not.toHaveBeenCalled();
    });

    it('fetches the thread, resolves owner-tier via the root parent, then composes; defaults limit to 50', async () => {
        const parentPrompt = fakePost({ viewer: { isAuthor: true, canReply: true } });
        const reply = fakePost({
            uri: 'at://responder/dev.antiphony.audio.post/r1',
            cid: 'cid-r1',
            kind: 'reply',
            record: {
                text: 'my answer',
                createdAt: '2026-06-26T01:00:00.000Z',
                reply: {
                    root: { uri: 'at://author-1/dev.antiphony.audio.post/p1', cid: 'cid-p1' },
                    parent: { uri: 'at://author-1/dev.antiphony.audio.post/p1', cid: 'cid-p1' },
                },
            },
        });
        vi.mocked(getAntiphonyThread).mockResolvedValueOnce({
            ok: true,
            status: 200,
            data: { parent: parentPrompt, replies: [reply], cursor: null },
        });

        const res = await app().request('/api/v1/prompts/p1/replies', getInit());

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data).toEqual(wire({ items: await composeWithoutAppState([reply]), nextCursor: null }));

        expect(getAntiphonyThread).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ id: 'p1', limit: 50 }),
            expect.objectContaining({ actingActor: 'u-1' }),
        );
        // Root parent already answers ownership — no redundant getAntiphonyPost hop.
        expect(getAntiphonyPost).not.toHaveBeenCalled();
        // Root `viewer.isAuthor: true` ⇒ owner-tier composition.
        expect(composeRepliesForView).toHaveBeenCalledWith([reply], { isRootAuthor: true, viewerUid: 'u-1' });
        // Thread reads don't touch prompt-app-state (that's the prompt list/get).
        expect(getPromptAppStates).not.toHaveBeenCalled();
        expect(getPromptAppState).not.toHaveBeenCalled();
    });

    it('gives a non-owner only the replies they recorded themselves', async () => {
        // Antiphony returns the whole thread to the BFF's tenant read, whoever
        // is asking. Someone who does not own the prompt must not get other
        // listeners' replies back — not even as the "stripped" view, which
        // still carries the playback URL and transcript.
        const parentPrompt = fakePost({ viewer: { isAuthor: false, canReply: true } });
        const threadRef = {
            root: { uri: 'at://author-1/dev.antiphony.audio.post/p1', cid: 'cid-p1' },
            parent: { uri: 'at://author-1/dev.antiphony.audio.post/p1', cid: 'cid-p1' },
        };
        const someoneElses = fakePost({
            uri: 'at://responder/dev.antiphony.audio.post/r1',
            cid: 'cid-r1',
            kind: 'reply',
            record: { text: 'not yours', createdAt: '2026-06-26T01:00:00.000Z', reply: threadRef },
            viewer: { isAuthor: false, canReply: true },
        });
        const mine = fakePost({
            uri: 'at://u-1/dev.antiphony.audio.post/r2',
            cid: 'cid-r2',
            kind: 'reply',
            record: { text: 'mine', createdAt: '2026-06-26T02:00:00.000Z', reply: threadRef },
            viewer: { isAuthor: true, canReply: true },
        });
        vi.mocked(getAntiphonyThread).mockResolvedValueOnce({
            ok: true,
            status: 200,
            data: { parent: parentPrompt, replies: [someoneElses, mine], cursor: null },
        });

        const res = await app().request('/api/v1/prompts/p1/replies', getInit());

        expect(res.status).toBe(200);
        expect(composeRepliesForView).toHaveBeenCalledWith([mine], { isRootAuthor: false, viewerUid: 'u-1' });
        const body = await res.json();
        expect(body.data.items).toHaveLength(1);
    });

    // An org prompt is a Slack public channel (`specs/organizations.md` § 3):
    // every member of its org hears every reply, without the prompter's own
    // layer (notes, scores, contact details).
    describe("on an org prompt, for a teammate who didn't record it", () => {
        const threadRef = {
            root: { uri: 'at://author-1/dev.antiphony.audio.post/p1', cid: 'cid-p1' },
            parent: { uri: 'at://author-1/dev.antiphony.audio.post/p1', cid: 'cid-p1' },
        };
        const listenerReply = (id: string) =>
            fakePost({
                uri: `at://responder/dev.antiphony.audio.post/${id}`,
                cid: `cid-${id}`,
                kind: 'reply',
                record: { text: id, createdAt: '2026-06-26T01:00:00.000Z', reply: threadRef },
                viewer: { isAuthor: false, canReply: true },
            });
        const thread = () => {
            vi.mocked(getAntiphonyThread).mockResolvedValueOnce({
                ok: true,
                status: 200,
                data: {
                    parent: fakePost({ viewer: { isAuthor: false, canReply: true } }),
                    replies: [listenerReply('r1'), listenerReply('r2')],
                    cursor: null,
                },
            });
        };

        it('hears every reply, with the non-owner view', async () => {
            thread();
            vi.mocked(getOrgPromptOwnership).mockResolvedValue({ orgId: 'org-1', authorUid: 'author-1' });
            vi.spyOn(organizationService, 'getMemberRole').mockResolvedValue('member');

            const res = await app().request('/api/v1/prompts/p1/replies', getInit());

            expect(res.status).toBe(200);
            expect((await res.json()).data.items).toHaveLength(2);
            expect(getOrgPromptOwnership).toHaveBeenCalledWith('p1');
            expect(organizationService.getMemberRole).toHaveBeenCalledWith('org-1', 'u-1');
            expect(composeRepliesForView).toHaveBeenCalledWith(
                [expect.objectContaining({ cid: 'cid-r1' }), expect.objectContaining({ cid: 'cid-r2' })],
                { isRootAuthor: false, viewerUid: 'u-1' },
            );
        });

        it('hears none of them once out of the org', async () => {
            thread();
            vi.mocked(getOrgPromptOwnership).mockResolvedValue({ orgId: 'org-1', authorUid: 'author-1' });
            vi.spyOn(organizationService, 'getMemberRole').mockResolvedValue(null);

            const res = await app().request('/api/v1/prompts/p1/replies', getInit());

            expect(res.status).toBe(200);
            expect((await res.json()).data.items).toHaveLength(0);
            expect(composeRepliesForView).toHaveBeenCalledWith([], { isRootAuthor: false, viewerUid: 'u-1' });
        });
    });

    it('withholds every reply from a non-owner when the owner probe fails', async () => {
        // Parent is a reply (sub-thread), so ownership falls back to getAntiphonyPost on the root.
        const parentReply = fakePost({
            uri: 'at://responder/dev.antiphony.audio.post/r0',
            cid: 'cid-r0',
            kind: 'reply',
            viewer: { isAuthor: false, canReply: true },
        });
        const reply = fakePost({
            uri: 'at://responder/dev.antiphony.audio.post/r1',
            cid: 'cid-r1',
            kind: 'reply',
            record: {
                text: 'not yours',
                createdAt: '2026-06-26T01:00:00.000Z',
                reply: {
                    root: { uri: 'at://author-1/dev.antiphony.audio.post/p1', cid: 'cid-p1' },
                    parent: { uri: 'at://responder/dev.antiphony.audio.post/r0', cid: 'cid-r0' },
                },
            },
            viewer: { isAuthor: false, canReply: true },
        });
        vi.mocked(getAntiphonyThread).mockResolvedValueOnce({
            ok: true,
            status: 200,
            data: { parent: parentReply, replies: [reply], cursor: null },
        });
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: false, status: 503 });

        const res = await app().request('/api/v1/prompts/r0/replies', getInit());

        expect(res.status).toBe(200);
        expect(getAntiphonyPost).toHaveBeenCalledWith(expect.anything(), 'p1', expect.objectContaining({ actingActor: 'u-1' }));
        expect(composeRepliesForView).toHaveBeenCalledWith([], { isRootAuthor: false, viewerUid: 'u-1' });
    });

    it('forwards a caller-supplied limit and cursor', async () => {
        vi.mocked(getAntiphonyThread).mockResolvedValue({
            ok: true,
            status: 200,
            data: { parent: fakePost(), replies: [], cursor: null },
        });

        await app().request('/api/v1/prompts/p1/replies?limit=10&cursor=r5', getInit());

        expect(getAntiphonyThread).toHaveBeenCalledWith(
            expect.anything(),
            { id: 'p1', limit: 10, cursor: 'r5' },
            expect.anything(),
        );
    });

    it('relays a 404 when the parent post is missing', async () => {
        vi.mocked(getAntiphonyThread).mockResolvedValue({
            ok: false,
            status: 404,
            errorBody: { success: false, error: { message: 'Post not found' }, requestId: 'req-1' },
        });

        const res = await app().request('/api/v1/prompts/missing/replies', getInit());

        expect(res.status).toBe(404);
        const body = await res.json();
        expect(body.error.message).toBe('Post not found');
    });
});

/**
 * PATCH /api/v1/prompts/:postId/status — archive / re-activate (F7 H).
 *
 * Status is app-layer state (`prompt_app_state`), so the write never reaches
 * Antiphony; the only thing Antiphony is asked is "does this viewer own this
 * post, and is it a prompt?" — which is why every test below asserts on what we
 * did NOT write as much as on what we did.
 */
describe('PATCH /api/v1/prompts/:postId/status', () => {
    const patchInit = (body: unknown) => ({
        method: 'PATCH' as const,
        headers: { 'content-type': 'application/json', ...asUser('u-1') },
        body: JSON.stringify(body),
    });

    it('401s without auth', async () => {
        const res = await app().request('/api/v1/prompts/p1/status', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ status: 'archived' }),
        });
        expect(res.status).toBe(401);
        expect(setPromptStatus).not.toHaveBeenCalled();
    });

    it('archives the viewer\'s own prompt in app-state, never mutating the Antiphony post', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue({ ok: true, status: 200, data: fakePost() });

        const res = await app().request('/api/v1/prompts/p1/status', patchInit({ status: 'archived' }));

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: { status: 'archived' } });
        expect(setPromptStatus).toHaveBeenCalledWith('p1', 'archived');

        // The ONLY upstream call is the ownership read. Archiving is Vox Pop
        // policy — a write to Antiphony here would be rewriting protocol history.
        expect(getAntiphonyPost).toHaveBeenCalledTimes(1);
        expect(getAntiphonyPost).toHaveBeenCalledWith(
            expect.anything(),
            'p1',
            expect.objectContaining({ actingActor: 'u-1' }),
        );
    });

    // "The org owns it" (`specs/organizations.md` § 3, "Who controls an org prompt").
    it("lets an org admin archive a teammate's org prompt", async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue({
            ok: true,
            status: 200,
            data: fakePost({ authorId: 'u-teammate', viewer: { isAuthor: false, canReply: true } }),
        });
        vi.mocked(getOrgPromptOwnership).mockResolvedValue({ orgId: 'org-1', authorUid: 'u-teammate' });
        vi.spyOn(organizationService, 'getMemberRole').mockResolvedValue('admin');

        const res = await app().request('/api/v1/prompts/p1/status', patchInit({ status: 'archived' }));

        expect(res.status).toBe(200);
        expect(setPromptStatus).toHaveBeenCalledWith('p1', 'archived');
    });

    it("403s a plain member on a teammate's org prompt, and a former member", async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue({
            ok: true,
            status: 200,
            data: fakePost({ authorId: 'u-teammate', viewer: { isAuthor: false, canReply: true } }),
        });
        vi.mocked(getOrgPromptOwnership).mockResolvedValue({ orgId: 'org-1', authorUid: 'u-teammate' });
        const role = vi.spyOn(organizationService, 'getMemberRole').mockResolvedValue('member');

        expect((await app().request('/api/v1/prompts/p1/status', patchInit({ status: 'archived' }))).status).toBe(403);
        role.mockResolvedValue(null);
        expect((await app().request('/api/v1/prompts/p1/status', patchInit({ status: 'archived' }))).status).toBe(403);
        expect(setPromptStatus).not.toHaveBeenCalled();
    });

    it('re-activates an archived prompt', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue({ ok: true, status: 200, data: fakePost() });

        const res = await app().request('/api/v1/prompts/p1/status', patchInit({ status: 'live' }));

        expect(res.status).toBe(200);
        expect(setPromptStatus).toHaveBeenCalledWith('p1', 'live');
    });

    it('403s on a prompt the viewer does not own — otherwise anyone could archive anyone\'s prompt', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue({
            ok: true,
            status: 200,
            data: fakePost({ viewer: { isAuthor: false, canReply: true } }),
        });

        const res = await app().request('/api/v1/prompts/p1/status', patchInit({ status: 'archived' }));

        expect(res.status).toBe(403);
        expect(setPromptStatus).not.toHaveBeenCalled();
    });

    it('400s when the id names a reply, not a prompt', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue({
            ok: true,
            status: 200,
            data: fakePost({ kind: 'reply' }),
        });

        const res = await app().request('/api/v1/prompts/r1/status', patchInit({ status: 'archived' }));

        expect(res.status).toBe(400);
        expect(setPromptStatus).not.toHaveBeenCalled();
    });

    it('404s when the post does not exist (or the viewer may not see it)', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue({ ok: false, status: 404 });

        const res = await app().request('/api/v1/prompts/nope/status', patchInit({ status: 'archived' }));

        expect(res.status).toBe(404);
        expect(setPromptStatus).not.toHaveBeenCalled();
    });

    it('400s on a status outside the enum', async () => {
        const res = await app().request('/api/v1/prompts/p1/status', patchInit({ status: 'deleted' }));

        expect(res.status).toBe(400);
        expect(getAntiphonyPost).not.toHaveBeenCalled();
        expect(setPromptStatus).not.toHaveBeenCalled();
    });
});

/**
 * Archiving has to actually CLOSE the prompt, not just hide it from the owner's
 * dashboard — otherwise every link already shared keeps taking replies. These
 * cover the read side of that: the public reads drop archived prompts, the
 * owner's own list keeps them.
 */
describe('archived prompts are gone from the public reads', () => {
    it('404s the public single-prompt read for a non-author when archived', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue({
            ok: true,
            status: 200,
            data: fakePost({ viewer: { isAuthor: false, canReply: true } }),
        });
        vi.mocked(getPromptAppState).mockResolvedValue({ replyCount: 3, status: 'archived' });

        const res = await app().request('/api/v1/prompts/p1', { method: 'GET' });

        expect(res.status).toBe(404);
    });

    it('still serves the archived prompt to its author (it lives on in their dashboard)', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue({ ok: true, status: 200, data: fakePost() });
        vi.mocked(getPromptAppState).mockResolvedValue({ replyCount: 3, status: 'archived' });

        const res = await app().request('/api/v1/prompts/p1', getInit());

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.status).toBe('archived');
    });

    it('filters archived prompts out of the public by-author list', async () => {
        const live = fakePost();
        const archived = fakePost({ uri: 'at://author-1/dev.antiphony.audio.post/p2', cid: 'cid-p2' });
        vi.mocked(listAntiphonyPosts).mockResolvedValue({
            ok: true,
            status: 200,
            data: { items: [live, archived], nextCursor: null },
        });
        vi.mocked(getPromptAppStates).mockResolvedValue(
            new Map([
                ['p1', { replyCount: 0, status: 'live' as const }],
                ['p2', { replyCount: 0, status: 'archived' as const }],
            ]),
        );

        const res = await app().request('/api/v1/prompts/by-author/author-1', { method: 'GET' });

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.items).toHaveLength(1);
        expect(body.data.items[0].uri).toBe(live.uri);
    });

    it('KEEPS archived prompts in the owner\'s own list — the dashboard toggle needs them', async () => {
        const archived = fakePost();
        vi.mocked(listAntiphonyPosts).mockResolvedValue({
            ok: true,
            status: 200,
            data: { items: [archived], nextCursor: null },
        });
        vi.mocked(getPromptAppStates).mockResolvedValue(
            new Map([['p1', { replyCount: 0, status: 'archived' as const }]]),
        );

        const res = await app().request('/api/v1/prompts', getInit());

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.items).toHaveLength(1);
        expect(body.data.items[0].status).toBe('archived');
    });
});

/**
 * An operator's takedown (`/admin/content/:postId/visibility`) reads the same
 * as archiving from outside, but only the console can set or clear it.
 */
describe('prompts an operator hid are gone from the public reads', () => {
    it('404s the public single-prompt read for a non-author', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue({
            ok: true,
            status: 200,
            data: fakePost({ viewer: { isAuthor: false, canReply: true } }),
        });
        vi.mocked(getPromptAppState).mockResolvedValue({ replyCount: 3, status: 'live', moderationHidden: true });

        const res = await app().request('/api/v1/prompts/p1', { method: 'GET' });

        expect(res.status).toBe(404);
    });

    it('still serves it to its author', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue({ ok: true, status: 200, data: fakePost() });
        vi.mocked(getPromptAppState).mockResolvedValue({ replyCount: 3, status: 'live', moderationHidden: true });

        const res = await app().request('/api/v1/prompts/p1', getInit());

        expect(res.status).toBe(200);
    });

    it('filters it out of the public by-author list, leaving the wire shape alone', async () => {
        const live = fakePost();
        const hidden = fakePost({ uri: 'at://author-1/dev.antiphony.audio.post/p2', cid: 'cid-p2' });
        vi.mocked(listAntiphonyPosts).mockResolvedValue({
            ok: true,
            status: 200,
            data: { items: [live, hidden], nextCursor: null },
        });
        vi.mocked(getPromptAppStates).mockResolvedValue(
            new Map([
                ['p1', { replyCount: 0, status: 'live' as const }],
                ['p2', { replyCount: 0, status: 'live' as const, moderationHidden: true as const }],
            ]),
        );

        const res = await app().request('/api/v1/prompts/by-author/author-1', { method: 'GET' });

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.items).toHaveLength(1);
        expect(body.data.items[0].uri).toBe(live.uri);
        expect(body.data.items[0]).not.toHaveProperty('hidden');
    });
});

/**
 * Unlisted prompts (`docs/decisions/unlisted-prompts.md`): off the author's
 * public profile, still open to anyone with the link. The owner sets it; the
 * write never reaches Antiphony.
 */
describe('PATCH /api/v1/prompts/:postId/visibility', () => {
    const patchInit = (body: unknown) => ({
        method: 'PATCH' as const,
        headers: { 'content-type': 'application/json', ...asUser('u-1') },
        body: JSON.stringify(body),
    });
    /** A personal prompt of the caller's: its author is the caller. */
    const ownPrompt = (overrides: Parameters<typeof fakePost>[0] = {}) => fakePost({ authorId: 'u-1', ...overrides });

    it('401s without auth', async () => {
        const res = await app().request('/api/v1/prompts/p1/visibility', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ visibility: 'unlisted' }),
        });
        expect(res.status).toBe(401);
        expect(setPromptUnlisted).not.toHaveBeenCalled();
    });

    it("unlists the viewer's own prompt in app-state, never writing to Antiphony", async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue({ ok: true, status: 200, data: ownPrompt() });

        const res = await app().request('/api/v1/prompts/p1/visibility', patchInit({ visibility: 'unlisted' }));

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: { visibility: 'unlisted' } });
        expect(setPromptUnlisted).toHaveBeenCalledWith('p1', true);
        expect(getAntiphonyPost).toHaveBeenCalledTimes(1);
        expect(getAntiphonyPost).toHaveBeenCalledWith(
            expect.anything(),
            'p1',
            expect.objectContaining({ actingActor: 'u-1' }),
        );
    });

    it('lists it again', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue({ ok: true, status: 200, data: ownPrompt() });

        const res = await app().request('/api/v1/prompts/p1/visibility', patchInit({ visibility: 'public' }));

        expect(res.status).toBe(200);
        expect(setPromptUnlisted).toHaveBeenCalledWith('p1', false);
    });

    it('403s on a prompt the viewer does not own', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue({
            ok: true,
            status: 200,
            data: ownPrompt({ viewer: { isAuthor: false, canReply: true } }),
        });

        const res = await app().request('/api/v1/prompts/p1/visibility', patchInit({ visibility: 'unlisted' }));

        expect(res.status).toBe(403);
        expect(setPromptUnlisted).not.toHaveBeenCalled();
    });

    it('400s on a reply', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue({ ok: true, status: 200, data: ownPrompt({ kind: 'reply' }) });

        const res = await app().request('/api/v1/prompts/r1/visibility', patchInit({ visibility: 'unlisted' }));

        expect(res.status).toBe(400);
        expect(setPromptUnlisted).not.toHaveBeenCalled();
    });

    // An org prompt is a public record on the group host, listable there, so
    // the app refuses to promise "unlisted" for it.
    it('400s on a prompt the viewer authored under another identity (an org prompt)', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue({ ok: true, status: 200, data: ownPrompt({ authorId: 'did:plc:org' }) });

        const res = await app().request('/api/v1/prompts/p1/visibility', patchInit({ visibility: 'unlisted' }));

        expect(res.status).toBe(400);
        expect((await res.json()).error.message).toBe('Only a personal prompt can be unlisted');
        expect(setPromptUnlisted).not.toHaveBeenCalled();
    });

    describe('on an org prompt (`specs/organizations.md` § 3, "Unlisting org prompts")', () => {
        const teammatePrompt = () => ownPrompt({ authorId: 'u-teammate', viewer: { isAuthor: false, canReply: true } });

        it("400s while the org doesn't allow unlisting, even for the prompt's author", async () => {
            vi.mocked(getAntiphonyPost).mockResolvedValue({ ok: true, status: 200, data: ownPrompt() });
            vi.mocked(getOrgPromptOwnership).mockResolvedValue({ orgId: 'org-1', authorUid: 'u-1' });
            vi.spyOn(organizationService, 'getMemberRole').mockResolvedValue('member');
            vi.mocked(getOrgSettings).mockResolvedValue({ allowMemberUnlisting: false });

            const res = await app().request('/api/v1/prompts/p1/visibility', patchInit({ visibility: 'unlisted' }));

            expect(res.status).toBe(400);
            expect((await res.json()).error.message).toBe("This organization's prompts cannot be unlisted");
            expect(setPromptUnlisted).not.toHaveBeenCalled();
        });

        it('lets the author unlist it once the org allows it', async () => {
            vi.mocked(getAntiphonyPost).mockResolvedValue({ ok: true, status: 200, data: ownPrompt() });
            vi.mocked(getOrgPromptOwnership).mockResolvedValue({ orgId: 'org-1', authorUid: 'u-1' });
            vi.spyOn(organizationService, 'getMemberRole').mockResolvedValue('member');
            vi.mocked(getOrgSettings).mockResolvedValue({ allowMemberUnlisting: true });

            const res = await app().request('/api/v1/prompts/p1/visibility', patchInit({ visibility: 'unlisted' }));

            expect(res.status).toBe(200);
            expect(setPromptUnlisted).toHaveBeenCalledWith('p1', true);
        });

        it("lets an admin unlist a teammate's prompt once the org allows it", async () => {
            vi.mocked(getAntiphonyPost).mockResolvedValue({ ok: true, status: 200, data: teammatePrompt() });
            vi.mocked(getOrgPromptOwnership).mockResolvedValue({ orgId: 'org-1', authorUid: 'u-teammate' });
            vi.spyOn(organizationService, 'getMemberRole').mockResolvedValue('admin');
            vi.mocked(getOrgSettings).mockResolvedValue({ allowMemberUnlisting: true });

            const res = await app().request('/api/v1/prompts/p1/visibility', patchInit({ visibility: 'unlisted' }));

            expect(res.status).toBe(200);
            expect(organizationService.getMemberRole).toHaveBeenCalledWith('org-1', 'u-1');
            expect(setPromptUnlisted).toHaveBeenCalledWith('p1', true);
        });

        it("403s a plain member on a teammate's prompt", async () => {
            vi.mocked(getAntiphonyPost).mockResolvedValue({ ok: true, status: 200, data: teammatePrompt() });
            vi.mocked(getOrgPromptOwnership).mockResolvedValue({ orgId: 'org-1', authorUid: 'u-teammate' });
            vi.spyOn(organizationService, 'getMemberRole').mockResolvedValue('member');
            vi.mocked(getOrgSettings).mockResolvedValue({ allowMemberUnlisting: true });

            const res = await app().request('/api/v1/prompts/p1/visibility', patchInit({ visibility: 'unlisted' }));

            expect(res.status).toBe(403);
            expect(setPromptUnlisted).not.toHaveBeenCalled();
        });

        it('always lets it be listed again, whatever the setting', async () => {
            vi.mocked(getAntiphonyPost).mockResolvedValue({ ok: true, status: 200, data: teammatePrompt() });
            vi.mocked(getOrgPromptOwnership).mockResolvedValue({ orgId: 'org-1', authorUid: 'u-teammate' });
            vi.spyOn(organizationService, 'getMemberRole').mockResolvedValue('owner');
            vi.mocked(getOrgSettings).mockResolvedValue({ allowMemberUnlisting: false });

            const res = await app().request('/api/v1/prompts/p1/visibility', patchInit({ visibility: 'public' }));

            expect(res.status).toBe(200);
            expect(setPromptUnlisted).toHaveBeenCalledWith('p1', false);
        });
    });

    it('400s on a visibility outside the enum, before asking Antiphony', async () => {
        const res = await app().request('/api/v1/prompts/p1/visibility', patchInit({ visibility: 'private' }));

        expect(res.status).toBe(400);
        expect(getAntiphonyPost).not.toHaveBeenCalled();
        expect(setPromptUnlisted).not.toHaveBeenCalled();
    });
});

describe('unlisted prompts are off the public list, and open by link', () => {
    it('drops an unlisted prompt from the by-author list', async () => {
        const listed = fakePost();
        const unlisted = fakePost({ uri: 'at://author-1/dev.antiphony.audio.post/p2', cid: 'cid-p2' });
        vi.mocked(listAntiphonyPosts).mockResolvedValue({ ok: true, status: 200, data: { items: [listed, unlisted], nextCursor: null },
        });
        vi.mocked(getPromptAppStates).mockResolvedValue(
            new Map([['p2', { replyCount: 0, status: 'live' as const, unlisted: true as const }]]),
        );

        const body = await (await app().request('/api/v1/prompts/by-author/author-1', { method: 'GET' })).json();

        expect(body.data.items.map((i: { uri: string }) => i.uri)).toEqual([listed.uri]);
        expect(body.data.items[0].visibility).toBe('public');
    });

    // Its author's own session included: the author's full list is `GET /`.
    it('drops it for the author too', async () => {
        vi.mocked(listAntiphonyPosts).mockResolvedValue({ ok: true, status: 200, data: { items: [fakePost({ authorId: 'u-1' })], nextCursor: null },
        });
        vi.mocked(getPromptAppStates).mockResolvedValue(
            new Map([['p1', { replyCount: 0, status: 'live' as const, unlisted: true as const }]]),
        );

        const body = await (await app().request('/api/v1/prompts/by-author/u-1', getInit())).json();

        expect(body.data.items).toEqual([]);
    });

    it("keeps it in the owner's own list, marked unlisted", async () => {
        vi.mocked(listAntiphonyPosts).mockResolvedValue({ ok: true, status: 200, data: { items: [fakePost()], nextCursor: null } });
        vi.mocked(getPromptAppStates).mockResolvedValue(
            new Map([['p1', { replyCount: 0, status: 'live' as const, unlisted: true as const }]]),
        );

        const body = await (await app().request('/api/v1/prompts', getInit())).json();

        expect(body.data.items).toHaveLength(1);
        expect(body.data.items[0].visibility).toBe('unlisted');
    });

    it('serves it to an anonymous reader with the link, in the published shape, marked unlisted', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue({
            ok: true,
            status: 200,
            data: fakePost({ viewer: { isAuthor: false, canReply: false, replyDisabledReason: 'unauthenticated' } }),
        });
        vi.mocked(getPromptAppState).mockResolvedValue({ replyCount: 2, status: 'live', unlisted: true });

        const res = await app().request('/api/v1/prompts/p1', { method: 'GET' });

        expect(res.status).toBe(200);
        const data = (await res.json()).data;
        expect(PromptViewPublic.parse(data).visibility).toBe('unlisted');
    });

    it('marks a listed prompt public on the anonymous read', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue({ ok: true, status: 200, data: fakePost() });

        const data = (await (await app().request('/api/v1/prompts/p1', { method: 'GET' })).json()).data;

        expect(data.visibility).toBe('public');
    });
});
