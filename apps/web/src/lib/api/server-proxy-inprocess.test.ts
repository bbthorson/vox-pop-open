import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Tests for `inprocessImpl.replies.getFeed` — the hybrid orchestrator that
 * HTTP-fetches `/api/v1/replies/feed` from core-api. Verifies URL building
 * from filters + pagination, auth forwarding, response shape, and error
 * paths.
 *
 * The other methods in `server-proxy-inprocess.ts` are pure delegations to
 * `@/services/*` and are exercised by those services' own tests.
 */

vi.mock('server-only', () => ({}));

// Stub the service modules so importing `server-proxy-inprocess` doesn't
// drag firebase-admin into the test runtime. None of these are exercised by
// the getFeed orchestrator — it goes through `coreApiFetch` only.
vi.mock('@/services/prompts', () => ({
    promptService: {},
    getCachedPromptData: vi.fn(),
}));
vi.mock('@/services/feeds', () => ({
    feedService: {},
    getCachedUserProfileData: vi.fn(),
    getCachedHandleResolution: vi.fn(),
    getCachedOrgProfileData: vi.fn(),
}));
vi.mock('@/services/replies', () => ({
    replyService: {},
}));
vi.mock('@/services/users', () => ({
    userService: {},
    getCachedUserByUid: vi.fn(),
    getCachedUserData: vi.fn(),
}));
vi.mock('@/services/organizations', () => ({
    organizationService: {},
}));

const { mockHeaders, mockCookies } = vi.hoisted(() => ({
    mockHeaders: vi.fn(),
    mockCookies: vi.fn(),
}));
vi.mock('next/headers', () => ({
    headers: mockHeaders,
    cookies: mockCookies,
}));

vi.mock('@/config/app', () => ({
    APP_CONFIG: { BASE_URL: 'https://app.example.com' },
}));

vi.mock('@/lib/constants', () => ({
    SESSION_COOKIE_NAME: '__session',
}));

import { inprocessImpl } from './server-proxy-inprocess';
import { CoreApiFetchError, withQuery } from './core-api-fetch';

const fakeHeaders = (authValue: string | null = null) => ({
    get: (name: string) => (name.toLowerCase() === 'authorization' ? authValue : null),
});

const fakeCookies = (sessionValue: string | null) => ({
    get: (name: string) =>
        name === '__session' && sessionValue !== null ? { value: sessionValue } : undefined,
});

function setupFetchOk(payload: unknown) {
    const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => payload,
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
}

// Minimal ReplyView fixture — fields strictly required by ReplyViewSchema.
function makeFakeReply(overrides: { id?: string } = {}) {
    return {
        record: {
            id: overrides.id ?? 'r-1',
            promptId: 'p-1',
            authorId: 'u-1',
            audioUrl: 'https://example.com/a.m4a',
            createdAt: '2026-04-15T12:00:00Z',
            status: 'live',
        },
        author: { id: 'u-1' },
        recipient: { id: 'v-1' },
        isRead: false,
        isDeleted: false,
        readBy: [],
    };
}

