import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Hono } from 'hono';
import { requestId } from '../middleware/request-id.js';
import {
    proxyGetToAntiphony,
    callAntiphonyJson,
    uploadBlobToAntiphony,
    antiphonyAudioSource,
    antiphonyBaseUrl,
    antiphonyServiceDid,
    looksLikePersonalIdentifier,
    type ProxyOptions,
    type CallOptions,
} from './antiphony-client.js';

/**
 * Unit tests for the Antiphony HTTP client / proxy helper. Drives the helper
 * through a tiny Hono app (so it gets a real `Context`) with `fetch` stubbed.
 */

process.env.LOG_LEVEL = 'silent';

function mkApp(upstreamPath: string, opts?: ProxyOptions) {
    const a = new Hono();
    a.use('*', requestId());
    a.get('/t/:x', (c) => proxyGetToAntiphony(c, upstreamPath, opts));
    return a;
}

function jsonUpstream(body: unknown, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
    });
}

describe('antiphonyBaseUrl', () => {
    const original = process.env.ANTIPHONY_API_BASE_URL;
    afterEach(() => {
        if (original === undefined) delete process.env.ANTIPHONY_API_BASE_URL;
        else process.env.ANTIPHONY_API_BASE_URL = original;
    });

    it('uses ANTIPHONY_API_BASE_URL and strips trailing slashes', () => {
        process.env.ANTIPHONY_API_BASE_URL = 'https://api.antiphony.dev/';
        expect(antiphonyBaseUrl()).toBe('https://api.antiphony.dev');
    });

    it('falls back to the local platform dev port when unset', () => {
        delete process.env.ANTIPHONY_API_BASE_URL;
        expect(antiphonyBaseUrl()).toBe('http://localhost:8090');
    });
});

describe('antiphonyServiceDid', () => {
    const originalBase = process.env.ANTIPHONY_API_BASE_URL;
    const originalDid = process.env.ANTIPHONY_SERVICE_DID;
    afterEach(() => {
        if (originalBase === undefined) delete process.env.ANTIPHONY_API_BASE_URL;
        else process.env.ANTIPHONY_API_BASE_URL = originalBase;
        if (originalDid === undefined) delete process.env.ANTIPHONY_SERVICE_DID;
        else process.env.ANTIPHONY_SERVICE_DID = originalDid;
    });

    it('derives did:web from the base URL host', () => {
        delete process.env.ANTIPHONY_SERVICE_DID;
        process.env.ANTIPHONY_API_BASE_URL = 'https://api.antiphony.dev';
        expect(antiphonyServiceDid()).toBe('did:web:api.antiphony.dev');
    });

    it('percent-encodes a port, as did:web requires', () => {
        delete process.env.ANTIPHONY_SERVICE_DID;
        process.env.ANTIPHONY_API_BASE_URL = 'http://localhost:8090';
        expect(antiphonyServiceDid()).toBe('did:web:localhost%3A8090');
    });

    it('tracks the base URL, so repointing the BFF cannot strand the audience', () => {
        delete process.env.ANTIPHONY_SERVICE_DID;
        process.env.ANTIPHONY_API_BASE_URL = 'https://staging.antiphony.dev';
        expect(antiphonyServiceDid()).toBe('did:web:staging.antiphony.dev');
    });

    it('honours an explicit override', () => {
        process.env.ANTIPHONY_API_BASE_URL = 'https://api.antiphony.dev';
        process.env.ANTIPHONY_SERVICE_DID = 'did:plc:abc123';
        expect(antiphonyServiceDid()).toBe('did:plc:abc123');
    });
});

