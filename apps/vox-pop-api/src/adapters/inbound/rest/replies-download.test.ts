import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeAntiphonyPost, makeAntiphonyReply, profileMap } from '../../../testing/factories.js';
import { asUser } from '../../../testing/requests.js';

/**
 * Tests for `GET /api/v1/replies/{postId}/download`.
 *
 * The pieces underneath have their own coverage — the author-tier guard
 * (`reply-ownership.test.ts`), the filename slug and the `Content-Disposition`
 * sanitiser (`@vox-pop/shared`'s `audio-filename.test.ts`), the capability token
 * (`lib/media-token.test.ts`), and the route that streams the bytes
 * (`media.test.ts`). What is only testable here is this route's own contract:
 * ownership, the no-audio case, how the filename is composed from three
 * different sources, that the `mp3` answer points at the media route with a
 * token scoped to this reply, and — the part that matters most — that a
 * rendition which is unavailable or failing degrades to the raw blob instead of
 * handing the creator a link that breaks after they click it — including the
 * legacy-source case, which since `apps/audio-rendition` was deleted has no
 * second provider to fall through to.
 */

vi.mock('../../../lib/reply-ownership.js', () => ({
    assertViewerOwnsThreadRoot: vi.fn(),
    loadHearableThreadContext: vi.fn(),
}));
vi.mock('../../../lib/reply-identity.js', () => ({ resolveReplierIdentities: vi.fn() }));
vi.mock('../../../lib/audio-rendition.js', async (importOriginal) => {
    // Keep the real flag; stub only the network probe.
    const actual = await importOriginal<typeof import('../../../lib/audio-rendition.js')>();
    return { ...actual, isRenditionReady: vi.fn() };
});

// The byte read is mocked at its boundary (`fetchAntiphonyAudio`, covered in
// `lib/antiphony-client.test.ts`); parsing the source URL stays real.
const { fetchAntiphonyAudio } = vi.hoisted(() => ({ fetchAntiphonyAudio: vi.fn() }));
vi.mock('../../../lib/antiphony-client.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/antiphony-client.js')>()),
    fetchAntiphonyAudio,
}));
vi.mock('../../../lib/reply-creation.js', () => ({ createReplyOrchestrated: vi.fn() }));
vi.mock('../../../lib/pending-uploads.js', () => ({
    resolvePendingEmbed: vi.fn(),
    consumePendingUpload: vi.fn(async () => undefined),
}));
vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    replyAppEnrichmentService: { update: vi.fn(async () => undefined), getForThread: vi.fn(async () => new Map()) },
}));
vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

// The only rendition provider since `apps/audio-rendition` was deleted. This
// used to set `AUDIO_RENDITION_FUNCTION_URL` instead.
process.env.ANTIPHONY_RENDITIONS = 'true';

const { app } = await import('../../../app.js');
const { loadHearableThreadContext } = await import('../../../lib/reply-ownership.js');
const { resolveReplierIdentities } = await import('../../../lib/reply-identity.js');
const { isRenditionReady } = await import('../../../lib/audio-rendition.js');
const { verifyMediaToken } = await import('../../../lib/media-token.js');

// Antiphony's audio proxy — what `AudioEmbedView.url` has been since its
// contract 0.5.0, and the only shape a rendition can be built from.
const SOURCE_CID = 'bafkreiaizikxqimn4f6c2zc6ei65u5fhqgagtjsxt42i6iyzyit5vd6obm';
const SOURCE_URL = `https://api.antiphony.dev/api/v1/audio?url=blobs%2Fvoxpop%2F${SOURCE_CID}`;

// A pre-0.5.0 record. Antiphony will not serve a rendition of it, and there is
// no longer a second provider to fall through to, so it degrades to `original`.
const LEGACY_GCS_URL =
    'https://storage.googleapis.com/antiphony-core.firebasestorage.app/blobs/voxpop/bafkreiaizikxqimn4f6c2zc6ei65u5fhqgagtjsxt42i6iyzyit5vd6obm?X-Goog-Signature=abc';

const replyPost = (audioUrl: string | null = SOURCE_URL) =>
    makeAntiphonyReply({
        id: 'r1',
        parentId: 'p1',
        authorId: 'replier-uid',
        record: {
            text: '',
            createdAt: '2026-08-06T00:00:00.000Z',
            reply: {
                root: { uri: 'at://x/dev.antiphony.audio.post/p1', cid: 'c-p1' },
                parent: { uri: 'at://x/dev.antiphony.audio.post/p1', cid: 'c-p1' },
            },
        },
        ...(audioUrl ? { embed: { $type: 'dev.antiphony.embed.audio#view', url: audioUrl } } : {}),
    });

