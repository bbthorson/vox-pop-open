import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { generateKeyPair, exportJWK, jwtVerify, decodeProtectedHeader } from 'jose';
import {
    signAntiphonyServiceAuth,
    resetAppDidKeyForTests,
    appDidKeyHealth,
} from './antiphony-service-auth.js';

const AUDIENCE_DID = 'did:web:api.antiphony.dev';

async function configureKey(): Promise<{ publicKey: CryptoKey }> {
    const { publicKey, privateKey } = await generateKeyPair('ES256', {
        extractable: true,
    });
    vi.stubEnv('APP_DID_SIGNING_KEY', JSON.stringify({
        ...(await exportJWK(privateKey)),
        kid: '#atproto',
        alg: 'ES256',
    }));
    resetAppDidKeyForTests();
    return { publicKey: publicKey as CryptoKey };
}

describe('signAntiphonyServiceAuth', () => {
    beforeEach(() => {
        vi.stubEnv('APP_DID_SIGNING_KEY', undefined);
        resetAppDidKeyForTests();
    });
    afterEach(() => {
        resetAppDidKeyForTests();
    });

    it('returns null when no key is configured, so callers refuse the upstream call', async () => {
        expect(
            await signAntiphonyServiceAuth({
                method: 'GET',
                path: '/api/v1/posts/p1',
                audienceDid: AUDIENCE_DID,
            }),
        ).toBeNull();
    });

    it('signs a token the published public half verifies', async () => {
        const { publicKey } = await configureKey();

        const jwt = await signAntiphonyServiceAuth({
            method: 'GET',
            path: '/api/v1/posts/p1',
            audienceDid: AUDIENCE_DID,
        });
        expect(jwt).not.toBeNull();

        const { payload } = await jwtVerify(jwt!, publicKey, {
            issuer: 'did:web:did.voxpop.audio',
            audience: AUDIENCE_DID,
        });
        expect(payload.iss).toBe('did:web:did.voxpop.audio');
        // Short-lived by construction — the replay window, not a session.
        expect(payload.exp! - payload.iat!).toBe(60);
    });

    /*
     * Regression: Antiphony verifies with `@atproto/crypto`, which refuses a
     * high-S ECDSA signature, and `jose` emits one about half the time. In
     * production that failed roughly every other upstream call with
     * `bad-signature`. Forty signatures miss a 50% failure with odds of 1 in
     * 2^40, and each must still verify with a standard ES256 verifier.
     */
    it('always emits a low-S signature that still verifies', async () => {
        const { publicKey } = await configureKey();
        const halfN = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n >> 1n;

        for (let i = 0; i < 40; i++) {
            const jwt = await signAntiphonyServiceAuth({
                method: 'GET',
                path: `/api/v1/posts/p${i}`,
                audienceDid: AUDIENCE_DID,
            });
            const sig = Buffer.from(jwt!.split('.')[2], 'base64url');
            expect(BigInt(`0x${sig.subarray(32).toString('hex')}`) <= halfN).toBe(true);
            await expect(jwtVerify(jwt!, publicKey, { audience: AUDIENCE_DID })).resolves.toBeDefined();
        }
    });

    it('names the verificationMethod in `kid` so a rotation window is resolvable', async () => {
        await configureKey();
        const jwt = await signAntiphonyServiceAuth({
            method: 'GET',
            path: '/api/v1/posts/p1',
            audienceDid: AUDIENCE_DID,
        });
        expect(decodeProtectedHeader(jwt!)).toMatchObject({
            alg: 'ES256',
            kid: '#atproto',
        });
    });

    it('binds the token to one operation, under the claim that describes it', async () => {
        await configureKey();

        const claims = async (method: string, path: string) => {
            const jwt = await signAntiphonyServiceAuth({
                method,
                path,
                audienceDid: AUDIENCE_DID,
            });
            return JSON.parse(Buffer.from(jwt!.split('.')[1], 'base64url').toString());
        };

        // An XRPC path carries a lexicon method, so `lxm` holds it and `op` is absent.
        const xrpc = await claims('GET', '/xrpc/dev.antiphony.audio.getPost');
        expect(xrpc.lxm).toBe('dev.antiphony.audio.getPost');
        expect(xrpc.op).toBeUndefined();

        // A REST path has no NSID. It must NOT land in `lxm`, where a spec-aware
        // verifier would read it as one.
        const rest = await claims('POST', '/api/v1/posts');
        expect(rest.op).toBe('POST /api/v1/posts');
        expect(rest.lxm).toBeUndefined();
    });

    it('binds `op` to the endpoint, not the query — list callers pass one inline', async () => {
        await configureKey();

        const claims = async (method: string, path: string) => {
            const jwt = await signAntiphonyServiceAuth({
                method,
                path,
                audienceDid: AUDIENCE_DID,
            });
            return JSON.parse(Buffer.from(jwt!.split('.')[1], 'base64url').toString());
        };

        // The verifier derives what it expects from the request pathname, so it
        // never sees a query string. Signing one made every paginated read
        // mismatch — and unfixably so, since a cursor would make each page a
        // distinct "operation".
        const listed = await claims('GET', '/api/v1/posts?kind=prompt&limit=20&cursor=abc');
        expect(listed.op).toBe('GET /api/v1/posts');

        // An empty query counts: `?` with nothing after it is still not part of
        // the endpoint.
        expect((await claims('GET', '/api/v1/posts?')).op).toBe('GET /api/v1/posts');

        // A path with no query is untouched.
        expect((await claims('GET', '/api/v1/posts/p1')).op).toBe('GET /api/v1/posts/p1');

        // The XRPC branch reads the NSID out of the pathname too.
        const xrpc = await claims('GET', '/xrpc/dev.antiphony.audio.getPost?uri=at%3A%2F%2Fx');
        expect(xrpc.lxm).toBe('dev.antiphony.audio.getPost');
        expect(xrpc.op).toBeUndefined();
    });

    it('rejects a public JWK — the half that belongs in did.json, not the secret', async () => {
        const { publicKey } = await generateKeyPair('ES256', { extractable: true });
        vi.stubEnv('APP_DID_SIGNING_KEY', JSON.stringify(await exportJWK(publicKey)));
        resetAppDidKeyForTests();

        // Misconfiguration is logged and degrades to the token rather than
        // throwing on the request path.
        expect(
            await signAntiphonyServiceAuth({
                method: 'GET',
                path: '/x',
                audienceDid: AUDIENCE_DID,
            }),
        ).toBeNull();
    });

    it('rejects a non-P-256 key, which the DID document could not publish', async () => {
        const { privateKey } = await generateKeyPair('EdDSA', {
            extractable: true,
            crv: 'Ed25519',
        });
        vi.stubEnv('APP_DID_SIGNING_KEY', JSON.stringify(await exportJWK(privateKey)));
        resetAppDidKeyForTests();

        expect(
            await signAntiphonyServiceAuth({
                method: 'GET',
                path: '/x',
                audienceDid: AUDIENCE_DID,
            }),
        ).toBeNull();
    });
});