describe('proxyGetToAntiphony', () => {
    beforeEach(() => {
        process.env.ANTIPHONY_API_BASE_URL = 'https://api.test';
        process.env.ANTIPHONY_SERVICE_TOKEN = 'a'.repeat(32);
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        delete process.env.ANTIPHONY_SERVICE_TOKEN;
    });

    it('relays the upstream envelope + status verbatim', async () => {
        const fetchMock = vi.fn().mockResolvedValue(jsonUpstream({ success: true, data: { ok: 1 } }));
        vi.stubGlobal('fetch', fetchMock);

        const res = await mkApp('/api/v1/organizations/slug/acme/profile').request('/t/acme');

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: { ok: 1 } });
        expect(fetchMock).toHaveBeenCalledWith(
            'https://api.test/api/v1/organizations/slug/acme/profile',
            expect.objectContaining({ method: 'GET' }),
        );
    });

    it('relays a non-2xx status (e.g. 404) verbatim', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
            jsonUpstream({ success: false, error: { message: 'nope' } }, 404),
        ));
        const res = await mkApp('/api/v1/organizations/slug/ghost/profile').request('/t/ghost');
        expect(res.status).toBe(404);
        expect((await res.json()).error.message).toBe('nope');
    });

    it('sends the service token + acting-actor header + query string when requested', async () => {
        const fetchMock = vi.fn().mockResolvedValue(jsonUpstream({ success: true, data: [] }));
        vi.stubGlobal('fetch', fetchMock);

        await mkApp('/api/v1/organizations/org-1/prompts', {
            actingActor: 'u-viewer',
            forwardQuery: true,
        }).request('/t/org-1?limit=3&publicOnly=true', { headers: { authorization: 'Bearer tok' } });

        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://api.test/api/v1/organizations/org-1/prompts?limit=3&publicOnly=true');
        const headers = init.headers as Record<string, string>;
        expect(headers.Authorization).toBe(`Bearer ${'a'.repeat(32)}`);
        expect(headers['X-Antiphony-Acting-Actor']).toBe('u-viewer');
        expect(headers['X-Request-ID']).toBeTruthy();
    });

    it('never forwards the caller\'s own Authorization header, and omits the acting-actor header by default', async () => {
        const fetchMock = vi.fn().mockResolvedValue(jsonUpstream({ success: true, data: null }));
        vi.stubGlobal('fetch', fetchMock);

        await mkApp('/api/v1/organizations/slug/acme/profile').request('/t/acme?leak=1', {
            headers: { authorization: 'Bearer secret' },
        });

        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://api.test/api/v1/organizations/slug/acme/profile');
        const headers = init.headers as Record<string, string>;
        expect(headers.Authorization).toBe(`Bearer ${'a'.repeat(32)}`);
        expect(headers['X-Antiphony-Acting-Actor']).toBeUndefined();
    });

    it('returns 503 without calling fetch when ANTIPHONY_SERVICE_TOKEN is unset', async () => {
        delete process.env.ANTIPHONY_SERVICE_TOKEN;
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);

        const res = await mkApp('/api/v1/organizations/slug/acme/profile').request('/t/acme');

        expect(res.status).toBe(503);
        expect((await res.json()).success).toBe(false);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('returns 502 when the upstream fetch throws', async () => {
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('ECONNREFUSED')));
        const res = await mkApp('/api/v1/organizations/slug/acme/profile').request('/t/acme');
        expect(res.status).toBe(502);
        expect((await res.json()).success).toBe(false);
    });

    it('returns 502 when reading the upstream BODY fails (connection dropped mid-response)', async () => {
        // `fetch` resolves on headers, so a mid-body failure rejects at
        // `.text()` — a second, separately-failing network op. Unguarded this
        // throws and surfaces as an opaque 500 instead of a 502.
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                status: 200,
                headers: { get: () => 'application/json' },
                text: () => Promise.reject(new Error('ECONNRESET')),
            }),
        );

        const res = await mkApp('/api/v1/organizations/slug/acme/profile').request('/t/acme');

        expect(res.status).toBe(502);
        expect((await res.json()).success).toBe(false);
    });

    it('returns 502 when the upstream returns non-JSON', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
            new Response('<html>bad gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } }),
        ));
        const res = await mkApp('/api/v1/organizations/slug/acme/profile').request('/t/acme');
        expect(res.status).toBe(502);
        expect((await res.json()).success).toBe(false);
    });
});

function mkJsonApp<T>(method: 'GET' | 'POST', upstreamPath: string, opts?: CallOptions) {
    const a = new Hono();
    a.use('*', requestId());
    a.get('/t', async (c) => c.json(await callAntiphonyJson<T>(c, method, upstreamPath, opts)));
    return a;
}

