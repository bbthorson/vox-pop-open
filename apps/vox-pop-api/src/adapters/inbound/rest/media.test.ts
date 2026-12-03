import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeAntiphonyPost, makeAntiphonyReply, profileMap } from '../../../testing/factories.js';
import { asUser } from '../../../testing/requests.js';

/**
 * Tests for `GET /api/v1/media/{token}` — the byte half of the creator download.
 *
 * The token itself is covered in `lib/media-token.test.ts`. What is only
 * testable here is the route's contract, and two parts of it carry real weight:
 *
 *  - **It sets `Content-Disposition` and does not inherit one.** This route
 *    exists because no upstream sets that header any more (Antiphony dropped
 *    `buildContentDisposition` on adopting the transcode service). If the header
 *    went missing the download would silently regress to a CID-named file — the
 *    exact regression step 4e was written to prevent, and one that no type or
 *    status code would catch.
 *  - **A valid token is not sufficient.** Ownership is re-checked on the byte
 *    path, so a leaked URL dies when access does rather than when the token
 *    expires.
 */

vi.mock('../../../lib/reply-ownership.js', () => ({
    assertViewerOwnsThreadRoot: vi.fn(),
    loadOwnedThreadContext: vi.fn(),
}));
vi.mock('../../../lib/antiphony-client.js', () => ({
    callAntiphonyJson: vi.fn(),
    antiphonyAudioAuthHeaders: vi.fn(() => ({})),
}));
vi.mock('../../../lib/reply-creation.js', () => ({ createReplyOrchestrated: vi.fn() }));
vi.mock('../../../lib/reply-identity.js', () => ({ resolveReplierIdentities: vi.fn() }));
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
const { loadOwnedThreadContext } = await import('../../../lib/reply-ownership.js');
const { mintMediaToken } = await import('../../../lib/media-token.js');
const { resolveReplierIdentities } = await import('../../../lib/reply-identity.js');

// Antiphony's audio proxy — what `AudioEmbedView.url` has been since its
// contract 0.5.0, and the only shape a rendition can be built from.
const SOURCE_URL = 'https://api.antiphony.dev/api/v1/audio?url=blobs%2Fvoxpop%2Fbafkreiaizikxqimn4f6c2zc6ei65u5fhqgagtjsxt42i6iyzyit5vd6obm';

const FILENAME = 'my-show-best-concert-ever-alice-bsky-social.mp3';

const ownedReply = (audioUrl: string | null = SOURCE_URL) => ({
    ok: true as const,
    target: makeAntiphonyReply({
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
    }),
    root: makeAntiphonyPost({
        id: 'p1',
        authorId: 'owner-uid',
        record: { text: 'the fallback text', createdAt: '2026-08-06T00:00:00.000Z', title: 'Best Concert Ever?' },
    }),
});

/** A stub upstream that answers with `mp3-bytes` and its own headers. */
const stubUpstream = (init: { status?: number; headers?: Record<string, string>; body?: string | null } = {}) =>
    vi.fn(async () =>
        new Response(init.body === null ? null : (init.body ?? 'mp3-bytes'), {
            status: init.status ?? 200,
            headers: init.headers ?? { 'content-type': 'audio/mpeg', 'content-length': '9' },
        }),
    );

const validToken = () => mintMediaToken({ postId: 'r1', uid: 'owner-uid', filename: FILENAME, format: 'mp3' });

const fetchMedia = async (token: string) => app().request(`/api/v1/media/${encodeURIComponent(token)}`);

beforeEach(() => {
    vi.mocked(loadOwnedThreadContext).mockReset();
    vi.mocked(loadOwnedThreadContext).mockResolvedValue(ownedReply());
    vi.stubGlobal('fetch', stubUpstream());
});

