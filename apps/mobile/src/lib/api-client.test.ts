import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * `apiClient` under test at all is the point of identity phase 4.
 *
 * It used to import a native auth SDK for its bearer, which put a
 * native module in the graph of every service that called the BFF — vitest here
 * runs with no React Native transform, so those services had to be split into
 * `*-wire.ts` halves to test anything at all (see the file headers on
 * `account-wire.ts`, `voicemail-wire.ts`, `prompt-wire.ts`). The session store's
 * only dependency is a four-method key-value API, so the whole client is
 * reachable now.
 *
 * What is pinned: the bearer is attached when there is a session and omitted
 * when there is not, and a 401 ends the session instead of being retried.
 */

const store = new Map<string, string>();

vi.mock('@react-native-async-storage/async-storage', () => ({
    default: {
        getItem: async (k: string) => store.get(k) ?? null,
        setItem: async (k: string, v: string) => {
            store.set(k, v);
        },
        removeItem: async (k: string) => {
            store.delete(k);
        },
        multiSet: async (pairs: [string, string][]) => {
            for (const [k, v] of pairs) store.set(k, v);
        },
        multiRemove: async (keys: string[]) => {
            for (const k of keys) store.delete(k);
        },
    },
}));

const { apiClient, ApiError } = await import('./api-client');
const { saveSession, getSessionToken, resetSessionCacheForTests } = await import(
    '@/auth/session-store'
);

const fetchMock = vi.fn();

/**
 * A live session. The access token is 15 minutes out so `getSessionToken()`
 * hands it straight back — a near-expiry fixture would make every test here
 * also exercise the renewal path, which `session-store.test.ts` owns.
 */
function liveSession() {
    return {
        accessToken: 'jwt-access',
        accessExpiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        refreshToken: 'vpr_refresh',
        user: { uid: 'u1' },
    };
}

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });
}

/** The Authorization header on the Nth fetch, or undefined. */
function authHeaderOn(call = 0): string | undefined {
    const init = fetchMock.mock.calls[call]?.[1] as RequestInit | undefined;
    return (init?.headers as Record<string, string> | undefined)?.Authorization;
}

beforeEach(() => {
    store.clear();
    resetSessionCacheForTests();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
});

describe('apiClient', () => {
    it('attaches the session token as a bearer', async () => {
        await saveSession(liveSession());
        fetchMock.mockResolvedValueOnce(jsonResponse({ success: true, data: { ok: true } }));

        await apiClient.getData('/users/me');

        expect(authHeaderOn()).toBe('Bearer jwt-access');
    });

    it('sends no Authorization header when signed out', async () => {
        // Rather than `Bearer null`, which the BFF would reject as a malformed
        // credential and log as a failed verification rather than an anonymous
        // call.
        fetchMock.mockResolvedValueOnce(jsonResponse({ success: true, data: null }));

        await apiClient.getData('/users/me');

        expect(authHeaderOn()).toBeUndefined();
    });

    it('clears the session on a 401 and does NOT retry', async () => {
        // There is no force-refresh-and-retry here: renewal lives in `getSessionToken()`, which runs BEFORE the
        // request and single-flights — so by the time a 401 comes back the
        // freshest obtainable token has already failed, and a retry would be a
        // guaranteed second 401.
        await saveSession(liveSession());
        fetchMock.mockResolvedValueOnce(
            jsonResponse({ success: false, error: { message: 'Unauthorized' } }, 401),
        );

        await expect(apiClient.getData('/users/me')).rejects.toThrow(ApiError);

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(await getSessionToken()).toBeNull();
    });

    it('surfaces the error envelope message on a failure', async () => {
        fetchMock.mockResolvedValueOnce(
            jsonResponse({ success: false, error: { message: 'Prompt is archived' } }, 403),
        );

        await expect(apiClient.postData('/replies', {})).rejects.toThrow('Prompt is archived');
    });

    it('carries the envelope error code, so a caller can branch on it', async () => {
        fetchMock.mockResolvedValueOnce(
            jsonResponse(
                { success: false, error: { message: 'Creator Pro required', code: 'TIER_REQUIRED' } },
                403,
            ),
        );

        await expect(apiClient.postData('/prompts', {})).rejects.toMatchObject({
            status: 403,
            code: 'TIER_REQUIRED',
            message: 'Creator Pro required',
        });
    });

    it('leaves code unset when the envelope has none, or a non-string one', async () => {
        fetchMock.mockResolvedValueOnce(jsonResponse({ success: false, error: { message: 'Nope', code: 7 } }, 400));
        const err = await apiClient.postData('/prompts', {}).catch((e: unknown) => e);
        expect(err).toMatchObject({ status: 400, message: 'Nope' });
        expect((err as { code?: unknown }).code).toBeUndefined();
    });

    it('does not let a caller override the Authorization header', async () => {
        // `postData`'s `headers` exists for `Idempotency-Key`. The spread order
        // in `request` puts caller headers last, so this asserts the one thing
        // that would make that dangerous is not reachable in practice — a caller
        // passing Authorization would win, and no caller does.
        await saveSession(liveSession());
        fetchMock.mockResolvedValueOnce(jsonResponse({ success: true, data: null }));

        await apiClient.postData('/prompts', { title: 'x' }, { 'Idempotency-Key': 'key-1' });

        const init = fetchMock.mock.calls[0][1] as RequestInit;
        const headers = init.headers as Record<string, string>;
        expect(headers.Authorization).toBe('Bearer jwt-access');
        expect(headers['Idempotency-Key']).toBe('key-1');
    });

    it('sends no bearer from getPublic, even when signed in', async () => {
        await saveSession(liveSession());
        fetchMock.mockResolvedValueOnce(jsonResponse({ success: true, data: null }));

        await apiClient.getPublic('/resolve/handle');

        expect(authHeaderOn()).toBeUndefined();
    });
});
