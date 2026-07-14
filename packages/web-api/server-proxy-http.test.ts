import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('react', () => ({
    // Per-argument memoization matches the real React `cache()` contract.
    // Unique handles across tests naturally miss the cache; a thrown call
    // doesn't populate the map, so retries re-execute. Multi-test suites
    // that share args should `vi.resetModules()` between tests.
    cache: <T extends (...args: unknown[]) => unknown>(fn: T): T => {
        const map = new Map<string, unknown>();
        return ((...args: unknown[]) => {
            const key = JSON.stringify(args);
            if (!map.has(key)) map.set(key, fn(...args));
            return map.get(key);
        }) as T;
    },
}));

const { mockHeaders, mockCookies } = vi.hoisted(() => ({
    mockHeaders: vi.fn(),
    mockCookies: vi.fn(),
}));
vi.mock('next/headers', () => ({
    headers: mockHeaders,
    cookies: mockCookies,
}));

// Pin `APP_CONFIG.BASE_URL` to a known value so assertions on the fetched
// URL don't depend on the test-runner's environment.
vi.mock('./config/app', () => ({
    APP_CONFIG: { BASE_URL: 'https://app.example.com' },
}));

vi.mock('./constants', () => ({
    SESSION_COOKIE_NAME: '__session',
}));

import { httpImpl } from './server-proxy-http';

/**
 * Test helper: fake `next/headers`'s `headers()` result. We only ever read
 * `get('authorization')` or `get('cookie')` from within server-proxy-http,
 * so returning null for everything else is fine.
 */
const fakeHeaders = (authValue: string | null = null) => ({
    get: (name: string) => (name.toLowerCase() === 'authorization' ? authValue : null),
});

/**
 * Test helper: fake `cookies()` result. Reads `__session` (per the
 * SESSION_COOKIE_NAME mock above) and returns the provided cookie value,
 * or null for other names.
 */
const fakeCookies = (sessionValue: string | null = null) => ({
    get: (name: string) =>
        name === '__session' && sessionValue !== null ? { value: sessionValue } : undefined,
});

/**
 * The old transport forwarded `Cookie: __session=...`. The new one reads
 * the session cookie value and re-wraps as `Authorization: Bearer ...`.
 * This helper gives tests the equivalent setup — the mock call below
 * simulates "viewer has a valid session cookie, no explicit Authorization
 * header present".
 *
 * The string passed is the COOKIE VALUE (what used to live after the
 * `__session=` in the old test fixtures).
 */
const sessionPresent = (sessionCookieValue: string) => {
    mockHeaders.mockResolvedValue(fakeHeaders(null));
    mockCookies.mockResolvedValue(fakeCookies(sessionCookieValue));
};

/**
 * No session + no Authorization header — anonymous RSC render.
 */
const sessionAbsent = () => {
    mockHeaders.mockResolvedValue(fakeHeaders(null));
    mockCookies.mockResolvedValue(fakeCookies(null));
};

/**
 * Shim for legacy tests that used `cookieOnly(...)`. Takes the full
 * `__session=value` cookie-header string form; extracts the value and
 * wires up both the headers (no auth) + cookies (session present)
 * mocks the same way the production transport reads them.
 */
const cookieOnly = (value: string | null) => {
    if (value === null) {
        sessionAbsent();
    } else {
        // Accept either `__session=x` or just `x`.
        const match = value.match(/__session=(.*)/);
        const sessionValue = match ? match[1] : value;
        sessionPresent(sessionValue);
    }
    return fakeHeaders(null);
};

describe('CORE_API_BASE_URL transport flip', () => {
    const originalFetch = global.fetch;
    const originalCoreApiBaseUrl = process.env.CORE_API_BASE_URL;

    beforeEach(() => {
        mockHeaders.mockReset();
        mockCookies.mockReset();
    });

    afterEach(() => {
        global.fetch = originalFetch;
        if (originalCoreApiBaseUrl === undefined) {
            delete process.env.CORE_API_BASE_URL;
        } else {
            process.env.CORE_API_BASE_URL = originalCoreApiBaseUrl;
        }
    });

    it('defaults to APP_CONFIG.BASE_URL when CORE_API_BASE_URL is unset', async () => {
        delete process.env.CORE_API_BASE_URL;
        sessionPresent('flip-test-default');
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: null }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.feeds!.getCachedHandleResolution!('default-base');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/resolve/default-base');
    });

    it('routes to CORE_API_BASE_URL when set (Phase 4a flip)', async () => {
        process.env.CORE_API_BASE_URL = 'https://core-api.example.com';
        sessionPresent('flip-test-core');
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: null }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.feeds!.getCachedHandleResolution!('core-base');

        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://core-api.example.com/api/v1/resolve/core-base');
        expect(init.headers).toEqual({ authorization: 'Bearer flip-test-core' });
    });

    it('prefers an explicit upstream Authorization header over the session cookie', async () => {
        // When apps/web's RSC is called with an Authorization header already
        // set (e.g., mobile client's Firebase ID token hitting RSC), forward
        // it as-is rather than replacing with the session cookie.
        mockHeaders.mockResolvedValue(fakeHeaders('Bearer id-token-xyz'));
        mockCookies.mockResolvedValue(fakeCookies('ignored-session'));
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: null }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.feeds!.getCachedHandleResolution!('mobile');

        const [, init] = fetchMock.mock.calls[0];
        expect(init.headers).toEqual({ authorization: 'Bearer id-token-xyz' });
    });

    it('omits Authorization when no session cookie and no upstream auth', async () => {
        sessionAbsent();
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: null }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.feeds!.getCachedHandleResolution!('anon-flip');

        const [, init] = fetchMock.mock.calls[0];
        expect(init.headers).toEqual({});
    });
});

describe('httpImpl.feeds.getCachedHandleResolution', () => {
    const originalFetch = global.fetch;

    beforeEach(() => {
        mockHeaders.mockReset();
        mockHeaders.mockResolvedValue(cookieOnly('__session=session-token'));
    });

    afterEach(() => {
        global.fetch = originalFetch;
    });

    it('GETs the parity endpoint with cookie forwarded and returns body.data', async () => {
        // Mock fixture satisfies `HandleResolutionSchema`: discriminant + a
        // minimal valid `ProfileViewBasic` (only `id` is strictly required).
        // The public resolve endpoint returns the PII-stripped basic shape, so
        // there are no admin `.default(0)` fields — the profile round-trips as-is.
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: { type: 'user', profile: { id: 'u1' } } }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        const result = await httpImpl.feeds!.getCachedHandleResolution!('alice');

        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/resolve/alice');
        expect(init.headers).toEqual({ authorization: 'Bearer session-token' });
        expect(init.cache).toBe('no-store');
        expect(result).toEqual({
            type: 'user',
            profile: { id: 'u1' },
        });
    });

    it('url-encodes the handle', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: null }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.feeds!.getCachedHandleResolution!('name with spaces');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/resolve/name%20with%20spaces');
    });

    it('ignores spoofed Host / X-Forwarded-Host headers on the incoming request', async () => {
        // Attacker-controlled headers must NOT influence the fetch destination.
        // Base URL comes from `APP_CONFIG.BASE_URL` (static config), not from
        // `headers()`.
        mockHeaders.mockResolvedValue({
            get: (name: string) => {
                const lower = name.toLowerCase();
                if (lower === 'host') return 'evil.com';
                if (lower === 'x-forwarded-host') return 'evil.com';
                if (lower === 'cookie') return '__session=victim-session';
                return null;
            },
        });
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: null }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.feeds!.getCachedHandleResolution!('spoofy');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/resolve/spoofy');
        expect(url).not.toContain('evil.com');
    });

    it('throws when the response is not ok', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: false,
            status: 503,
            json: async () => ({}),
        }) as unknown as typeof fetch;

        await expect(httpImpl.feeds!.getCachedHandleResolution!('bob')).rejects.toThrow(/HTTP 503/);
    });

    it('throws when body.success is false', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: false, error: { message: 'bad input' }, requestId: 'r' }),
        }) as unknown as typeof fetch;

        await expect(httpImpl.feeds!.getCachedHandleResolution!('carol')).rejects.toThrow(/non-success body/);
    });

    it('throws when the envelope is malformed (Zod validation)', async () => {
        // e.g., endpoint accidentally returns a bare array or a wrong shape.
        global.fetch = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => [1, 2, 3],
        }) as unknown as typeof fetch;

        await expect(httpImpl.feeds!.getCachedHandleResolution!('weirdshape')).rejects.toThrow(/malformed envelope/);
    });

    it('throws when the inner data fails schema validation (Zod validation)', async () => {
        // Envelope is well-formed but the payload doesn't match
        // `HandleResolutionSchema` — missing the `profile`/`org` field next to
        // a valid discriminant. Previously this would silently cast through
        // `as T`; now it must surface at the transport layer.
        global.fetch = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: { type: 'user' /* no profile */ } }),
        }) as unknown as typeof fetch;

        await expect(httpImpl.feeds!.getCachedHandleResolution!('partialpayload')).rejects.toThrow(/invalid data/);
    });

    it('omits cookie header when request has none', async () => {
        mockHeaders.mockResolvedValue(cookieOnly(null));
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: null }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.feeds!.getCachedHandleResolution!('anon');

        const [, init] = fetchMock.mock.calls[0];
        expect(init.headers).toEqual({});
    });
});

