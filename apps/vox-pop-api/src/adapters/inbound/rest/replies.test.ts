import { describe, it, expect, vi, beforeEach } from 'vitest';
import { asResponder, asUser } from '../../../testing/requests.js';
import {
    antiphonyError,
    antiphonyOk,
    antiphonyPage,
    composeWithoutAppState,
    makeAntiphonyPost,
    makeAntiphonyReply,
    makeProfile,
} from '../../../testing/factories.js';
import { postIdFromUri, type AntiphonyPostView } from '../../../lib/antiphony-post-view.js';
import type { ComposedReplyView } from '../../../lib/composed-reply-view.js';

/**
 * Tests for `POST /api/v1/replies` (user-auth create-reply). The orchestration
 * itself (`createReplyOrchestrated`) is unit-tested separately in
 * `reply-creation.test.ts` — these tests cover the route's own concerns:
 * auth, body validation, and idempotency wiring.
 */

vi.mock('../../../lib/reply-creation.js', () => ({
    createReplyOrchestrated: vi.fn(),
}));

vi.mock('../../../lib/antiphony-client.js', () => ({
    getAntiphonyPost: vi.fn(),
    listAntiphonyPosts: vi.fn(),
}));

// The composition (identity + enrichment merge) has its own unit test
// (`composed-reply-view.test.ts`); here we stub it to a passthrough so the feed
// route's own relay/paging concerns are isolated from the database.
vi.mock('../../../lib/composed-reply-view.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../lib/composed-reply-view.js')>();
    return { ...actual, composeRepliesForView: vi.fn() };
});

// App-action writers: the author-tier guard has its own unit test
// (`reply-ownership.test.ts`) and the enrichment binding its own
// (`adapters/outbound/postgres/reply-app-enrichment.test.ts`); here we stub both to isolate the
// route wiring (auth → guard → merge-write).
vi.mock('../../../lib/reply-ownership.js', () => ({ assertViewerOwnsThreadRoot: vi.fn() }));
// Pending-upload binding (F7 D pt.2). The staging/storage internals have their
// own coverage; here we isolate the route's wiring: resolve → orchestrate →
// consume, and consume ONLY after the write lands.
vi.mock('../../../lib/pending-uploads.js', () => ({
    resolvePendingEmbed: vi.fn(),
    consumePendingUpload: vi.fn(async () => undefined),
}));
vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    replyAppEnrichmentService: { update: vi.fn(async () => undefined), getForThread: vi.fn(async () => new Map()) },
    // Not an org prompt: the org half of the reply access check
    // (`lib/reply-access.ts`) finds nothing and falls through.
    getOrgPromptOwnership: vi.fn(async () => null),
    getOrgRemoteReply: vi.fn(async () => null),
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


const { app } = await import('../../../app.js');
const { createReplyOrchestrated } = await import('../../../lib/reply-creation.js');
const { resolvePendingEmbed, consumePendingUpload } = await import('../../../lib/pending-uploads.js');
const { getAntiphonyPost, listAntiphonyPosts } = await import('../../../lib/antiphony-client.js');
const { composeRepliesForView } = await import('../../../lib/composed-reply-view.js');
const { assertViewerOwnsThreadRoot } = await import('../../../lib/reply-ownership.js');
const { replyAppEnrichmentService, getOrgPromptOwnership } = await import('../../../lib/ports/bindings.js');
const { organizationService } = await import('../../../lib/ports/bindings-identity.js');
const { checkIdempotency, failIdempotency } = await import('../../../lib/idempotency.js');

const jsonInit = (body: unknown, extra: Record<string, string> = {}) => ({
    method: 'POST' as const,
    headers: {
        'content-type': 'application/json',
        ...asUser('u-1'),
        ...extra,
    },
    body: JSON.stringify(body),
});

beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(checkIdempotency).mockResolvedValue(null);
});

