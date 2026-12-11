import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';
import { decodeJwt, exportJWK, generateKeyPair } from 'jose';
import { requestId } from '../middleware/request-id.js';
import { resetAppDidKeyForTests } from './antiphony-service-auth.js';
import {
    callAntiphonyJson,
    getAntiphonyPost,
    listAntiphonyPosts,
    getAntiphonyThread,
    getAntiphonySpace,
    putAntiphonySpace,
    deleteAntiphonySpace,
    uploadBlobToAntiphony,
    registerWithAntiphony,
    antiphonyAudioSource,
    fetchAntiphonyAudio,
    antiphonyBaseUrl,
    antiphonyServiceDid,
    looksLikePersonalIdentifier,
    type CallOptions,
} from './antiphony-client.js';

let cachedTestSigningKeyJson: string | null = null;
async function testSigningKeyJson(): Promise<string> {
    if (!cachedTestSigningKeyJson) {
        const { privateKey } = await generateKeyPair('ES256', { extractable: true });
        cachedTestSigningKeyJson = JSON.stringify({ ...(await exportJWK(privateKey)), kid: '#atproto', alg: 'ES256' });
    }
    return cachedTestSigningKeyJson;
}

async function stubSigningKey(): Promise<void> {
    vi.stubEnv('APP_DID_SIGNING_KEY', await testSigningKeyJson());
    resetAppDidKeyForTests();
}

/**
 * Unit tests for the Antiphony HTTP/XRPC client helper. Drives the helper
 * through a tiny Hono app (so it gets a real `Context`) with `fetch` stubbed.
 */

function jsonUpstream(body: unknown, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
    });
}

describe('antiphonyBaseUrl', () => {
    it('uses ANTIPHONY_API_BASE_URL and strips trailing slashes', () => {
        vi.stubEnv('ANTIPHONY_API_BASE_URL', 'https://api.antiphony.dev/');
        expect(antiphonyBaseUrl()).toBe('https://api.antiphony.dev');
    });

    it('falls back to the local platform dev port when unset', () => {
        vi.stubEnv('ANTIPHONY_API_BASE_URL', undefined);
        expect(antiphonyBaseUrl()).toBe('http://localhost:8090');
    });
});

describe('antiphonyServiceDid', () => {
    it('derives did:web from the base URL host', () => {
        vi.stubEnv('ANTIPHONY_SERVICE_DID', undefined);
        vi.stubEnv('ANTIPHONY_API_BASE_URL', 'https://api.antiphony.dev');
        expect(antiphonyServiceDid()).toBe('did:web:api.antiphony.dev');
    });

    it('percent-encodes a port, as did:web requires', () => {
        vi.stubEnv('ANTIPHONY_SERVICE_DID', undefined);
        vi.stubEnv('ANTIPHONY_API_BASE_URL', 'http://localhost:8090');
        expect(antiphonyServiceDid()).toBe('did:web:localhost%3A8090');
    });

    it('tracks the base URL, so repointing the BFF cannot strand the audience', () => {
        vi.stubEnv('ANTIPHONY_SERVICE_DID', undefined);
        vi.stubEnv('ANTIPHONY_API_BASE_URL', 'https://staging.antiphony.dev');
        expect(antiphonyServiceDid()).toBe('did:web:staging.antiphony.dev');
    });

    it('honours an explicit override', () => {
        vi.stubEnv('ANTIPHONY_API_BASE_URL', 'https://api.antiphony.dev');
        vi.stubEnv('ANTIPHONY_SERVICE_DID', 'did:plc:abc123');
        expect(antiphonyServiceDid()).toBe('did:plc:abc123');
    });
});

