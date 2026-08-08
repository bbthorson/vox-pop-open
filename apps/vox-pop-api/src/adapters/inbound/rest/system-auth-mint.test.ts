import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Tests for the credential-issuing endpoints at `/api/v1/system/auth/*`.
 *
 * All of them are system-auth-gated and take a uid or a bare token outright,
 * so the 401 cases are load-bearing: any of these reachable by an end user is
 * a sign-in-as-anyone hole.
 *
 * `POST /mint-session-cookie` used to be tested here. It is gone — identity
 * phase 2 replaced the Firebase session cookie with a JWT the BFF signs
 * itself, so there is no `createSessionCookie` call left to cover.
 */

vi.mock('../../../lib/firebase-admin.js', () => ({
    getAdminDb: () => ({
        collection: () => ({ doc: () => ({}) }),
    }),
    getAdmin: () => ({}),
    getAdminAuth: () => ({}),
    isUsingEmulator: () => false,
}));

vi.mock('../../outbound/firebase/otp-sessions.js', () => ({
    createOtpSession: vi.fn(),
    isOtpSessionToken: () => false,
    resolveOtpSession: vi.fn(),
}));

vi.mock('../../outbound/firebase/refresh-tokens.js', () => ({
    createRefreshToken: vi.fn(),
    rotateRefreshToken: vi.fn(),
    revokeRefreshTokenFamily: vi.fn(),
    isRefreshToken: (t: string) => t.startsWith('vpr_'),
}));

process.env.LOG_LEVEL = 'silent';
// 32-char token — meets the minimum length requirement enforced by system-auth
// middleware (L1 security hardening). Tests that verify auth rejection use a
// different or missing bearer, not a short configured token.
process.env.SYSTEM_AUTH_TOKEN = 'test-system-token-abcdef-1234567'; // 32 chars

const { app } = await import('../../../app.js');
const { createOtpSession } = await import('../../outbound/firebase/otp-sessions.js');
const { createRefreshToken, rotateRefreshToken, revokeRefreshTokenFamily } = await import(
    '../../outbound/firebase/refresh-tokens.js'
);
const { verifySessionJwt } = await import('../../../lib/auth/session-jwt.js');

const withSystemAuth = (extra: Record<string, string> = {}) => ({
    authorization: 'Bearer test-system-token-abcdef-1234567',
    'content-type': 'application/json',
    ...extra,
});

/**
 * `POST /browser-session` — the opaque bearer apps/web's browser carries in
 * place of a Firebase ID token (identity phase 1). It takes a uid outright, so
 * an end user reaching it could mint a session for anyone.
 */
describe('POST /api/v1/system/auth/browser-session', () => {
    beforeEach(() => {
        vi.mocked(createOtpSession).mockReset();
    });

    const call = (body: unknown, headers: Record<string, string> = withSystemAuth()) =>
        app().request('/api/v1/system/auth/browser-session', {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
        });

    it('401s without system auth, without minting a session', async () => {
        const res = await call({ uid: 'u-1' }, { 'content-type': 'application/json' });

        expect(res.status).toBe(401);
        expect(createOtpSession).not.toHaveBeenCalled();
    });

    it('401s with a user bearer rather than the system token', async () => {
        const res = await call(
            { uid: 'u-1' },
            { authorization: 'Bearer some-user-token', 'content-type': 'application/json' },
        );

        expect(res.status).toBe(401);
        expect(createOtpSession).not.toHaveBeenCalled();
    });

    it('mints an opaque session for the requested uid', async () => {
        const expiresAt = new Date('2026-09-07T00:00:00.000Z');
        vi.mocked(createOtpSession).mockResolvedValueOnce({ token: 'vps_tok', expiresAt });

        const res = await call({ uid: 'u-1' });

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
            success: true,
            data: { token: 'vps_tok', expiresAt: expiresAt.toISOString() },
        });
        expect(createOtpSession).toHaveBeenCalledWith('u-1');
    });

    it('400s on a missing uid', async () => {
        const res = await call({});

        expect(res.status).toBe(400);
        expect(createOtpSession).not.toHaveBeenCalled();
    });
});

/**
 * `POST /session` — the credential pair that replaced the Firebase session
 * cookie (identity phase 2).
 */
