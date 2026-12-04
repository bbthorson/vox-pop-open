import { describe, it, expect, vi, beforeEach } from 'vitest';
import { antiphonyError, antiphonyOk, antiphonyPage, makeAntiphonyPost } from '../../../testing/factories.js';
import { asUser } from '../../../testing/requests.js';

/**
 * Tests for `GET /api/v1/prompts/{postId}/audio` — the author's own prompt audio,
 * fetched from Antiphony by the BFF and streamed back.
 *
 * Only the post read is mocked (`callAntiphonyJson`, which is what
 * `checkPromptOwnership` calls). The byte fetch — `fetchAntiphonyAudio` — runs
 * for real against a stubbed global `fetch`, because what matters most here is
 * what it dials: the BFF's own configured Antiphony base, with a blob path taken
 * from the prompt record and never from the request. That is the no-open-proxy
 * guarantee, and it is only testable by watching the outbound call.
 */

vi.mock('../../../lib/antiphony-client.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../lib/antiphony-client.js')>();
    return { ...actual, callAntiphonyJson: vi.fn() };
});
vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

const { app } = await import('../../../app.js');
const { callAntiphonyJson } = await import('../../../lib/antiphony-client.js');
const { MAX_AUDIO_SIZE } = await import('../../../lib/audio-validation.js');

const BASE = 'https://antiphony.internal.test';
const BLOB = 'blobs/voxpop/bafkreiaizikxqimn4f6c2zc6ei65u5fhqgagtjsxt42i6iyzyit5vd6obm';
// Antiphony composes this from its PUBLIC base, which is a different host from
// the one the BFF calls. The route must discard it.
const EMBED_URL = `https://api.antiphony.dev/api/v1/audio?url=${encodeURIComponent(BLOB)}`;

const promptPost = (over: { isAuthor?: boolean; kind?: 'prompt' | 'reply'; audioUrl?: string | null } = {}) => {
    const audioUrl = over.audioUrl === undefined ? EMBED_URL : over.audioUrl;
    return makeAntiphonyPost({
        id: 'p1',
        kind: over.kind ?? 'prompt',
        authorId: 'owner-uid',
        record: { text: 'What was your best concert?', createdAt: '2026-09-01T00:00:00.000Z' },
        ...(audioUrl ? { embed: { $type: 'dev.antiphony.embed.audio#view', url: audioUrl } } : {}),
        viewer: { isAuthor: over.isAuthor ?? true, canReply: true },
    });
};

const postRead = (post: ReturnType<typeof promptPost>) =>
    vi.mocked(callAntiphonyJson).mockResolvedValue(antiphonyOk(post));

const audioBytes = (n = 1024): Uint8Array<ArrayBuffer> => new Uint8Array(n).map((_, i) => i % 251);

const audioResponse = (bytes: Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}) =>
    new Response(new Blob([bytes]).stream(), {
        status: 200,
        headers: { 'content-type': 'audio/webm', 'content-length': String(bytes.byteLength), ...headers },
    });

const fetchMock = vi.fn<typeof fetch>();

const get = (postId = 'p1', init: RequestInit = { headers: asUser('owner-uid') }) =>
    app().request(`/api/v1/prompts/${postId}/audio`, init);

/** The one outbound call's URL and headers. */
const upstreamCall = (i = 0) => {
    const [input, init] = fetchMock.mock.calls[i];
    return { url: String(input), headers: new Headers(init?.headers) };
};

beforeEach(async () => {
    vi.resetAllMocks();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('ANTIPHONY_API_BASE_URL', BASE);
    const { generateKeyPair, exportJWK } = await import('jose');
    const { resetAppDidKeyForTests } = await import('../../../lib/antiphony-service-auth.js');
    const { privateKey } = await generateKeyPair('ES256', { extractable: true });
    vi.stubEnv('APP_DID_SIGNING_KEY', JSON.stringify({ ...(await exportJWK(privateKey)), kid: '#atproto', alg: 'ES256' }));
    resetAppDidKeyForTests();
    vi.stubEnv('VOXPOP_ANTIPHONY_STUB', undefined);
});

