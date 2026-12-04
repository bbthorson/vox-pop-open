import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';
import { z } from 'zod';
import { decodeJwt, exportJWK, generateKeyPair } from 'jose';
import { XRPC_NSID } from 'shared/nsid';
import { TenantStatsSchema } from 'shared/types/stats';
import { requestId } from '../middleware/request-id.js';
import { resetAppDidKeyForTests } from './antiphony-service-auth.js';
import { resetAntiphonyStub } from './antiphony-stub.js';
import { callAntiphonyXrpc, xrpcPath, XRPC_UNKNOWN_ERROR, type XrpcCall } from './antiphony-xrpc.js';

/**
 * Tests for the XRPC caller. Driven through a tiny Hono app so it gets a real
 * `Context` (and a request id), with `fetch` stubbed, the way
 * `antiphony-client.test.ts` drives the REST helpers.
 */

const STATS = {
    posts: {
        totals: { posts: 12, prompts: 4, replies: 8 },
        windows: { last24h: { posts: 1, prompts: 0, replies: 1 }, last7d: { posts: 3, prompts: 1, replies: 2 } },
    },
    remotePosts: {
        totals: { posts: 2, prompts: 1, replies: 1 },
        windows: { last24h: { posts: 0, prompts: 0, replies: 0 }, last7d: { posts: 2, prompts: 1, replies: 1 } },
    },
    asOf: '2026-11-11T00:00:00.000Z',
};

const RemotePostsSchema = z.object({ posts: z.array(z.object({ uri: z.string() })) });

function json(body: unknown, status = 200) {
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** Run one call inside a request, returning the result as the handler saw it. */
async function run<T>(call: XrpcCall, schema: z.ZodType<T>) {
    const a = new Hono();
    a.use('*', requestId());
    a.get('/t', async (c) => c.json(await callAntiphonyXrpc(c, call, schema)));
    const res = await a.request('/t');
    return res.json();
}

let cachedSigningKeyJson: string | null = null;
async function testSigningKeyJson(): Promise<string> {
    if (!cachedSigningKeyJson) {
        const { privateKey } = await generateKeyPair('ES256', { extractable: true });
        cachedSigningKeyJson = JSON.stringify({ ...(await exportJWK(privateKey)), kid: '#atproto', alg: 'ES256' });
    }
    return cachedSigningKeyJson;
}

const getStats: XrpcCall = { type: 'query', nsid: XRPC_NSID.GetStats };

beforeEach(async () => {
    vi.stubEnv('ANTIPHONY_API_BASE_URL', 'https://api.test');
    vi.stubEnv('VOXPOP_ANTIPHONY_STUB', undefined);
    vi.stubEnv('APP_DID_SIGNING_KEY', await testSigningKeyJson());
    resetAppDidKeyForTests();
});

describe('xrpcPath', () => {
    it('repeats an array parameter and skips undefined ones', () => {
        expect(
            xrpcPath(XRPC_NSID.GetRemotePosts, { uris: ['at://a/x/1', 'at://b/x/2'], limit: 5, cursor: undefined }),
        ).toBe('/xrpc/dev.antiphony.audio.getRemotePosts?uris=at%3A%2F%2Fa%2Fx%2F1&uris=at%3A%2F%2Fb%2Fx%2F2&limit=5');
    });

    it('has no query string when there are no parameters', () => {
        expect(xrpcPath(XRPC_NSID.GetStats)).toBe('/xrpc/dev.antiphony.tenant.getStats');
    });
});

describe('callAntiphonyXrpc — request shape', () => {
    it('sends a query as GET to /xrpc/{nsid} with an ATProto service JWT and request id, no body', async () => {
        const fetchMock = vi.fn().mockResolvedValue(json(STATS));
        vi.stubGlobal('fetch', fetchMock);

        await run(getStats, TenantStatsSchema);

        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://api.test/xrpc/dev.antiphony.tenant.getStats');
        expect(init.method).toBe('GET');
        expect(init.body).toBeUndefined();
        const headers = init.headers as Record<string, string>;
        expect(headers.Authorization).toMatch(/^Bearer [^.]+\.[^.]+\.[^.]+$/);
        expect(headers['X-Request-ID']).toBeTruthy();
        // getStats is tenant-level: no acting actor is asserted.
        expect(headers['X-Antiphony-Acting-Actor']).toBeUndefined();
    });

    it('repeats a repeated parameter in the query string', async () => {
        const fetchMock = vi.fn().mockResolvedValue(json({ posts: [] }));
        vi.stubGlobal('fetch', fetchMock);

        await run({ type: 'query', nsid: XRPC_NSID.GetRemotePosts, params: { uris: ['u1', 'u2'] } }, RemotePostsSchema);

        const url = new URL(fetchMock.mock.calls[0][0]);
        expect(url.pathname).toBe('/xrpc/dev.antiphony.audio.getRemotePosts');
        expect(url.searchParams.getAll('uris')).toEqual(['u1', 'u2']);
    });

    it('sends a procedure as POST with a JSON body', async () => {
        const fetchMock = vi.fn().mockResolvedValue(json({ uri: 'at://x' }));
        vi.stubGlobal('fetch', fetchMock);

        const input = { uri: 'at://did:plc:org/dev.antiphony.audio.post/1' };
        await run({ type: 'procedure', nsid: XRPC_NSID.RegisterPost, input }, z.object({ uri: z.string() }));

        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://api.test/xrpc/dev.antiphony.audio.registerPost');
        expect(init.method).toBe('POST');
        expect(JSON.parse(init.body as string)).toEqual(input);
        expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    });

    it('binds the signed service-auth JWT in Authorization to the method NSID in `lxm`', async () => {
        const fetchMock = vi.fn().mockResolvedValue(json(STATS));
        vi.stubGlobal('fetch', fetchMock);

        await run(getStats, TenantStatsSchema);

        const headers = fetchMock.mock.calls[0][1].headers as Record<string, string>;
        expect(headers['X-Antiphony-Service-Auth']).toBeUndefined();
        const claims = decodeJwt(headers.Authorization.slice('Bearer '.length));
        expect(claims.lxm).toBe('dev.antiphony.tenant.getStats');
        expect(claims.op).toBeUndefined();
    });
});

describe('callAntiphonyXrpc — reading the answer', () => {
    it('returns the bare body, parsed, on success', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json(STATS)));

        expect(await run(getStats, TenantStatsSchema)).toEqual({ ok: true, status: 200, data: STATS });
    });

    it('does not mistake a REST envelope for a success body', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ success: true, data: STATS })));

        expect(await run(getStats, TenantStatsSchema)).toMatchObject({ ok: false, kind: 'invalid', status: 502 });
    });

    it('reports a 2xx that fails the schema as invalid, with the issues, and no data', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ ...STATS, asOf: 'yesterday' })));

        const result = await run(getStats, TenantStatsSchema);

        expect(result).toMatchObject({ ok: false, kind: 'invalid', status: 502 });
        expect(result.data).toBeUndefined();
        expect(result.issues[0].path).toEqual(['asOf']);
    });

    it('surfaces the XRPC error name, message and status', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue(json({ error: 'RemotePostNotFound', message: 'No such remote post' }, 404)),
        );

        expect(await run({ type: 'query', nsid: XRPC_NSID.GetRemotePost }, RemotePostsSchema)).toEqual({
            ok: false,
            kind: 'xrpc',
            status: 404,
            error: 'RemotePostNotFound',
            message: 'No such remote post',
        });
    });

    it('falls back to the error name when the message is absent, and to UnknownError when the body has none', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ error: 'InvalidCursor' }, 400)));
        expect(await run(getStats, TenantStatsSchema)).toMatchObject({ error: 'InvalidCursor', message: 'InvalidCursor' });

        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ success: false, error: { message: 'x' } }, 500)));
        expect(await run(getStats, TenantStatsSchema)).toMatchObject({ kind: 'xrpc', status: 500, error: XRPC_UNKNOWN_ERROR });
    });
});

