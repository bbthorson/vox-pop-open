import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Tests for `GET /api/v1/replies/{postId}/download`.
 *
 * The pieces underneath have their own coverage — the author-tier guard
 * (`reply-ownership.test.ts`), the filename slug (`@vox-pop/shared`'s
 * `audio-filename.test.ts`), and the `Content-Disposition` sanitiser (in
 * `functions/`). What is only testable here is the route's own contract:
 * ownership, the no-audio case, how the filename is composed from three
 * different sources, and — the part that matters most — that a rendition
 * service which is missing or failing degrades to the raw blob instead of
 * handing the creator a link that breaks after they click it.
 */

vi.mock('../../../lib/reply-ownership.js', () => ({
    assertViewerOwnsThreadRoot: vi.fn(),
    loadOwnedThreadContext: vi.fn(),
}));
vi.mock('../../../lib/reply-identity.js', () => ({ resolveReplierIdentities: vi.fn() }));
vi.mock('../../../lib/audio-rendition.js', async (importOriginal) => {
    // Keep the real URL builder (its shape is part of what we're asserting);
    // stub only the network probe.
    const actual = await importOriginal<typeof import('../../../lib/audio-rendition.js')>();
    return { ...actual, isRenditionReady: vi.fn() };
});

vi.mock('../../../lib/antiphony-client.js', () => ({ callAntiphonyJson: vi.fn() }));
vi.mock('../../../lib/reply-creation.js', () => ({ createReplyOrchestrated: vi.fn() }));
vi.mock('../../../lib/pending-uploads.js', () => ({
    resolvePendingEmbed: vi.fn(),
    consumePendingUpload: vi.fn(async () => undefined),
}));
vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    replyAppEnrichmentService: { update: vi.fn(async () => undefined), getForThread: vi.fn(async () => new Map()) },
}));
vi.mock('../../../lib/auth/session-verifier.js', () => ({ sessionVerifier: { verifyToken: vi.fn() } }));
vi.mock('../../../lib/firebase-admin.js', () => ({
    getAdminDb: () => ({ collection: () => ({ doc: () => ({}) }) }),
    getAdmin: () => ({}),
    getAdminAuth: () => ({}),
    isUsingEmulator: () => false,
}));

process.env.LOG_LEVEL = 'silent';
process.env.AUDIO_RENDITION_FUNCTION_URL = 'https://fn.example/audioRendition';

const { app } = await import('../../../app.js');
const { loadOwnedThreadContext } = await import('../../../lib/reply-ownership.js');
const { resolveReplierIdentities } = await import('../../../lib/reply-identity.js');
const { isRenditionReady } = await import('../../../lib/audio-rendition.js');
const { sessionVerifier } = await import('../../../lib/auth/session-verifier.js');

const SOURCE_URL =
    'https://storage.googleapis.com/antiphony-core.firebasestorage.app/blobs/voxpop/bafkreiaizikxqimn4f6c2zc6ei65u5fhqgagtjsxt42i6iyzyit5vd6obm?X-Goog-Signature=abc';

const replyPost = (audioUrl: string | null = SOURCE_URL) => ({
    uri: 'at://x/dev.antiphony.audio.post/r1',
    cid: 'c-r1',
    kind: 'reply' as const,
    authorId: 'replier-uid',
    record: {
        text: '',
        createdAt: new Date('2026-08-06T00:00:00.000Z'),
        reply: {
            root: { uri: 'at://x/dev.antiphony.audio.post/p1', cid: 'c-p1' },
            parent: { uri: 'at://x/dev.antiphony.audio.post/p1', cid: 'c-p1' },
        },
    },
    ...(audioUrl ? { embed: { $type: 'dev.antiphony.embed.audio#view' as const, url: audioUrl } } : {}),
    viewer: { isAuthor: false, canReply: true },
});

const promptPost = (title?: string, text = 'the fallback text') => ({
    uri: 'at://x/dev.antiphony.audio.post/p1',
    cid: 'c-p1',
    kind: 'prompt' as const,
    authorId: 'owner-uid',
    record: { text, createdAt: new Date('2026-08-06T00:00:00.000Z'), ...(title ? { title } : {}) },
    viewer: { isAuthor: true, canReply: true },
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const profiles = (entries: Record<string, any>) => new Map(Object.entries(entries));

const get = (postId: string) =>
    app().request(`/api/v1/replies/${postId}/download`, { headers: { authorization: 'Bearer t' } });

beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'owner-uid' } as Awaited<
        ReturnType<typeof sessionVerifier.verifyToken>
    >);
    vi.mocked(resolveReplierIdentities).mockResolvedValue(
        profiles({
            'owner-uid': { id: 'owner-uid', handle: 'my.show' },
            'replier-uid': { id: 'replier-uid', handle: 'alice.bsky.social' },
        }),
    );
    vi.mocked(isRenditionReady).mockResolvedValue(true);
});