describe('POST /api/v1/system/auth/session', () => {
    const refreshExpiry = new Date('2026-08-13T00:00:00.000Z');

    beforeEach(() => {
        vi.mocked(createRefreshToken).mockReset();
        vi.mocked(createRefreshToken).mockResolvedValue({
            token: 'vpr_fresh',
            expiresAt: refreshExpiry,
            familyId: 'fam-1',
        });
    });

    const call = (body: unknown, headers: Record<string, string> = withSystemAuth()) =>
        app().request('/api/v1/system/auth/session', {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
        });

    it('401s without system auth, without minting anything', async () => {
        const res = await call({ uid: 'u-1' }, { 'content-type': 'application/json' });

        expect(res.status).toBe(401);
        expect(createRefreshToken).not.toHaveBeenCalled();
    });

    it('401s with a user bearer rather than the system token', async () => {
        const res = await call(
            { uid: 'u-1' },
            { authorization: 'Bearer some-user-token', 'content-type': 'application/json' },
        );

        expect(res.status).toBe(401);
        expect(createRefreshToken).not.toHaveBeenCalled();
    });

    it('400s on a missing uid', async () => {
        const res = await call({});

        expect(res.status).toBe(400);
        expect(createRefreshToken).not.toHaveBeenCalled();
    });

    it('issues a verifiable session JWT plus a refresh token', async () => {
        const res = await call({ uid: 'u-1' });

        expect(res.status).toBe(200);
        const { data } = await res.json();

        expect(data.refreshToken).toBe('vpr_fresh');
        expect(data.refreshExpiresAt).toBe(refreshExpiry.toISOString());
        expect(createRefreshToken).toHaveBeenCalledWith('u-1');

        // The JWT is not just a string — it round-trips through the verifier
        // this service's own auth middleware uses.
        await expect(verifySessionJwt(data.sessionJwt)).resolves.toMatchObject({ uid: 'u-1' });
    });

    it('carries currentOrg into the JWT as a claim when given', async () => {
        const res = await call({ uid: 'u-1', currentOrg: 'org-7' });
        const { data } = await res.json();

        await expect(verifySessionJwt(data.sessionJwt)).resolves.toMatchObject({
            uid: 'u-1',
            currentOrg: 'org-7',
        });
    });

    it('mints a short-lived JWT — 15 minutes, not the refresh token lifetime', async () => {
        // The TTL is the revocation window: nothing checks a revocation list
        // when the JWT is verified offline. A long-lived one would be
        // un-revokable for its whole life.
        const res = await call({ uid: 'u-1' });
        const { data } = await res.json();

        const ttlSeconds = (Date.parse(data.sessionExpiresAt) - Date.now()) / 1000;
        expect(ttlSeconds).toBeGreaterThan(13 * 60);
        expect(ttlSeconds).toBeLessThanOrEqual(15 * 60);
    });
});

/**
 * `POST /session/refresh` — rotation, and the reuse detection that makes
 * rotation worth doing.
 */