describe('httpImpl.feeds.getCachedUserProfileData', () => {
    const originalFetch = global.fetch;

    beforeEach(() => {
        mockHeaders.mockReset();
        mockHeaders.mockResolvedValue(cookieOnly('__session=profile-session'));
    });

    afterEach(() => {
        global.fetch = originalFetch;
    });

    it('GETs /api/v1/users/{handle}/profile with cookie forwarded', async () => {
        // Mock fixture satisfies `UserProfileDataSchema`: `profileUser` is
        // a minimal valid `ProfileView` (only `id` required), and the two
        // array fields are empty (matches the in-process impl which returns
        // empty `replies`/`repliers` by design). The public profile endpoint
        // returns the PII-stripped basic `profileUser` — no admin `.default(0)`
        // fields — so the profile round-trips as just `{ id }`.
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({
                success: true,
                data: { profileUser: { id: 'dana_uid' }, allPromptsWithReplies: [], repliers: [] },
            }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        const result = await httpImpl.feeds!.getCachedUserProfileData!('dana');

        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/users/dana/profile');
        expect(init.headers).toEqual({ authorization: 'Bearer profile-session' });
        expect(init.cache).toBe('no-store');
        expect(result).toEqual({
            profileUser: { id: 'dana_uid' },
            allPromptsWithReplies: [],
            repliers: [],
        });
    });

    it('url-encodes the handle', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({
                success: true,
                data: { profileUser: { id: 'drwho_uid' }, allPromptsWithReplies: [], repliers: [] },
            }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.feeds!.getCachedUserProfileData!('dr. who');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/users/dr.%20who/profile');
    });

    it('returns null on 404 (endpoint signals not-found via status)', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: false,
            status: 404,
            json: async () => ({ success: false, error: { message: 'User not found' }, requestId: 'r' }),
        }) as unknown as typeof fetch;

        const result = await httpImpl.feeds!.getCachedUserProfileData!('ghost');

        expect(result).toBeNull();
    });

    it('throws when the response is a non-404 error (e.g. 500)', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: false,
            status: 500,
            json: async () => ({}),
        }) as unknown as typeof fetch;

        await expect(httpImpl.feeds!.getCachedUserProfileData!('errona')).rejects.toThrow(/HTTP 500/);
    });

    it('throws when body.success is false on a 200 (malformed endpoint response)', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: false, error: { message: 'malformed' }, requestId: 'r' }),
        }) as unknown as typeof fetch;

        await expect(httpImpl.feeds!.getCachedUserProfileData!('malformed')).rejects.toThrow(/non-success body/);
    });

    it('omits cookie header when request has none', async () => {
        mockHeaders.mockResolvedValue(cookieOnly(null));
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({
                success: true,
                data: { profileUser: { id: 'anon_uid' }, allPromptsWithReplies: [], repliers: [] },
            }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.feeds!.getCachedUserProfileData!('anonprof');

        const [, init] = fetchMock.mock.calls[0];
        expect(init.headers).toEqual({});
    });
});

// ---------------------------------------------------------------------
// Shared fixtures used by multiple describe blocks below. Both make sure
// the minimal payload satisfies the strict record-level constraints
// (`title.min(3)`, required `audioUrl`, `createdAt` for prompts;
// `name.min(3).max(50)`, slug regex, required `ownerId` for orgs).
// The `record` override is destructured out first so a top-level spread
// can't clobber the merged defaults.
// ---------------------------------------------------------------------
const aValidPromptView = (overrides: { record?: Record<string, unknown>; [key: string]: unknown } = {}) => {
    const { record: recordOverride = {}, ...rest } = overrides;
    return {
        record: {
            id: 'p-fixture',
            authorId: 'u1',
            title: 'Fixture title',
            audioUrl: '',
            status: 'live',
            createdAt: new Date('2026-04-20T00:00:00Z'),
            ...recordOverride,
        },
        author: { id: 'u1', handle: 'alice' },
        ...rest,
    };
};

const aValidOrgView = (overrides: { record?: Record<string, unknown>; [key: string]: unknown } = {}) => {
    const { record: recordOverride = {}, ...rest } = overrides;
    return {
        record: {
            id: 'org-fixture',
            name: 'Acme Org',
            slug: 'acme-org',
            ownerId: 'u-owner',
            createdAt: new Date('2026-04-20T00:00:00Z'),
            ...recordOverride,
        },
        memberCount: 1,
        ...rest,
    };
};

// Minimal ReplyView-shaped fixture. `ReplyView.record` only requires the
// `ReplyRecord` keys; rest are optional. Author/recipient need `id`.
const aValidReplyView = (overrides: { record?: Record<string, unknown>; [key: string]: unknown } = {}) => {
    const { record: recordOverride = {}, ...rest } = overrides;
    return {
        record: {
            id: 'r-fixture',
            promptId: 'p-fixture',
            authorId: 'u-replier',
            audioUrl: 'https://example.com/a.mp3',
            createdAt: new Date('2026-04-20T00:00:00Z'),
            ...recordOverride,
        },
        author: { id: 'u-replier', handle: 'replier' },
        recipient: { id: 'u-owner', handle: 'owner' },
        isRead: false,
        isDeleted: false,
        readBy: [],
        ...rest,
    };
};

describe('httpImpl.replies.getRepliesForPrompt', () => {
    const originalFetch = global.fetch;

    beforeEach(() => {
        mockHeaders.mockReset();
        mockHeaders.mockResolvedValue(cookieOnly('__session=replies-session'));
    });

    afterEach(() => {
        global.fetch = originalFetch;
    });

    it('GETs /api/v1/prompts/{promptId}/replies with no query params by default', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: [aValidReplyView()] }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        const result = await httpImpl.replies!.getRepliesForPrompt!('p-42', 'viewer-uid');

        const [url, init] = fetchMock.mock.calls[0];
        // No query params appended when options is undefined.
        expect(url).toBe('https://app.example.com/api/v1/prompts/p-42/replies');
        expect(init.headers).toEqual({ authorization: 'Bearer replies-session' });
        expect(result).toHaveLength(1);
    });

    it('appends includeArchived=true when the option is set', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: [] }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.replies!.getRepliesForPrompt!('p-42', 'viewer-uid', { includeArchived: true });

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/prompts/p-42/replies?includeArchived=true');
    });

    it('url-encodes the promptId', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: [] }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.replies!.getRepliesForPrompt!('weird id/value', null);

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/prompts/weird%20id%2Fvalue/replies');
    });

    it('ignores the viewerUid arg (endpoint derives viewer from session cookie)', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: [] }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.replies!.getRepliesForPrompt!('p-42', 'arbitrary-uid-ignored');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/prompts/p-42/replies');
        expect(url).not.toContain('arbitrary-uid-ignored');
    });

    it('accepts the public (stripped) reply shape — ReplyView extras are optional', async () => {
        // The endpoint returns `ReplyViewPublic[]` for non-author viewers,
        // which `.omit()`s listenerPhoneNumber. The widest `ReplyViewSchema`
        // on the wire accepts those responses because all the omitted fields
        // are `.optional()` in the full schema. This test guards that
        // one-schema-for-both decision.
        global.fetch = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: [aValidReplyView()] }),
            // Deliberately no listenerPhoneNumber.
        }) as unknown as typeof fetch;

        const result = await httpImpl.replies!.getRepliesForPrompt!('p-42', null);

        expect(result).toHaveLength(1);
        expect(result[0].listenerPhoneNumber).toBeUndefined();
    });

    it('returns an empty list when the endpoint returns []', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: [] }),
        }) as unknown as typeof fetch;

        const result = await httpImpl.replies!.getRepliesForPrompt!('p-empty', null);
        expect(result).toEqual([]);
    });

    it('throws on 500', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: false,
            status: 500,
            json: async () => ({}),
        }) as unknown as typeof fetch;

        await expect(httpImpl.replies!.getRepliesForPrompt!('p-boom', null)).rejects.toThrow(/HTTP 500/);
    });
});

