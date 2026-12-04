import { SignJWT, importJWK, type CryptoKey, type JWK } from 'jose';
import { logger } from './logger.js';

/**
 * Signed service auth to Antiphony — the app DID as a *credential*.
 *
 * ## What this replaced, and why
 *
 * Until #1166 `antiphony-client.ts` authenticated with `ANTIPHONY_SERVICE_TOKEN`:
 * a static shared secret matched against Antiphony's `ANTIPHONY_APP_TOKENS`
 * registry. It worked, but it was a secret held in full on both sides, so
 * rotation was a two-service dance and Antiphony's compromise was ours.
 *
 * The app DID (`did:web:did.voxpop.audio`) is already the `at://` authority for
 * every record we write — but it carried no key, so it asserted custody without
 * being able to *prove* anything. With a `verificationMethod` published in the
 * DID document (see `scripts/generate-app-did-key.mjs`), the private half stays
 * here and Antiphony holds only the public half.
 *
 * The part that makes this cheap rather than clever: Antiphony's pinning layer
 * **already resolves and snapshots** each tenant's DID document at deploy time
 * (`validate-pins.ts`, gated on `ANTIPHONY_PDS_HOST`). That snapshot is a
 * keystore it did not have to build, and verification reads it — so this adds
 * no network I/O to Antiphony's request path.
 *
 * ## Status: this is the only credential
 *
 * It rode alongside the token in `X-Antiphony-Service-Auth` while Antiphony's
 * verifier only observed. Both sides flipped on 2026-12-03 (Antiphony #279, Vox
 * Pop #1166): the JWT now goes in `Authorization`, Antiphony enforces it, and the
 * token is gone. So a token Antiphony cannot verify is now a failed request,
 * not a log line. The observation phase also hid one real disagreement: see
 * `toLowS`, which the verifier's AT Protocol crypto requires and `jose` does not
 * produce.
 *
 * ## This is *our* scheme, not AT Protocol service auth
 *
 * It is deliberately shaped like atproto's inter-service auth — `iss` is a DID,
 * `aud` is the verifier's DID, the token is per-operation and short-lived — but
 * it is not that spec, and must not be read as conforming to it. Antiphony is
 * not a PDS and does not verify these the way a PDS would (see
 * `infra/did-web/README.md`).
 *
 * The one place the shapes must not be confused is the operation claim. `lxm`
 * is defined by atproto to hold a lexicon method (an NSID), so it carries one
 * here and nothing else. Our REST calls have no NSID, and stuffing
 * `"POST /api/v1/posts"` into `lxm` would hand a spec-aware reader a value that
 * parses as an NSID and isn't one — so those get `op` instead. Exactly one of
 * the two is present on any token.
 *
 * ## ES256, not the session JWT's Ed25519
 *
 * `auth/session-jwt.ts` signs Ed25519, and should keep doing so — it is our own
 * credential for our own verifiers. This key lives in an **AT Protocol** DID
 * document, whose crypto suite admits only secp256k1 and NIST P-256. Between
 * those, P-256 is native to Cloudflare Workers' WebCrypto, which is where
 * Antiphony's core-api verifies. See the script for the full argument.
 */

/** Matches the `verificationMethod` fragment published in the DID document. */
const KEY_FRAGMENT = '#atproto';

const APP_DID = 'did:web:did.voxpop.audio';

/**
 * Deliberately short. The token is bound to one operation and one audience, so
 * the only thing lifetime buys an attacker is a replay window; 60s is long
 * enough to survive ordinary clock skew between Cloud Run and Cloudflare and
 * short enough that we don't need a `jti` replay cache to go with it.
 */
const TOKEN_TTL_SECONDS = 60;

/** The order of the P-256 group, and half of it: the low-S boundary. */
const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const P256_HALF_N = P256_N >> 1n;

/**
 * Rewrite a compact ES256 JWT's signature into low-S form.
 *
 * An ECDSA signature `(r, s)` has a twin, `(r, n - s)`, that verifies just as
 * well. AT Protocol accepts only the one with `s <= n/2` (`@atproto/crypto`'s
 * `verifySignature` refuses the other unless told to allow malleable
 * signatures), and Antiphony verifies with exactly that. `jose`, like WebCrypto
 * underneath it, returns whichever one the math produced, so about half of
 * every token we signed was refused as `bad-signature`.
 *
 * Swapping `s` for `n - s` touches only the signature bytes. The header and
 * payload, and so the signed input, are unchanged.
 */