const promptPost = (title?: string, text = 'the fallback text') =>
    makeAntiphonyPost({
        id: 'p1',
        authorId: 'owner-uid',
        record: { text, createdAt: '2026-08-06T00:00:00.000Z', ...(title ? { title } : {}) },
    });

const get = (postId: string) =>
    app().request(`/api/v1/replies/${postId}/download`, { headers: asUser('owner-uid') });

/** What the original-type probe sees: a one-byte read of the stored blob, or a failed one. */
const stubOriginal = (contentType: string | null = 'audio/webm;codecs=opus') =>
    fetchAntiphonyAudio.mockImplementation(async () =>
        contentType
            ? { ok: true, body: new Blob(['x']).stream(), contentType, contentLength: 1 }
            : { ok: false, status: 502, code: 'UPSTREAM_UNAVAILABLE', message: 'x' },
    );

beforeEach(() => {
    vi.resetAllMocks();
    // The `original` fallback reads one byte of the stored blob for its type.
    stubOriginal();
    vi.mocked(resolveReplierIdentities).mockResolvedValue(
        profileMap(
            { id: 'owner-uid', handle: 'my.show' },
            { id: 'replier-uid', handle: 'alice.bsky.social' },
        ),
    );
    vi.mocked(isRenditionReady).mockResolvedValue(true);
});