describe('inprocessImpl.replies.getFeed', () => {
    const originalFetch = global.fetch;
    const originalCoreApiBaseUrl = process.env.CORE_API_BASE_URL;

    beforeEach(() => {
        mockHeaders.mockReset();
        mockCookies.mockReset();
        // Default: session present, no upstream Authorization.
        mockHeaders.mockResolvedValue(fakeHeaders(null));
        mockCookies.mockResolvedValue(fakeCookies('session-token'));
    });

    afterEach(() => {
        global.fetch = originalFetch;
        if (originalCoreApiBaseUrl === undefined) {
            delete process.env.CORE_API_BASE_URL;
        } else {
            process.env.CORE_API_BASE_URL = originalCoreApiBaseUrl;
        }
    });

    it('GETs /api/v1/replies/feed with every filter + pagination param encoded', async () => {
        const fetchMock = setupFetchOk({ replies: [], nextCursor: null });

        await inprocessImpl.replies.getFeed(
            {
                promptId: 'p-1',
                status: 'archived',
                readStatus: 'unread',
                dateFrom: new Date('2026-01-01T00:00:00Z'),
                dateTo: new Date('2026-04-01T00:00:00Z'),
            },
            { limit: 50, cursor: 'opaque-cursor' },
        );

        const [url] = fetchMock.mock.calls[0];
        expect(url).toContain('/api/v1/replies/feed?');
        expect(url).toContain('limit=50');
        expect(url).toContain('cursor=opaque-cursor');
        expect(url).toContain('promptId=p-1');
        expect(url).toContain('status=archived');
        expect(url).toContain('readStatus=unread');
        // Dates serialize to ISO so `Date.parse` accepts them at the endpoint.
        expect(url).toContain('dateFrom=2026-01-01T00%3A00%3A00.000Z');
        expect(url).toContain('dateTo=2026-04-01T00%3A00%3A00.000Z');
    });

    it('omits query params when called with no filters or pagination', async () => {
        const fetchMock = setupFetchOk({ replies: [], nextCursor: null });

        await inprocessImpl.replies.getFeed();

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/replies/feed');
    });

    it('routes to CORE_API_BASE_URL when set', async () => {
        process.env.CORE_API_BASE_URL = 'https://core-api.example.com';
        const fetchMock = setupFetchOk({ replies: [], nextCursor: null });

        await inprocessImpl.replies.getFeed();

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://core-api.example.com/api/v1/replies/feed');
    });

    it('forwards the session cookie as Bearer when no upstream Authorization', async () => {
        const fetchMock = setupFetchOk({ replies: [], nextCursor: null });

        await inprocessImpl.replies.getFeed();

        const [, init] = fetchMock.mock.calls[0];
        expect(init.headers).toEqual({ authorization: 'Bearer session-token' });
    });

    it('prefers an explicit upstream Authorization header over the session cookie', async () => {
        mockHeaders.mockResolvedValue(fakeHeaders('Bearer id-token-xyz'));
        mockCookies.mockResolvedValue(fakeCookies('ignored-session'));
        const fetchMock = setupFetchOk({ replies: [], nextCursor: null });

        await inprocessImpl.replies.getFeed();

        const [, init] = fetchMock.mock.calls[0];
        expect(init.headers).toEqual({ authorization: 'Bearer id-token-xyz' });
    });

    it('omits Authorization when no upstream auth and no session cookie', async () => {
        mockHeaders.mockResolvedValue(fakeHeaders(null));
        mockCookies.mockResolvedValue(fakeCookies(null));
        const fetchMock = setupFetchOk({ replies: [], nextCursor: null });

        await inprocessImpl.replies.getFeed();

        const [, init] = fetchMock.mock.calls[0];
        expect(init.headers).toEqual({});
    });

    it('parses and returns { replies, nextCursor } from the core-api response', async () => {
        setupFetchOk({
            replies: [makeFakeReply({ id: 'r-a' }), makeFakeReply({ id: 'r-b' })],
            nextCursor: 'next-cursor-opaque',
        });

        const result = await inprocessImpl.replies.getFeed();

        expect(result.replies.map((r) => r.record.id)).toEqual(['r-a', 'r-b']);
        expect(result.nextCursor).toBe('next-cursor-opaque');
    });

    it('handles a final page (nextCursor: null)', async () => {
        setupFetchOk({ replies: [makeFakeReply()], nextCursor: null });

        const result = await inprocessImpl.replies.getFeed();

        expect(result.replies).toHaveLength(1);
        expect(result.nextCursor).toBeNull();
    });

    it('throws on non-OK response, surfacing the body text for debuggability', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: false,
            status: 500,
            text: async () => '{"status":"error","message":"prompt not found","requestId":"abc"}',
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await expect(inprocessImpl.replies.getFeed()).rejects.toThrow(
            /coreApiFetch 500.*prompt not found/,
        );
    });

    it('still throws cleanly when the error body read fails', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: false,
            status: 502,
            text: async () => {
                throw new Error('connection reset');
            },
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        // Status still surfaces; we don't double-throw when body extraction
        // dies.
        await expect(inprocessImpl.replies.getFeed()).rejects.toThrow(/coreApiFetch 502/);
    });

    it('throws on response that does not match the expected schema', async () => {
        setupFetchOk({ wrong: 'shape' });

        await expect(inprocessImpl.replies.getFeed()).rejects.toThrow(/invalid response/);
    });

    it('translates fetch AbortError into a friendly timeout message', async () => {
        // Simulate the abort the controller would emit when the 15s timer
        // fires. Real timer tests are flaky; faking the rejection is the
        // robust path here.
        const fetchMock = vi.fn().mockRejectedValue(
            Object.assign(new Error('aborted'), { name: 'AbortError' }),
        );
        global.fetch = fetchMock as unknown as typeof fetch;

        await expect(inprocessImpl.replies.getFeed()).rejects.toThrow(/timeout after \d+ms/);
    });

    it('falls through to cookie auth when headers() throws (static-generation path)', async () => {
        mockHeaders.mockRejectedValue(new Error('headers() unavailable here'));
        mockCookies.mockResolvedValue(fakeCookies('still-have-cookie'));
        const fetchMock = setupFetchOk({ replies: [], nextCursor: null });

        await inprocessImpl.replies.getFeed();

        const [, init] = fetchMock.mock.calls[0];
        expect(init.headers).toEqual({ authorization: 'Bearer still-have-cookie' });
    });

    it('omits date filters when callers pass an Invalid Date', async () => {
        const fetchMock = setupFetchOk({ replies: [], nextCursor: null });

        await inprocessImpl.replies.getFeed({
            dateFrom: new Date('not-a-date'),
            dateTo: new Date('also-bad'),
        });

        const [url] = fetchMock.mock.calls[0];
        expect(url).not.toContain('dateFrom');
        expect(url).not.toContain('dateTo');
    });

    it('normalizes a trailing slash in CORE_API_BASE_URL (no double slash in path)', async () => {
        process.env.CORE_API_BASE_URL = 'https://core-api.example.com/';
        const fetchMock = setupFetchOk({ replies: [], nextCursor: null });

        await inprocessImpl.replies.getFeed();

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://core-api.example.com/api/v1/replies/feed');
        expect(url).not.toContain('//api');
    });

    it('truncates the error response body to ~1KB in the thrown error', async () => {
        const hugeBody = 'X'.repeat(50_000); // 50KB — simulate a misbehaving proxy
        const fetchMock = vi.fn().mockResolvedValue({
            ok: false,
            status: 502,
            text: async () => hugeBody,
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        try {
            await inprocessImpl.replies.getFeed();
            expect.fail('expected throw');
        } catch (e) {
            const msg = (e as Error).message;
            expect(msg).toMatch(/coreApiFetch 502/);
            // Body fragment present but capped — message stays under a
            // generous ceiling so log ingestion isn't blown out.
            expect(msg).toContain('XXX');
            expect(msg.length).toBeLessThan(2000);
        }
    });
});