describe('POST /api/v1/replies — pendingUploadId (embed-redirect bind)', () => {
    const EMBED = {
        $type: 'dev.antiphony.embed.audio' as const,
        audio: {
            $type: 'blob' as const,
            ref: { $link: 'bafyreistaged' },
            mimeType: 'audio/webm',
            size: 4096,
        },
    };

    beforeEach(() => {
        vi.mocked(createReplyOrchestrated).mockResolvedValue({
            ok: true,
            status: 200,
            data: { postId: 'r1' },
        });
        vi.mocked(resolvePendingEmbed).mockResolvedValue({
            ok: true,
            embed: EMBED,
            storagePath: 'pending/pend_abc.webm',
        });
    });

    it('binds the staged audio as the viewer and embeds what Antiphony returned', async () => {
        const res = await app().request(
            '/api/v1/replies',
            jsonInit({ parentPostId: 'p1', pendingUploadId: 'pend_abc' }),
        );

        expect(res.status).toBe(200);

        // The staged bytes are uploaded AS THE NOW-AUTHENTICATED USER — that's
        // the whole point of deferring: the embed had no actor to upload under.
        expect(resolvePendingEmbed).toHaveBeenCalledWith(
            expect.anything(),
            { pendingUploadId: 'pend_abc', parentPostId: 'p1', actingActor: 'u-1' },
        );
        expect(createReplyOrchestrated).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ authorUid: 'u-1', parentPostId: 'p1', embed: EMBED }),
        );
    });

    it('consumes the staged upload only AFTER the reply write lands', async () => {
        await app().request(
            '/api/v1/replies',
            jsonInit({ parentPostId: 'p1', pendingUploadId: 'pend_abc' }),
        );

        expect(consumePendingUpload).toHaveBeenCalledWith('pend_abc', 'pending/pend_abc.webm');
    });

    it('does NOT consume the staged upload when the reply write fails (recording stays recoverable)', async () => {
        vi.mocked(createReplyOrchestrated).mockResolvedValue({
            ok: false,
            status: 403,
            errorBody: { success: false, error: { message: 'nope' }, requestId: 'r' },
        });

        const res = await app().request(
            '/api/v1/replies',
            jsonInit({ parentPostId: 'p1', pendingUploadId: 'pend_abc' }),
        );

        expect(res.status).toBe(403);
        // The user can retry within the TTL rather than losing what they said.
        expect(consumePendingUpload).not.toHaveBeenCalled();
    });

    it('relays a missing/expired/mismatched pending as a 404, without writing a reply', async () => {
        vi.mocked(resolvePendingEmbed).mockResolvedValue({
            ok: false,
            status: 404,
            message: 'Pending upload not found, expired, or does not match this prompt',
        });

        const res = await app().request(
            '/api/v1/replies',
            jsonInit({ parentPostId: 'p1', pendingUploadId: 'stale' }),
        );

        expect(res.status).toBe(404);
        expect(createReplyOrchestrated).not.toHaveBeenCalled();
    });

    it('400s when both audio sources are supplied (ambiguous)', async () => {
        const res = await app().request(
            '/api/v1/replies',
            jsonInit({ parentPostId: 'p1', embed: EMBED, pendingUploadId: 'pend_abc' }),
        );

        expect(res.status).toBe(400);
        expect(resolvePendingEmbed).not.toHaveBeenCalled();
        expect(createReplyOrchestrated).not.toHaveBeenCalled();
    });
});

describe('POST /api/v1/replies', () => {
    it('401s without auth', async () => {
        const res = await app().request('/api/v1/replies', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ parentPostId: 'p1', text: 'hi' }),
        });
        expect(res.status).toBe(401);
        expect(createReplyOrchestrated).not.toHaveBeenCalled();
    });

    it('creates a reply: passes the acting actor + parentPostId through to the orchestration', async () => {
        vi.mocked(createReplyOrchestrated).mockResolvedValue({ ok: true, status: 200, data: { postId: 'r1' } });

        const res = await app().request('/api/v1/replies', jsonInit({ parentPostId: 'p1', text: 'my answer' }));

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body).toEqual({ success: true, data: { postId: 'r1' } });

        expect(createReplyOrchestrated).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ authorUid: 'u-1', parentPostId: 'p1', text: 'my answer' }),
        );
    });

    it('400s when neither text nor embed is present', async () => {
        const res = await app().request('/api/v1/replies', jsonInit({ parentPostId: 'p1', text: '' }));
        expect(res.status).toBe(400);
        expect(createReplyOrchestrated).not.toHaveBeenCalled();
    });

    it('400s when parentPostId is missing', async () => {
        const res = await app().request('/api/v1/replies', jsonInit({ text: 'hi' }));
        expect(res.status).toBe(400);
        expect(createReplyOrchestrated).not.toHaveBeenCalled();
    });

    it('relays a 403 gating rejection verbatim and clears the idempotency key', async () => {
        vi.mocked(createReplyOrchestrated).mockResolvedValue({
            ok: false,
            status: 403,
            errorBody: { success: false, error: { message: 'Only the thread participants can reply here' }, requestId: 'r' },
        });

        const res = await app().request('/api/v1/replies', jsonInit({ parentPostId: 'r1', text: 'hi' }));

        expect(res.status).toBe(403);
        const body = await res.json();
        expect(body.error.message).toBe('Only the thread participants can reply here');
        expect(failIdempotency).toHaveBeenCalled();
    });

    it('relays a 404 when the parent is missing', async () => {
        vi.mocked(createReplyOrchestrated).mockResolvedValue({
            ok: false,
            status: 404,
            errorBody: { success: false, error: { message: 'Post not found' }, requestId: 'r' },
        });

        const res = await app().request('/api/v1/replies', jsonInit({ parentPostId: 'missing', text: 'hi' }));
        expect(res.status).toBe(404);
    });
});