describe('httpImpl.prompts.getCachedPromptData', () => {
    const originalFetch = global.fetch;

    beforeEach(() => {
        mockHeaders.mockReset();
        mockHeaders.mockResolvedValue(cookieOnly('__session=prompt-session'));
    });

    afterEach(() => {
        global.fetch = originalFetch;
    });

    it('GETs /api/v1/prompts/{promptId} with cookie forwarded and returns body.data', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: aValidPromptView({ record: { id: 'p-happy' } }) }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        const result = await httpImpl.prompts!.getCachedPromptData!('p-happy');

        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/prompts/p-happy');
        expect(init.headers).toEqual({ authorization: 'Bearer prompt-session' });
        expect(init.cache).toBe('no-store');
        expect(result?.record.id).toBe('p-happy');
    });

    it('url-encodes the promptId', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: null }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        // promptIds are usually URL-safe, but the encoder must still handle
        // anything that does reach it.
        await httpImpl.prompts!.getCachedPromptData!('weird id/value');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/prompts/weird%20id%2Fvalue');
    });

    it('returns null on 404 (not-found OR non-live-for-non-owner both map here)', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: false,
            status: 404,
            json: async () => ({ success: false, error: { message: 'Prompt not found' }, requestId: 'r' }),
        }) as unknown as typeof fetch;

        const result = await httpImpl.prompts!.getCachedPromptData!('p-missing');
        expect(result).toBeNull();
    });

    it('throws when the response is a non-404 error (e.g. 500)', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: false,
            status: 500,
            json: async () => ({}),
        }) as unknown as typeof fetch;

        await expect(httpImpl.prompts!.getCachedPromptData!('p-boom')).rejects.toThrow(/HTTP 500/);
    });

    it('throws when body.success is false on a 200 (malformed endpoint response)', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: false, error: { message: 'malformed' }, requestId: 'r' }),
        }) as unknown as typeof fetch;

        await expect(httpImpl.prompts!.getCachedPromptData!('p-malformed')).rejects.toThrow(/non-success body/);
    });

    it('accepts both owner and non-owner response shapes', async () => {
        // Non-owner response omits analytics/moderation/ai*/transcription and
        // narrows author to ProfileViewBasic. The widest PromptViewSchema
        // used by this transport has those owner-only fields as optional
        // and ProfileView(Admin) accepts ProfileViewBasic (extra fields
        // optional), so both shapes parse. This test guards the
        // "one schema for both viewers" decision documented in the impl.
        global.fetch = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({
                success: true,
                data: aValidPromptView({ record: { id: 'p-public', title: 'public view' } }),
            }),
        }) as unknown as typeof fetch;

        const result = await httpImpl.prompts!.getCachedPromptData!('p-public');

        expect(result?.record.id).toBe('p-public');
        expect(result?.analytics).toBeUndefined();
        expect(result?.transcription).toBeUndefined();
    });

    it('omits cookie header when request has none', async () => {
        mockHeaders.mockResolvedValue(cookieOnly(null));
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: null }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.prompts!.getCachedPromptData!('p-anon');

        const [, init] = fetchMock.mock.calls[0];
        expect(init.headers).toEqual({});
    });
});

describe('httpImpl.prompts.getPromptData', () => {
    const originalFetch = global.fetch;

    beforeEach(() => {
        mockHeaders.mockReset();
        mockHeaders.mockResolvedValue(cookieOnly('__session=prompt-nc-session'));
    });

    afterEach(() => {
        global.fetch = originalFetch;
    });

    it('GETs /api/v1/prompts/{promptId} and is NOT cache()-wrapped (cookie forwarded)', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: aValidPromptView({ record: { id: 'p-nc-happy' } }) }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        // Call twice with the same arg — without cache(), both hit fetch.
        // (This is what distinguishes this variant from `getCachedPromptData`.)
        await httpImpl.prompts!.getPromptData!('p-nc-happy');
        await httpImpl.prompts!.getPromptData!('p-nc-happy');

        expect(fetchMock).toHaveBeenCalledTimes(2);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/prompts/p-nc-happy');
        expect(init.headers).toEqual({ authorization: 'Bearer prompt-nc-session' });
    });

    it('returns null on 404', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: false,
            status: 404,
            json: async () => ({ success: false, error: { message: 'Prompt not found' }, requestId: 'r' }),
        }) as unknown as typeof fetch;

        const result = await httpImpl.prompts!.getPromptData!('p-nc-missing');
        expect(result).toBeNull();
    });

    it('throws on 500', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: false,
            status: 500,
            json: async () => ({}),
        }) as unknown as typeof fetch;

        await expect(httpImpl.prompts!.getPromptData!('p-nc-boom')).rejects.toThrow(/HTTP 500/);
    });
});

describe('httpImpl.prompts.getPromptsForUser', () => {
    const originalFetch = global.fetch;

    beforeEach(() => {
        mockHeaders.mockReset();
        mockHeaders.mockResolvedValue(cookieOnly('__session=ppl-session'));
    });

    afterEach(() => {
        global.fetch = originalFetch;
    });

    it('GETs /api/v1/users/{uid}/prompts with default limit and no cursor', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                success: true,
                data: { items: [aValidPromptView()], nextCursor: null },
            }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        const result = await httpImpl.prompts!.getPromptsForUser!('uid-1');

        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/users/uid-1/prompts?limit=20');
        expect(init.headers).toEqual({ authorization: 'Bearer ppl-session' });
        expect(result).toHaveLength(1);
    });

    it('includes limit and cursor query params when provided', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: { items: [], nextCursor: null } }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.prompts!.getPromptsForUser!('uid-1', 50, 'cursor-xyz');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/users/uid-1/prompts?limit=50&cursor=cursor-xyz');
    });

    it('ignores the publicOnly arg (server derives it from auth)', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: { items: [], nextCursor: null } }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.prompts!.getPromptsForUser!('uid-1', 20, undefined, true);

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/users/uid-1/prompts?limit=20');
        expect(url).not.toContain('publicOnly');
    });

    it('strips the server response `nextCursor` (InprocessImpl returns just the array)', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                success: true,
                data: { items: [aValidPromptView()], nextCursor: 'some-cursor' },
            }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        const result = await httpImpl.prompts!.getPromptsForUser!('uid-1');

        expect(Array.isArray(result)).toBe(true);
        expect(result).toHaveLength(1);
        expect((result as unknown as { nextCursor?: unknown }).nextCursor).toBeUndefined();
    });
});

describe('httpImpl.organizations.getUserOrganizations (first authenticated port)', () => {
    const originalFetch = global.fetch;

    beforeEach(() => {
        mockHeaders.mockReset();
        mockHeaders.mockResolvedValue(cookieOnly('__session=me-orgs-session'));
    });

    afterEach(() => {
        global.fetch = originalFetch;
    });

    it('GETs /api/v1/users/me/organizations with session cookie forwarded', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                success: true,
                data: [
                    aValidOrgView({ record: { slug: 'acme' } }),
                    aValidOrgView({ record: { slug: 'beta-co' } }),
                ],
            }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        const result = await httpImpl.organizations!.getUserOrganizations!('u-me');

        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/users/me/organizations');
        expect(init.headers).toEqual({ authorization: 'Bearer me-orgs-session' });
        expect(result).toHaveLength(2);
    });

    it('ignores the in-process userId arg (endpoint uses session "me")', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: [] }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.organizations!.getUserOrganizations!('arbitrary-uid-ignored');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/users/me/organizations');
        expect(url).not.toContain('arbitrary-uid-ignored');
    });

    it('throws on 401 (no session / missing cookie)', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: false,
            status: 401,
            json: async () => ({ success: false, error: { message: 'Unauthorized' }, requestId: 'r' }),
        }) as unknown as typeof fetch;

        await expect(httpImpl.organizations!.getUserOrganizations!('u-me')).rejects.toThrow(/HTTP 401/);
    });
});