describe('@antiphony/client XRPC queries (getAntiphonyPost, listAntiphonyPosts, getAntiphonyThread)', () => {
    beforeEach(async () => {
        vi.stubEnv('ANTIPHONY_API_BASE_URL', 'https://api.test');
        await stubSigningKey();
    });

    it('calls /xrpc/dev.antiphony.audio.getPost with ATProto service JWT and acting actor', async () => {
        const fetchMock = vi.fn().mockResolvedValue(jsonUpstream({ uri: 'at://did:plc:x/dev.antiphony.audio.post/p1' }));
        vi.stubGlobal('fetch', fetchMock);

        const a = new Hono();
        a.use('*', requestId());
        a.get('/t', async (c) => c.json(await getAntiphonyPost(c, 'p1', { actingActor: 'u-viewer' })));

        const res = await a.request('/t');
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.ok).toBe(true);

        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://api.test/xrpc/dev.antiphony.audio.getPost?id=p1');
        const headers = init.headers as Headers;
        const auth = headers.get('authorization') ?? '';
        expect(auth).toMatch(/^Bearer [^.]+\.[^.]+\.[^.]+$/);
        const claims = decodeJwt(auth.slice('Bearer '.length));
        expect(claims.lxm).toBe('dev.antiphony.audio.getPost');
        expect(headers.get('x-antiphony-service-auth')).toBeNull();
        expect(headers.get('x-antiphony-acting-actor')).toBe('u-viewer');
        expect(headers.get('x-request-id')).toBeTruthy();
    });

    it('calls /xrpc/dev.antiphony.audio.listPosts with query params and maps PostListView', async () => {
        const fetchMock = vi.fn().mockResolvedValue(
            jsonUpstream({ posts: [{ uri: 'at://did:plc:x/dev.antiphony.audio.post/p1' }], cursor: 'c1' }),
        );
        vi.stubGlobal('fetch', fetchMock);

        const res = await listAntiphonyPosts(null, { kind: 'prompt', limit: 10 }, { actingActor: 'u1' });
        expect(res.ok).toBe(true);
        expect(res.data).toEqual({
            items: [{ uri: 'at://did:plc:x/dev.antiphony.audio.post/p1' }],
            nextCursor: 'c1',
        });
        const [url] = fetchMock.mock.calls[0];
        const parsed = new URL(url as string);
        expect(parsed.pathname).toBe('/xrpc/dev.antiphony.audio.listPosts');
        expect(parsed.searchParams.get('kind')).toBe('prompt');
        expect(parsed.searchParams.get('limit')).toBe('10');
    });

    it('calls /xrpc/dev.antiphony.audio.getThread and maps replies', async () => {
        const fetchMock = vi.fn().mockResolvedValue(jsonUpstream({ parent: { uri: 'at://p1' }, replies: [], cursor: null }));
        vi.stubGlobal('fetch', fetchMock);

        const res = await getAntiphonyThread(null, { id: 'p1', limit: 25 }, { actingActor: 'u1' });
        expect(res.ok).toBe(true);
        const [url] = fetchMock.mock.calls[0];
        const parsed = new URL(url as string);
        expect(parsed.pathname).toBe('/xrpc/dev.antiphony.audio.getThread');
        expect(parsed.searchParams.get('id')).toBe('p1');
        expect(parsed.searchParams.get('limit')).toBe('25');
    });

    it('returns 503 without calling fetch when APP_DID_SIGNING_KEY is unset', async () => {
        vi.stubEnv('APP_DID_SIGNING_KEY', undefined);
        resetAppDidKeyForTests();
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);

        const res = await getAntiphonyPost(null, 'p1');
        expect(res.ok).toBe(false);
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('returns 502 when the upstream fetch throws', async () => {
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('ECONNREFUSED')));
        const res = await getAntiphonyPost(null, 'p1');
        expect(res.ok).toBe(false);
        expect(res.status).toBe(502);
    });

    it('calls /xrpc/dev.antiphony.space.getSpace with type and skey', async () => {
        const fetchMock = vi.fn().mockResolvedValue(
            jsonUpstream({
                uri: 'at:space/did:web:voxpop.audio/audio.voxpop.space.replies/p1',
                type: 'audio.voxpop.space.replies',
                skey: 'p1',
                readPolicy: 'managing-app',
                writePolicy: 'managing-app',
            }),
        );
        vi.stubGlobal('fetch', fetchMock);

        const res = await getAntiphonySpace(null, { type: 'audio.voxpop.space.replies', skey: 'p1' });
        expect(res.ok).toBe(true);
        const [url] = fetchMock.mock.calls[0];
        const parsed = new URL(url as string);
        expect(parsed.pathname).toBe('/xrpc/dev.antiphony.space.getSpace');
        expect(parsed.searchParams.get('type')).toBe('audio.voxpop.space.replies');
        expect(parsed.searchParams.get('skey')).toBe('p1');
    });

    it('calls /xrpc/dev.antiphony.space.putSpace with JSON body', async () => {
        const fetchMock = vi.fn().mockResolvedValue(
            jsonUpstream({
                uri: 'at:space/did:web:voxpop.audio/audio.voxpop.space.replies/p1',
                type: 'audio.voxpop.space.replies',
                skey: 'p1',
                readPolicy: 'managing-app',
                writePolicy: 'managing-app',
            }),
        );
        vi.stubGlobal('fetch', fetchMock);

        const res = await putAntiphonySpace(null, {
            type: 'audio.voxpop.space.replies',
            skey: 'p1',
            readPolicy: 'managing-app',
            writePolicy: 'managing-app',
        });
        expect(res.ok).toBe(true);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://api.test/xrpc/dev.antiphony.space.putSpace');
        expect(init.method).toBe('POST');
        expect(JSON.parse(init.body as string)).toEqual({
            type: 'audio.voxpop.space.replies',
            skey: 'p1',
            readPolicy: 'managing-app',
            writePolicy: 'managing-app',
        });
    });

    it('calls /xrpc/dev.antiphony.space.deleteSpace and preserves SpaceNotEmpty 409', async () => {
        const fetchMock = vi.fn().mockResolvedValue(
            jsonUpstream({ error: 'SpaceNotEmpty', message: 'Space still holds posts' }, 409),
        );
        vi.stubGlobal('fetch', fetchMock);

        const res = await deleteAntiphonySpace(null, { type: 'audio.voxpop.space.replies', skey: 'p1' });
        expect(res).toMatchObject({
            ok: false,
            status: 409,
            errorBody: { success: false, error: { code: 'SpaceNotEmpty' } },
        });
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://api.test/xrpc/dev.antiphony.space.deleteSpace');
        expect(init.method).toBe('POST');
    });
});

