import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SignJWT, decodeJwt, decodeProtectedHeader, exportJWK, generateKeyPair } from 'jose';

/**
 * Tests for the Ed25519 session-JWT signer.
 *
 * Two things carry real weight here: that a token we did NOT sign is rejected
 * (the entire security property), and that the key ring is stable across
 * concurrent first-use (the failure mode that only shows up under load, as an
 * intermittent logout).
 */

process.env.LOG_LEVEL = 'silent';

const {
    mintSessionJwt,
    verifySessionJwt,
    publicJwks,
    looksLikeSessionJwt,
    resetSessionKeyRingForTests,
    assertProductionKeyConfigured,
} = await import('./session-jwt.js');

/** A private Ed25519 JWK, serialized the way the secret holds it. */
async function generatePrivateJwkJson(): Promise<string> {
    const { privateKey } = await generateKeyPair('EdDSA', { extractable: true });
    return JSON.stringify(await exportJWK(privateKey));
}

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
    resetSessionKeyRingForTests();
});

afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    resetSessionKeyRingForTests();
});

describe('mintSessionJwt / verifySessionJwt', () => {
    it('round-trips a uid', async () => {
        const { token } = await mintSessionJwt('uid-1');
        await expect(verifySessionJwt(token)).resolves.toMatchObject({ uid: 'uid-1' });
    });

    it('sets sub, iss, aud and a 15-minute exp', async () => {
        const { token, expiresAt } = await mintSessionJwt('uid-1');
        const payload = decodeJwt(token);

        expect(payload.sub).toBe('uid-1');
        expect(payload.iss).toBe('https://voxpop.audio');
        expect(payload.aud).toBe('vox-pop-web');
        expect(payload.exp! - payload.iat!).toBe(15 * 60);
        expect(expiresAt.getTime()).toBe(payload.exp! * 1000);
    });

    it('carries currentOrg only when supplied', async () => {
        const without = decodeJwt((await mintSessionJwt('uid-1')).token);
        expect('currentOrg' in without).toBe(false);

        const withNull = decodeJwt((await mintSessionJwt('uid-1', { currentOrg: null })).token);
        expect(withNull.currentOrg).toBeNull();

        const withOrg = decodeJwt((await mintSessionJwt('uid-1', { currentOrg: 'org-3' })).token);
        expect(withOrg.currentOrg).toBe('org-3');
    });

    it('carries did only when supplied, and never as null', async () => {
        // Unlike `currentOrg`, an absent DID is omitted rather than nulled. The
        // whole value of the claim is that its PRESENCE proves the OAuth door
        // was used — `requireAdmin()` gates on exactly that — so a `did: null`
        // would be an assertion about an identity nobody verified.
        const without = decodeJwt((await mintSessionJwt('uid-1')).token);
        expect('did' in without).toBe(false);

        const withDid = decodeJwt(
            (await mintSessionJwt('uid-1', { did: 'did:plc:abc' })).token,
        );
        expect(withDid.did).toBe('did:plc:abc');
    });

    it('round-trips the did claim through verification', async () => {
        // `verifySessionJwt` spreads the payload onto the session, so the claim
        // reaches `requireAdmin()` without any per-claim plumbing. Asserted
        // rather than assumed: the middleware reads `session.did` and a change
        // to that spread would silently close the console to everyone.
        const { token } = await mintSessionJwt('uid-1', { did: 'did:plc:abc' });
        const session = await verifySessionJwt(token);

        expect(session.did).toBe('did:plc:abc');
        expect(session.uid).toBe('uid-1');
    });

    it('stamps a kid that matches the published JWKS', async () => {
        const { token } = await mintSessionJwt('uid-1');
        const { kid } = decodeProtectedHeader(token);
        const { keys } = await publicJwks();

        expect(keys.some((k) => k.kid === kid)).toBe(true);
    });

    it('REJECTS a token signed by a different key', async () => {
        // Correct issuer, audience, alg and shape — wrong key. This is the
        // property everything else rests on.
        const { privateKey } = await generateKeyPair('EdDSA', { extractable: true });
        const { token: ours } = await mintSessionJwt('uid-1');
        const { kid } = decodeProtectedHeader(ours);

        const forged = await new SignJWT({})
            .setProtectedHeader({ alg: 'EdDSA', kid: kid as string, typ: 'JWT' })
            .setSubject('victim')
            .setIssuer('https://voxpop.audio')
            .setAudience('vox-pop-web')
            .setIssuedAt()
            .setExpirationTime('15m')
            .sign(privateKey);

        await expect(verifySessionJwt(forged)).rejects.toThrow();
    });

    it('REJECTS an unsigned "alg: none" token', async () => {
        const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
        const unsigned = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: 'victim' })}.`;

        await expect(verifySessionJwt(unsigned)).rejects.toThrow();
    });

    it('REJECTS a token for the wrong audience', async () => {
        // Guards against replaying a credential minted for another surface.
        const privateJwk = await generatePrivateJwkJson();
        process.env.SESSION_JWT_PRIVATE_KEY = privateJwk;
        resetSessionKeyRingForTests();

        const { keys } = await publicJwks();
        const { importJWK } = await import('jose');
        const key = await importJWK(JSON.parse(privateJwk), 'EdDSA');

        const wrongAud = await new SignJWT({})
            .setProtectedHeader({ alg: 'EdDSA', kid: keys[0].kid as string, typ: 'JWT' })
            .setSubject('uid-1')
            .setIssuer('https://voxpop.audio')
            .setAudience('some-other-app')
            .setIssuedAt()
            .setExpirationTime('15m')
            .sign(key);

        await expect(verifySessionJwt(wrongAud)).rejects.toThrow();
    });

    it('REJECTS an expired token', async () => {
        vi.useFakeTimers();
        try {
            const { token } = await mintSessionJwt('uid-1');
            vi.advanceTimersByTime(16 * 60 * 1000);
            await expect(verifySessionJwt(token)).rejects.toThrow();
        } finally {
            vi.useRealTimers();
        }
    });

    it('REJECTS a token whose kid is not in the ring', async () => {
        const { token } = await mintSessionJwt('uid-1');
        const [header, payload, signature] = token.split('.');
        const decoded = JSON.parse(Buffer.from(header, 'base64url').toString());
        decoded.kid = 'not-a-real-kid';
        const swapped = `${Buffer.from(JSON.stringify(decoded)).toString('base64url')}.${payload}.${signature}`;

        await expect(verifySessionJwt(swapped)).rejects.toThrow(/No session signing key/);
    });
});

describe('key ring', () => {
    it('produces ONE ephemeral key under concurrent first use', async () => {
        // Cached on the promise, not the value. Racing callers each generating
        // their own key would mean a token signed by one request being
        // unverifiable by the next — an intermittent, load-dependent logout.
        const tokens = await Promise.all(
            Array.from({ length: 8 }, (_, i) => mintSessionJwt(`uid-${i}`)),
        );
        const kids = new Set(tokens.map((t) => decodeProtectedHeader(t.token).kid));

        expect(kids.size).toBe(1);
    });

    it('signs with a configured JWK when SESSION_JWT_PRIVATE_KEY is set', async () => {
        process.env.SESSION_JWT_PRIVATE_KEY = await generatePrivateJwkJson();
        resetSessionKeyRingForTests();

        const { token } = await mintSessionJwt('uid-1');
        await expect(verifySessionJwt(token)).resolves.toMatchObject({ uid: 'uid-1' });
    });

    it('publishes every key in a rotation array, and signs with the first', async () => {
        const outgoing = JSON.parse(await generatePrivateJwkJson());
        const incoming = JSON.parse(await generatePrivateJwkJson());
        process.env.SESSION_JWT_PRIVATE_KEY = JSON.stringify([incoming, outgoing]);
        resetSessionKeyRingForTests();

        const { keys } = await publicJwks();
        expect(keys).toHaveLength(2);

        // Signed by index 0; the retired key stays published so tokens minted
        // just before the rotation survive their remaining 15 minutes.
        const { token } = await mintSessionJwt('uid-1');
        expect(decodeProtectedHeader(token).kid).toBe(keys[0].kid);
    });

    it('never publishes the private scalar', async () => {
        process.env.SESSION_JWT_PRIVATE_KEY = await generatePrivateJwkJson();
        resetSessionKeyRingForTests();

        const { keys } = await publicJwks();
        for (const key of keys) {
            expect(key.d).toBeUndefined();
        }
        expect(JSON.stringify(await publicJwks())).not.toContain('"d"');
    });

    it('throws on a malformed SESSION_JWT_PRIVATE_KEY rather than falling back', async () => {
        // Silently downgrading to an ephemeral key on a typo'd secret is the
        // exact quiet failure this refuses to allow.
        process.env.SESSION_JWT_PRIVATE_KEY = 'not-json';
        resetSessionKeyRingForTests();

        await expect(mintSessionJwt('uid-1')).rejects.toThrow(/not valid JSON/);
    });

    it('throws when handed a PUBLIC jwk by mistake', async () => {
        const { publicKey } = await generateKeyPair('EdDSA', { extractable: true });
        process.env.SESSION_JWT_PRIVATE_KEY = JSON.stringify(await exportJWK(publicKey));
        resetSessionKeyRingForTests();

        await expect(mintSessionJwt('uid-1')).rejects.toThrow(/public JWK/);
    });

    it('does not cache a construction failure', async () => {
        process.env.SESSION_JWT_PRIVATE_KEY = 'not-json';
        resetSessionKeyRingForTests();
        await expect(mintSessionJwt('uid-1')).rejects.toThrow();

        delete process.env.SESSION_JWT_PRIVATE_KEY;
        await expect(mintSessionJwt('uid-1')).resolves.toBeDefined();
    });
});

describe('assertProductionKeyConfigured', () => {
    it('throws in production with no key', () => {
        process.env.NODE_ENV = 'production';
        delete process.env.VOXPOP_USE_EMULATOR;
        delete process.env.SESSION_JWT_PRIVATE_KEY;

        expect(() => assertProductionKeyConfigured()).toThrow(/SESSION_JWT_PRIVATE_KEY is required/);
    });

    it('passes in production with a key', () => {
        process.env.NODE_ENV = 'production';
        delete process.env.VOXPOP_USE_EMULATOR;
        process.env.SESSION_JWT_PRIVATE_KEY = '{"kty":"OKP"}';

        expect(() => assertProductionKeyConfigured()).not.toThrow();
    });

    it('passes outside production, where the ephemeral key is the point', () => {
        process.env.NODE_ENV = 'development';
        delete process.env.SESSION_JWT_PRIVATE_KEY;

        expect(() => assertProductionKeyConfigured()).not.toThrow();
    });
});

describe('looksLikeSessionJwt', () => {
    it('accepts one of ours', async () => {
        const { token } = await mintSessionJwt('uid-1');
        expect(looksLikeSessionJwt(token)).toBe(true);
    });

    it('rejects an RS256 (Firebase) token, so it routes to the Firebase verifier', () => {
        const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
        const firebaseish = `${b64({ alg: 'RS256', kid: 'abc' })}.${b64({ sub: 'u' })}.sig`;

        expect(looksLikeSessionJwt(firebaseish)).toBe(false);
    });

    it('rejects opaque tokens and garbage', () => {
        expect(looksLikeSessionJwt('vps_opaque')).toBe(false);
        expect(looksLikeSessionJwt('vpr_opaque')).toBe(false);
        expect(looksLikeSessionJwt('a.b.c')).toBe(false);
        expect(looksLikeSessionJwt('')).toBe(false);
    });
});