describe('httpImpl.users.getAllPublicHandles', () => {
    const originalFetch = global.fetch;

    beforeEach(() => {
        mockHeaders.mockReset();
        mockHeaders.mockResolvedValue(cookieOnly(null));
    });

    afterEach(() => {
        global.fetch = originalFetch;
    });

    it('GETs /api/v1/users/handles and returns an array of strings', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: ['alice', 'bob', 'carol'] }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        const result = await httpImpl.users!.getAllPublicHandles!();

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/users/handles');
        expect(result).toEqual(['alice', 'bob', 'carol']);
    });

    it('throws if the schema rejects (e.g., endpoint returns objects instead of strings)', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: [{ wrong: 'shape' }] }),
        }) as unknown as typeof fetch;

        await expect(httpImpl.users!.getAllPublicHandles!()).rejects.toThrow(/invalid data/);
    });

    it('throws on 500', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: false,
            status: 500,
            json: async () => ({}),
        }) as unknown as typeof fetch;

        await expect(httpImpl.users!.getAllPublicHandles!()).rejects.toThrow(/HTTP 500/);
    });
});

// Minimal ProfileView-shaped fixture. `id` is the only strictly required
// field on `ProfileViewBasic` / `ProfileView*`. Everything else is optional
// on the admin-tier schema, so this shape parses through all three
// tiers the endpoint might return.
const aValidUserView = (overrides: Record<string, unknown> = {}) => ({
    id: 'u-fixture',
    handle: 'alice',
    displayName: 'Alice',
    ...overrides,
});

describe('httpImpl.users.getCachedUserByUid', () => {
    const originalFetch = global.fetch;

    beforeEach(() => {
        mockHeaders.mockReset();
        mockHeaders.mockResolvedValue(cookieOnly('__session=user-by-uid-session'));
    });

    afterEach(() => {
        global.fetch = originalFetch;
    });

    it('GETs /api/v1/users/{uid} with cookie forwarded and returns body.data', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: aValidUserView({ id: 'uid-1' }) }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        const result = await httpImpl.users!.getCachedUserByUid!('uid-1');

        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/users/uid-1');
        expect(init.headers).toEqual({ authorization: 'Bearer user-by-uid-session' });
        expect(result?.id).toBe('uid-1');
    });

    it('returns null on 404', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: false,
            status: 404,
            json: async () => ({ success: false, error: { message: 'User not found' }, requestId: 'r' }),
        }) as unknown as typeof fetch;

        const result = await httpImpl.users!.getCachedUserByUid!('uid-missing');
        expect(result).toBeNull();
    });

    it('throws on 500', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: false,
            status: 500,
            json: async () => ({}),
        }) as unknown as typeof fetch;

        await expect(httpImpl.users!.getCachedUserByUid!('uid-boom')).rejects.toThrow(/HTTP 500/);
    });
});

describe('httpImpl.users.getCachedUserData', () => {
    const originalFetch = global.fetch;

    beforeEach(() => {
        mockHeaders.mockReset();
        mockHeaders.mockResolvedValue(cookieOnly('__session=user-data-session'));
    });

    afterEach(() => {
        global.fetch = originalFetch;
    });

    it('GETs /api/v1/users/{handle} and url-encodes the handle', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: aValidUserView({ handle: 'dr. who' }) }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.users!.getCachedUserData!('dr. who');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/users/dr.%20who');
    });

    it('returns null on 404', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: false,
            status: 404,
            json: async () => ({ success: false, error: { message: 'User not found' }, requestId: 'r' }),
        }) as unknown as typeof fetch;

        const result = await httpImpl.users!.getCachedUserData!('ghost');
        expect(result).toBeNull();
    });
});

describe('httpImpl.users.getUserDataByUid', () => {
    const originalFetch = global.fetch;

    beforeEach(() => {
        mockHeaders.mockReset();
        mockHeaders.mockResolvedValue(cookieOnly('__session=user-data-nc-session'));
    });

    afterEach(() => {
        global.fetch = originalFetch;
    });

    it('GETs /api/v1/users/{uid} and is NOT cache()-wrapped', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: aValidUserView({ id: 'uid-nc' }) }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        // Call twice with the same arg — without cache(), both hit fetch.
        await httpImpl.users!.getUserDataByUid!('uid-nc');
        await httpImpl.users!.getUserDataByUid!('uid-nc');

        expect(fetchMock).toHaveBeenCalledTimes(2);
        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/users/uid-nc');
    });

    it('returns null on 404', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: false,
            status: 404,
            json: async () => ({ success: false, error: { message: 'User not found' }, requestId: 'r' }),
        }) as unknown as typeof fetch;

        const result = await httpImpl.users!.getUserDataByUid!('uid-nc-missing');
        expect(result).toBeNull();
    });
});

function aValidEnrichedReplier(id: string) {
    return {
        profile: { id, handle: `${id}-h` },
        totalReplies: 1,
        firstReplyAt: '2026-04-15T12:00:00Z',
        lastReplyDate: '2026-04-15T12:00:00Z',
    };
}

describe('httpImpl.prompts.getPromptsForOrgContext', () => {
    const originalFetch = global.fetch;

    beforeEach(() => {
        mockHeaders.mockReset();
        mockHeaders.mockResolvedValue(cookieOnly('__session=org-prompts-session'));
    });

    afterEach(() => {
        global.fetch = originalFetch;
    });

    it('GETs /api/v1/organizations/:orgId/prompts with default limit', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                success: true,
                data: { items: [aValidPromptView()], nextCursor: null },
            }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.prompts!.getPromptsForOrgContext!('org-1');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/organizations/org-1/prompts?limit=20');
    });

    it('includes cursor and publicOnly when set', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: { items: [], nextCursor: null } }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.prompts!.getPromptsForOrgContext!('org-1', 50, 'cursor-x', true);

        const [url] = fetchMock.mock.calls[0];
        expect(url).toContain('limit=50');
        expect(url).toContain('cursor=cursor-x');
        expect(url).toContain('publicOnly=true');
    });

    it('omits publicOnly when false (server default)', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: { items: [], nextCursor: null } }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.prompts!.getPromptsForOrgContext!('org-1', 20, undefined, false);

        const [url] = fetchMock.mock.calls[0];
        expect(url).not.toContain('publicOnly');
    });
});

describe('httpImpl.feeds.getPeopleList', () => {
    const originalFetch = global.fetch;

    beforeEach(() => {
        mockHeaders.mockReset();
        mockHeaders.mockResolvedValue(cookieOnly('__session=people-session'));
    });

    afterEach(() => {
        global.fetch = originalFetch;
    });

    it('GETs /api/v1/users/me/audience with no orgId for personal context', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: [aValidEnrichedReplier('r-1')] }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.feeds!.getPeopleList!('u-self');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/users/me/audience');
    });

    it('includes orgId in the query when set', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: [] }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.feeds!.getPeopleList!('u-self', 'org-1');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/users/me/audience?orgId=org-1');
    });

    it('treats empty-string orgId as personal context (omit param)', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: [] }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.feeds!.getPeopleList!('u-self', '');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/users/me/audience');
    });

    it('treats null orgId as personal context — no `orgId=null` literal leaks into the URL', async () => {
        // Regression guard for the Gemini-review concern on #411: when the
        // service signature accepts `string | null`, the URL builder must
        // omit the param entirely on `null`. (`withQuery` only skips
        // `undefined`, so a stray `null` would stringify as the literal
        // "null" and the server would look up org id "null".)
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: [] }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.feeds!.getPeopleList!('u-self', null);

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/users/me/audience');
        expect(url).not.toContain('orgId');
    });
});

describe('httpImpl.feeds.getCachedOrgProfileData', () => {
    const originalFetch = global.fetch;

    beforeEach(() => {
        mockHeaders.mockReset();
        mockHeaders.mockResolvedValue(cookieOnly('__session=org-profile-session'));
    });

    afterEach(() => {
        global.fetch = originalFetch;
    });

    it('GETs /api/v1/organizations/slug/:slug/profile and returns the aggregated payload', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                success: true,
                data: { org: aValidOrgView({ record: { id: 'org-1' } }), prompts: [] },
            }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.feeds!.getCachedOrgProfileData!('acme');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/organizations/slug/acme/profile');
    });

    it('returns null on 404', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: false,
            status: 404,
            json: async () => ({ success: false, error: { message: 'Organization not found' }, requestId: 'r' }),
        }) as unknown as typeof fetch;

        const result = await httpImpl.feeds!.getCachedOrgProfileData!('ghost');
        expect(result).toBeNull();
    });
});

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