describe('GET /api/v1/replies/{postId}/download', () => {
    it('returns a named mp3 rendition URL for the prompt owner', async () => {
        vi.mocked(loadOwnedThreadContext).mockResolvedValue({
            ok: true,
            target: replyPost(),
            root: promptPost('Best Concert Ever?'),
        });

        const res = await get('r1');
        expect(res.status).toBe(200);
        const body = await res.json();

        expect(body.data.format).toBe('mp3');
        expect(body.data.filename).toBe('my-show-best-concert-ever-alice-bsky-social.mp3');
        // The rendition URL carries both the source and the filename, encoded.
        expect(body.data.url).toBe(
            `https://fn.example/audioRendition?src=${encodeURIComponent(SOURCE_URL)}` +
                `&filename=${encodeURIComponent('my-show-best-concert-ever-alice-bsky-social.mp3')}`,
        );
    });

    it('falls back to the raw blob when the rendition is not servable', async () => {
        // The single most important behaviour here: the transcode failing, or
        // the source sitting outside the pinned bucket, must not hand the user
        // a Download link that 400s after the click.
        vi.mocked(loadOwnedThreadContext).mockResolvedValue({
            ok: true,
            target: replyPost(),
            root: promptPost('Best Concert Ever?'),
        });
        vi.mocked(isRenditionReady).mockResolvedValue(false);

        const res = await get('r1');
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.data.format).toBe('original');
        expect(body.data.url).toBe(SOURCE_URL);
        // The name is still resolved — it just can't be applied cross-origin.
        expect(body.data.filename).toBe('my-show-best-concert-ever-alice-bsky-social.mp3');
    });

    it('uses the prompt text when the prompt has no title', async () => {
        vi.mocked(loadOwnedThreadContext).mockResolvedValue({
            ok: true,
            target: replyPost(),
            root: promptPost(undefined, 'What did you think?'),
        });

        const body = await (await get('r1')).json();
        expect(body.data.filename).toBe('my-show-what-did-you-think-alice-bsky-social.mp3');
    });

    it('names a phone replier by their number when they have no handle', async () => {
        vi.mocked(loadOwnedThreadContext).mockResolvedValue({
            ok: true,
            target: replyPost(),
            root: promptPost('Voicemail'),
        });
        vi.mocked(resolveReplierIdentities).mockResolvedValue(
            profiles({
                'owner-uid': { id: 'owner-uid', handle: 'my.show' },
                'replier-uid': { id: 'replier-uid', phoneNumber: '+15551234567' },
            }),
        );

        const body = await (await get('r1')).json();
        expect(body.data.filename).toBe('my-show-voicemail-15551234567.mp3');
    });

    it('404s a reply that carries no audio', async () => {
        vi.mocked(loadOwnedThreadContext).mockResolvedValue({
            ok: true,
            target: replyPost(null),
            root: promptPost('Best Concert Ever?'),
        });

        const res = await get('r1');
        expect(res.status).toBe(404);
        expect(isRenditionReady).not.toHaveBeenCalled();
    });

    it('403s a viewer who does not own the thread root', async () => {
        vi.mocked(loadOwnedThreadContext).mockResolvedValue({
            ok: false,
            status: 403,
            errorBody: { success: false, error: { message: 'Only the prompt owner can modify this reply' }, requestId: 'r' },
        });

        const res = await get('r1');
        expect(res.status).toBe(403);
        // No profile reads, no probe — the gate runs before any of it.
        expect(resolveReplierIdentities).not.toHaveBeenCalled();
        expect(isRenditionReady).not.toHaveBeenCalled();
    });

    it('401s without a bearer', async () => {
        const res = await app().request('/api/v1/replies/r1/download');
        expect(res.status).toBe(401);
        expect(loadOwnedThreadContext).not.toHaveBeenCalled();
    });
});
