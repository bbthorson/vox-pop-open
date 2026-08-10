import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * `sessionVerifier` accepts two token flavors: the Vox Pop session JWT we sign
 * ourselves, and the opaque `vps_` session token. These tests pin the ones that
 * must NOT be accepted — including two Firebase credentials that used to be.
 *
 * The original sin: a fallback that base64-decoded a token's middle segment and
 * returned whatever `uid` (or `sub`) it found, without verifying any signature.
 * It existed to make the phone-OTP bearer work, and it also made every
 * `requireAuth` route in the BFF forgeable: `<anything>.<base64 of
 * {"uid":"victim"}>.<anything>` authenticated as `victim`.
 */

const verifyIdToken = vi.fn();
const verifySessionCookie = vi.fn();
const resolveOtpSession = vi.fn();

/**
 * Still mocked even though `session-verifier` no longer imports it: the
 * assertions below prove Firebase is never reached, and a mock that would
 * *succeed* if called is the only way to make that claim mean anything. A spy
 * on a function nobody can call would pass trivially.
 */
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

/**
 * An `RS256` three-segment token — the shape a Firebase ID token has. Not
 * actually signed, because nothing should ever get far enough to check.
 */
function firebaseShapedToken(): string {
    return forgedJwt({ sub: 'uid-1', aud: 'vox-pop-simple' }).replace(
        Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url'),
        Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'abc' })).toString('base64url'),
    );
}

describe('sessionVerifier', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        // Resolve, not reject: see the mock note above.
        verifyIdToken.mockResolvedValue({ uid: 'uid-from-firebase' });
        verifySessionCookie.mockResolvedValue({ uid: 'uid-from-cookie' });
    });

    it('accepts a Vox Pop session JWT, routed by its EdDSA header', async () => {
        const { mintSessionJwt } = await import('./session-jwt.js');
        const { token } = await mintSessionJwt('uid-2', { currentOrg: 'org-2' });

        await expect(sessionVerifier.verifyToken(token)).resolves.toMatchObject({
            uid: 'uid-2',
            currentOrg: 'org-2',
        });
        expect(verifyIdToken).not.toHaveBeenCalled();
    });

    it('resolves a session token through the session store, not by parsing it', async () => {
        resolveOtpSession.mockResolvedValueOnce({ uid: 'responder-1' });

        await expect(sessionVerifier.verifyToken('vps_abc')).resolves.toEqual({ uid: 'responder-1' });
        expect(resolveOtpSession).toHaveBeenCalledWith('vps_abc');
        // Prefixed tokens short-circuit: no Firebase round-trips at all.
        expect(verifyIdToken).not.toHaveBeenCalled();
    });

    it('rejects a session-shaped token with no matching session', async () => {
        resolveOtpSession.mockResolvedValueOnce(null);

        await expect(sessionVerifier.verifyToken('vps_expired')).rejects.toThrow();
    });

    it('does not let a session token carry extra claims', async () => {
        // Only `uid` comes off a session record — no `currentOrg` or admin flag
        // can ride in from a store this surface's users can create entries in.
        resolveOtpSession.mockResolvedValueOnce({ uid: 'responder-1', currentOrg: 'org-x' });

        await expect(sessionVerifier.verifyToken('vps_abc')).resolves.toEqual({ uid: 'responder-1' });
    });

    it('NO LONGER accepts a Firebase ID token', async () => {
        // Identity phase 4. Its last consumer was apps/mobile, which now carries
        // a `vps_` session like everything else. The mock would happily return a
        // uid — the point is that nothing asks it to, which is what retires the
        // per-request `checkRevoked` round trip to the Firebase Auth backend.
        await expect(sessionVerifier.verifyToken(firebaseShapedToken())).rejects.toThrow();
        expect(verifyIdToken).not.toHaveBeenCalled();
    });

    it('NO LONGER accepts a Firebase session cookie', async () => {
        // Identity phase 2. A verifier that still accepts a credential nothing
        // mints is attack surface with no user.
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
});