describe('GET /api/v1/media/{token}', () => {
    it('streams the mp3 as a named attachment', async () => {
        const res = await fetchMedia(await validToken());

        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('audio/mpeg');
        // The whole reason this route exists. `filename*` carries the RFC 5987
        // form alongside the ASCII fallback.
        expect(res.headers.get('content-disposition')).toBe(
            `attachment; filename="${FILENAME}"; filename*=UTF-8''${FILENAME}`,
        );
        expect(await res.text()).toBe('mp3-bytes');
    });

    it('needs no bearer — an OS download manager cannot carry one', async () => {
        // Asserted explicitly because the document-wide default is bearer-required,
        // and a well-meaning `requireAuth()` added here would break Android
        // downloads while leaving web's anchor working.
        const res = await fetchMedia(await validToken());
        expect(res.status).toBe(200);
        expect(res.headers.get('www-authenticate')).toBeNull();
    });

    it('sets its own headers rather than inheriting the upstream response', async () => {
        // `apps/audio-rendition` set a `Content-Disposition` of its own, and
        // Antiphony sends `Cache-Control: immutable`. Neither may win: an
        // upstream filename is one we no longer control, and `immutable` is
        // wrong for a response addressed by a five-minute credential.
        vi.stubGlobal(
            'fetch',
            stubUpstream({
                headers: {
                    'content-type': 'audio/mpeg',
                    'content-disposition': 'attachment; filename="upstream-wins.mp3"',
                    'cache-control': 'public, max-age=31536000, immutable',
                },
            }),
        );

        const res = await fetchMedia(await validToken());
        expect(res.headers.get('content-disposition')).toContain(FILENAME);
        expect(res.headers.get('content-disposition')).not.toContain('upstream-wins');
        expect(res.headers.get('cache-control')).toBe('private, no-store');
        expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    });

    it('passes Content-Length through so Android can draw a progress bar', async () => {
        const res = await fetchMedia(await validToken());
        expect(res.headers.get('content-length')).toBe('9');
    });

    it('omits Content-Length when the upstream does not report one', async () => {
        vi.stubGlobal('fetch', stubUpstream({ headers: { 'content-type': 'audio/mpeg' } }));
        const res = await fetchMedia(await validToken());
        expect(res.status).toBe(200);
        expect(res.headers.get('content-length')).toBeNull();
    });

    it('re-checks ownership on the byte path, not just at resolve time', async () => {
        // The property that makes a leaked URL survivable: access is re-evaluated
        // per fetch, so revoking it takes effect immediately rather than at the
        // token's expiry.
        vi.mocked(loadOwnedThreadContext).mockResolvedValue({
            ok: false,
            status: 403,
            errorBody: { success: false, error: { message: 'Only the prompt owner can modify this reply' }, requestId: 'r' },
        });

        const res = await fetchMedia(await validToken());
        expect(res.status).toBe(404);
        expect(global.fetch).not.toHaveBeenCalled();
    });

    it('404s a forged or expired token before touching Antiphony', async () => {
        const res = await fetchMedia('not.a.token');
        expect(res.status).toBe(404);
        expect(loadOwnedThreadContext).not.toHaveBeenCalled();
        expect(global.fetch).not.toHaveBeenCalled();
    });

    it('reports every failure as the same opaque 404', async () => {
        // A prober must not be able to tell "bad token" from "no such reply" from
        // "not yours" — otherwise this route becomes a reply-existence oracle.
        const bodies: unknown[] = [];

        bodies.push(await (await fetchMedia('garbage')).json());

        vi.mocked(loadOwnedThreadContext).mockResolvedValue({
            ok: false,
            status: 404,
            errorBody: { success: false, error: { message: 'Post not found' }, requestId: 'r' },
        });
        bodies.push(await (await fetchMedia(await validToken())).json());

        vi.mocked(loadOwnedThreadContext).mockResolvedValue({
            ok: false,
            status: 403,
            errorBody: { success: false, error: { message: 'Only the prompt owner can modify this reply' }, requestId: 'r' },
        });
        bodies.push(await (await fetchMedia(await validToken())).json());

        // `requestId` legitimately differs per request; the message and code must not.
        const errors = bodies.map((b) => (b as { error: { message: string; code: string } }).error);
        expect(new Set(errors.map((e) => e.message)).size).toBe(1);
        expect(new Set(errors.map((e) => e.code))).toEqual(new Set(['not_found']));
    });

    it('404s when the reply no longer carries audio', async () => {
        vi.mocked(loadOwnedThreadContext).mockResolvedValue(ownedReply(null));
        const res = await fetchMedia(await validToken());
        expect(res.status).toBe(404);
        expect(global.fetch).not.toHaveBeenCalled();
    });

    it('404s rather than relaying an upstream failure', async () => {
        // Near-unreachable (the resolve route HEAD-probed this exact URL), but if
        // the probe and the fetch ever disagree the creator must get a clean
        // failure, not a 502 body served as audio.
        vi.stubGlobal('fetch', stubUpstream({ status: 404, body: 'nope' }));
        const res = await fetchMedia(await validToken());
        expect(res.status).toBe(404);
        expect(res.headers.get('content-type')).toContain('application/json');
    });

    it('404s when the upstream fetch throws', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED'); }));
        const res = await fetchMedia(await validToken());
        expect(res.status).toBe(404);
    });

    it('fetches the rendition, never the raw source blob', async () => {
        await fetchMedia(await validToken());

        // `?format=mp3` appended to the proxy URL — an append, not a second
        // service in the path, since `apps/audio-rendition` was deleted.
        const called = vi.mocked(global.fetch).mock.calls[0][0] as string;
        expect(called).toContain('api.antiphony.dev/api/v1/audio');
        expect(called).toContain('format=mp3');
    });
});