describe('POST /api/v1/system/auth/session/refresh', () => {
    beforeEach(() => {
        vi.mocked(rotateRefreshToken).mockReset();
        vi.mocked(createOtpSession).mockReset();
    });

    const call = (body: unknown, headers: Record<string, string> = withSystemAuth()) =>
        app().request('/api/v1/system/auth/session/refresh', {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
        });

    it('401s without system auth, without spending the token', async () => {
        const res = await call({ refreshToken: 'vpr_x' }, { 'content-type': 'application/json' });

        expect(res.status).toBe(401);
        expect(rotateRefreshToken).not.toHaveBeenCalled();
    });

    it('400s on a missing refreshToken', async () => {
        const res = await call({});

        expect(res.status).toBe(400);
        expect(rotateRefreshToken).not.toHaveBeenCalled();
    });

    it('returns a fresh pair on a successful rotation', async () => {
        const nextExpiry = new Date('2026-08-13T00:00:00.000Z');
        vi.mocked(rotateRefreshToken).mockResolvedValueOnce({
            ok: true,
            uid: 'u-9',
            next: { token: 'vpr_next', expiresAt: nextExpiry, familyId: 'fam-1' },
        });

        const res = await call({ refreshToken: 'vpr_old' });

        expect(res.status).toBe(200);
        const { data } = await res.json();
        expect(data.refreshToken).toBe('vpr_next');
        expect(data.refreshExpiresAt).toBe(nextExpiry.toISOString());
        await expect(verifySessionJwt(data.sessionJwt)).resolves.toMatchObject({ uid: 'u-9' });
    });

    describe('optional browser-session re-mint', () => {
        const rotates = () =>
            vi.mocked(rotateRefreshToken).mockResolvedValueOnce({
                ok: true,
                uid: 'u-9',
                next: {
                    token: 'vpr_next',
                    expiresAt: new Date('2026-08-13T00:00:00.000Z'),
                    familyId: 'fam-1',
                },
            });

        it('mints no browser session unless asked', async () => {
            // Minting on every refresh would write a session record every 15
            // minutes per active user and orphan the previous one for 30 days.
            rotates();

            const res = await call({ refreshToken: 'vpr_old' });
            const { data } = await res.json();

            expect(createOtpSession).not.toHaveBeenCalled();
            expect(data.browserToken).toBeUndefined();
        });

        it('returns a fresh browser token when the caller asks for one', async () => {
            // apps/web sets the flag only when that cookie is already gone —
            // the browser is otherwise stuck rendering pages it cannot make a
            // single API call from.
            rotates();
            const expiresAt = new Date('2026-09-07T00:00:00.000Z');
            vi.mocked(createOtpSession).mockResolvedValueOnce({ token: 'vps_new', expiresAt });

            const res = await call({ refreshToken: 'vpr_old', mintBrowserSession: true });
            const { data } = await res.json();

            expect(createOtpSession).toHaveBeenCalledWith('u-9');
            expect(data.browserToken).toBe('vps_new');
            expect(data.browserExpiresAt).toBe(expiresAt.toISOString());
        });

        it('mints nothing when the rotation itself is rejected', async () => {
            vi.mocked(rotateRefreshToken).mockResolvedValueOnce({ ok: false, reason: 'reused' });

            const res = await call({ refreshToken: 'vpr_replayed', mintBrowserSession: true });

            expect(res.status).toBe(401);
            expect(createOtpSession).not.toHaveBeenCalled();
        });
    });

    it.each([
        ['unknown', 'REFRESH_UNKNOWN'],
        ['expired', 'REFRESH_EXPIRED'],
        ['reused', 'REFRESH_REUSED'],
    ] as const)('401s with a distinct code when rotation fails: %s', async (reason, code) => {
        vi.mocked(rotateRefreshToken).mockResolvedValueOnce({ ok: false, reason });

        const res = await call({ refreshToken: 'vpr_bad' });

        expect(res.status).toBe(401);
        const body = await res.json();
        expect(body.success).toBe(false);
        expect(body.error.code).toBe(code);
    });

    it('issues no session JWT when the refresh is rejected', async () => {
        vi.mocked(rotateRefreshToken).mockResolvedValueOnce({ ok: false, reason: 'reused' });

        const res = await call({ refreshToken: 'vpr_replayed' });
        const body = await res.json();

        expect(body.data).toBeUndefined();
    });
});

/** `POST /session/revoke` — sign-out. */
describe('POST /api/v1/system/auth/session/revoke', () => {
    beforeEach(() => {
        vi.mocked(revokeRefreshTokenFamily).mockReset();
        vi.mocked(revokeRefreshTokenFamily).mockResolvedValue(undefined);
    });

    const call = (body: unknown, headers: Record<string, string> = withSystemAuth()) =>
        app().request('/api/v1/system/auth/session/revoke', {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
        });

    it('401s without system auth, without revoking', async () => {
        const res = await call({ refreshToken: 'vpr_x' }, { 'content-type': 'application/json' });

        expect(res.status).toBe(401);
        expect(revokeRefreshTokenFamily).not.toHaveBeenCalled();
    });

    it('revokes the family and returns 200', async () => {
        const res = await call({ refreshToken: 'vpr_x' });

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: null });
        expect(revokeRefreshTokenFamily).toHaveBeenCalledWith('vpr_x');
    });

    it('still returns 200 for a token that was never issued', async () => {
        // Sign-out must not fail, and a distinguishable 404 would let a caller
        // probe which tokens exist.
        const res = await call({ refreshToken: 'vpr_never_existed' });

        expect(res.status).toBe(200);
    });
});