describe('callAntiphonyXrpc — failures before an answer', () => {
    it('reports a timeout as a transport failure flagged timedOut', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockRejectedValue(new DOMException('The operation timed out.', 'TimeoutError')),
        );

        expect(await run(getStats, TenantStatsSchema)).toEqual({
            ok: false,
            kind: 'transport',
            status: 502,
            message: 'Upstream service unavailable',
            timedOut: true,
        });
    });

    it('reports a refused connection as a transport failure, not timed out', async () => {
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));

        expect(await run(getStats, TenantStatsSchema)).toMatchObject({ kind: 'transport', status: 502, timedOut: false });
    });

    it('reports a non-JSON body (a gateway page) as a transport failure', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue(new Response('<html>502</html>', { status: 502, headers: { 'content-type': 'text/html' } })),
        );

        expect(await run(getStats, TenantStatsSchema)).toMatchObject({ kind: 'transport', status: 502 });
    });

    it('fails closed without calling fetch when APP_DID_SIGNING_KEY is unset', async () => {
        vi.stubEnv('APP_DID_SIGNING_KEY', undefined);
        resetAppDidKeyForTests();
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);

        expect(await run(getStats, TenantStatsSchema)).toMatchObject({ ok: false, kind: 'transport', status: 503 });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('refuses a phone-shaped acting actor without calling fetch', async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);

        const result = await callAntiphonyXrpc(null, getStats, TenantStatsSchema, { actingActor: '+15551234567' });

        expect(result).toMatchObject({ ok: false, kind: 'transport', status: 500 });
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

describe('callAntiphonyXrpc — VOXPOP_ANTIPHONY_STUB', () => {
    beforeEach(() => {
        vi.stubEnv('VOXPOP_ANTIPHONY_STUB', 'true');
        vi.stubEnv('APP_DID_SIGNING_KEY', undefined); // the stub needs none
        resetAppDidKeyForTests();
        resetAntiphonyStub();
    });

    it('answers getStats in-process, without a token or the network, and the answer passes the schema', async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);

        const result = await run(getStats, TenantStatsSchema);

        expect(result).toMatchObject({ ok: true, data: { posts: { totals: { posts: 8, prompts: 5, replies: 3 } } } });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('answers an unmodelled method with an XRPC error, not a REST envelope', async () => {
        expect(await run({ type: 'query', nsid: XRPC_NSID.ListRemotePosts }, RemotePostsSchema)).toMatchObject({
            ok: false,
            kind: 'xrpc',
            status: 501,
            error: 'MethodNotImplemented',
        });
    });
});