function mkJsonApp<T>(method: 'GET' | 'POST', upstreamPath: string, opts?: CallOptions) {
    const a = new Hono();
    a.use('*', requestId());
    a.get('/t', async (c) => c.json(await callAntiphonyJson<T>(c, method, upstreamPath, opts)));
    return a;
}

describe('callAntiphonyJson', () => {
    beforeEach(async () => {
        vi.stubEnv('ANTIPHONY_API_BASE_URL', 'https://api.test');
        await stubSigningKey();
    });

    it('reads a deleted post (410 PostDeleted) as a 404, flagged deleted', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue(
                jsonUpstream({ error: 'PostDeleted', message: 'Post deleted' }, 410),
            ),
        );

        const result = await (await mkJsonApp('GET', '/api/v1/posts/p1').request('/t')).json();

        expect(result).toMatchObject({
            ok: false,
            status: 404,
            deleted: true,
            errorBody: { success: false, error: { code: 'POST_DELETED' } },
        });
    });

    it('leaves any other 410 alone', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue(jsonUpstream({ success: false, error: { message: 'Gone' }, requestId: 'up' }, 410)),
        );

        const result = await (await mkJsonApp('GET', '/api/v1/posts/p1').request('/t')).json();

        expect(result).toMatchObject({ ok: false, status: 410 });
        expect(result).not.toHaveProperty('deleted');
    });

    it('unwraps a success envelope into { ok: true, data }', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonUpstream({ success: true, data: { postId: 'p1' } })));

        const res = await mkJsonApp('POST', '/api/v1/posts', { body: { text: 'hi' } }).request('/t');
        const result = await res.json();

        expect(result).toEqual({ ok: true, status: 200, data: { postId: 'p1' } });
    });

    it('sends the body as JSON with Content-Type, plus Idempotency-Key when set', async () => {
        const fetchMock = vi.fn().mockResolvedValue(jsonUpstream({ success: true, data: { postId: 'p1' } }));
        vi.stubGlobal('fetch', fetchMock);

        await mkJsonApp('POST', '/api/v1/posts', {
            body: { text: 'hi' },
            actingActor: 'u-1',
            idempotencyKey: 'key-1',
        }).request('/t');

        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://api.test/api/v1/posts');
        expect(init.method).toBe('POST');
        expect(init.body).toBe(JSON.stringify({ text: 'hi' }));
        const headers = init.headers as Record<string, string>;
        expect(headers['Content-Type']).toBe('application/json');
        expect(headers['Idempotency-Key']).toBe('key-1');
        expect(headers['X-Antiphony-Acting-Actor']).toBe('u-1');
    });

    /*
     * The acting-actor DID (`specs/service-auth.md` in `bbthorson/antiphony`):
     * optional, and stamped as `authorDid` on created posts. The two assertions
     * below are the whole contract from this side — it rides ALONGSIDE the
     * acting actor (which stays the Firebase uid, because it doubles as the
     * read-side author/viewer join key), and it is absent when there is no
     * linked identity.
     */
    it('sends the acting-actor DID alongside — not instead of — the acting actor', async () => {
        const fetchMock = vi.fn().mockResolvedValue(jsonUpstream({ success: true, data: { postId: 'p1' } }));
        vi.stubGlobal('fetch', fetchMock);

        await mkJsonApp('POST', '/api/v1/posts', {
            body: { text: 'hi' },
            actingActor: 'u-1',
            actingActorDid: 'did:plc:abc123',
        }).request('/t');

        const headers = fetchMock.mock.calls[0][1].headers as Record<string, string>;
        expect(headers['X-Antiphony-Acting-Actor']).toBe('u-1');
        expect(headers['X-Antiphony-Acting-Actor-Did']).toBe('did:plc:abc123');
    });

    /*
     * The replier path. Phone-OTP users and voicemail callers have no DID, so
     * their post creates must go out exactly as they did before this header
     * existed — an empty-string or `undefined` header would be a new value on
     * the wire for every reply in the product.
     */
    it('omits the DID header entirely when the actor has no linked identity', async () => {
        const fetchMock = vi.fn().mockResolvedValue(jsonUpstream({ success: true, data: { postId: 'p1' } }));
        vi.stubGlobal('fetch', fetchMock);

        await mkJsonApp('POST', '/api/v1/posts', {
            body: { text: 'hi' },
            actingActor: 'u-replier',
        }).request('/t');

        const headers = fetchMock.mock.calls[0][1].headers as Record<string, string>;
        expect(headers['X-Antiphony-Acting-Actor']).toBe('u-replier');
        expect('X-Antiphony-Acting-Actor-Did' in headers).toBe(false);
    });

    it('relays a non-2xx upstream envelope as { ok: false, errorBody }', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
            jsonUpstream({ success: false, error: { message: 'Only the thread participants can reply here' } }, 403),
        ));

        const res = await mkJsonApp('POST', '/api/v1/posts', { body: {} }).request('/t');
        const result = await res.json();

        expect(result.ok).toBe(false);
        expect(result.status).toBe(403);
        expect(result.errorBody.error.message).toBe('Only the thread participants can reply here');
    });

    it('returns { ok: false, status: 503 } without calling fetch when APP_DID_SIGNING_KEY is unset', async () => {
        vi.stubEnv('APP_DID_SIGNING_KEY', undefined);
        resetAppDidKeyForTests();
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);

        const res = await mkJsonApp('POST', '/api/v1/posts', { body: {} }).request('/t');
        const result = await res.json();

        expect(result.ok).toBe(false);
        expect(result.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('returns { ok: false, status: 502 } when the upstream fetch throws', async () => {
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('ECONNREFUSED')));

        const res = await mkJsonApp('POST', '/api/v1/posts', { body: {} }).request('/t');
        const result = await res.json();

        expect(result.ok).toBe(false);
        expect(result.status).toBe(502);
    });

    it('returns { ok: false, status: 502 } when the upstream returns non-JSON', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
            new Response('<html>bad gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } }),
        ));

        const res = await mkJsonApp('POST', '/api/v1/posts', { body: {} }).request('/t');
        const result = await res.json();

        expect(result.ok).toBe(false);
        expect(result.status).toBe(502);
    });

    it('returns { ok: false, status: 502 } when the upstream body is not valid JSON despite a JSON content-type', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
            new Response('not actually json', { status: 200, headers: { 'content-type': 'application/json' } }),
        ));

        const res = await mkJsonApp('GET', '/api/v1/posts/p1').request('/t');
        const result = await res.json();

        expect(result.ok).toBe(false);
        expect(result.status).toBe(502);
    });
});

