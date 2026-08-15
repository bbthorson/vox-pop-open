// @vitest-environment node
//
// Overrides the package-wide jsdom default. These tests sign real JWTs, and
// jsdom installs its own `Uint8Array`, so jose's `payload instanceof Uint8Array`
// check fails against the output of Node's TextEncoder — "payload must be an
// instance of Uint8Array" on every signature. The previous suite never hit this
// because it mocked jose outright and signed nothing. Verifying a signature is
// the point here, so the environment gives way instead.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SignJWT, exportJWK, generateKeyPair, importJWK, type CryptoKey } from 'jose';

/**
 * Tests for apps/web's `SessionVerifier` — the **second** implementation.
 *
 * The first verified Firebase session cookies against Google's x509 cert
 * dictionary, and this file tested that: `user_id` fallbacks, `phone_number`
 * hoisting out of `firebase.identities`, the ID-token/session-cookie
 * two-attempt fallback, and an emulator branch that skipped signature checks
 * entirely. None of those concepts survive — identity phase 2 made the BFF the
 * issuer, so the questions worth asking changed with the answers.
 *
 * What is pinned here instead:
 *   - a token signed by the wrong key is rejected (the security property);
 *   - `iss`, `aud` and `alg` are all enforced, not just the signature;
 *   - the JWKS URL is derived from `VOXPOP_API_BASE_URL`, with no fallback;
 *   - there is no emulator escape hatch, because we sign locally too.
 */

vi.mock('server-only', () => ({}));

/**
 * `createRemoteJWKSet` is mocked to resolve a locally-held public key.
 *
 * The alternative — standing up an HTTP server so jose can really fetch —
 * would mostly be testing jose's cache and cooldown logic, which is jose's to
 * test. What is ours is the URL we ask for and the claims we insist on, and
 * both are visible through the mock.
 */
const jwksCalls: URL[] = [];
let activePublicKey: CryptoKey | Uint8Array | null = null;

vi.mock('jose', async (importOriginal) => {
    const actual = await importOriginal<typeof import('jose')>();
    return {
        ...actual,
        createRemoteJWKSet: (url: URL) => {
            jwksCalls.push(url);
            return async () => {
                if (!activePublicKey) throw new Error('no key configured for this test');
                return activePublicKey;
            };
        },
    };
});

const ORIGINAL_ENV = { ...process.env };

const { sessionVerifier, verifySessionCookie, resetJwksCacheForTests } = await import(
    './session-verifier'
);

const ISSUER = 'https://voxpop.audio';
const AUDIENCE = 'vox-pop-web';

let signingKey: CryptoKey | Uint8Array;

async function useFreshKeypair(): Promise<void> {
    const { privateKey, publicKey } = await generateKeyPair('EdDSA', { extractable: true });
    signingKey = privateKey;
    activePublicKey = publicKey;
}

interface TokenOverrides {
    sub?: string | null;
    iss?: string;
    aud?: string;
    /** Absolute epoch seconds, or a jose duration string. */
    expiresAt?: number | string;
    claims?: Record<string, unknown>;
    signWith?: CryptoKey | Uint8Array;
}

async function makeToken(overrides: TokenOverrides = {}): Promise<string> {
    let jwt = new SignJWT(overrides.claims ?? {})
        .setProtectedHeader({ alg: 'EdDSA', kid: 'test-kid', typ: 'JWT' })
        .setIssuer(overrides.iss ?? ISSUER)
        .setAudience(overrides.aud ?? AUDIENCE)
        .setIssuedAt()
        .setExpirationTime(overrides.expiresAt ?? '15m');

    if (overrides.sub !== null) jwt = jwt.setSubject(overrides.sub ?? 'uid-1');

    return jwt.sign(overrides.signWith ?? signingKey);
}

beforeEach(async () => {
    process.env = { ...ORIGINAL_ENV, VOXPOP_API_BASE_URL: 'https://api.example.test' };
    jwksCalls.length = 0;
    resetJwksCacheForTests();
    await useFreshKeypair();
});

afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    resetJwksCacheForTests();
});

