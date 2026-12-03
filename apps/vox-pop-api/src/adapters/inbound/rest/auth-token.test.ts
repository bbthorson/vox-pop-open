import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * `POST /api/v1/auth/token`, end to end through the REAL session verifier.
 *
 * The property worth pinning is not the exchange itself but what the token it
 * returns can reach: the export route, and nothing else. So these tests mint a
 * genuine `api`-audience JWT and present it to routes, rather than mocking the
 * verifier the way most route tests do.
 */

vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    redeemApiKey: vi.fn(),
    getAccountBlock: vi.fn(),
}));
vi.mock('../../../lib/reply-feed.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/reply-feed.js')>()),
    readInboxPage: vi.fn(),
}));
vi.mock('../../../lib/reply-identity.js', () => ({ resolveReplierIdentities: vi.fn(async () => new Map()) }));

const { app } = await import('../../../app.js');
const { redeemApiKey, getAccountBlock } = await import('../../../lib/ports/bindings.js');
const { readInboxPage } = await import('../../../lib/reply-feed.js');

const exchange = (apiKey: string) =>
    app().request('/api/v1/auth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ apiKey }),
    });

async function apiToken(): Promise<string> {
    const res = await exchange('vpk_valid');
    expect(res.status).toBe(200);
    return (await res.json()).data.accessToken;
}

beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(redeemApiKey).mockImplementation(async (key) => (key === 'vpk_valid' ? { uid: 'owner-uid', keyId: 'k1' } : null));
    vi.mocked(getAccountBlock).mockResolvedValue(null);
    vi.mocked(readInboxPage).mockResolvedValue({ ok: true, items: [], nextCursor: null });
});

describe('POST /api/v1/auth/token', () => {
    it('exchanges a live key for a 15-minute Bearer token', async () => {
        const res = await exchange('vpk_valid');
        expect(res.status).toBe(200);
        const { data } = await res.json();
        expect(data.tokenType).toBe('Bearer');
        const ttlMs = Date.parse(data.expiresAt) - Date.now();
        expect(ttlMs).toBeGreaterThan(14 * 60 * 1000);
        expect(ttlMs).toBeLessThanOrEqual(15 * 60 * 1000);
    });

    it('refuses an unknown or revoked key', async () => {
        const res = await exchange('vpk_revoked');
        expect(res.status).toBe(401);
        expect((await res.json()).error.code).toBe('invalid_api_key');
    });

    it('refuses a disabled account', async () => {
        vi.mocked(getAccountBlock).mockResolvedValue('disabled');
        const res = await exchange('vpk_valid');
        expect(res.status).toBe(403);
        expect((await res.json()).error.code).toBe('account_disabled');
    });

    it('refuses a deactivated account', async () => {
        vi.mocked(getAccountBlock).mockResolvedValue('deactivated');
        const res = await exchange('vpk_valid');
        expect(res.status).toBe(403);
        expect((await res.json()).error.code).toBe('account_deactivated');
    });

    it('rejects a missing key with 400', async () => {
        const res = await app().request('/api/v1/auth/token', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
        });
        expect(res.status).toBe(400);
        expect((await res.json()).error.code).toBe('validation_failed');
    });
});

describe('what an api token can reach', () => {
    it('is accepted by the export route', async () => {
        const token = await apiToken();
        const res = await app().request('/api/v1/exports/replies', { headers: { authorization: `Bearer ${token}` } });
        expect(res.status).toBe(200);
        expect(readInboxPage).toHaveBeenCalledWith(expect.anything(), 'owner-uid', expect.anything());
    });

    it.each([
        ['GET', '/api/v1/replies/feed'],
        ['GET', '/api/v1/users/me/api-keys'],
        ['POST', '/api/v1/users/me/api-keys'],
        ['GET', '/api/v1/prompts'],
    ])('is refused on %s %s', async (method, path) => {
        const token = await apiToken();
        const res = await app().request(path, {
            method,
            headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
            ...(method === 'POST' ? { body: JSON.stringify({ name: 'escalate' }) } : {}),
        });
        expect(res.status).toBe(403);
        expect((await res.json()).error.code).toBe('audience_not_permitted');
    });
});