export function toLowS(jwt: string): string {
    const [header, payload, signature] = jwt.split('.');
    const sig = Buffer.from(signature, 'base64url');
    // ES256 in a JWT is raw r || s, 32 bytes each (RFC 7518 § 3.4).
    if (sig.length !== 64) throw new Error(`unexpected ES256 signature length ${sig.length}`);
    const s = BigInt(`0x${sig.subarray(32).toString('hex')}`);
    if (s <= P256_HALF_N) return jwt;
    const lowS = Buffer.from((P256_N - s).toString(16).padStart(64, '0'), 'hex');
    return `${header}.${payload}.${Buffer.concat([sig.subarray(0, 32), lowS]).toString('base64url')}`;
}

interface AppDidKey {
    kid: string;
    privateKey: CryptoKey | Uint8Array;
}

let keyPromise: Promise<AppDidKey | null> | null = null;

/**
 * Parse `APP_DID_SIGNING_KEY` — a private JWK, or an array of them during a
 * rotation window (index 0 signs, exactly as the session key ring works).
 *
 * Unset returns null, and the caller refuses the upstream call (a 503). This is
 * the one place this module deliberately diverges from `session-jwt.ts`, which
 * generates an ephemeral key when unconfigured: an ephemeral key is useless
 * here, because the *published* half is what Antiphony verifies against. A
 * self-minted key nobody can resolve would fail every call rather than degrade.
 *
 * A malformed value still throws. A typo in a secret must fail loudly.
 */
function readConfiguredJwk(): JWK | null {
    const raw = process.env.APP_DID_SIGNING_KEY;
    if (!raw || !raw.trim()) return null;

    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch (err) {
        throw new Error(
            `APP_DID_SIGNING_KEY is not valid JSON (expected a JWK object or an array of them): ${
                (err as Error).message
            }`,
        );
    }

    const jwks = Array.isArray(parsed) ? parsed : [parsed];
    if (jwks.length === 0) {
        throw new Error('APP_DID_SIGNING_KEY is an empty array — no key to sign with');
    }

    const active = jwks[0] as JWK;
    if (!active || typeof active !== 'object') {
        throw new Error('APP_DID_SIGNING_KEY contains a non-object entry');
    }
    // `d` is the private scalar. Its absence means someone pasted the *public*
    // JWK — the half that belongs in did.json, not in the secret.
    if (typeof active.d !== 'string') {
        throw new Error(
            'APP_DID_SIGNING_KEY entry has no "d" — that is a public JWK, not a private one',
        );
    }
    if (active.crv !== 'P-256') {
        throw new Error(
            `APP_DID_SIGNING_KEY must be a P-256 key (the DID document publishes Multikey p256-pub); got crv=${String(active.crv)}`,
        );
    }

    return active;
}

async function loadKey(): Promise<AppDidKey | null> {
    const jwk = readConfiguredJwk();
    if (!jwk) return null;
    return {
        // The `kid` names the verificationMethod, so Antiphony can select the
        // right one during a rotation window without trial-verifying each.
        kid: jwk.kid ?? KEY_FRAGMENT,
        privateKey: await importJWK(jwk, 'ES256'),
    };
}

/**
 * The **public** half of the configured signing key, for `/health`.
 *
 * This exists because the pairing is otherwise unverifiable. A Worker secret
 * cannot be read back, `generate-app-did-key.mjs` mints a fresh keypair on
 * every run, and a secret holding the private half of a *different* keypair
 * than the one published in did.json signs without complaint here; only
 * Antiphony notices, by refusing every call. Publishing what the running
 * service actually holds turns that into a string comparison against the DID
 * document.
 *
 * Safe to expose unauthenticated, for the same reason `SESSION_JWKS_PATH` is:
 * it is public key material, and its whole purpose is to be resolvable by
 * anyone. `d` is dropped explicitly rather than by spreading the JWK, so that a
 * future field on the private key cannot be leaked by omission.
 */