describe('GET /api/v1/replies/feed', () => {
    // The feed filters on fields composition adds (`status`, `isRead`), so the
    // composer stub below merges each reply's app state from this map onto the
    // upstream post, as the real composer merges enrichment rows.
    const appState = new Map<string, { status?: 'live' | 'archived'; isRead?: boolean }>();
    beforeEach(() => appState.clear());

    const mkReply = (
        id: string,
        opts: {
            rootId?: string;
            status?: 'live' | 'archived';
            isRead?: boolean;
            createdAt?: string;
        } = {},
    ) => {
        appState.set(id, { status: opts.status, isRead: opts.isRead });
        const root = {
            uri: `at://did:web:voxpop.audio/dev.antiphony.audio.post/${opts.rootId ?? 'p1'}`,
            cid: `cid-${opts.rootId ?? 'p1'}`,
        };
        return makeAntiphonyReply({
            id,
            uri: `at://did:web:voxpop.audio/dev.antiphony.audio.post/${id}`,
            authorId: 'responder',
            record: { text: '', createdAt: opts.createdAt ?? '2026-07-05T00:00:00.000Z', reply: { root, parent: root } },
        });
    };
    const inboxReply = mkReply('r1');

    const composeWithAppState = async (posts: AntiphonyPostView[]) =>
        (await composeWithoutAppState(posts)).map((view) => {
            const state = appState.get(postIdFromUri(view.uri));
            return { ...view, status: state?.status ?? view.status, isRead: state?.isRead ?? view.isRead };
        });

    /** Mock one upstream page and the composer. */
    const mockPage = (items: AntiphonyPostView[], nextCursor: string | null) => {
        vi.mocked(listAntiphonyPosts).mockResolvedValue(antiphonyPage(items, nextCursor));
        vi.mocked(composeRepliesForView).mockImplementation(composeWithAppState);
    };
    const uris = (body: { data: { items: { uri: string }[] } }) => body.data.items.map((i) => i.uri);

    it('401s without auth', async () => {
        const res = await app().request('/api/v1/replies/feed');
        expect(res.status).toBe(401);
        expect(listAntiphonyPosts).not.toHaveBeenCalled();
    });

    it('403s a responder — this is a creator inbox, and the tier may not read one', async () => {
        // The named case from the pre-launch audit. A responder session is
        // minted by phone OTP alone, lives 12 hours, and cannot be revoked; a
        // creator who linked their number was fully readable by whoever
        // received SMS for it. The refusal must happen before the upstream
        // call, so the assertion on `listAntiphonyPosts` is half the test.
        const res = await app().request('/api/v1/replies/feed', { headers: asResponder('u-1') });

        expect(res.status).toBe(403);
        expect(await res.json()).toMatchObject({
            success: false,
            error: { code: 'audience_not_permitted' },
        });
        expect(listAntiphonyPosts).not.toHaveBeenCalled();
    });

    it("queries Antiphony listPosts with rootAuthor=<viewer> and composes the viewer's inbox", async () => {
        mockPage([inboxReply], null);

        const res = await app().request('/api/v1/replies/feed?limit=25', {
            headers: asUser('u-1'),
        });

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.items).toHaveLength(1);
        expect(body.data.items[0].uri).toContain('/r1');

        // rootAuthor is the authenticated viewer (u-1); app-layer filters are
        // NOT forwarded to Antiphony.
        expect(listAntiphonyPosts).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ rootAuthor: 'u-1', limit: 25 }),
            expect.objectContaining({ actingActor: 'u-1' }),
        );
        // Every reply in the feed is the viewer's own thread root ⇒ owner-tier.
        expect(composeRepliesForView).toHaveBeenCalledWith([inboxReply], { isRootAuthor: true, viewerUid: 'u-1' });
    });

    it('relays an Antiphony upstream error', async () => {
        vi.mocked(listAntiphonyPosts).mockResolvedValue({
            ok: false,
            status: 502,
            errorBody: { success: false, error: { message: 'Upstream service unavailable' }, requestId: 'r' },
        });

        const res = await app().request('/api/v1/replies/feed', {
            headers: asUser('u-1'),
        });
        expect(res.status).toBe(502);
    });

    // --- App-layer filters (regression coverage for F7 H #732: the feed silently
    //     dropped every filter, so archived replies showed in the live inbox). ---

    it('excludes archived replies from the default (live) inbox', async () => {
        mockPage([mkReply('r1', { status: 'live' }), mkReply('r2', { status: 'archived' })], null);
        const res = await app().request('/api/v1/replies/feed?limit=20', { headers: asUser('u-1') });
        expect(res.status).toBe(200);
        expect(uris(await res.json())).toEqual([expect.stringContaining('/r1')]);
    });

    it('status=archived returns only archived replies', async () => {
        mockPage([mkReply('r1', { status: 'live' }), mkReply('r2', { status: 'archived' })], null);
        const res = await app().request('/api/v1/replies/feed?limit=20&status=archived', {
            headers: asUser('u-1'),
        });
        expect(uris(await res.json())).toEqual([expect.stringContaining('/r2')]);
    });

    it('readStatus=unread excludes read replies', async () => {
        mockPage([mkReply('r1', { isRead: false }), mkReply('r2', { isRead: true })], null);
        const res = await app().request('/api/v1/replies/feed?limit=20&readStatus=unread', {
            headers: asUser('u-1'),
        });
        expect(uris(await res.json())).toEqual([expect.stringContaining('/r1')]);
    });

    it('promptId scopes to the thread ROOT, not the direct parent', async () => {
        mockPage([mkReply('r1', { rootId: 'p1' }), mkReply('r2', { rootId: 'p2' })], null);
        const res = await app().request('/api/v1/replies/feed?limit=20&promptId=p2', {
            headers: asUser('u-1'),
        });
        expect(uris(await res.json())).toEqual([expect.stringContaining('/r2')]);
    });

    it('date bounds filter on createdAt', async () => {
        // Strings, NOT Date objects — this is the real wire shape (the client
        // JSON.parses and never runs the schema transform). A Date fixture here
        // would mask the `.getTime()`-on-a-string crash the predicate must survive.
        mockPage(
            [
                mkReply('r1', { createdAt: '2026-01-01T00:00:00.000Z' }),
                mkReply('r2', { createdAt: '2026-03-01T00:00:00.000Z' }),
            ],
            null,
        );
        const res = await app().request('/api/v1/replies/feed?limit=20&dateFrom=2026-02-01T00:00:00.000Z', {
            headers: asUser('u-1'),
        });
        expect(uris(await res.json())).toEqual([expect.stringContaining('/r2')]);
    });

    it('treats an empty-string date as absent (no 400)', async () => {
        mockPage([mkReply('r1')], null);
        const res = await app().request('/api/v1/replies/feed?limit=20&dateFrom=&dateTo=', {
            headers: asUser('u-1'),
        });
        expect(res.status).toBe(200);
        expect(uris(await res.json())).toEqual([expect.stringContaining('/r1')]);
    });

    it('back-fills across upstream pages until it has enough matches, then reports exhaustion', async () => {
        // Page 1: 20 archived (0 match the default live filter), more upstream.
        // Page 2: 1 live match, upstream exhausted.
        const page1 = Array.from({ length: 20 }, (_, i) => mkReply(`a${i}`, { status: 'archived' }));
        vi.mocked(listAntiphonyPosts)
            .mockResolvedValueOnce(antiphonyPage(page1, 'c1'))
            .mockResolvedValueOnce(antiphonyPage([mkReply('live1', { status: 'live' })], null));
        vi.mocked(composeRepliesForView).mockImplementation(composeWithAppState);

        const res = await app().request('/api/v1/replies/feed?limit=20', { headers: asUser('u-1') });
        const body = await res.json();

        expect(uris(body)).toEqual([expect.stringContaining('/live1')]);
        expect(body.data.nextCursor).toBeNull(); // upstream exhausted ⇒ null
        expect(listAntiphonyPosts).toHaveBeenCalledTimes(2);
        // Second page resumes from the first page's cursor.
        expect(listAntiphonyPosts).toHaveBeenNthCalledWith(
            2,
            expect.anything(),
            { rootAuthor: 'u-1', limit: 20, cursor: 'c1' },
            expect.objectContaining({ actingActor: 'u-1' }),
        );
    });

    it('stops at the page cap and returns a non-null cursor when matches remain unfound', async () => {
        // Every page is all-archived with more upstream ⇒ the live filter never
        // fills, the 5-page cap trips, and we hand the client a cursor to continue.
        const archivedPage = Array.from({ length: 20 }, (_, i) => mkReply(`a${i}`, { status: 'archived' }));
        mockPage(archivedPage, 'more');

        const res = await app().request('/api/v1/replies/feed?limit=5', { headers: asUser('u-1') });
        const body = await res.json();

        expect(body.data.items).toHaveLength(0);
        expect(body.data.nextCursor).not.toBeNull(); // NOT exhausted — cap tripped
        expect(listAntiphonyPosts).toHaveBeenCalledTimes(5); // MAX_FEED_UPSTREAM_PAGES
    });
});