describe('inprocessImpl.replies.getById', () => {
    const originalFetch = global.fetch;
    const originalCoreApiBaseUrl = process.env.CORE_API_BASE_URL;

    beforeEach(() => {
        mockHeaders.mockReset();
        mockCookies.mockReset();
        mockHeaders.mockResolvedValue(fakeHeaders(null));
        mockCookies.mockResolvedValue(fakeCookies('session-token'));
    });

    afterEach(() => {
        global.fetch = originalFetch;
        if (originalCoreApiBaseUrl === undefined) {
            delete process.env.CORE_API_BASE_URL;
        } else {
            process.env.CORE_API_BASE_URL = originalCoreApiBaseUrl;
        }
    });

    it('GETs /api/v1/replies/:replyId and returns the parsed ReplyView', async () => {
        const fakeReply = makeFakeReply({ id: 'r-deep' });
        const fetchMock = setupFetchOk({ success: true, reply: fakeReply });

        const result = await inprocessImpl.replies.getById('r-deep');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/replies/r-deep');
        expect(result?.record.id).toBe('r-deep');
    });

    it('URL-encodes replyId so a Firestore doc id with slashes round-trips safely', async () => {
        const fetchMock = setupFetchOk({ success: true, reply: makeFakeReply() });

        await inprocessImpl.replies.getById('weird/id with spaces');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toContain('/api/v1/replies/weird%2Fid%20with%20spaces');
    });

    it('returns null on 404 so the hook can render a "gone" state', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: false,
            status: 404,
            text: async () => '{"status":"error","message":"Reply not found"}',
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        const result = await inprocessImpl.replies.getById('r-missing');

        expect(result).toBeNull();
    });

    it('throws on 403 (foreign-owned private prompt) — unexpected for a deep-link', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: false,
            status: 403,
            text: async () => '{"status":"error","message":"Forbidden"}',
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await expect(inprocessImpl.replies.getById('r-forbidden')).rejects.toThrow(
            /coreApiFetch 403/,
        );
    });

    it('the non-404 throw is a CoreApiFetchError carrying structured status + path', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: false,
            status: 403,
            text: async () => '{"status":"error","message":"Forbidden"}',
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        // Catch shape so the assertion fails clearly if a plain Error sneaks
        // out — the contract callers depend on is `instanceof CoreApiFetchError`.
        try {
            await inprocessImpl.replies.getById('r-structured');
            expect.fail('expected throw');
        } catch (err) {
            expect(err).toBeInstanceOf(CoreApiFetchError);
            expect((err as CoreApiFetchError).status).toBe(403);
            expect((err as CoreApiFetchError).path).toBe('/api/v1/replies/r-structured');
        }
    });

    it('throws on schema mismatch', async () => {
        setupFetchOk({ success: true, reply: { not: 'a-reply' } });

        await expect(inprocessImpl.replies.getById('r-bad')).rejects.toThrow(/invalid response/);
    });

    it('forwards the session cookie as Bearer (same auth path as getFeed)', async () => {
        const fetchMock = setupFetchOk({ success: true, reply: makeFakeReply() });

        await inprocessImpl.replies.getById('r-auth');

        const [, init] = fetchMock.mock.calls[0];
        expect(init.headers).toEqual({ authorization: 'Bearer session-token' });
    });
});

describe('withQuery', () => {
    it('returns the bare path when no params are provided', () => {
        expect(withQuery('/api/foo', {})).toBe('/api/foo');
    });

    it('skips undefined, null, and empty-string values', () => {
        expect(withQuery('/api/foo', { a: 1, b: undefined, c: null, d: '' })).toBe('/api/foo?a=1');
    });

    it('uses `?` for the first param', () => {
        expect(withQuery('/api/foo', { a: 1, b: 2 })).toBe('/api/foo?a=1&b=2');
    });

    it('uses `&` when the path already has a query string', () => {
        expect(withQuery('/api/foo?existing=1', { a: 2 })).toBe('/api/foo?existing=1&a=2');
    });

    it('returns the path unchanged when there is an existing query but no new params', () => {
        expect(withQuery('/api/foo?existing=1', {})).toBe('/api/foo?existing=1');
    });
});
