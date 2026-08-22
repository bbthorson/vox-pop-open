import { SignJWT, importJWK, type CryptoKey, type JWK } from 'jose';
import { logger } from './logger.js';

/**
 * Signed service auth to Antiphony — the app DID as a *credential*.
 *
 * ## What this replaces, and why
 *
 * Today `antiphony-client.ts` authenticates with `ANTIPHONY_SERVICE_TOKEN`: a
 * static shared secret matched against Antiphony's `ANTIPHONY_APP_TOKENS`
 * registry. It works, but it is a secret that exists in full on both sides, so
 * rotation is a two-service dance and Antiphony's compromise is our compromise.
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
 * ## Rollout: additive, then collapse
 *
 * The token stays the real credential and this rides alongside in
 * `X-Antiphony-Service-Auth`. Antiphony's verifier now exists but is
 * **observation-only** — it logs whether the token verifies and whether it names
 * the same tenant the bearer did, and changes no response. Once the agreement
 * rate is boring, flip the credential to the JWT and retire
 * `ANTIPHONY_SERVICE_TOKEN`. There is no window in which both sides must deploy
 * together — which is the whole reason for the extra header rather than
 * overloading `Authorization` from day one.
 *
 * That observation phase is what this module has to be correct *for*: a claim
 * the verifier cannot match shows up as a disagreement in those logs, not as a
 * failed request, so it can sit wrong indefinitely. See the query-string note on
 * `operationClaims`.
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

interface AppDidKey {
    kid: string;
    privateKey: CryptoKey | Uint8Array;
}

let keyPromise: Promise<AppDidKey | null> | null = null;

/**
 * Parse `APP_DID_SIGNING_KEY` — a private JWK, or an array of them during a
 * rotation window (index 0 signs, exactly as the session key ring works).
 *
 * Unset returns null, and the caller falls back to the service token. This is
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
 * every run, and this module swallows every signing error and falls back to
 * `ANTIPHONY_SERVICE_TOKEN` — so a secret holding the private half of a
 * *different* keypair than the one published in did.json behaves exactly like a
 * correctly provisioned one, right up until Antiphony ships verification and
 * starts rejecting. Publishing what the running service actually holds turns
 * that into a string comparison against the DID document.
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
 * Never throws on the request path: a signing failure must not take down a call
 * that the service token can still authenticate. It logs and returns null.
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
        // promise rather than per request, and keep serving on the token.
        logger.error({ err }, '[antiphony-service-auth] signing key is misconfigured');
        return null;
    }
    if (!key) return null;

    try {
        return await new SignJWT(operationClaims(opts.method, opts.path))
            .setProtectedHeader({ alg: 'ES256', kid: key.kid })
            .setIssuer(APP_DID)
            .setAudience(opts.audienceDid)
            .setIssuedAt()
            .setExpirationTime(`${TOKEN_TTL_SECONDS}s`)
            .sign(key.privateKey);
    } catch (err) {
        logger.error(
            { err, requestId: opts.requestId },
            '[antiphony-service-auth] failed to sign; falling back to the service token',
        );
        return null;
    }
}