describe('httpImpl.replies.getFeed', () => {
    const originalFetch = global.fetch;
    const originalCoreApiBaseUrl = process.env.CORE_API_BASE_URL;

    beforeEach(() => {
        mockHeaders.mockReset();
        mockCookies.mockReset();
        mockHeaders.mockResolvedValue(fakeHeaders(null));
        mockCookies.mockResolvedValue(fakeCookies('feed-session'));
    });

    afterEach(() => {
        global.fetch = originalFetch;
        if (originalCoreApiBaseUrl === undefined) {
            delete process.env.CORE_API_BASE_URL;
        } else {
            process.env.CORE_API_BASE_URL = originalCoreApiBaseUrl;
        }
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

    it('GETs /api/v1/replies/feed with every filter + pagination param encoded', async () => {
        const fetchMock = setupFetchOk({ success: true, data: { items: [], nextCursor: null } });

        await httpImpl.replies!.getFeed!(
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
        expect(url).toContain('dateFrom=2026-01-01T00%3A00%3A00.000Z');
        expect(url).toContain('dateTo=2026-04-01T00%3A00%3A00.000Z');
    });

    it('omits query params when called with no filters or pagination', async () => {
        const fetchMock = setupFetchOk({ success: true, data: { items: [], nextCursor: null } });

        await httpImpl.replies!.getFeed!();

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/replies/feed');
    });

    it('routes to CORE_API_BASE_URL when set', async () => {
        process.env.CORE_API_BASE_URL = 'https://core-api.example.com';
        const fetchMock = setupFetchOk({ success: true, data: { items: [], nextCursor: null } });

        await httpImpl.replies!.getFeed!();

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://core-api.example.com/api/v1/replies/feed');
    });

    it('forwards the session cookie as Bearer when no upstream Authorization', async () => {
        const fetchMock = setupFetchOk({ success: true, data: { items: [], nextCursor: null } });

        await httpImpl.replies!.getFeed!();

        const [, init] = fetchMock.mock.calls[0];
        expect(init.headers).toEqual({ authorization: 'Bearer feed-session' });
    });

    it('prefers an explicit upstream Authorization header over the session cookie', async () => {
        mockHeaders.mockResolvedValue(fakeHeaders('Bearer id-token-xyz'));
        mockCookies.mockResolvedValue(fakeCookies('ignored-session'));
        const fetchMock = setupFetchOk({ success: true, data: { items: [], nextCursor: null } });

        await httpImpl.replies!.getFeed!();

        const [, init] = fetchMock.mock.calls[0];
        expect(init.headers).toEqual({ authorization: 'Bearer id-token-xyz' });
    });

    it('omits Authorization when no upstream auth and no session cookie', async () => {
        mockHeaders.mockResolvedValue(fakeHeaders(null));
        mockCookies.mockResolvedValue(fakeCookies(null));
        const fetchMock = setupFetchOk({ success: true, data: { items: [], nextCursor: null } });

        await httpImpl.replies!.getFeed!();

        const [, init] = fetchMock.mock.calls[0];
        expect(init.headers).toEqual({});
    });

    it('parses and returns { items, nextCursor } from the core-api response', async () => {
        setupFetchOk({
            success: true,
            data: {
                items: [makeFakeReply({ id: 'r-a' }), makeFakeReply({ id: 'r-b' })],
                nextCursor: 'next-cursor-opaque',
            },
        });

        const result = await httpImpl.replies!.getFeed!();

        expect(result.items.map((r) => r.record.id)).toEqual(['r-a', 'r-b']);
        expect(result.nextCursor).toBe('next-cursor-opaque');
    });

    it('handles a final page (nextCursor: null)', async () => {
        setupFetchOk({ success: true, data: { items: [makeFakeReply()], nextCursor: null } });

        const result = await httpImpl.replies!.getFeed!();

        expect(result.items).toHaveLength(1);
        expect(result.nextCursor).toBeNull();
    });

    it('throws on non-OK response, surfacing the body text for debuggability', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: false,
            status: 500,
            text: async () => '{"status":"error","message":"prompt not found","requestId":"abc"}',
        }) as unknown as typeof fetch;

        await expect(httpImpl.replies!.getFeed!()).rejects.toThrow(
            /coreApiFetch 500.*prompt not found/,
        );
    });

    it('throws on response that does not match the expected schema', async () => {
        setupFetchOk({ wrong: 'shape' });

        await expect(httpImpl.replies!.getFeed!()).rejects.toThrow(/invalid response/);
    });

    it('omits date filters when callers pass an Invalid Date', async () => {
        const fetchMock = setupFetchOk({ success: true, data: { items: [], nextCursor: null } });

        await httpImpl.replies!.getFeed!({
            dateFrom: new Date('not-a-date'),
            dateTo: new Date('also-bad'),
        });

        const [url] = fetchMock.mock.calls[0];
        expect(url).not.toContain('dateFrom');
        expect(url).not.toContain('dateTo');
    });

    it('skips replies whose record fails strict schema parse, keeps valid ones', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        // Mix of valid + malformed-createdAt records. The strict
        // FirestoreTimestampSchema rejects empty / garbage strings; the
        // per-item parse should filter those out without crashing the feed.
        setupFetchOk({
            success: true,
            data: {
                items: [
                    makeFakeReply({ id: 'r-good-1' }),
                    { ...makeFakeReply({ id: 'r-bad-empty' }), record: { ...makeFakeReply({ id: 'r-bad-empty' }).record, createdAt: '' } },
                    makeFakeReply({ id: 'r-good-2' }),
                    { ...makeFakeReply({ id: 'r-bad-garbage' }), record: { ...makeFakeReply({ id: 'r-bad-garbage' }).record, createdAt: 'not-a-date' } },
                ],
                nextCursor: null,
            },
        });

        const result = await httpImpl.replies!.getFeed!();

        expect(result.items.map((r) => r.record.id)).toEqual(['r-good-1', 'r-good-2']);
        // Two malformed records → two warnings, each carrying the record ID.
        expect(warnSpy).toHaveBeenCalledTimes(2);
        const warnedIds = warnSpy.mock.calls.map((args) => String(args[0]));
        expect(warnedIds.some((m) => m.includes('r-bad-empty'))).toBe(true);
        expect(warnedIds.some((m) => m.includes('r-bad-garbage'))).toBe(true);

        warnSpy.mockRestore();
    });

    it('returns an empty array (no throw) when ALL replies are malformed', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        setupFetchOk({
            success: true,
            data: {
                items: [
                    { ...makeFakeReply({ id: 'r-bad-1' }), record: { ...makeFakeReply({ id: 'r-bad-1' }).record, createdAt: '' } },
                    { ...makeFakeReply({ id: 'r-bad-2' }), record: { ...makeFakeReply({ id: 'r-bad-2' }).record, createdAt: 'nope' } },
                ],
                nextCursor: 'still-paginating',
            },
        });

        const result = await httpImpl.replies!.getFeed!();

        expect(result.items).toEqual([]);
        expect(result.nextCursor).toBe('still-paginating');
        expect(warnSpy).toHaveBeenCalledTimes(2);
        warnSpy.mockRestore();
    });

    it('normalizes a trailing slash in CORE_API_BASE_URL (no double slash in path)', async () => {
        process.env.CORE_API_BASE_URL = 'https://core-api.example.com/';
        const fetchMock = setupFetchOk({ success: true, data: { items: [], nextCursor: null } });

        await httpImpl.replies!.getFeed!();

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://core-api.example.com/api/v1/replies/feed');
        expect(url).not.toContain('//api');
    });
});

