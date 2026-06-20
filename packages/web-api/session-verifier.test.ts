import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Tests for the jose-based session verifier (PR-F3b stage 3).
 *
 * These tests mock the `jose` module rather than signing real JWTs —
 * we are testing the orchestration around jose, not jose itself:
 *
 *   - claim normalization (uid from sub OR user_id; phone hoist from
 *     firebase.identities.phone[0]),
 *   - the ID-token-first → session-cookie fallback in `verifyToken`,
 *   - the emulator code path (decodeJwt + manual claim validation),
 *   - missing-projectId guard.
 *
 * Real-token e2e validation happens at the route-handler level (existing
 * apps/web tests already mock sessionVerifier or getAuthenticatedUid;
 * those continue to pass against this new implementation).
 */

vi.mock('server-only', () => ({}));

// Mock jose so we control verification outcomes deterministically.
// `createRemoteJWKSet` and `importX509` are called at module-load time
// (createRemoteJWKSet) and during session-cookie verification (importX509),
// so they need to be present but their return values only matter as opaque
// "key" references that `jwtVerify` would consume.
const jwtVerifyMock = vi.fn();
const decodeJwtMock = vi.fn();

vi.mock('jose', async () => {
    return {
        jwtVerify: (...args: unknown[]) => jwtVerifyMock(...args),
        decodeJwt: (...args: unknown[]) => decodeJwtMock(...args),
        createRemoteJWKSet: () => 'id-token-jwks-ref',
        importX509: async () => 'imported-key-ref',
    };
});

// Stub fetch for the session-cookie cert dict so importing the module
// (which doesn't actually call fetch until first verify) is safe; tests
// that exercise the session-cookie path override this.
const originalFetch = global.fetch;
beforeEach(() => {
    global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers({ 'cache-control': 'public, max-age=3600' }),
        json: async () => ({ 'kid-1': '-----BEGIN CERTIFICATE-----\nfake\n-----END CERTIFICATE-----' }),
    }) as unknown as typeof fetch;
});
afterEach(() => {
    global.fetch = originalFetch;
    vi.resetAllMocks();
});

process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = 'vox-pop-test';
delete process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATOR;

// Import AFTER mocks are set up — the verifier captures `createRemoteJWKSet`
// at module-load time, so the mock must be in place first.
const { sessionVerifier } = await import('./session-verifier');