describe('verifySessionCookie', () => {
    it('returns uid from sub', async () => {
        await expect(verifySessionCookie(await makeToken())).resolves.toMatchObject({
            uid: 'uid-1',
            sub: 'uid-1',
        });
    });

    it('passes custom claims through verbatim', async () => {
        const token = await makeToken({ claims: { currentOrg: 'org-9' } });

        await expect(verifySessionCookie(token)).resolves.toMatchObject({
            uid: 'uid-1',
            currentOrg: 'org-9',
        });
    });

    it('throws when sub is missing', async () => {
        await expect(verifySessionCookie(await makeToken({ sub: null }))).rejects.toThrow();
    });

    it('REJECTS a token signed by a different key', async () => {
        // Everything else about this token is correct. This is the property the
        // whole scheme rests on.
        const { privateKey } = await generateKeyPair('EdDSA', { extractable: true });

        await expect(verifySessionCookie(await makeToken({ signWith: privateKey }))).rejects.toThrow();
    });

    it('REJECTS a token from a foreign issuer', async () => {
        await expect(
            verifySessionCookie(await makeToken({ iss: 'https://evil.example' })),
        ).rejects.toThrow();
    });

    it('REJECTS a token minted for a different audience', async () => {
        // Stops a credential issued to another surface being replayed here.
        await expect(
            verifySessionCookie(await makeToken({ aud: 'some-other-app' })),
        ).rejects.toThrow();
    });

    it('REJECTS a responder token — the escalation boundary', async () => {
        // Since credential collapse § 3.1 the BFF also signs responder tokens
        // for apps/public: same issuer, same key, same algorithm, longer TTL,
        // lower privilege. This verifier is the creator dashboard's RSC gate,
        // and a responder token arriving here is never legitimate.
        //
        // The signature is VALID — that is the whole point. Nothing but the
        // `aud` check stands between a phone-verified visitor and a creator's
        // inbox, so if this test ever goes green by accident the gate is open.
        const responderToken = await makeToken({ aud: 'vox-pop-responder' });

        await expect(verifySessionCookie(responderToken)).rejects.toThrow();
        await expect(sessionVerifier.verifyToken(responderToken)).rejects.toThrow();
    });

    it('REJECTS an expired token', async () => {
        const expiredAt = Math.floor(Date.now() / 1000) - 60;

        await expect(verifySessionCookie(await makeToken({ expiresAt: expiredAt }))).rejects.toThrow();
    });

    it('REJECTS an unsigned "alg: none" token carrying a uid', async () => {
        const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
        const unsigned = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({
            sub: 'victim',
            iss: ISSUER,
            aud: AUDIENCE,
            exp: Math.floor(Date.now() / 1000) + 900,
        })}.`;

        await expect(verifySessionCookie(unsigned)).rejects.toThrow();
    });

    it('REJECTS an opaque browser token', async () => {
        // `vps_` credentials are resolved by the BFF against a record; nothing
        // here can or should verify one.
        await expect(verifySessionCookie('vps_opaque_browser_token')).rejects.toThrow();
    });
});

describe('verifyToken', () => {
    it('accepts the same credential class as the cookie', async () => {
        // Both methods verify a session JWT — the difference is only where the
        // caller found it (cookie vs Authorization header).
        await expect(sessionVerifier.verifyToken(await makeToken())).resolves.toMatchObject({
            uid: 'uid-1',
        });
    });

    it('REJECTS a foreign-key token presented as a bearer', async () => {
        const { privateKey } = await generateKeyPair('EdDSA', { extractable: true });

        await expect(
            sessionVerifier.verifyToken(await makeToken({ signWith: privateKey })),
        ).rejects.toThrow();
    });
});

describe('JWKS configuration', () => {
    it('derives the key-set URL from VOXPOP_API_BASE_URL', async () => {
        await verifySessionCookie(await makeToken());

        expect(jwksCalls).toHaveLength(1);
        expect(jwksCalls[0].toString()).toBe('https://api.example.test/.well-known/jwks.json');
    });

    it('builds the key set once and reuses it', async () => {
        // Steady state must be zero network I/O — this runs on every gated render.
        await verifySessionCookie(await makeToken());
        await verifySessionCookie(await makeToken());
        await verifySessionCookie(await makeToken());

        expect(jwksCalls).toHaveLength(1);
    });

    it('throws a named error when VOXPOP_API_BASE_URL is unset', async () => {
        delete process.env.VOXPOP_API_BASE_URL;
        resetJwksCacheForTests();

        await expect(verifySessionCookie(await makeToken())).rejects.toThrow(
            /VOXPOP_API_BASE_URL must be set/,
        );
    });

    it('has no emulator escape hatch', async () => {
        // The old implementation skipped signature validation under the
        // emulator, because the Firebase emulator signs with a dummy key. We
        // sign our own tokens locally, so dev and prod run identical code — and
        // a forged token must not become acceptable just because a flag is set.
        process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATOR = 'true';
        resetJwksCacheForTests();

        const { privateKey } = await generateKeyPair('EdDSA', { extractable: true });
        await expect(verifySessionCookie(await makeToken({ signWith: privateKey }))).rejects.toThrow();
    });
});

describe('key rotation', () => {
    it('verifies against whichever key the JWKS currently resolves', async () => {
        const first = await makeToken();
        await expect(verifySessionCookie(first)).resolves.toMatchObject({ uid: 'uid-1' });

        // Rotate: the BFF starts signing with a new key and publishes it.
        await useFreshKeypair();
        const second = await makeToken({ sub: 'uid-2' });

        await expect(verifySessionCookie(second)).resolves.toMatchObject({ uid: 'uid-2' });
    });

    it('exports a JWK shape jose can import (sanity on the OKP round trip)', async () => {
        const { publicKey } = await generateKeyPair('EdDSA', { extractable: true });
        const jwk = await exportJWK(publicKey);

        expect(jwk.kty).toBe('OKP');
        expect(jwk.crv).toBe('Ed25519');
        await expect(importJWK(jwk, 'EdDSA')).resolves.toBeDefined();
    });
});