describe('GET /api/v1/replies/:replyId', () => {
    const rootPrompt = makeAntiphonyPost({
        uri: 'at://did:web:voxpop.audio/dev.antiphony.audio.post/p1',
        authorId: 'owner',
        record: { text: '', createdAt: '2026-07-05T00:00:00.000Z' },
    });
    const reply = makeAntiphonyReply({
        uri: 'at://did:web:voxpop.audio/dev.antiphony.audio.post/r1',
        authorId: 'responder',
        record: {
            text: '',
            createdAt: '2026-07-05T00:00:00.000Z',
            reply: {
                root: { uri: 'at://did:web:voxpop.audio/dev.antiphony.audio.post/p1', cid: 'cid-p1' },
                parent: { uri: 'at://did:web:voxpop.audio/dev.antiphony.audio.post/p1', cid: 'cid-p1' },
            },
        },
    });

    it('401s without auth', async () => {
        const res = await app().request('/api/v1/replies/r1');
        expect(res.status).toBe(401);
        expect(getAntiphonyPost).not.toHaveBeenCalled();
    });

    it('resolves the thread root and composes owner-tier when the viewer owns the prompt', async () => {
        // Two reads: the target reply (r1), then its thread root (p1).
        vi.mocked(getAntiphonyPost).mockImplementation(async (_c, id) => {
            if (id === 'r1') return antiphonyOk(reply);
            if (id === 'p1') return antiphonyOk(rootPrompt);
            return antiphonyError(404);
        });
        vi.mocked(composeRepliesForView).mockImplementation(composeWithoutAppState);

        const res = await app().request('/api/v1/replies/r1', { headers: asUser('u-1') });

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.uri).toContain('/r1');
        expect(getAntiphonyPost).toHaveBeenCalledWith(
            expect.anything(), 'r1', expect.objectContaining({ actingActor: 'u-1' }),
        );
        expect(getAntiphonyPost).toHaveBeenCalledWith(
            expect.anything(), 'p1', expect.objectContaining({ actingActor: 'u-1' }),
        );
        // Root's viewer.isAuthor === true ⇒ owner-tier composition.
        expect(composeRepliesForView).toHaveBeenCalledWith([reply], { isRootAuthor: true, viewerUid: 'u-1' });
    });

    it('404s for a viewer who neither owns the prompt nor recorded the reply', async () => {
        // Antiphony answers the BFF's tenant read for any reply in a
        // `managing-app` space, so a 200 from upstream is not permission. The
        // "stripped" view this used to return still carried the playback URL
        // and transcript.
        const foreignRoot = { ...rootPrompt, viewer: { isAuthor: false, canReply: true } };
        const foreignReply = { ...reply, viewer: { isAuthor: false, canReply: true } };
        vi.mocked(getAntiphonyPost).mockImplementation(async (_c, id) => {
            if (id === 'r1') return antiphonyOk(foreignReply);
            return antiphonyOk(foreignRoot);
        });

        const res = await app().request('/api/v1/replies/r1', { headers: asUser('u-1') });

        expect(res.status).toBe(404);
        const body = await res.json();
        expect(body.success).toBe(false);
        expect(composeRepliesForView).not.toHaveBeenCalled();
    });

    it("lets a member of the prompt's org read it, as the non-owner view", async () => {
        // `specs/organizations.md` § 3: every member hears every org prompt's replies.
        const foreignRoot = { ...rootPrompt, viewer: { isAuthor: false, canReply: true } };
        const foreignReply = { ...reply, viewer: { isAuthor: false, canReply: true } };
        vi.mocked(getAntiphonyPost).mockImplementation(async (_c, id) => {
            if (id === 'r1') return antiphonyOk(foreignReply);
            return antiphonyOk(foreignRoot);
        });
        vi.mocked(getOrgPromptOwnership).mockResolvedValue({ orgId: 'org-1', authorUid: 'u-recorder' });
        vi.spyOn(organizationService, 'getMemberRole').mockResolvedValue('member');
        vi.mocked(composeRepliesForView).mockImplementation(composeWithoutAppState);

        const res = await app().request('/api/v1/replies/r1', { headers: asUser('u-1') });

        expect(res.status).toBe(200);
        expect(getOrgPromptOwnership).toHaveBeenCalledWith('p1');
        expect(organizationService.getMemberRole).toHaveBeenCalledWith('org-1', 'u-1');
        expect(composeRepliesForView).toHaveBeenCalledWith([foreignReply], { isRootAuthor: false, viewerUid: 'u-1' });
    });

    it("404s someone who has left the prompt's org", async () => {
        const foreignRoot = { ...rootPrompt, viewer: { isAuthor: false, canReply: true } };
        const foreignReply = { ...reply, viewer: { isAuthor: false, canReply: true } };
        vi.mocked(getAntiphonyPost).mockImplementation(async (_c, id) => {
            if (id === 'r1') return antiphonyOk(foreignReply);
            return antiphonyOk(foreignRoot);
        });
        vi.mocked(getOrgPromptOwnership).mockResolvedValue({ orgId: 'org-1', authorUid: 'u-recorder' });
        vi.spyOn(organizationService, 'getMemberRole').mockResolvedValue(null);

        const res = await app().request('/api/v1/replies/r1', { headers: asUser('u-1') });

        expect(res.status).toBe(404);
        expect(composeRepliesForView).not.toHaveBeenCalled();
    });

    it('404s the same way when the reply carries no viewer state at all', async () => {
        const foreignRoot = { ...rootPrompt, viewer: { isAuthor: false, canReply: true } };
        const { viewer: _viewer, ...replyWithoutViewer } = reply;
        vi.mocked(getAntiphonyPost).mockImplementation(async (_c, id) => {
            if (id === 'r1') return antiphonyOk(replyWithoutViewer as AntiphonyPostView);
            return antiphonyOk(foreignRoot);
        });

        const res = await app().request('/api/v1/replies/r1', { headers: asUser('u-1') });

        expect(res.status).toBe(404);
        expect(composeRepliesForView).not.toHaveBeenCalled();
    });

    it('lets the replier read their own reply, as the non-owner view', async () => {
        const foreignRoot = { ...rootPrompt, viewer: { isAuthor: false, canReply: true } };
        const ownReply = { ...reply, viewer: { isAuthor: true, canReply: true } };
        vi.mocked(getAntiphonyPost).mockImplementation(async (_c, id) => {
            if (id === 'r1') return antiphonyOk(ownReply);
            return antiphonyOk(foreignRoot);
        });
        vi.mocked(composeRepliesForView).mockImplementation(composeWithoutAppState);

        const res = await app().request('/api/v1/replies/r1', { headers: asUser('u-1') });

        expect(res.status).toBe(200);
        expect(composeRepliesForView).toHaveBeenCalledWith([ownReply], { isRootAuthor: false, viewerUid: 'u-1' });
    });

    it('does NOT grant owner-tier from a reply whose root resolves to itself (malformed self-root)', async () => {
        // A reply that (malformed) points at itself as the thread root, where
        // the viewer IS the replier. `viewer.isAuthor: true` here means "viewer
        // is the replier" — it must NOT be read as thread-root ownership.
        const selfRootReply = {
            ...reply,
            viewer: { isAuthor: true, canReply: true },
            record: {
                ...reply.record,
                reply: {
                    root: { uri: reply.uri, cid: 'cid-r1' },
                    parent: { uri: reply.uri, cid: 'cid-r1' },
                },
            },
        };
        vi.mocked(getAntiphonyPost).mockResolvedValue(antiphonyOk(selfRootReply));
        vi.mocked(composeRepliesForView).mockImplementation(composeWithoutAppState);

        const res = await app().request('/api/v1/replies/r1', { headers: asUser('u-1') });

        expect(res.status).toBe(200);
        // Only the target is fetched (rootId === replyId → no second read), and
        // the composed view is NON-owner despite the replier's isAuthor.
        expect(getAntiphonyPost).toHaveBeenCalledTimes(1);
        expect(composeRepliesForView).toHaveBeenCalledWith([selfRootReply], { isRootAuthor: false, viewerUid: 'u-1' });
    });

    it('404s when Antiphony cannot see the reply (client maps to null)', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue({
            ok: false,
            status: 404,
            errorBody: { success: false, error: { message: 'Post not found' }, requestId: 'r' },
        });

        const res = await app().request('/api/v1/replies/gone', { headers: asUser('u-1') });
        expect(res.status).toBe(404);
        expect(composeRepliesForView).not.toHaveBeenCalled();
    });
});