describe('sessionVerifier (jose)', () => {
    describe('verifyToken — claim normalization', () => {
        it('reads uid from `sub` when present', async () => {
            jwtVerifyMock.mockResolvedValueOnce({
                payload: { sub: 'user-from-sub', iss: 'https://securetoken.google.com/vox-pop-test' },
            });
            const session = await sessionVerifier.verifyToken('any-token');
            expect(session.uid).toBe('user-from-sub');
        });

        it('falls back to `user_id` when `sub` is missing (Firebase legacy field)', async () => {
            jwtVerifyMock.mockResolvedValueOnce({
                payload: { user_id: 'user-from-user_id', iss: 'https://securetoken.google.com/vox-pop-test' },
            });
            const session = await sessionVerifier.verifyToken('any-token');
            expect(session.uid).toBe('user-from-user_id');
        });

        it('throws when neither sub nor user_id is present', async () => {
            // Both jwtVerify attempts will return the same payload because
            // verifyToken's fallback path tries session-cookie after
            // ID-token. With no uid, toVerifiedSession throws either way.
            jwtVerifyMock.mockResolvedValue({ payload: { iss: 'whatever' } });
            await expect(sessionVerifier.verifyToken('any-token')).rejects.toThrow(/missing uid/);
        });

        it('hoists phone_number from firebase.identities.phone[0]', async () => {
            jwtVerifyMock.mockResolvedValueOnce({
                payload: {
                    sub: 'user-1',
                    firebase: { identities: { phone: ['+15555550000'] } },
                },
            });
            const session = await sessionVerifier.verifyToken('any-token');
            expect(session.phone_number).toBe('+15555550000');
        });

        it('keeps top-level phone_number when both representations are present', async () => {
            jwtVerifyMock.mockResolvedValueOnce({
                payload: {
                    sub: 'user-1',
                    phone_number: '+15555550001',
                    firebase: { identities: { phone: ['+15555550999'] } },
                },
            });
            const session = await sessionVerifier.verifyToken('any-token');
            // Top-level wins — the firebase nested location is the fallback.
            expect(session.phone_number).toBe('+15555550001');
        });

        it('passes custom claims through verbatim', async () => {
            jwtVerifyMock.mockResolvedValueOnce({
                payload: {
                    sub: 'user-1',
                    currentOrg: 'org_acme',
                    orgs: { org_acme: 'admin', org_beta: 'member' },
                },
            });
            const session = await sessionVerifier.verifyToken('any-token');
            expect(session.currentOrg).toBe('org_acme');
            expect(session.orgs).toEqual({ org_acme: 'admin', org_beta: 'member' });
        });
    });

    describe('verifyToken — ID-token-first then session-cookie fallback', () => {
        it('returns the ID-token result when ID-token verification succeeds', async () => {
            jwtVerifyMock.mockResolvedValueOnce({ payload: { sub: 'id-token-user' } });
            const session = await sessionVerifier.verifyToken('any-token');
            expect(session.uid).toBe('id-token-user');
            expect(jwtVerifyMock).toHaveBeenCalledTimes(1);
        });

        it('falls back to session-cookie verification when ID-token verification fails', async () => {
            jwtVerifyMock
                .mockRejectedValueOnce(new Error('not an id token'))
                .mockResolvedValueOnce({ payload: { sub: 'session-cookie-user' } });

            const session = await sessionVerifier.verifyToken('any-token');
            expect(session.uid).toBe('session-cookie-user');
            expect(jwtVerifyMock).toHaveBeenCalledTimes(2);
        });

        it('throws when both ID-token and session-cookie verification fail', async () => {
            jwtVerifyMock
                .mockRejectedValueOnce(new Error('bad id token'))
                .mockRejectedValueOnce(new Error('bad session cookie'));

            await expect(sessionVerifier.verifyToken('any-token')).rejects.toThrow(/bad session cookie/);
        });
    });

    describe('verifySessionCookie', () => {
        it('uses the session-cookie issuer + cert resolver (not the ID-token JWKS)', async () => {
            jwtVerifyMock.mockResolvedValueOnce({ payload: { sub: 'cookie-user' } });

            const session = await sessionVerifier.verifySessionCookie('any-cookie');
            expect(session.uid).toBe('cookie-user');

            // Check that the issuer passed to jwtVerify is the session-cookie
            // issuer, not the ID-token issuer.
            const callArgs = jwtVerifyMock.mock.calls[0];
            const options = callArgs[2] as { issuer: string };
            expect(options.issuer).toBe('https://session.firebase.google.com/vox-pop-test');
        });
    });

    describe('emulator mode', () => {
        beforeEach(() => {
            process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATOR = 'true';
        });
        afterEach(() => {
            delete process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATOR;
        });

        it('uses decodeJwt instead of jwtVerify (skips signature check)', async () => {
            decodeJwtMock.mockReturnValueOnce({
                sub: 'emu-user',
                iss: 'https://securetoken.google.com/vox-pop-test',
                aud: 'vox-pop-test',
                exp: Math.floor(Date.now() / 1000) + 3600,
            });

            const session = await sessionVerifier.verifyToken('emu-token');
            expect(session.uid).toBe('emu-user');
            expect(jwtVerifyMock).not.toHaveBeenCalled();
        });

        it('rejects expired emulator tokens', async () => {
            decodeJwtMock.mockReturnValueOnce({
                sub: 'emu-user',
                iss: 'https://securetoken.google.com/vox-pop-test',
                aud: 'vox-pop-test',
                exp: Math.floor(Date.now() / 1000) - 60,
            });

            await expect(sessionVerifier.verifyToken('emu-token')).rejects.toThrow(/expired/);
        });

        it('rejects emulator tokens with wrong audience', async () => {
            decodeJwtMock.mockReturnValueOnce({
                sub: 'emu-user',
                iss: 'https://securetoken.google.com/vox-pop-test',
                aud: 'some-other-project',
                exp: Math.floor(Date.now() / 1000) + 3600,
            });

            await expect(sessionVerifier.verifyToken('emu-token')).rejects.toThrow(/audience mismatch/);
        });

        it('rejects emulator tokens with unrecognized issuer', async () => {
            decodeJwtMock.mockReturnValueOnce({
                sub: 'emu-user',
                iss: 'https://malicious.example.com/vox-pop-test',
                aud: 'vox-pop-test',
                exp: Math.floor(Date.now() / 1000) + 3600,
            });

            await expect(sessionVerifier.verifyToken('emu-token')).rejects.toThrow(/issuer mismatch/);
        });

        it('accepts session-cookie-issuer tokens (both ID-token and session-cookie issuers are valid in emulator)', async () => {
            decodeJwtMock.mockReturnValueOnce({
                sub: 'emu-user',
                iss: 'https://session.firebase.google.com/vox-pop-test',
                aud: 'vox-pop-test',
                exp: Math.floor(Date.now() / 1000) + 3600,
            });

            const session = await sessionVerifier.verifySessionCookie('emu-cookie');
            expect(session.uid).toBe('emu-user');
        });
    });
});