describe('GET /api/v1/prompts/{postId}/audio', () => {
    it("streams the author's prompt audio with the upstream type, length and a private cache policy", async () => {
        postRead(promptPost());
        const bytes = audioBytes();
        fetchMock.mockResolvedValue(audioResponse(bytes));

        const res = await get();

        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('audio/webm');
        expect(res.headers.get('content-length')).toBe(String(bytes.byteLength));
        expect(res.headers.get('cache-control')).toBe('private, no-store');
        expect(res.headers.get('x-content-type-options')).toBe('nosniff');
        expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
    });

    it("dials the BFF's own Antiphony base with the record's blob path and the app's credentials", async () => {
        postRead(promptPost());
        fetchMock.mockResolvedValue(audioResponse(audioBytes()));

        await get();

        // Ownership was checked as the viewer.
        expect(callAntiphonyJson).toHaveBeenCalledWith(expect.anything(), 'GET', '/api/v1/posts/p1', {
            actingActor: 'owner-uid',
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const { url, headers } = upstreamCall();
        // Configured base, not the embed URL's public host.
        expect(url).toBe(`${BASE}/api/v1/audio?url=${encodeURIComponent(BLOB)}`);
        expect(url).not.toContain('api.antiphony.dev');
        expect(headers.get('authorization')).toMatch(/^Bearer [^.]+\.[^.]+\.[^.]+$/);
        expect(headers.get('x-antiphony-acting-actor')).toBe('owner-uid');
    });

    it("carries a signed embed URL's exp + sig through, so audio in a space still loads", async () => {
        postRead(promptPost({ audioUrl: `${EMBED_URL}&exp=1760003600&sig=AbC_-123` }));
        fetchMock.mockResolvedValue(audioResponse(audioBytes()));

        const res = await get();

        expect(res.status).toBe(200);
        expect(upstreamCall().url).toBe(`${BASE}/api/v1/audio?url=${encodeURIComponent(BLOB)}&exp=1760003600&sig=AbC_-123`);
    });

    it('ignores anything the client adds to the request: only the prompt decides what is fetched', async () => {
        postRead(promptPost());
        fetchMock.mockResolvedValue(audioResponse(audioBytes()));

        const res = await app().request(
            `/api/v1/prompts/p1/audio?url=${encodeURIComponent('https://evil.example/x')}&blob=blobs/other/cid`,
            { headers: asUser('owner-uid') },
        );

        expect(res.status).toBe(200);
        expect(upstreamCall().url).toBe(`${BASE}/api/v1/audio?url=${encodeURIComponent(BLOB)}`);
    });

    it('401s without a session and never reaches Antiphony', async () => {
        const res = await get('p1', {});
        expect(res.status).toBe(401);
        expect((await res.json()).success).toBe(false);
        expect(callAntiphonyJson).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("403s someone else's prompt without fetching a byte", async () => {
        postRead(promptPost({ isAuthor: false }));

        const res = await get();
        const body = await res.json();

        expect(res.status).toBe(403);
        expect(body).toMatchObject({ success: false, error: { message: expect.any(String) } });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('404s an unknown prompt', async () => {
        vi.mocked(callAntiphonyJson).mockResolvedValue(antiphonyError(404, 'Post not found'));

        const res = await get('nope');
        expect(res.status).toBe(404);
        expect((await res.json()).success).toBe(false);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('400s a reply id — replies are not served here', async () => {
        postRead(promptPost({ kind: 'reply' }));
        const res = await get();
        expect(res.status).toBe(400);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([
        ['no audio embed', null],
        [
            'a legacy signed-storage URL',
            'https://storage.googleapis.com/antiphony-core.firebasestorage.app/blobs/voxpop/cid?X-Goog-Signature=abc',
        ],
        ['an audio URL naming a non-blob path', 'https://api.antiphony.dev/api/v1/audio?url=https%3A%2F%2Fevil.example%2Fx'],
        ['an audio URL with a traversal', 'https://api.antiphony.dev/api/v1/audio?url=blobs%2F..%2Fsecrets'],
        ['an audio URL with an extra path segment', 'https://api.antiphony.dev/api/v1/audio?url=blobs%2Fa%2Fb%2Fc'],
    ])('404s NO_AUDIO for %s, without fetching', async (_label, audioUrl) => {
        postRead(promptPost({ audioUrl }));

        const res = await get();
        const body = await res.json();

        expect(res.status).toBe(404);
        expect(body.error.code).toBe('NO_AUDIO');
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('relays an upstream 404 as AUDIO_NOT_FOUND', async () => {
        postRead(promptPost());
        fetchMock.mockResolvedValue(new Response('{"success":false}', { status: 404 }));

        const res = await get();
        expect(res.status).toBe(404);
        expect((await res.json()).error.code).toBe('AUDIO_NOT_FOUND');
    });

    it('maps an upstream failure to a 502 envelope', async () => {
        postRead(promptPost());
        fetchMock.mockResolvedValue(new Response('boom', { status: 500 }));

        const res = await get();
        const body = await res.json();
        expect(res.status).toBe(502);
        expect(body).toMatchObject({ success: false, error: { code: 'UPSTREAM_UNAVAILABLE' } });
        expect(typeof body.requestId).toBe('string');
    });

    it('maps a network failure to a 502 envelope', async () => {
        postRead(promptPost());
        fetchMock.mockRejectedValue(new TypeError('fetch failed'));

        const res = await get();
        expect(res.status).toBe(502);
        expect((await res.json()).error.code).toBe('UPSTREAM_UNAVAILABLE');
    });

    it('refuses to relay a non-audio upstream body (a gateway error page) as audio', async () => {
        postRead(promptPost());
        fetchMock.mockResolvedValue(
            new Response('<html>bad gateway</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
        );

        const res = await get();
        expect(res.status).toBe(502);
        expect(res.headers.get('content-type')).toContain('application/json');
        expect((await res.json()).error.code).toBe('UPSTREAM_UNAVAILABLE');
    });

    it('502s AUDIO_TOO_LARGE when the upstream declares more than the 25 MB cap', async () => {
        postRead(promptPost());
        fetchMock.mockResolvedValue(
            new Response(new Blob([audioBytes(16)]).stream(), {
                status: 200,
                headers: { 'content-type': 'audio/webm', 'content-length': String(MAX_AUDIO_SIZE + 1) },
            }),
        );

        const res = await get();
        expect(res.status).toBe(502);
        expect((await res.json()).error.code).toBe('AUDIO_TOO_LARGE');
    });

    it('cuts the stream off past the cap when the upstream declares no length', async () => {
        postRead(promptPost());
        const oversized = new Uint8Array(MAX_AUDIO_SIZE + 1);
        fetchMock.mockResolvedValue(
            new Response(new Blob([oversized]).stream(), { status: 200, headers: { 'content-type': 'audio/webm' } }),
        );

        const res = await get();
        // Headers are committed before the overrun is seen; the body then fails.
        expect(res.status).toBe(200);
        expect(res.headers.get('content-length')).toBeNull();
        await expect(res.arrayBuffer()).rejects.toThrow();
    });

    it('drops the declared length when the upstream body was content-encoded', async () => {
        postRead(promptPost());
        fetchMock.mockResolvedValue(audioResponse(audioBytes(), { 'content-encoding': 'gzip', 'content-length': '10' }));

        const res = await get();
        expect(res.status).toBe(200);
        expect(res.headers.get('content-length')).toBeNull();
    });

    it('follows a storage redirect once, without forwarding the service token', async () => {
        postRead(promptPost());
        const bytes = audioBytes();
        fetchMock
            .mockResolvedValueOnce(
                new Response(null, { status: 302, headers: { location: 'https://storage.example/signed?sig=1' } }),
            )
            .mockResolvedValueOnce(audioResponse(bytes, { 'content-type': 'audio/mp4' }));

        const res = await get();

        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('audio/mp4');
        expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        const second = upstreamCall(1);
        expect(second.url).toBe('https://storage.example/signed?sig=1');
        expect(second.headers.get('authorization')).toBeNull();
        expect(second.headers.get('x-antiphony-acting-actor')).toBeNull();
        // Both hops `manual`: workerd throws on `redirect: 'error'`.
        expect(fetchMock.mock.calls.map(([, init]) => init?.redirect)).toEqual(['manual', 'manual']);
    });

    it('does not follow a second redirect', async () => {
        postRead(promptPost());
        fetchMock
            .mockResolvedValueOnce(
                new Response(null, { status: 302, headers: { location: 'https://storage.example/signed?sig=1' } }),
            )
            .mockResolvedValueOnce(
                new Response(null, { status: 302, headers: { location: 'https://storage.example/again' } }),
            );

        const res = await get();
        expect(res.status).toBe(502);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('refuses a redirect to a non-https location', async () => {
        postRead(promptPost());
        fetchMock.mockResolvedValueOnce(
            new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest' } }),
        );

        const res = await get();
        expect(res.status).toBe(502);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('refuses to assert a phone-number-shaped acting actor to Antiphony', async () => {
        postRead(promptPost());

        const res = await get('p1', { headers: asUser('+15551234567') });
        expect(res.status).toBe(502);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('503s when APP_DID_SIGNING_KEY is not configured', async () => {
        postRead(promptPost());
        vi.stubEnv('APP_DID_SIGNING_KEY', undefined);
        const { resetAppDidKeyForTests } = await import('../../../lib/antiphony-service-auth.js');
        resetAppDidKeyForTests();

        const res = await get();
        expect(res.status).toBe(503);
        expect((await res.json()).error.code).toBe('UPSTREAM_NOT_CONFIGURED');
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('serves the generated tone from the local stub', async () => {
        vi.stubEnv('VOXPOP_ANTIPHONY_STUB', 'true');
        postRead(promptPost());

        const res = await get();
        const bytes = new Uint8Array(await res.arrayBuffer());

        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('audio/wav');
        expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe('RIFF');
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('leaves /by-author/audio to the public by-author route (registration order)', async () => {
        // `/by-author/{authorId}` and `/{postId}/audio` both match this URL.
        // An anonymous caller reaching the audio route would get a 401; the
        // public list answers instead.
        vi.mocked(callAntiphonyJson).mockResolvedValue(antiphonyPage([]));

        const res = await app().request('/api/v1/prompts/by-author/audio');

        expect(res.status).toBe(200);
        expect(callAntiphonyJson).toHaveBeenCalledWith(
            expect.anything(),
            'GET',
            expect.stringContaining('/api/v1/posts?'),
            expect.objectContaining({ actingActor: 'audio' }),
        );
        expect(fetchMock).not.toHaveBeenCalled();
    });
});