describe('reply app-action writers (notes / status / read)', () => {
    const owns = () => vi.mocked(assertViewerOwnsThreadRoot).mockResolvedValue({ ok: true });

    it('401s the writers without auth (no ownership check, no write)', async () => {
        const res = await app().request('/api/v1/replies/r1/notes', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ notes: 'x' }),
        });
        expect(res.status).toBe(401);
        expect(assertViewerOwnsThreadRoot).not.toHaveBeenCalled();
        expect(replyAppEnrichmentService.update).not.toHaveBeenCalled();
    });

    it('PATCH /:postId/notes → guards then merge-writes notes', async () => {
        owns();
        const res = await app().request('/api/v1/replies/r1/notes', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json', ...asUser('u-1') },
            body: JSON.stringify({ notes: 'regular caller' }),
        });
        expect(res.status).toBe(200);
        expect(assertViewerOwnsThreadRoot).toHaveBeenCalledWith(expect.anything(), 'r1', 'u-1');
        expect(replyAppEnrichmentService.update).toHaveBeenCalledWith('r1', { notes: 'regular caller' });
    });

    it('PATCH /:postId/status → merge-writes the inbox triage status', async () => {
        owns();
        const res = await app().request('/api/v1/replies/r1/status', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json', ...asUser('u-1') },
            body: JSON.stringify({ status: 'archived' }),
        });
        expect(res.status).toBe(200);
        expect(replyAppEnrichmentService.update).toHaveBeenCalledWith('r1', { status: 'archived' });
    });

    it('POST /:postId/read → sets readAt', async () => {
        owns();
        const res = await app().request('/api/v1/replies/r1/read', {
            method: 'POST',
            headers: asUser('u-1'),
        });
        expect(res.status).toBe(200);
        expect(replyAppEnrichmentService.update).toHaveBeenCalledWith('r1', { readAt: expect.any(Date) });
    });

    it('DELETE /:postId/read → clears readAt with the port’s null signal', async () => {
        // `null`, not `undefined`: undefined would be dropped by the merge-write
        // and leave the reply read, which is the exact one-way door this undoes.
        owns();
        const res = await app().request('/api/v1/replies/r1/read', {
            method: 'DELETE',
            headers: asUser('u-1'),
        });
        expect(res.status).toBe(200);
        expect(replyAppEnrichmentService.update).toHaveBeenCalledWith('r1', { readAt: null });
    });

    it('403s DELETE /:postId/read for a non-owner and does NOT write', async () => {
        // The replier authored the reply but the RECIPIENT owns read-state, so
        // the undo needs the same author-tier guard as the mark-read it reverses.
        vi.mocked(assertViewerOwnsThreadRoot).mockResolvedValue({
            ok: false,
            status: 403,
            errorBody: { success: false, error: { message: 'Only the prompt owner can modify this reply' }, requestId: 'r' },
        });
        const res = await app().request('/api/v1/replies/r1/read', {
            method: 'DELETE',
            headers: asUser('u-1'),
        });
        expect(res.status).toBe(403);
        expect(replyAppEnrichmentService.update).not.toHaveBeenCalled();
    });

    it('401s DELETE /:postId/read without auth', async () => {
        const res = await app().request('/api/v1/replies/r1/read', { method: 'DELETE' });
        expect(res.status).toBe(401);
        expect(assertViewerOwnsThreadRoot).not.toHaveBeenCalled();
        expect(replyAppEnrichmentService.update).not.toHaveBeenCalled();
    });

    it('403s a non-owner and does NOT write', async () => {
        vi.mocked(assertViewerOwnsThreadRoot).mockResolvedValue({
            ok: false,
            status: 403,
            errorBody: { success: false, error: { message: 'Only the prompt owner can modify this reply' }, requestId: 'r' },
        });
        const res = await app().request('/api/v1/replies/r1/status', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json', ...asUser('u-1') },
            body: JSON.stringify({ status: 'archived' }),
        });
        expect(res.status).toBe(403);
        expect(replyAppEnrichmentService.update).not.toHaveBeenCalled();
    });

    it('400s an invalid status without checking ownership', async () => {
        owns();
        const res = await app().request('/api/v1/replies/r1/status', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json', ...asUser('u-1') },
            body: JSON.stringify({ status: 'deleted' }),
        });
        expect(res.status).toBe(400);
        expect(assertViewerOwnsThreadRoot).not.toHaveBeenCalled();
        expect(replyAppEnrichmentService.update).not.toHaveBeenCalled();
    });
});