describe('GET /api/v1/media/{token} — original format', () => {
    /**
     * The fallback when no rendition was ready. It used to be the raw source
     * URL handed to the browser, which, cross-origin and with no
     * `Content-Disposition`, navigated instead of downloading
     * (`docs/ux-audit-2026-07.md` R11). These pin that it now downloads like
     * the mp3 does.
     */
    const ORIGINAL_NAME = 'my-show-best-concert-ever-alice-bsky-social.webm';
    const originalToken = () =>
        mintMediaToken({ postId: 'r1', uid: 'owner-uid', filename: ORIGINAL_NAME, format: 'original' });

    it('streams the stored original as a named attachment', async () => {
        vi.stubGlobal(
            'fetch',
            stubUpstream({ body: 'webm-bytes', headers: { 'content-type': 'audio/webm;codecs=opus' } }),
        );
        const res = await fetchMedia(await originalToken());

        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('audio/webm');
        expect(res.headers.get('content-disposition')).toBe(
            `attachment; filename="${ORIGINAL_NAME}"; filename*=UTF-8''${ORIGINAL_NAME}`,
        );
        expect(res.headers.get('x-content-type-options')).toBe('nosniff');
        expect(await res.text()).toBe('webm-bytes');
    });

    it('fetches the source itself, not a rendition', async () => {
        await fetchMedia(await originalToken());
        const called = vi.mocked(global.fetch).mock.calls[0][0] as string;
        expect(called).toBe(SOURCE_URL);
    });

    it('serves an unrecognised upstream type as an opaque download', async () => {
        // A capability URL on the API origin must never render as a page.
        vi.stubGlobal('fetch', stubUpstream({ headers: { 'content-type': 'text/html' } }));
        const res = await fetchMedia(await originalToken());
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('application/octet-stream');
    });

    it('works with renditions switched off, which is every local stack', async () => {
        vi.stubEnv('ANTIPHONY_RENDITIONS', '');
        const res = await fetchMedia(await originalToken());
        expect(res.status).toBe(200);
    });

    it('refuses a non-https source', async () => {
        vi.mocked(loadOwnedThreadContext).mockResolvedValue(ownedReply('http://example.com/a.webm'));
        const res = await fetchMedia(await originalToken());
        expect(res.status).toBe(404);
        expect(global.fetch).not.toHaveBeenCalled();
    });

    it('re-checks ownership, exactly as the mp3 path does', async () => {
        vi.mocked(loadOwnedThreadContext).mockResolvedValue({
            ok: false,
            status: 403,
            errorBody: { success: false, error: { message: 'Only the prompt owner can modify this reply' }, requestId: 'r' },
        });
        const res = await fetchMedia(await originalToken());
        expect(res.status).toBe(404);
        expect(global.fetch).not.toHaveBeenCalled();
    });
});

describe('resolve → fetch, end to end', () => {
    /**
     * The acceptance criterion itself: a creator clicking Download gets
     * `show-prompt-replier.mp3` and not a CID-named file.
     *
     * Worth its own test because it is the only thing that exercises the seam
     * *between* the two routes — resolve mints and URL-encodes a token, media
     * parses and verifies one, and each side's own tests would pass even if the
     * two disagreed about the encoding.
     */
    it('resolves a download and serves it under the composed filename', async () => {
        vi.mocked(resolveReplierIdentities).mockResolvedValue(
            profileMap(
                { id: 'owner-uid', handle: 'my.show' },
                { id: 'replier-uid', handle: 'alice.bsky.social' },
            ),
        );

        // Leg 1 — the authenticated resolve. `isRenditionReady` is not mocked in
        // this file, so the HEAD probe goes to the same stubbed fetch and
        // succeeds, exactly as a warm rendition would.
        const resolved = await app().request('/api/v1/replies/r1/download', {
            headers: asUser('owner-uid'),
        });
        expect(resolved.status).toBe(200);
        const { data } = await resolved.json();
        expect(data.format).toBe('mp3');
        expect(data.filename).toBe(FILENAME);

        // Leg 2 — the URL leg 1 handed back, fetched with no credential of its
        // own, the way an anchor or a download manager would.
        const bytes = await app().request(new URL(data.url).pathname);

        expect(bytes.status).toBe(200);
        expect(bytes.headers.get('content-disposition')).toContain(`filename="${FILENAME}"`);
        expect(await bytes.text()).toBe('mp3-bytes');
    });
});