describe('callAntiphonyJson', () => {
    beforeEach(() => {
        process.env.ANTIPHONY_API_BASE_URL = 'https://api.test';
        process.env.ANTIPHONY_SERVICE_TOKEN = 'a'.repeat(32);
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        delete process.env.ANTIPHONY_SERVICE_TOKEN;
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

    it('returns { ok: false, status: 503 } without calling fetch when ANTIPHONY_SERVICE_TOKEN is unset', async () => {
        delete process.env.ANTIPHONY_SERVICE_TOKEN;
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

    it('reads the blob path of an unsigned (public) URL', () => {
        expect(antiphonyAudioSource(PROXY)).toEqual({ blobPath: 'blobs/voxpop/bafkreicid', signature: null });
    });

    it('carries the playback signature of a signed URL', () => {
        expect(antiphonyAudioSource(`${PROXY}&exp=1760003600&sig=AbC_-123`)).toEqual({
            blobPath: 'blobs/voxpop/bafkreicid',
            signature: { exp: '1760003600', sig: 'AbC_-123' },
        });
    });

    it('drops a signature that is not shaped like one, rather than forwarding it', () => {
        expect(antiphonyAudioSource(`${PROXY}&exp=soon&sig=abc`)?.signature).toBeNull();
        expect(antiphonyAudioSource(`${PROXY}&exp=1760003600&sig=a%26url%3Dx`)?.signature).toBeNull();
        expect(antiphonyAudioSource(`${PROXY}&exp=1760003600`)?.signature).toBeNull();
    });

    it('is null for anything that is not an Antiphony blob URL', () => {
        expect(antiphonyAudioSource('https://storage.googleapis.com/b/o?X-Goog-Signature=x')).toBeNull();
        expect(antiphonyAudioSource('https://api.antiphony.dev/api/v1/audio?url=blobs%2F..%2Fx')).toBeNull();
        expect(antiphonyAudioSource('not a url')).toBeNull();
    });
});

describe('uploadBlobToAntiphony', () => {
    beforeEach(() => {
        vi.unstubAllGlobals();
        process.env.ANTIPHONY_SERVICE_TOKEN = 'a'.repeat(32);
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        delete process.env.ANTIPHONY_SERVICE_TOKEN;
    });

    const BLOB = { $type: 'blob', ref: { $link: 'bafyaudio' }, mimeType: 'audio/webm', size: 3 };

    it('POSTs multipart to /audio/upload with the service token + acting actor, and returns the blob', async () => {
        const fetchMock = vi.fn().mockResolvedValue(jsonUpstream({ success: true, data: { blob: BLOB } }));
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
        expect(url).toContain('/api/v1/audio/upload');
        expect(init.method).toBe('POST');
        expect(init.headers.Authorization).toBe(`Bearer ${'a'.repeat(32)}`);
        expect(init.headers['X-Antiphony-Acting-Actor']).toBe('u-1');

        // Load-bearing: the body must be FormData and we must NOT set
        // Content-Type ourselves — fetch has to generate it so it carries the
        // multipart boundary. A hand-set header produces a boundary-less type
        // and the upstream parse fails.
        expect(init.body).toBeInstanceOf(FormData);
        expect(init.headers['Content-Type']).toBeUndefined();

        const file = (init.body as FormData).get('file');
        expect(file).toBeInstanceOf(File);
        expect((file as File).name).toBe('reply.webm');
        expect((file as File).type).toBe('audio/webm');
    });

    it('names the space in the form when one is given, and leaves the fields out otherwise', async () => {
        const fetchMock = vi.fn().mockImplementation(async () => jsonUpstream({ success: true, data: { blob: BLOB } }));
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

        const spaced = fetchMock.mock.calls[0][1].body as FormData;
        expect(spaced.get('spaceType')).toBe('audio.voxpop.space.replies');
        expect(spaced.get('skey')).toBe('p1');
        const flat = fetchMock.mock.calls[1][1].body as FormData;
        expect(flat.has('spaceType')).toBe(false);
        expect(flat.has('skey')).toBe(false);
    });

    it('relays an upstream failure instead of throwing', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue(
                jsonUpstream({ success: false, error: { message: 'too big' }, requestId: 'r' }, 400),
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
// in-memory fixture with NO service token and NO network — the branch a deployed
// env (flag unset) never enters. Stub-internal behaviour is covered in
// antiphony-stub.test.ts; this only locks the wiring + gating.
describe('callAntiphonyJson — VOXPOP_ANTIPHONY_STUB short-circuit', () => {
    beforeEach(() => {
        process.env.VOXPOP_ANTIPHONY_STUB = 'true';
        delete process.env.ANTIPHONY_SERVICE_TOKEN; // deliberately absent — the stub needs none
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        delete process.env.VOXPOP_ANTIPHONY_STUB;
    });

    it('serves fixture data without a token and without calling fetch', async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);

        const res = await mkJsonApp<{ kind: string }>('GET', '/api/v1/posts/seed-prompt-audio').request('/t');
        const result = await res.json();

        expect(result).toMatchObject({ ok: true, status: 200, data: { kind: 'prompt' } });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('is inert when the flag is unset (falls through to the real client)', async () => {
        delete process.env.VOXPOP_ANTIPHONY_STUB;
        // No token set ⇒ the real client fails closed with 503, proving the stub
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
    beforeEach(() => {
        process.env.ANTIPHONY_API_BASE_URL = 'https://api.test';
        process.env.ANTIPHONY_SERVICE_TOKEN = 'a'.repeat(32);
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        delete process.env.ANTIPHONY_SERVICE_TOKEN;
        delete process.env.VOXPOP_ANTIPHONY_STUB;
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
        process.env.VOXPOP_ANTIPHONY_STUB = 'true';

        const res = await mkJsonApp('GET', '/api/v1/posts/seed-prompt-audio', {
            actingActor: 'caller@example.com',
        }).request('/t');

        await expect(res.json()).resolves.toMatchObject({ ok: false, status: 500 });
    });
});