describe('httpImpl.replies.getById', () => {
    const originalFetch = global.fetch;

    beforeEach(() => {
        mockHeaders.mockReset();
        mockCookies.mockReset();
        // Default: session present, no upstream Authorization.
        mockHeaders.mockResolvedValue(fakeHeaders(null));
        mockCookies.mockResolvedValue(fakeCookies('reply-byid-session'));
    });

    afterEach(() => {
        global.fetch = originalFetch;
    });

    it('GETs /api/v1/replies/:replyId and returns the parsed ReplyView', async () => {
        const fakeReply = makeFakeReply({ id: 'r-deep' });
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: fakeReply }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        const result = await httpImpl.replies!.getById!('r-deep');

        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/replies/r-deep');
        expect(init.headers).toEqual({ authorization: 'Bearer reply-byid-session' });
        expect(result?.record.id).toBe('r-deep');
    });

    it('URL-encodes replyId so a Firestore doc id with slashes round-trips safely', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: makeFakeReply() }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.replies!.getById!('weird/id with spaces');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toContain('/api/v1/replies/weird%2Fid%20with%20spaces');
    });

    it('returns null on 404 so the hook can render a "gone" state', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: false,
            status: 404,
            text: async () => '{"status":"error","message":"Reply not found"}',
        }) as unknown as typeof fetch;

        const result = await httpImpl.replies!.getById!('r-missing');

        expect(result).toBeNull();
    });

    it('throws on 403 (foreign-owned private prompt) — unexpected for a deep-link', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: false,
            status: 403,
            text: async () => '{"status":"error","message":"Forbidden"}',
        }) as unknown as typeof fetch;

        await expect(httpImpl.replies!.getById!('r-forbidden')).rejects.toThrow(
            /serverProxy HTTP 403/,
        );
    });

    it('the non-404 throw carries the HTTP status in the message', async () => {
        // Post envelope-Phase-1a, the method uses `getJson` (not the older
        // `coreApiFetch`), so the thrown error is a plain Error with the
        // `serverProxy HTTP <status> on <path>` shape rather than a
        // structured `CoreApiFetchError`. Callers that branched on
        // `instanceof CoreApiFetchError` should switch to status-string
        // matching or upgrade getJson to throw structured errors as a
        // follow-up.
        global.fetch = vi.fn().mockResolvedValue({
            ok: false,
            status: 403,
            text: async () => '{"status":"error","message":"Forbidden"}',
        }) as unknown as typeof fetch;

        await expect(httpImpl.replies!.getById!('r-structured')).rejects.toThrow(
            /serverProxy HTTP 403 on \/api\/v1\/replies\/r-structured/,
        );
    });

    it('throws on schema mismatch', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: { not: 'a-reply' } }),
        }) as unknown as typeof fetch;

        await expect(httpImpl.replies!.getById!('r-bad')).rejects.toThrow(/invalid data/);
    });

    it('prefers an explicit upstream Authorization header over the session cookie', async () => {
        mockHeaders.mockResolvedValue(fakeHeaders('Bearer id-token-xyz'));
        mockCookies.mockResolvedValue(fakeCookies('ignored-session'));
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: makeFakeReply() }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.replies!.getById!('r-auth-upstream');

        const [, init] = fetchMock.mock.calls[0];
        expect(init.headers).toEqual({ authorization: 'Bearer id-token-xyz' });
    });

    it('omits Authorization when no session cookie and no upstream auth', async () => {
        mockHeaders.mockResolvedValue(fakeHeaders(null));
        mockCookies.mockResolvedValue(fakeCookies(null));
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: makeFakeReply() }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.replies!.getById!('r-anon');

        const [, init] = fetchMock.mock.calls[0];
        expect(init.headers).toEqual({});
    });
});