describe('GET /api/v1/replies/{postId}/download', () => {
    it('points the prompt owner at the media route with a scoped token', async () => {
        vi.mocked(loadHearableThreadContext).mockResolvedValue({
            ok: true,
            target: replyPost(),
            root: promptPost('Best Concert Ever?'),
        });

        const res = await get('r1');
        expect(res.status).toBe(200);
        const body = await res.json();

        expect(body.data.format).toBe('mp3');
        expect(body.data.filename).toBe('my-show-best-concert-ever-alice-bsky-social.mp3');

        // The URL is on THIS service, not on the rendition provider. That is the
        // whole point of step 4e: the provider no longer sets a filename header,
        // so the bytes have to come back through us to get one.
        const url = new URL(body.data.url);
        expect(url.origin).toBe('http://localhost');
        expect(url.pathname.startsWith('/api/v1/media/')).toBe(true);

        // And the token in it is scoped to this reply, this creator, this name —
        // not a bearer of "some audio".
        const token = decodeURIComponent(url.pathname.slice('/api/v1/media/'.length));
        await expect(verifyMediaToken(token)).resolves.toEqual({
            postId: 'r1',
            uid: 'owner-uid',
            filename: 'my-show-best-concert-ever-alice-bsky-social.mp3',
            format: 'mp3',
        });
    });

    it('does not leak the upstream rendition URL to the client', async () => {
        // The source URL may carry a playback signature with a longer life than
        // the media token. Handing it to a browser would undo the scoping above.
        vi.mocked(loadHearableThreadContext).mockResolvedValue({
            ok: true,
            target: replyPost(),
            root: promptPost('Best Concert Ever?'),
        });

        const body = await (await get('r1')).json();
        expect(body.data.url).not.toContain('api.antiphony.dev');
        expect(body.data.url).not.toContain('format=mp3');
        expect(body.data.url).not.toContain('storage.googleapis.com');
        expect(body.data.url).not.toContain('X-Goog-Signature');
    });

    it('degrades a legacy signed-GCS source to the original, with nothing to fall through to', async () => {
        // Deleting `apps/audio-rendition` removed the second provider. A record
        // predating Antiphony's contract 0.5.0 therefore gets the honest raw
        // blob rather than an mp3 — and, critically, not a link that 400s.
        vi.mocked(loadHearableThreadContext).mockResolvedValue({
            ok: true,
            target: replyPost(LEGACY_GCS_URL),
            root: promptPost('Best Concert Ever?'),
        });

        const body = await (await get('r1')).json();
        expect(body.data.format).toBe('original');
        // Still through the media route, so the signed GCS URL is not handed out.
        expect(body.data.url).toContain('/api/v1/media/');
        expect(body.data.url).not.toContain('storage.googleapis.com');
        // The rendition probe is never reached: there is no rendition URL to probe.
        expect(isRenditionReady).not.toHaveBeenCalled();
    });

    it('falls back to the raw blob when the rendition is not servable', async () => {
        // The single most important behaviour here: the transcode failing, or
        // the source sitting outside the pinned bucket, must not hand the user
        // a Download link that 400s after the click.
        vi.mocked(loadHearableThreadContext).mockResolvedValue({
            ok: true,
            target: replyPost(),
            root: promptPost('Best Concert Ever?'),
        });
        vi.mocked(isRenditionReady).mockResolvedValue(false);

        const res = await get('r1');
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.data.format).toBe('original');
        // The original goes through the media route too. Handing the browser
        // the stored URL was the old fallback, and it did not download: it is
        // cross-origin with no `Content-Disposition`, so the browser navigated
        // to the audio instead (`docs/ux-audit-2026-07.md` R11).
        const url = new URL(body.data.url);
        expect(url.pathname.startsWith('/api/v1/media/')).toBe(true);
        // Named for what the bytes are, not `.mp3`.
        expect(body.data.filename).toBe('my-show-best-concert-ever-alice-bsky-social.webm');
        const token = decodeURIComponent(url.pathname.slice('/api/v1/media/'.length));
        await expect(verifyMediaToken(token)).resolves.toEqual({
            postId: 'r1',
            uid: 'owner-uid',
            filename: 'my-show-best-concert-ever-alice-bsky-social.webm',
            format: 'original',
        });
        // One one-byte read, of the source itself (no rendition), to learn its type.
        expect(fetchAntiphonyAudio).toHaveBeenCalledTimes(1);
        expect(fetchAntiphonyAudio).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ cid: SOURCE_CID }),
            expect.objectContaining({ actingActor: 'owner-uid', range: 'bytes=0-0' }),
        );
        expect(fetchAntiphonyAudio.mock.calls[0][2]).not.toHaveProperty('format');
    });

    it('names an original from its own Content-Type', async () => {
        vi.mocked(loadHearableThreadContext).mockResolvedValue({
            ok: true,
            target: replyPost(),
            root: promptPost('Best Concert Ever?'),
        });
        vi.mocked(isRenditionReady).mockResolvedValue(false);
        stubOriginal('audio/wav');

        const body = await (await get('r1')).json();
        expect(body.data.filename).toBe('my-show-best-concert-ever-alice-bsky-social.wav');
    });

    it('still offers the original when its type cannot be learned, named .webm', async () => {
        // The probe only decides the extension. The media route tries the real
        // fetch either way, and webm is what the web recorder produces.
        vi.mocked(loadHearableThreadContext).mockResolvedValue({
            ok: true,
            target: replyPost(),
            root: promptPost('Best Concert Ever?'),
        });
        vi.mocked(isRenditionReady).mockResolvedValue(false);
        stubOriginal(null);

        const res = await get('r1');
        const body = await res.json();
        expect(res.status).toBe(200);
        expect(body.data.format).toBe('original');
        expect(body.data.filename).toBe('my-show-best-concert-ever-alice-bsky-social.webm');
    });

    it('uses the prompt text when the prompt has no title', async () => {
        vi.mocked(loadHearableThreadContext).mockResolvedValue({
            ok: true,
            target: replyPost(),
            root: promptPost(undefined, 'What did you think?'),
        });

        const body = await (await get('r1')).json();
        expect(body.data.filename).toBe('my-show-what-did-you-think-alice-bsky-social.mp3');
    });

    it('names a phone replier by the last four digits of their number, never the full number', async () => {
        vi.mocked(loadHearableThreadContext).mockResolvedValue({
            ok: true,
            target: replyPost(),
            root: promptPost('Voicemail'),
        });
        vi.mocked(resolveReplierIdentities).mockResolvedValue(
            profileMap(
                { id: 'owner-uid', handle: 'my.show' },
                // Caller-ID identities are minted with `handle: ''`, not a missing one.
                { id: 'replier-uid', handle: '', phoneNumber: '+15551234567' },
            ),
        );

        const body = await (await get('r1')).json();
        expect(body.data.filename).toBe('my-show-voicemail-caller-4567.mp3');
        expect(body.data.filename).not.toContain('555123');
    });

    it('404s a reply that carries no audio', async () => {
        vi.mocked(loadHearableThreadContext).mockResolvedValue({
            ok: true,
            target: replyPost(null),
            root: promptPost('Best Concert Ever?'),
        });

        const res = await get('r1');
        expect(res.status).toBe(404);
        expect(isRenditionReady).not.toHaveBeenCalled();
    });

    it('403s a viewer who does not own the thread root', async () => {
        vi.mocked(loadHearableThreadContext).mockResolvedValue({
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
        expect(loadHearableThreadContext).not.toHaveBeenCalled();
    });
});