/**
 * GET /api/v1/replies/search (F7 H) — a bounded SCAN over the viewer's inbox,
 * not an index. `composeRepliesForView` is stubbed to a passthrough everywhere
 * else in this file; search actually depends on what composition produces
 * (`transcription`, `isRead`, `status`), so these tests drive it explicitly.
 */
describe('GET /api/v1/replies/search', () => {
    const mkReply = (
        id: string,
        over: { transcription?: string; isRead?: boolean; status?: 'live' | 'archived'; createdAt?: string; rootId?: string } = {},
    ): ComposedReplyView => ({
        ...makeAntiphonyReply({
            id,
            uri: `at://did:web:voxpop.audio/dev.antiphony.audio.post/${id}`,
            authorId: 'responder',
            record: {
                text: '',
                createdAt: over.createdAt ?? '2026-07-05T00:00:00.000Z',
                reply: {
                    root: {
                        uri: `at://did:web:voxpop.audio/dev.antiphony.audio.post/${over.rootId ?? 'p1'}`,
                        cid: 'cid-p1',
                    },
                    parent: { uri: 'at://did:web:voxpop.audio/dev.antiphony.audio.post/p1', cid: 'cid-p1' },
                },
            },
        }),
        author: makeProfile({ id: 'responder' }),
        transcription: over.transcription,
        isRead: over.isRead ?? false,
        status: over.status ?? 'live',
    });

    /** Feed the composer's output straight through as the search corpus. */
    const corpus = (...replies: ComposedReplyView[]) => {
        vi.mocked(listAntiphonyPosts).mockResolvedValue(antiphonyPage(replies));
        vi.mocked(composeRepliesForView).mockResolvedValue(replies);
    };

    const search = (qs: string) => app().request(`/api/v1/replies/search?${qs}`, { headers: asUser('owner') });

    it('401s without auth', async () => {
        const res = await app().request('/api/v1/replies/search?q=hello');
        expect(res.status).toBe(401);
        expect(listAntiphonyPosts).not.toHaveBeenCalled();
    });

    it('400s on a one-character query — below the useful-match threshold', async () => {
        const res = await search('q=a');
        expect(res.status).toBe(400);
        expect(listAntiphonyPosts).not.toHaveBeenCalled();
    });

    it('matches the transcript case-insensitively, scoped to the viewer as thread-root author', async () => {
        corpus(mkReply('r1', { transcription: 'I LOVE the new mic' }), mkReply('r2', { transcription: 'nope' }));

        const res = await search('q=love');

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.query).toBe('love');
        expect(body.data.items).toHaveLength(1);
        expect(body.data.items[0].cid).toBe('cid-r1');

        // rootAuthor = the viewer is what makes the transcript visible at all —
        // it's owner-tier enrichment, withheld from anyone but the prompt's author.
        expect(listAntiphonyPosts).toHaveBeenCalledWith(
            expect.anything(),
            { rootAuthor: 'owner', limit: 100 },
            expect.objectContaining({ actingActor: 'owner' }),
        );
    });

    it('drops replies with no transcript at all (nothing to match against)', async () => {
        corpus(mkReply('r1'), mkReply('r2', { transcription: 'hello there' }));

        const body = await (await search('q=hello')).json();

        expect(body.data.items).toHaveLength(1);
        expect(body.data.items[0].cid).toBe('cid-r2');
    });

    it("defaults to live replies only — an archived reply is not in the viewer's inbox", async () => {
        corpus(
            mkReply('r1', { transcription: 'hello', status: 'archived' }),
            mkReply('r2', { transcription: 'hello' }),
        );

        const body = await (await search('q=hello')).json();

        expect(body.data.items).toHaveLength(1);
        expect(body.data.items[0].cid).toBe('cid-r2');
    });

    it('status=all returns archived and live together', async () => {
        corpus(
            mkReply('r1', { transcription: 'hello', status: 'archived' }),
            mkReply('r2', { transcription: 'hello' }),
        );

        const body = await (await search('q=hello&status=all')).json();

        expect(body.data.items).toHaveLength(2);
    });

    it('filters by read-state', async () => {
        corpus(
            mkReply('r1', { transcription: 'hello', isRead: true }),
            mkReply('r2', { transcription: 'hello', isRead: false }),
        );

        const body = await (await search('q=hello&readStatus=unread')).json();

        expect(body.data.items).toHaveLength(1);
        expect(body.data.items[0].cid).toBe('cid-r2');
    });

    // A reply's prompt is its THREAD ROOT, not its direct parent — a
    // reply-to-a-reply still belongs to the prompt that started the thread.
    it('scopes to a prompt by thread root, not by direct parent', async () => {
        corpus(
            mkReply('r1', { transcription: 'hello', rootId: 'p1' }),
            mkReply('r2', { transcription: 'hello', rootId: 'p2' }),
        );

        const body = await (await search('q=hello&promptId=p2')).json();

        expect(body.data.items).toHaveLength(1);
        expect(body.data.items[0].cid).toBe('cid-r2');
    });

    it('filters by an inclusive date range', async () => {
        corpus(
            mkReply('r1', { transcription: 'hello', createdAt: '2026-07-01T00:00:00.000Z' }),
            mkReply('r2', { transcription: 'hello', createdAt: '2026-07-10T00:00:00.000Z' }),
        );

        const body = await (
            await search('q=hello&dateFrom=2026-07-05T00:00:00.000Z')
        ).json();

        expect(body.data.items).toHaveLength(1);
        expect(body.data.items[0].cid).toBe('cid-r2');
    });

    // An empty bound is an ABSENT bound. A UI that clears its date picker sends
    // `dateFrom=`, and a strict `Date.parse('')` check would turn "I removed my
    // filter" into a 400. (Gemini review, #732.)
    it('treats an empty date bound as no bound, not as a malformed one', async () => {
        corpus(mkReply('r1', { transcription: 'hello' }));

        const res = await search('q=hello&dateFrom=&dateTo=');

        expect(res.status).toBe(200);
        expect((await res.json()).data.items).toHaveLength(1);
    });

    it('still 400s a genuinely malformed date', async () => {
        const res = await search('q=hello&dateFrom=not-a-date');

        expect(res.status).toBe(400);
        expect(listAntiphonyPosts).not.toHaveBeenCalled();
    });

    it('relays an Antiphony failure rather than reporting an empty result set', async () => {
        // "No matches" and "the search never ran" must not look the same — an
        // empty 200 here would read as "you have nothing like that".
        vi.mocked(listAntiphonyPosts).mockResolvedValue({
            ok: false,
            status: 503,
            errorBody: { success: false, error: { message: 'Antiphony client not configured' }, requestId: 'r' },
        });

        const res = await search('q=hello');

        expect(res.status).toBe(503);
    });
});