export function appDidKeyHealth(): {
    configured: boolean;
    valid: boolean;
    error?: string;
    kid?: string;
    publicJwk?: { kty?: string; crv?: string; x?: string; y?: string };
} {
    let jwk: JWK | null;
    try {
        jwk = readConfiguredJwk();
    } catch (err) {
        // Malformed. Report it rather than throwing: /health is what probes
        // hit, and a bad optional secret must not take the service down. The
        // messages readConfiguredJwk throws name the defect, never the value.
        return { configured: true, valid: false, error: (err as Error).message };
    }
    if (!jwk) return { configured: false, valid: false };

    return {
        configured: true,
        valid: true,
        kid: jwk.kid ?? KEY_FRAGMENT,
        publicJwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y },
    };
}

/** Test seam — `APP_DID_SIGNING_KEY` is read once and cached across calls. */
export function resetAppDidKeyForTests(): void {
    keyPromise = null;
}

/**
 * Bind the token to a single operation, under the claim that honestly describes
 * it — a token minted for one call must not be replayable against another.
 *
 * An XRPC path carries a lexicon method, so it goes in `lxm`, which is what
 * atproto defines that claim to hold. A REST path has no NSID, so it goes in
 * `op` as `"<METHOD> <path>"`. Never both: a verifier reads whichever is
 * present, and a token carrying both would be ambiguous about what it authorises.
 *
 * ## The query string is not part of the operation
 *
 * `op` binds the *endpoint*, not the arguments — that is the contract on the
 * verifying side, which derives what it expects from the request's pathname
 * (`requestOperation` in Antiphony's `signed-service-auth.ts`) and therefore
 * never sees a query string at all.
 *
 * Several callers pass one anyway: every list endpoint builds its path as
 * `` `/api/v1/posts?${qs}` `` and hands that whole string to the client, which
 * only splits it apart at `fetch` time. Signing it verbatim minted
 * `"GET /api/v1/posts?kind=prompt&limit=20&cursor=…"` against an expected
 * `"GET /api/v1/posts"` — a mismatch on every paginated read, and one that
 * could never be fixed by matching harder, since a cursor makes each page a
 * different "operation".
 *
 * Stripping here rather than at the call sites keeps the rule in the one place
 * that has to agree with the verifier: a new caller that appends a query cannot
 * reintroduce the mismatch by forgetting.
 */
function operationClaims(method: string, path: string): { lxm: string } | { op: string } {
    // Fragments too — they are not sent to a server, so a path carrying one is
    // already malformed and must not reach the claim either.
    const endpoint = path.split(/[?#]/, 1)[0];
    const xrpc = endpoint.match(/^\/xrpc\/([a-zA-Z0-9.]+)/);
    return xrpc ? { lxm: xrpc[1] } : { op: `${method.toUpperCase()} ${endpoint}` };
}

/**
 * Mint a service-auth JWT for one upstream call, or null when no signing key is
 * configured (every environment before the key is provisioned, plus local dev
 * and tests).
 *
 * Never throws on the request path: it logs and returns null, and the caller
 * answers 503 rather than surfacing a signing exception.
 */
export async function signAntiphonyServiceAuth(opts: {
    method: string;
    path: string;
    /**
     * The *verifier's DID*, not its URL — `did:web:api.antiphony.dev`. An
     * audience that names an address rather than an identity binds the token to
     * wherever the traffic happens to be pointed, which is the one thing the
     * claim exists to prevent. See `antiphonyServiceDid()`.
     */
    audienceDid: string;
    requestId?: string;
}): Promise<string | null> {
    keyPromise ??= loadKey();

    let key: AppDidKey | null;
    try {
        key = await keyPromise;
    } catch (err) {
        // A malformed secret throws out of loadKey. Surface it once per cached
        // promise rather than per request; the caller then refuses the upstream call.
        logger.error({ err }, '[antiphony-service-auth] signing key is misconfigured');
        return null;
    }
    if (!key) return null;

    try {
        const jwt = await new SignJWT(operationClaims(opts.method, opts.path))
            .setProtectedHeader({ alg: 'ES256', kid: key.kid })
            .setIssuer(APP_DID)
            .setAudience(opts.audienceDid)
            .setIssuedAt()
            .setExpirationTime(`${TOKEN_TTL_SECONDS}s`)
            .sign(key.privateKey);
        return toLowS(jwt);
    } catch (err) {
        logger.error(
            { err, requestId: opts.requestId },
            '[antiphony-service-auth] failed to sign; the upstream call will be refused',
        );
        return null;
    }
}