describe('antiphonyAudioSource', () => {
    const PROXY = 'https://api.antiphony.dev/api/v1/audio?url=blobs%2Fvoxpop%2Fbafkreicid';

    it('reads the blob path and CID of an unsigned (public) URL', () => {
        expect(antiphonyAudioSource(PROXY)).toEqual({ blobPath: 'blobs/voxpop/bafkreicid', cid: 'bafkreicid' });
    });

    it('ignores a playback signature: the BFF reads with its own service auth', () => {
        expect(antiphonyAudioSource(`${PROXY}&v=2&exp=1760003600&sig=AbC_-123`)).toEqual({
            blobPath: 'blobs/voxpop/bafkreicid',
            cid: 'bafkreicid',
        });
    });

    it('accepts AT Protocol DID tenant segments (did:web and did:plc)', () => {
        expect(
            antiphonyAudioSource('https://api.antiphony.dev/api/v1/audio?url=blobs%2Fdid%3Aweb%3Adid.voxpop.audio%2Fbafkreicid'),
        ).toEqual({ blobPath: 'blobs/did:web:did.voxpop.audio/bafkreicid', cid: 'bafkreicid' });
        expect(antiphonyAudioSource('https://api.antiphony.dev/api/v1/audio?url=blobs%2Fdid%3Aplc%3Aabc%2Fbafkreicid')?.cid).toBe(
            'bafkreicid',
        );
    });

    it('is null for anything that is not an Antiphony blob URL', () => {
        expect(antiphonyAudioSource('https://storage.googleapis.com/b/o?X-Goog-Signature=x')).toBeNull();
        expect(antiphonyAudioSource('https://api.antiphony.dev/api/v1/audio?url=blobs%2F..%2Fx')).toBeNull();
        expect(antiphonyAudioSource('https://api.antiphony.dev/api/v1/audio?url=blobs%2Fdid:web:a..b%2Fx')).toBeNull();
        expect(antiphonyAudioSource('https://api.antiphony.dev/api/v1/audio?url=blobs%2F.hidden%2Fx')).toBeNull();
        expect(antiphonyAudioSource('ftp://api.antiphony.dev/api/v1/audio?url=blobs%2Fvoxpop%2Fx')).toBeNull();
        expect(antiphonyAudioSource('not a url')).toBeNull();
    });
});