describe('VOXPOP_API_BASE_URL — F5 Antiphony-backed dashboard reads', () => {
    const originalFetch = global.fetch;
    const originalVoxpop = process.env.VOXPOP_API_BASE_URL;
    const originalCoreApi = process.env.CORE_API_BASE_URL;

    beforeEach(() => {
        mockHeaders.mockReset();
        mockCookies.mockReset();
    });

    afterEach(() => {
        global.fetch = originalFetch;
        if (originalVoxpop === undefined) delete process.env.VOXPOP_API_BASE_URL;
        else process.env.VOXPOP_API_BASE_URL = originalVoxpop;
        if (originalCoreApi === undefined) delete process.env.CORE_API_BASE_URL;
        else process.env.CORE_API_BASE_URL = originalCoreApi;
    });

    // Flat authorId/authorDid — the real deployed Antiphony shape (headless; no
    // nested author). Mirrors what api.antiphony.dev returns.
    const promptSummaryWire = (id: string) => ({
        uri: `at://did:web:voxpop.audio/dev.antiphony.audio.post/${id}`,
        cid: 'bafyprompt',
        kind: 'prompt',
        authorId: 'author-uid',
        authorDid: 'did:plc:author',
        record: { text: 'Body of the prompt', title: 'Headline', createdAt: '2026-07-05T00:00:00.000Z' },
        embed: {
            $type: 'dev.antiphony.embed.audio#view',
            url: 'https://cdn.example.com/p.webm',
            transcript: { segments: [], text: 'prompt transcript' },
        },
        viewer: { isAuthor: true, canReply: true },
        replyCount: 2,
        lastReplyAt: '2026-07-05T01:00:00.000Z',
    });

    const replyPostWire = (id: string, rootId: string) => ({
        uri: `at://did:web:voxpop.audio/dev.antiphony.audio.post/${id}`,
        cid: 'bafyreply',
        kind: 'reply',
        authorId: 'responder-uid',
        // Composed reply view (F4): the BFF hydrates the replier `author`.
        author: { id: 'responder-uid', handle: 'responder.bsky.social', displayName: 'Responder' },
        isRead: false,
        record: {
            text: '',
            createdAt: '2026-07-05T00:30:00.000Z',
            reply: {
                root: { uri: `at://did:web:voxpop.audio/dev.antiphony.audio.post/${rootId}`, cid: 'bafyprompt' },
                parent: { uri: `at://did:web:voxpop.audio/dev.antiphony.audio.post/${rootId}`, cid: 'bafyprompt' },
            },
        },
        embed: {
            $type: 'dev.antiphony.embed.audio#view',
            url: 'https://cdn.example.com/r.webm',
            waveform: [0, 50, 100],
        },
        viewer: { isAuthor: false, canReply: true },
    });

    it('routes getPromptsForUser to the BFF list endpoint and maps to PromptView[]', async () => {
        process.env.VOXPOP_API_BASE_URL = 'https://bff.example.com';
        sessionPresent('bff-session');
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: { items: [promptSummaryWire('prompt1')], nextCursor: null } }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        const result = await httpImpl.prompts!.getPromptsForUser!('ignored-uid', 20);

        const [url] = fetchMock.mock.calls[0];
        // Hits the BFF's own list route (viewer derived from auth), NOT the
        // legacy core-api `/users/{id}/prompts`.
        expect(url).toBe('https://bff.example.com/api/v1/prompts?limit=20');
        expect(result).toHaveLength(1);
        expect(result[0].record.id).toBe('prompt1');
        expect(result[0].record.title).toBe('Headline');
        expect(result[0].transcription).toBe('prompt transcript');
        expect(result[0].replyCount).toBe(2);
    });

    it('routes getRepliesForPrompt to the BFF thread endpoint and maps to ReplyView[]', async () => {
        process.env.VOXPOP_API_BASE_URL = 'https://bff.example.com';
        sessionPresent('bff-session');
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: { items: [replyPostWire('reply1', 'prompt1')], nextCursor: null } }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        const result = await httpImpl.replies!.getRepliesForPrompt!('prompt1', 'viewer-uid');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://bff.example.com/api/v1/prompts/prompt1/replies?limit=100');
        expect(result).toHaveLength(1);
        expect(result[0].record.id).toBe('reply1');
        expect(result[0].record.promptId).toBe('prompt1');
        expect(result[0].record.authorId).toBe('responder-uid');
        expect(result[0].author.id).toBe('responder-uid');
        expect(result[0].recipient.id).toBe('viewer-uid');
    });

    it('pages through the whole thread — follows nextCursor until null', async () => {
        process.env.VOXPOP_API_BASE_URL = 'https://bff.example.com';
        sessionPresent('bff-session');
        const fetchMock = vi
            .fn()
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({ success: true, data: { items: [replyPostWire('reply1', 'prompt1')], nextCursor: 'reply1' } }),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({ success: true, data: { items: [replyPostWire('reply2', 'prompt1')], nextCursor: null } }),
            });
        global.fetch = fetchMock as unknown as typeof fetch;

        const result = await httpImpl.replies!.getRepliesForPrompt!('prompt1', 'viewer-uid');

        // Two upstream pages fetched; the second carries the prior page's cursor.
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(fetchMock.mock.calls[0][0]).toBe('https://bff.example.com/api/v1/prompts/prompt1/replies?limit=100');
        expect(fetchMock.mock.calls[1][0]).toBe('https://bff.example.com/api/v1/prompts/prompt1/replies?limit=100&cursor=reply1');
        expect(result.map((r) => r.record.id)).toEqual(['reply1', 'reply2']);
    });

    it('routes getFeed to the BFF inbox feed and maps to ReplyView[]', async () => {
        process.env.VOXPOP_API_BASE_URL = 'https://bff.example.com';
        sessionPresent('bff-session');
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({
                success: true,
                data: { items: [replyPostWire('reply1', 'prompt1'), replyPostWire('reply2', 'prompt7')], nextCursor: 'reply2' },
            }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        const result = await httpImpl.replies!.getFeed!(
            { status: 'live', readStatus: 'all' },
            { limit: 20 },
        );

        const [url] = fetchMock.mock.calls[0];
        // Cross-prompt inbox route; app-layer filters are NOT forwarded (no
        // Antiphony analogue yet), so the URL carries only limit/cursor.
        expect(url).toBe('https://bff.example.com/api/v1/replies/feed?limit=20');
        expect(result.items).toHaveLength(2);
        expect(result.items[0].record.id).toBe('reply1');
        expect(result.items[0].record.promptId).toBe('prompt1');
        expect(result.items[1].record.promptId).toBe('prompt7');
        expect(result.nextCursor).toBe('reply2');
    });

    it('routes getById to the BFF single-reply endpoint and maps to ReplyView (F7 G3)', async () => {
        process.env.VOXPOP_API_BASE_URL = 'https://bff.example.com';
        sessionPresent('bff-session');
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            // The BFF returns a SINGLE composed reply as `data` (not `{ items }`).
            json: async () => ({ success: true, data: replyPostWire('reply1', 'prompt1') }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        const result = await httpImpl.replies!.getById!('reply1');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://bff.example.com/api/v1/replies/reply1');
        expect(result).not.toBeNull();
        expect(result!.record.id).toBe('reply1');
        expect(result!.record.promptId).toBe('prompt1');
        expect(result!.author.id).toBe('responder-uid');
    });

    it('getById returns null when the BFF 404s the reply (deep-link gone state)', async () => {
        process.env.VOXPOP_API_BASE_URL = 'https://bff.example.com';
        sessionPresent('bff-session');
        const fetchMock = vi.fn().mockResolvedValue({
            ok: false,
            status: 404,
            json: async () => ({ success: false, error: { message: 'Reply not found' } }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        const result = await httpImpl.replies!.getById!('gone');

        expect(fetchMock.mock.calls[0][0]).toBe('https://bff.example.com/api/v1/replies/gone');
        expect(result).toBeNull();
    });

    it('falls back to the legacy core-api path when VOXPOP_API_BASE_URL is unset', async () => {
        delete process.env.VOXPOP_API_BASE_URL;
        process.env.CORE_API_BASE_URL = 'https://core-api.example.com';
        sessionPresent('legacy-session');
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: { items: [], nextCursor: null } }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.prompts!.getPromptsForUser!('user-uid', 20);

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://core-api.example.com/api/v1/users/user-uid/prompts?limit=20');
    });

    // ---- F7 G3: the identity + org residual reads flipped onto the BFF. Each
    // is pinned on the BFF side; the core-api fallback is covered by the
    // dedicated core-api describe blocks above (which run with VOXPOP unset).

    it('routes getCachedHandleResolution to the BFF /resolve endpoint (F7 G3)', async () => {
        process.env.VOXPOP_API_BASE_URL = 'https://bff.example.com';
        sessionAbsent();
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: { type: 'user', profile: { id: 'u1', handle: 'brad' } } }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        const result = await httpImpl.feeds!.getCachedHandleResolution!('brad');

        expect(fetchMock.mock.calls[0][0]).toBe('https://bff.example.com/api/v1/resolve/brad');
        expect(result).toEqual({ type: 'user', profile: { id: 'u1', handle: 'brad' } });
    });

    it('routes getCachedUserData to the BFF /users/:handle endpoint; 404 ⇒ null (F7 G3)', async () => {
        process.env.VOXPOP_API_BASE_URL = 'https://bff.example.com';
        sessionAbsent();
        const okMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: { id: 'u1', handle: 'brad', displayName: 'Brad' } }),
        });
        global.fetch = okMock as unknown as typeof fetch;
        const found = await httpImpl.users!.getCachedUserData!('brad');
        expect(okMock.mock.calls[0][0]).toBe('https://bff.example.com/api/v1/users/brad');
        expect(found!.id).toBe('u1');

        const missMock = vi.fn().mockResolvedValue({
            ok: false,
            status: 404,
            json: async () => ({ success: false, error: { message: 'User not found' } }),
        });
        global.fetch = missMock as unknown as typeof fetch;
        const gone = await httpImpl.users!.getCachedUserData!('nobody');
        expect(gone).toBeNull();
    });

    it('routes getAllPublicHandles to the BFF /users/handles endpoint (F7 G3)', async () => {
        process.env.VOXPOP_API_BASE_URL = 'https://bff.example.com';
        sessionAbsent();
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: ['brad', 'alice'] }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        const result = await httpImpl.users!.getAllPublicHandles!();

        expect(fetchMock.mock.calls[0][0]).toBe('https://bff.example.com/api/v1/users/handles');
        expect(result).toEqual(['brad', 'alice']);
    });

    it('routes getCachedOrgProfileData to the BFF org route; 404 ⇒ null (F7 G3)', async () => {
        process.env.VOXPOP_API_BASE_URL = 'https://bff.example.com';
        sessionAbsent();
        const missMock = vi.fn().mockResolvedValue({
            ok: false,
            status: 404,
            json: async () => ({ success: false, error: { message: 'Org not found' } }),
        });
        global.fetch = missMock as unknown as typeof fetch;

        // Unique slug: getCachedOrgProfileData is `cache()`-wrapped and the
        // core-api describe block above already memoized the common slugs.
        const result = await httpImpl.feeds!.getCachedOrgProfileData!('acme-g3-bff');

        expect(missMock.mock.calls[0][0]).toBe('https://bff.example.com/api/v1/organizations/slug/acme-g3-bff/profile');
        expect(result).toBeNull();
    });

    it('routes getPromptsForOrgContext to the BFF org-prompts route (F7 G3)', async () => {
        process.env.VOXPOP_API_BASE_URL = 'https://bff.example.com';
        sessionPresent('member-session');
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: { items: [], nextCursor: null } }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.prompts!.getPromptsForOrgContext!('org-1', 20);

        expect(fetchMock.mock.calls[0][0]).toBe('https://bff.example.com/api/v1/organizations/org-1/prompts?limit=20');
    });

    // ---- F5: user profile + org list (the last two core-api reads on the
    // authenticated critical path). Each is pinned on BOTH sides of the gate —
    // the fallback matters as much as the new path, since unsetting the env is
    // the rollback plan.

    const profileWire = {
        id: 'user-uid',
        handle: 'brad',
        bio: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        stats: { followers: 0, following: 0, prompts: 0 },
    };

    /**
     * A token shaped like a Firebase session cookie / ID token: three dot-
     * separated segments with a base64url JSON payload carrying `sub`. Only the
     * payload is ever read (unverified, and only to pick a route), so the header
     * and signature can be anything.
     */
    const jwtWithSub = (sub: string) => {
        const payload = Buffer.from(JSON.stringify({ sub }))
            .toString('base64')
            .replace(/\+/g, '-')
            .replace(/\//g, '_')
            .replace(/=+$/, '');
        return `h.${payload}.sig`;
    };

    it('routes getCachedUserByUid to the BFF /users/me when the uid IS the viewer', async () => {
        process.env.VOXPOP_API_BASE_URL = 'https://bff.example.com';
        process.env.CORE_API_BASE_URL = 'https://core-api.example.com';
        sessionPresent(jwtWithSub('user-uid'));
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: profileWire }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        const result = await httpImpl.users!.getCachedUserByUid!('user-uid');

        const [url] = fetchMock.mock.calls[0];
        // `/me`, NOT `/users/user-uid` — the BFF derives the viewer from the
        // token, so the uid argument is deliberately not in the path.
        expect(url).toBe('https://bff.example.com/api/v1/users/me');
        expect(result?.handle).toBe('brad');
    });

    it('reads the viewer uid from the Authorization HEADER, not just the cookie', async () => {
        process.env.VOXPOP_API_BASE_URL = 'https://bff.example.com';
        process.env.CORE_API_BASE_URL = 'https://core-api.example.com';
        // The SSR pipeline sets an upstream Authorization header and there is no
        // cookie. A viewer check that only consulted `cookies()` would find no
        // uid here, decide "not the viewer", and silently route every profile
        // read back to core-api — disabling the F5 gate without failing.
        mockHeaders.mockResolvedValue(fakeHeaders(`Bearer ${jwtWithSub('header-uid')}`));
        mockCookies.mockResolvedValue(fakeCookies(null));
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: profileWire }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.users!.getUserDataByUid!('header-uid');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://bff.example.com/api/v1/users/me');
    });

    it('does NOT serve the viewer their own profile when a DIFFERENT uid is requested', async () => {
        process.env.VOXPOP_API_BASE_URL = 'https://bff.example.com';
        process.env.CORE_API_BASE_URL = 'https://core-api.example.com';
        // Viewer is `user-uid`, but the caller asks for someone else.
        sessionPresent(jwtWithSub('user-uid'));
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: profileWire }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.users!.getUserDataByUid!('someone-else');

        // Must NOT hit `/users/me` — that would silently return the VIEWER'S
        // profile in response to a request for a different user. Wrong data is
        // worse than a stale path, so it stays on the addressable core-api read.
        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://core-api.example.com/api/v1/users/someone-else');
    });

    it('falls back to core-api when the token carries no readable uid claim', async () => {
        process.env.VOXPOP_API_BASE_URL = 'https://bff.example.com';
        process.env.CORE_API_BASE_URL = 'https://core-api.example.com';
        // An opaque, non-JWT cookie — we cannot prove the uid is the viewer's,
        // so we must not assume it is.
        sessionPresent('opaque-not-a-jwt');
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: profileWire }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        // The non-cached twin: `getCachedUserByUid` is React `cache()`-wrapped,
        // so calling it again with a uid an earlier test already fetched would
        // be served from the memo and never hit the transport at all.
        await httpImpl.users!.getUserDataByUid!('user-uid');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://core-api.example.com/api/v1/users/user-uid');
    });

    it('falls back to the addressable core-api /users/{uid} when the gate is off', async () => {
        delete process.env.VOXPOP_API_BASE_URL;
        process.env.CORE_API_BASE_URL = 'https://core-api.example.com';
        sessionPresent('core-session');
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: profileWire }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.users!.getUserDataByUid!('user-uid');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://core-api.example.com/api/v1/users/user-uid');
    });

    it('routes getUserOrganizations to the BFF /organizations when the gate is on', async () => {
        process.env.VOXPOP_API_BASE_URL = 'https://bff.example.com';
        process.env.CORE_API_BASE_URL = 'https://core-api.example.com';
        sessionPresent('bff-session');
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: [] }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.organizations!.getUserOrganizations!('ignored-uid');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://bff.example.com/api/v1/organizations');
    });

    it('falls back to core-api /users/me/organizations when the gate is off', async () => {
        delete process.env.VOXPOP_API_BASE_URL;
        process.env.CORE_API_BASE_URL = 'https://core-api.example.com';
        sessionPresent('core-session');
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: [] }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.organizations!.getUserOrganizations!('ignored-uid');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://core-api.example.com/api/v1/users/me/organizations');
    });

    // ---- F5 pt.2: People. The BFF serves the same `EnrichedReplier[]` contract
    // from a write-time rollup instead of recomputing it from every prompt and
    // every reply. Both sides of the gate are pinned, as above.

    it('routes getPeopleList to the BFF projection-backed /people when the gate is on', async () => {
        process.env.VOXPOP_API_BASE_URL = 'https://bff.example.com';
        process.env.CORE_API_BASE_URL = 'https://core-api.example.com';
        sessionPresent('bff-session');
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: [] }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.feeds!.getPeopleList!('ignored-uid', null);

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://bff.example.com/api/v1/people');
    });

    it('keeps an ORG-context people list on core-api (the BFF projection has no org dimension)', async () => {
        process.env.VOXPOP_API_BASE_URL = 'https://bff.example.com';
        process.env.CORE_API_BASE_URL = 'https://core-api.example.com';
        sessionPresent('bff-session');
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: [] }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.feeds!.getPeopleList!('ignored-uid', 'org-7');

        // Orgs are deferred and the projection is keyed by owner uid only. An
        // org-context caller must keep working until core-api retires — and,
        // more importantly, must NOT silently receive the viewer's PERSONAL
        // audience in place of the org's. So it falls back rather than degrades.
        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://core-api.example.com/api/v1/users/me/audience?orgId=org-7');
    });

    // ---- F5.5: the PUBLIC profile's prompt list moved to the BFF (Antiphony
    // post ids). F7 G3 then moved identity (handle→uid via /resolve) onto the
    // BFF too (Stance A), so the whole read is now single-origin on the BFF.

    it('routes getCachedUserProfileData: resolves the handle AND lists prompts on the BFF (F7 G3)', async () => {
        process.env.VOXPOP_API_BASE_URL = 'https://bff.example.com';
        process.env.CORE_API_BASE_URL = 'https://core-api.example.com';
        // Anonymous visitor — the public directory has no session.
        sessionAbsent();
        const fetchMock = vi.fn().mockImplementation(async (url: string) => {
            if (url.includes('/api/v1/resolve/')) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        success: true,
                        data: { type: 'user', profile: { id: 'user-uid', handle: 'brad', displayName: 'Brad' } },
                    }),
                };
            }
            // The BFF by-author prompt list.
            return {
                ok: true,
                status: 200,
                json: async () => ({ success: true, data: { items: [promptSummaryWire('prompt1')], nextCursor: null } }),
            };
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        const result = await httpImpl.feeds!.getCachedUserProfileData!('brad');

        const urls = fetchMock.mock.calls.map((c) => c[0]);
        // Both halves are now on the BFF: identity resolution (Stance A)...
        expect(urls).toContain('https://bff.example.com/api/v1/resolve/brad');
        // ...and the prompt list, keyed by the resolved uid.
        expect(urls).toContain('https://bff.example.com/api/v1/prompts/by-author/user-uid');
        // Nothing hits legacy core-api on this read anymore.
        expect(urls.every((u: string) => !u.includes('core-api.example.com'))).toBe(true);

        expect(result).not.toBeNull();
        expect(result!.profileUser.id).toBe('user-uid');
        expect(result!.allPromptsWithReplies).toHaveLength(1);
        // Antiphony post id — the whole point (was a legacy Firestore id before).
        expect(result!.allPromptsWithReplies[0].record.id).toBe('prompt1');
        // The prompt's author is stamped as the profile owner (not the raw wire
        // authorId), matching legacy hydration + giving the card a real handle.
        expect(result!.allPromptsWithReplies[0].author.id).toBe('user-uid');
        expect(result!.allPromptsWithReplies[0].author.handle).toBe('brad');
        expect(result!.allPromptsWithReplies[0].replies).toEqual([]);
        expect(result!.repliers).toEqual([]);
    });

    it('getCachedUserProfileData returns null for an unresolved handle, never hitting the BFF list', async () => {
        process.env.VOXPOP_API_BASE_URL = 'https://bff.example.com';
        process.env.CORE_API_BASE_URL = 'https://core-api.example.com';
        sessionAbsent();
        // Resolution 404s ⇒ getJson(allowNull) yields null ⇒ early return.
        const fetchMock = vi.fn().mockResolvedValue({
            ok: false,
            status: 404,
            json: async () => ({ success: false, error: { message: 'not found' }, requestId: 'r' }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        const result = await httpImpl.feeds!.getCachedUserProfileData!('ghostprof');

        expect(result).toBeNull();
        // Only the resolve call happened — no by-author list for a non-user.
        expect(fetchMock.mock.calls.every((c) => !String(c[0]).includes('by-author'))).toBe(true);
    });

    it('getCachedUserProfileData falls back to core-api /users/{handle}/profile when the gate is off', async () => {
        delete process.env.VOXPOP_API_BASE_URL;
        process.env.CORE_API_BASE_URL = 'https://core-api.example.com';
        sessionAbsent();
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({
                success: true,
                data: { profileUser: { id: 'legacy-uid' }, allPromptsWithReplies: [], repliers: [] },
            }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.feeds!.getCachedUserProfileData!('legacyhandle');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://core-api.example.com/api/v1/users/legacyhandle/profile');
    });
});
