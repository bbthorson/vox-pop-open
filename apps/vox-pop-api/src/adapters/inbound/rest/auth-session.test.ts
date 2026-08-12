import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * `/api/v1/auth/session/*` — the refresh-token endpoints apps/mobile calls.
 *
 * These are the sibling of the system-auth pair in `system-auth-mint.ts`, and
 * the distinction under test is who may call them. A native app cannot hold
 * `SYSTEM_AUTH_TOKEN` (that would ship a sign-in-as-anyone credential inside an
 * APK), so it presents the refresh token it already has. What must therefore be
 * true here: the refresh token authenticates, and it cannot be talked into
 * anything more than a renewal.
 */

vi.mock('../../../lib/firebase-admin.js', () => ({
    getAdminDb: () => ({ collection: () => ({ doc: () => ({}) }) }),
    getAdmin: () => ({}),
    getAdminAuth: () => ({}),
    isUsingEmulator: () => false,
}));

vi.mock('../../outbound/firebase/refresh-tokens.js', () => ({
    createRefreshToken: vi.fn(),
    rotateRefreshToken: vi.fn(),
    revokeRefreshTokenFamily: vi.fn(),
    isRefreshToken: (t: string) => t.startsWith('vpr_'),
}));

vi.mock('../../../middleware/rate-limit.js', async () => {
    const actual = await vi.importActual<typeof import('../../../middleware/rate-limit.js')>(
        '../../../middleware/rate-limit.js',
    );
    return { ...actual, rateLimit: () => async (_c: unknown, next: () => Promise<void>) => next() };
});

process.env.LOG_LEVEL = 'silent';
process.env.SYSTEM_AUTH_TOKEN = 'test-system-token-abcdef-1234567';

const { app } = await import('../../../app.js');
const { rotateRefreshToken, revokeRefreshTokenFamily } = await import(
    '../../outbound/firebase/refresh-tokens.js'
);
const { verifySessionJwt } = await import('../../../lib/auth/session-jwt.js');

const post = (path: string, body: unknown) =>
    app().request(`/api/v1/auth/session${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
    });

/** A successful rotation of a native creator family. */
function rotates(audience: 'creator' | 'responder' = 'creator') {
    vi.mocked(rotateRefreshToken).mockResolvedValueOnce({
        ok: true,
        uid: 'u-9',
        audience,
        next: {
            token: 'vpr_next',
            expiresAt: new Date('2026-09-11T00:00:00.000Z'),
            familyId: 'fam-1',
            audience,
        },
    });
}

beforeEach(() => {
    vi.mocked(rotateRefreshToken).mockReset();
    vi.mocked(revokeRefreshTokenFamily).mockReset();
});

describe('POST /api/v1/auth/session/refresh', () => {
    it('needs no system auth — the refresh token is the credential', async () => {
        // The whole reason this route exists next to the system-auth one. A
        // native app has no share of the system secret and cannot be given one.
        rotates();

        const res = await post('/refresh', { refreshToken: 'vpr_old' });

        expect(res.status).toBe(200);
        expect(rotateRefreshToken).toHaveBeenCalledWith('vpr_old');
    });

    it('returns a verifiable access token and the rotated refresh token', async () => {
        rotates();

        const { data } = await (await post('/refresh', { refreshToken: 'vpr_old' })).json();

        expect(data.refreshToken).toBe('vpr_next');
        // Not just a string — it round-trips through the same verifier this
        // service's own auth middleware uses.
        await expect(verifySessionJwt(data.accessToken)).resolves.toMatchObject({ uid: 'u-9' });
    });

    it('mints the tier the stored family carries, not one the caller names', async () => {
        // A client that could name its own audience on renewal could rotate its
        // way up a privilege tier. The audience comes off the record.
        rotates('responder');

        const { data } = await (
            await post('/refresh', { refreshToken: 'vpr_old', audience: 'creator' })
        ).json();

        await expect(verifySessionJwt(data.accessToken)).resolves.toMatchObject({
            audience: 'responder',
        });
    });

    it.each([
        ['unknown', 'REFRESH_UNKNOWN'],
        ['expired', 'REFRESH_EXPIRED'],
        ['reused', 'REFRESH_REUSED'],
    ] as const)('401s with %s → %s', async (reason, code) => {
        // The client signs out for all three; they stay distinct because only
        // `reused` is a security event worth alerting on.
        vi.mocked(rotateRefreshToken).mockResolvedValueOnce({ ok: false, reason });

        const res = await post('/refresh', { refreshToken: 'vpr_bad' });
        const body = await res.json();

        expect(res.status).toBe(401);
        expect(body.error.code).toBe(code);
    });

    it('400s on a missing refresh token without touching the store', async () => {
        const res = await post('/refresh', {});

        expect(res.status).toBe(400);
        expect(rotateRefreshToken).not.toHaveBeenCalled();
    });

    it('400s on a malformed body', async () => {
        const res = await app().request('/api/v1/auth/session/refresh', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: 'not json',
        });

        expect(res.status).toBe(400);
        expect(rotateRefreshToken).not.toHaveBeenCalled();
    });
});

describe('POST /api/v1/auth/session/revoke', () => {
    it('revokes the family the token belongs to', async () => {
        // The whole family, not the presented token: a rotation chain's
        // successor would otherwise stay live and the user would not actually
        // be signed out.
        const res = await post('/revoke', { refreshToken: 'vpr_old' });

        expect(res.status).toBe(200);
        expect(revokeRefreshTokenFamily).toHaveBeenCalledWith('vpr_old');
    });

    it('200s for a token that was never issued', async () => {
        // Sign-out must not fail — a client that reads a revoke error as "stay
        // signed in" is worse than a no-op — and a distinguishable 404 would let
        // a caller probe which tokens exist.
        const res = await post('/revoke', { refreshToken: 'vpr_never_existed' });

        expect(res.status).toBe(200);
    });

    it('400s on a missing token without revoking anything', async () => {
        const res = await post('/revoke', {});

        expect(res.status).toBe(400);
        expect(revokeRefreshTokenFamily).not.toHaveBeenCalled();
    });
});