describe('fetchAntiphonyAudio', () => {
    const SOURCE = { blobPath: 'blobs/voxpop/bafkreicid', cid: 'bafkreicid' };

    beforeEach(async () => {
        vi.stubEnv('ANTIPHONY_API_BASE_URL', 'https://api.test');
        await stubSigningKey();
    });

    function audioUpstream(bytes: number, headers: Record<string, string> = {}) {
        return new Response(new Uint8Array(bytes), {
            status: 200,
            headers: { 'content-type': 'audio/webm', 'content-length': String(bytes), ...headers },
        });
    }

    async function run(opts: Parameters<typeof fetchAntiphonyAudio>[2]) {
        const a = new Hono();
        a.use('*', requestId());
        a.get('/t', async (c) => {
            const r = await fetchAntiphonyAudio(c, SOURCE, opts);
            if (!r.ok) return c.json(r);
            const bytes = await new Response(r.body).arrayBuffer().then(
                (b) => b.byteLength,
                () => 'truncated',
            );
            return c.json({ ok: true, contentType: r.contentType, contentLength: r.contentLength, bytes });
        });
        return (await a.request('/t')).json();
    }

    it('reads the CID through getAudio with service auth and the acting actor', async () => {
        const fetchMock = vi.fn().mockResolvedValue(audioUpstream(3));
        vi.stubGlobal('fetch', fetchMock);

        await expect(run({ actingActor: 'u-viewer' })).resolves.toEqual({
            ok: true,
            contentType: 'audio/webm',
            contentLength: 3,
            bytes: 3,
        });
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://api.test/xrpc/dev.antiphony.audio.getAudio?cid=bafkreicid');
        const headers = init.headers as Headers;
        const claims = decodeJwt((headers.get('authorization') ?? '').slice('Bearer '.length));
        expect(claims.lxm).toBe('dev.antiphony.audio.getAudio');
        expect(headers.get('x-antiphony-acting-actor')).toBe('u-viewer');
        // A redirect is never followed: the service token must not travel on.
        expect(init.redirect).toBe('manual');
    });

    it('asks for a rendition and a range when given them', async () => {
        const fetchMock = vi.fn().mockResolvedValue(audioUpstream(1, { 'content-type': 'audio/mpeg' }));
        vi.stubGlobal('fetch', fetchMock);

        await run({ actingActor: 'u1', format: 'mp3', range: 'bytes=0-0' });
        const [url, init] = fetchMock.mock.calls[0];
        expect(new URL(url).searchParams.get('format')).toBe('mp3');
        expect((init.headers as Headers).get('range')).toBe('bytes=0-0');
    });

    it('maps a 404 to AUDIO_NOT_FOUND and any other refusal to UPSTREAM_UNAVAILABLE', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonUpstream({ error: 'NotFound', message: 'no' }, 404)));
        await expect(run({ actingActor: 'u1' })).resolves.toMatchObject({ ok: false, status: 404, code: 'AUDIO_NOT_FOUND' });

        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonUpstream({ error: 'Forbidden', message: 'no' }, 403)));
        await expect(run({ actingActor: 'u1' })).resolves.toMatchObject({
            ok: false,
            status: 502,
            code: 'UPSTREAM_UNAVAILABLE',
        });

        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('network down')));
        await expect(run({ actingActor: 'u1' })).resolves.toMatchObject({ ok: false, code: 'UPSTREAM_UNAVAILABLE' });
    });

    it('refuses a body that is not audio rather than relaying it', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>', { headers: { 'content-type': 'text/html' } })));
        await expect(run({ actingActor: 'u1' })).resolves.toMatchObject({ ok: false, code: 'UPSTREAM_UNAVAILABLE' });
    });

    it('refuses a declared length over maxBytes, and truncates an undeclared one', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(audioUpstream(10)));
        await expect(run({ actingActor: 'u1', maxBytes: 5 })).resolves.toMatchObject({ ok: false, code: 'AUDIO_TOO_LARGE' });

        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue(new Response(new Uint8Array(10), { headers: { 'content-type': 'audio/webm' } })),
        );
        await expect(run({ actingActor: 'u1', maxBytes: 5 })).resolves.toMatchObject({ ok: true, bytes: 'truncated' });
    });

    it('streams without a cap when no maxBytes is given', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(audioUpstream(10)));
        await expect(run({ actingActor: 'u1' })).resolves.toMatchObject({ ok: true, bytes: 10 });
    });

    it('refuses an acting actor that looks like a phone number, without calling out', async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);
        await expect(run({ actingActor: '+15551234567' })).resolves.toMatchObject({ ok: false });
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

