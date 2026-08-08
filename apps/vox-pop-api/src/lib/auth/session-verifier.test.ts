import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * `sessionVerifier` accepts three token flavors: the Vox Pop session JWT we
 * sign ourselves, the opaque `vps_` browser session, and a Firebase ID token
 * (apps/mobile + apps/embed). These tests pin the one that was previously
 * accepted for the WRONG reason.
 *
 * Until this fix, the final fallback base64-decoded a token's middle segment
 * and returned whatever `uid` (or `sub`) it found, without verifying any
 * signature. It existed to make the phone-OTP bearer work, and it also made
 * every `requireAuth` route in the BFF forgeable: `<anything>.<base64 of
 * {"uid":"victim"}>.<anything>` authenticated as `victim`.
 */

const verifyIdToken = vi.fn();
const verifySessionCookie = vi.fn();
const resolveOtpSession = vi.fn();

vi.mock('../firebase-admin.js', () => ({
    getAdminAuth: () => ({ verifyIdToken, verifySessionCookie }),
    isUsingEmulator: () => false,
}));

vi.mock('../../adapters/outbound/firebase/otp-sessions.js', () => ({
    isOtpSessionToken: (token: string) => token.startsWith('vps_'),
    resolveOtpSession,
}));

process.env.LOG_LEVEL = 'silent';

const { sessionVerifier } = await import('./session-verifier.js');

/** A syntactically valid, entirely unsigned JWT carrying an arbitrary uid. */
function forgedJwt(claims: Record<string, unknown>): string {
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    return `${b64({ alg: 'none', typ: 'JWT' })}.${b64(claims)}.not-a-signature`;
}

describe('sessionVerifier', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        verifyIdToken.mockRejectedValue(new Error('not an ID token'));
        verifySessionCookie.mockRejectedValue(new Error('not a session cookie'));
    });

    it('accepts a valid Firebase ID token', async () => {
        verifyIdToken.mockResolvedValueOnce({ uid: 'uid-1', currentOrg: 'org-1' });

        await expect(sessionVerifier.verifyToken('id-token')).resolves.toEqual({
            uid: 'uid-1',
            currentOrg: 'org-1',
        });
    });

    it('accepts a Vox Pop session JWT, routed by its EdDSA header', async () => {
        const { mintSessionJwt } = await import('./session-jwt.js');
        const { token } = await mintSessionJwt('uid-2', { currentOrg: 'org-2' });

        await expect(sessionVerifier.verifyToken(token)).resolves.toMatchObject({
            uid: 'uid-2',
            currentOrg: 'org-2',
        });
        // Routed on the header, so it never pays a Firebase round trip.
        expect(verifyIdToken).not.toHaveBeenCalled();
    });

    it('NO LONGER accepts a Firebase session cookie', async () => {
        // Identity phase 2 removed the session-cookie fallback along with the
        // thing that issued them. A verifier that still accepts a credential
        // nothing mints is attack surface with no user.
        verifySessionCookie.mockResolvedValueOnce({ uid: 'uid-2' });

        await expect(sessionVerifier.verifyToken('cookie-value')).rejects.toThrow();
        expect(verifySessionCookie).not.toHaveBeenCalled();
    });

    it('REJECTS a session JWT signed by a foreign key', async () => {
        // The whole point of the signature. Same issuer, same audience, same
        // alg — just not our key.
        const { generateKeyPair, SignJWT } = await import('jose');
        const { privateKey } = await generateKeyPair('EdDSA', { extractable: true });
        const forged = await new SignJWT({})
            .setProtectedHeader({ alg: 'EdDSA', kid: 'attacker-key', typ: 'JWT' })
            .setSubject('victim')
            .setIssuer('https://voxpop.audio')
            .setAudience('vox-pop-web')
            .setIssuedAt()
            .setExpirationTime('15m')
            .sign(privateKey);

        await expect(sessionVerifier.verifyToken(forged)).rejects.toThrow();
    });

    it('REJECTS an unsigned JWT that claims a uid', async () => {
        // The bypass. Do not relax this test.
        await expect(sessionVerifier.verifyToken(forgedJwt({ uid: 'victim' }))).rejects.toThrow();
    });

    it('REJECTS an unsigned JWT that claims a sub', async () => {
        await expect(sessionVerifier.verifyToken(forgedJwt({ sub: 'victim' }))).rejects.toThrow();
    });

    it('resolves an OTP session token through the session store, not by parsing it', async () => {
        resolveOtpSession.mockResolvedValueOnce({ uid: 'responder-1' });

        await expect(sessionVerifier.verifyToken('vps_abc')).resolves.toEqual({ uid: 'responder-1' });
        expect(resolveOtpSession).toHaveBeenCalledWith('vps_abc');
        // Prefixed tokens short-circuit: no Firebase round-trips at all.
        expect(verifyIdToken).not.toHaveBeenCalled();
    });

    it('rejects an OTP-shaped token with no matching session', async () => {
        resolveOtpSession.mockResolvedValueOnce(null);

        await expect(sessionVerifier.verifyToken('vps_expired')).rejects.toThrow();
    });

    it('does not let an OTP session carry extra claims', async () => {
        // Only `uid` comes off a session record — no `currentOrg` or admin flag
        // can ride in from a store this surface's users can create entries in.
        resolveOtpSession.mockResolvedValueOnce({ uid: 'responder-1', currentOrg: 'org-x' });

        await expect(sessionVerifier.verifyToken('vps_abc')).resolves.toEqual({ uid: 'responder-1' });
    });
});