describe('appDidKeyHealth', () => {
    beforeEach(() => {
        vi.stubEnv('APP_DID_SIGNING_KEY', undefined);
        resetAppDidKeyForTests();
    });
    afterEach(() => {
        resetAppDidKeyForTests();
    });

    it('reports unconfigured rather than throwing, which is the pre-provisioning state', () => {
        expect(appDidKeyHealth()).toEqual({ configured: false, valid: false });
    });

    it('publishes the public half so a deploy can be diffed against did.json', async () => {
        await configureKey();
        const health = appDidKeyHealth();

        expect(health.configured).toBe(true);
        expect(health.valid).toBe(true);
        expect(health.kid).toBe('#atproto');
        expect(health.publicJwk).toMatchObject({ kty: 'EC', crv: 'P-256' });
        expect(health.publicJwk?.x).toBeTruthy();
        expect(health.publicJwk?.y).toBeTruthy();
    });

    it('never emits the private scalar', async () => {
        await configureKey();
        const secret = JSON.parse(process.env.APP_DID_SIGNING_KEY!);

        // Both checks matter: the field must be absent, AND the value must not
        // appear anywhere in the serialized response under some other key.
        expect(appDidKeyHealth().publicJwk).not.toHaveProperty('d');
        expect(JSON.stringify(appDidKeyHealth())).not.toContain(secret.d);
    });

    it('reports a malformed secret instead of throwing, since /health is what probes hit', () => {
        vi.stubEnv('APP_DID_SIGNING_KEY', 'not json');
        resetAppDidKeyForTests();

        const health = appDidKeyHealth();
        expect(health).toMatchObject({ configured: true, valid: false });
        expect(health.error).toContain('not valid JSON');
        expect(health.publicJwk).toBeUndefined();
    });

    it('flags a public JWK pasted into the secret, which would sign nothing', async () => {
        const { publicKey } = await generateKeyPair('ES256', { extractable: true });
        vi.stubEnv('APP_DID_SIGNING_KEY', JSON.stringify(await exportJWK(publicKey)));
        resetAppDidKeyForTests();

        expect(appDidKeyHealth()).toMatchObject({ configured: true, valid: false });
        expect(appDidKeyHealth().error).toContain('no "d"');
    });
});