describe('uploadBlobToAntiphony', () => {
    beforeEach(async () => {
        await stubSigningKey();
    });

    const BLOB = { $type: 'blob', ref: { $link: 'bafyaudio' }, mimeType: 'audio/webm', size: 3 };

    it('POSTs raw audio bytes to /xrpc/dev.antiphony.audio.uploadAudio with an ATProto service JWT + acting actor, and returns the blob', async () => {
        const fetchMock = vi.fn().mockResolvedValue(jsonUpstream({ blob: BLOB }));
        vi.stubGlobal('fetch', fetchMock);

        const a = new Hono();
        a.use('*', requestId());
        a.post('/u', async (c) => {
            const r = await uploadBlobToAntiphony(c, {
                file: new File([new Uint8Array([1, 2, 3])], 'reply.webm', { type: 'audio/webm' }),
                filename: 'reply.webm',
                actingActor: 'u-1',
            });
            return c.json(r);
        });

        const res = await a.request('/u', { method: 'POST' });
        await expect(res.json()).resolves.toMatchObject({ ok: true, data: { blob: BLOB } });

        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toContain('/xrpc/dev.antiphony.audio.uploadAudio');
        expect(init.method).toBe('POST');
        expect(init.headers.Authorization).toMatch(/^Bearer [^.]+\.[^.]+\.[^.]+$/);
        expect(init.headers['X-Antiphony-Acting-Actor']).toBe('u-1');
        expect(init.headers['Content-Type']).toBe('audio/webm');
        expect(init.body).toBeInstanceOf(Blob);
    });

    it('names the space in the query string when one is given, and leaves the params out otherwise', async () => {
        const fetchMock = vi.fn().mockImplementation(async () => jsonUpstream({ blob: BLOB }));
        vi.stubGlobal('fetch', fetchMock);

        const a = new Hono();
        a.use('*', requestId());
        a.post('/u', async (c) => {
            const file = new File([new Uint8Array([1])], 'reply.webm', { type: 'audio/webm' });
            await uploadBlobToAntiphony(c, {
                file,
                filename: 'reply.webm',
                actingActor: 'u-1',
                space: { type: 'audio.voxpop.space.replies', skey: 'p1' },
            });
            await uploadBlobToAntiphony(c, { file, filename: 'prompt.webm', actingActor: 'u-1' });
            return c.json({});
        });
        await a.request('/u', { method: 'POST' });

        const spacedUrl = new URL(fetchMock.mock.calls[0][0]);
        expect(spacedUrl.searchParams.get('spaceType')).toBe('audio.voxpop.space.replies');
        expect(spacedUrl.searchParams.get('skey')).toBe('p1');
        const flatUrl = new URL(fetchMock.mock.calls[1][0]);
        expect(flatUrl.searchParams.has('spaceType')).toBe(false);
        expect(flatUrl.searchParams.has('skey')).toBe(false);
    });

    it('relays an upstream XRPC failure instead of throwing', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue(
                jsonUpstream({ error: 'PayloadTooLarge', message: 'too big' }, 400),
            ),
        );

        const a = new Hono();
        a.use('*', requestId());
        a.post('/u', async (c) => {
            const r = await uploadBlobToAntiphony(c, {
                file: new File([new Uint8Array([1])], 'a.webm', { type: 'audio/webm' }),
                filename: 'a.webm',
                actingActor: 'u-1',
            });
            return c.json(r);
        });

        const res = await a.request('/u', { method: 'POST' });
        await expect(res.json()).resolves.toMatchObject({
            ok: false,
            status: 400,
            errorBody: { error: { message: 'too big' } },
        });
    });
});

// The local-dev stub short-circuit (tech-debt #10, archived to
// docs/archive/tech-debt-resolved-2026H1.md). Proves the funnel hook in
// `fetchUpstream`: with VOXPOP_ANTIPHONY_STUB=true, calls resolve from the
// in-memory fixture with NO signing key and NO network — the branch a deployed
// env (flag unset) never enters. Stub-internal behaviour is covered in
// antiphony-stub.test.ts; this only locks the wiring + gating.
describe('callAntiphonyJson — VOXPOP_ANTIPHONY_STUB short-circuit', () => {
    beforeEach(() => {
        vi.stubEnv('VOXPOP_ANTIPHONY_STUB', 'true');
        vi.stubEnv('APP_DID_SIGNING_KEY', undefined); // deliberately absent — the stub needs none
        resetAppDidKeyForTests();
    });

    it('serves fixture data without a signing key and without calling fetch', async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);

        const res = await mkJsonApp<{ kind: string }>('GET', '/api/v1/posts/seed-prompt-audio').request('/t');
        const result = await res.json();

        expect(result).toMatchObject({ ok: true, status: 200, data: { kind: 'prompt' } });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('is inert when the flag is unset (falls through to the real client)', async () => {
        vi.stubEnv('VOXPOP_ANTIPHONY_STUB', undefined);
        // No signing key set ⇒ the real client fails closed with 503, proving the stub
        // branch was NOT taken.
        const res = await mkJsonApp('GET', '/api/v1/posts/seed-prompt-audio').request('/t');
        await expect(res.json()).resolves.toMatchObject({ ok: false, status: 503 });
    });
});

/*
 * Attribution is app-owned (antiphony `specs/atproto-authority-model.md` § D5):
 * the phone↔uid mapping lives only in Vox Pop's `users` table, and Antiphony only
 * ever sees the opaque uid. These pin the guard that keeps it that way.
 */
describe('looksLikePersonalIdentifier', () => {
    it.each([
        ['+15551234567'],
        ['15551234567'],
        ['+1 (555) 123-4567'],
        ['555.123.4567'],
        ['someone@example.com'],
    ])('flags %s', (value) => {
        expect(looksLikePersonalIdentifier(value)).toBe(true);
    });

    it.each([
        ['Ab3dEf6hIj9kLm2nOp5qRs8tUv1w'], // a `newUid`: 28 chars from [A-Za-z0-9]
        ['1234567890123456789012345678'], // an all-digit uid is still too long to be a phone number
        ['u-viewer'],
        ['did:plc:abc123'],
    ])('passes %s', (value) => {
        expect(looksLikePersonalIdentifier(value)).toBe(false);
    });
});

describe('callAntiphonyJson — personal-identifier guard', () => {
    beforeEach(async () => {
        vi.stubEnv('ANTIPHONY_API_BASE_URL', 'https://api.test');
        await stubSigningKey();
    });

    it('refuses a phone-shaped acting actor without calling Antiphony', async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);

        const res = await mkJsonApp('POST', '/api/v1/posts', {
            body: { text: 'hi' },
            actingActor: '+15551234567',
        }).request('/t');

        await expect(res.json()).resolves.toMatchObject({ ok: false, status: 500 });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('refuses it on the local stub too, so dev runs catch the bug', async () => {
        vi.stubEnv('VOXPOP_ANTIPHONY_STUB', 'true');

        const res = await mkJsonApp('GET', '/api/v1/posts/seed-prompt-audio', {
            actingActor: 'caller@example.com',
        }).request('/t');

        await expect(res.json()).resolves.toMatchObject({ ok: false, status: 500 });
    });
});

describe('registerWithAntiphony', () => {
    beforeEach(async () => {
        vi.stubEnv('ANTIPHONY_API_BASE_URL', 'https://api.test');
        vi.stubEnv('VOXPOP_ANTIPHONY_STUB', undefined);
        await stubSigningKey();
    });

    it('POSTs to /xrpc/dev.antiphony.tenant.register with an ATProto service JWT bound to the NSID', async () => {
        const fetchMock = vi.fn().mockResolvedValue(
            jsonUpstream({
                did: 'did:web:did.voxpop.audio',
                displayName: 'VoxPop',
                webhookUrl: 'https://api.voxpop.audio/api/v1/webhooks/antiphony',
                registeredAt: '2026-12-01T00:00:00.000Z',
                updatedAt: '2026-12-01T00:00:00.000Z',
            }),
        );
        vi.stubGlobal('fetch', fetchMock);

        const outcome = await registerWithAntiphony(null, {
            displayName: 'VoxPop',
            webhookUrl: 'https://api.voxpop.audio/api/v1/webhooks/antiphony',
        });

        expect(outcome.ok).toBe(true);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://api.test/xrpc/dev.antiphony.tenant.register');
        expect(init.method).toBe('POST');
        expect(JSON.parse(init.body as string)).toEqual({
            displayName: 'VoxPop',
            webhookUrl: 'https://api.voxpop.audio/api/v1/webhooks/antiphony',
        });
        const headers = init.headers as Record<string, string>;
        expect(headers.Authorization).toMatch(/^Bearer [^.]+\.[^.]+\.[^.]+$/);
        const claims = decodeJwt(headers.Authorization.slice('Bearer '.length));
        expect(claims.lxm).toBe('dev.antiphony.tenant.register');
        expect(claims.iss).toBe('did:web:did.voxpop.audio');
    });

    it('auto-registers and retries once when fetchUpstream receives 403 unregistered tenant', async () => {
        const fetchMock = vi
            .fn()
            .mockResolvedValueOnce(
                jsonUpstream(
                    {
                        success: false,
                        error: {
                            message: 'Application DID is not registered; call dev.antiphony.tenant.register first',
                        },
                    },
                    403,
                ),
            )
            .mockResolvedValueOnce(
                jsonUpstream({
                    did: 'did:web:did.voxpop.audio',
                    displayName: 'VoxPop',
                    webhookUrl: 'https://api.voxpop.audio/api/v1/webhooks/antiphony',
                    registeredAt: '2026-12-01T00:00:00.000Z',
                    updatedAt: '2026-12-01T00:00:00.000Z',
                }),
            )
            .mockResolvedValueOnce(jsonUpstream({ success: true, data: { postId: 'p1' } }));
        vi.stubGlobal('fetch', fetchMock);

        const res = await mkJsonApp('POST', '/api/v1/posts', { body: { text: 'hi' } }).request('/t');
        const result = await res.json();

        expect(result).toEqual({ ok: true, status: 200, data: { postId: 'p1' } });
        expect(fetchMock).toHaveBeenCalledTimes(3);
        expect(fetchMock.mock.calls[0][0]).toBe('https://api.test/api/v1/posts');
        expect(fetchMock.mock.calls[1][0]).toBe('https://api.test/xrpc/dev.antiphony.tenant.register');
        expect(JSON.parse(fetchMock.mock.calls[1][1].body as string)).toEqual({
            displayName: 'VoxPop',
            webhookUrl: 'https://api.voxpop.audio/api/v1/webhooks/antiphony',
        });
        expect(fetchMock.mock.calls[2][0]).toBe('https://api.test/api/v1/posts');
    });

    it('auto-registers and retries once when @antiphony/client XRPC call receives 403 unregistered tenant', async () => {
        const fetchMock = vi
            .fn()
            .mockResolvedValueOnce(
                jsonUpstream(
                    {
                        error: 'Forbidden',
                        message: 'Application DID is not registered; call dev.antiphony.tenant.register first',
                    },
                    403,
                ),
            )
            .mockResolvedValueOnce(
                jsonUpstream({
                    did: 'did:web:did.voxpop.audio',
                    displayName: 'VoxPop',
                    webhookUrl: 'https://api.voxpop.audio/api/v1/webhooks/antiphony',
                    registeredAt: '2026-12-01T00:00:00.000Z',
                    updatedAt: '2026-12-01T00:00:00.000Z',
                }),
            )
            .mockResolvedValueOnce(jsonUpstream({ uri: 'at://did:plc:x/dev.antiphony.audio.post/p1' }));
        vi.stubGlobal('fetch', fetchMock);

        const res = await getAntiphonyPost(null, 'p1', { actingActor: 'u-1' });

        expect(res.ok).toBe(true);
        expect(fetchMock).toHaveBeenCalledTimes(3);
        expect(fetchMock.mock.calls[0][0]).toBe('https://api.test/xrpc/dev.antiphony.audio.getPost?id=p1');
        expect(fetchMock.mock.calls[1][0]).toBe('https://api.test/xrpc/dev.antiphony.tenant.register');
        expect(fetchMock.mock.calls[2][0]).toBe('https://api.test/xrpc/dev.antiphony.audio.getPost?id=p1');
    });

    it('does not loop when auto-registration itself fails with 403', async () => {
        const fetchMock = vi
            .fn()
            .mockResolvedValueOnce(
                jsonUpstream(
                    {
                        success: false,
                        error: {
                            message: 'Application DID is not registered; call dev.antiphony.tenant.register first',
                        },
                    },
                    403,
                ),
            )
            .mockResolvedValueOnce(
                jsonUpstream({ error: 'Forbidden', message: 'Application DID is not allowed' }, 403),
            );
        vi.stubGlobal('fetch', fetchMock);

        const res = await mkJsonApp('GET', '/api/v1/posts/p1').request('/t');
        const result = await res.json();

        expect(result.ok).toBe(false);
        expect(result.status).toBe(403);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });
});
