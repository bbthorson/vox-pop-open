import {
    SignJWT,
    jwtVerify,
    importJWK,
    exportJWK,
    generateKeyPair,
    calculateJwkThumbprint,
    decodeProtectedHeader,
    type CryptoKey,
    type JWK,
} from 'jose';
import {
    ALL_SESSION_AUDIENCES,
    SESSION_AUDIENCES,
    SESSION_JWT_ALG,
    SESSION_JWT_ISSUER,
    SESSION_POLICY,
    type SessionAudience,
} from '@vox-pop/shared';
import { logger } from '../logger.js';
import type { VerifiedSession } from '../identity/ports.js';

/**
 * The Vox Pop **session JWT** — signed here, verified everywhere.
 *
 * ## What this replaces
 *
 * The Firebase session cookie. apps/web's RSC gate (`requireSession`) runs on
 * every protected page render and needs a credential it can validate with *no
 * network I/O*; that is why the opaque `vps_` token the browser carries was
 * never a candidate for the cookie (it resolves by Firestore point read). This
 * module issues the signed half of that split.
 *
 * ## Ed25519, and why the private key never leaves this service
 *
 * Asymmetric, so the only thing apps/web needs is the public half — served from
 * {@link publicJwks} at `/.well-known/jwks.json` and cached by `jose` on the
 * other side. That asymmetry is what makes key rotation a BFF-only operation:
 * publish a second key, start signing with it, retire the first, and apps/web
 * follows along by `kid` without a redeploy. A shared HMAC secret would have
 * required both services to flip in lockstep.
 *
 * ## Key material
 *
 * `SESSION_JWT_PRIVATE_KEY` holds a JSON JWK, or a JSON **array** of JWKs. The
 * array form is the rotation seam: index 0 signs, and every entry is published,
 * so tokens minted by the outgoing key stay verifiable until they age out.
 *
 * With no env var set — local dev, tests, CI — a keypair is generated in
 * memory at first use. That keeps `npm run dev:stack` config-free, and it is
 * safe precisely because it is ephemeral: a restart invalidates every session
 * it signed, which is unacceptable in prod and irrelevant locally. Production
 * is protected by {@link assertProductionKeyConfigured}, not by hope.
 */

/**
 * One key in the ring: the private half to sign with, the public half to verify
 * and publish.
 *
 * The union is what `importJWK` returns for a JWK whose `kty` is not statically
 * known — `oct` yields a raw `Uint8Array` secret, everything else a `CryptoKey`.
 * Ours are always OKP, so the `Uint8Array` arm is unreachable in practice, but
 * narrowing it away would take a cast and buy nothing.
 *
 * (jose v6 removed `KeyLike`: Node `KeyObject`s are gone from the import path
 * and every runtime now hands back a WebCrypto `CryptoKey`.)
 */
interface SigningKey {
    kid: string;
    privateKey: CryptoKey | Uint8Array;
    /**
     * Kept alongside the private key rather than derived at verify time.
     * `jwtVerify` given a private key would work on Node (it derives the
     * public half internally) but not on every runtime, and relying on that is
     * the kind of thing that breaks on an Edge migration with no warning.
     *
     * jose v6 turned that from a portability worry into a hard rule — a private
     * key handed to a verify operation is now rejected outright.
     */
    publicKey: CryptoKey | Uint8Array;
    publicJwk: JWK;
}

interface KeyRing {
    /** The key new tokens are signed with — always `all[0]`. */
    active: SigningKey;
    /** Every key whose signatures must still verify, active first. */
    all: SigningKey[];
}

let keyRingPromise: Promise<KeyRing> | null = null;

/**
 * Parse `SESSION_JWT_PRIVATE_KEY` into one or more JWKs.
 *
 * Returns null when unset, which is the signal to generate an ephemeral key.
 * A *malformed* value throws instead — a typo in a secret must fail loudly at
 * boot rather than silently downgrade prod to ephemeral keys that log every
 * user out on each Cloud Run scale event.
 */
function readConfiguredJwks(): JWK[] | null {
    const raw = process.env.SESSION_JWT_PRIVATE_KEY;
    if (!raw || !raw.trim()) return null;

    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch (err) {
        throw new Error(
            `SESSION_JWT_PRIVATE_KEY is not valid JSON (expected a JWK object or an array of them): ${
                (err as Error).message
            }`,
        );
    }

    const jwks = Array.isArray(parsed) ? parsed : [parsed];
    if (jwks.length === 0) {
        throw new Error('SESSION_JWT_PRIVATE_KEY is an empty array — no key to sign with');
    }

    for (const jwk of jwks) {
        if (!jwk || typeof jwk !== 'object') {
            throw new Error('SESSION_JWT_PRIVATE_KEY contains a non-object entry');
        }
        // `d` is the private scalar. Its absence means someone pasted the
        // *public* JWK, which would fail later at sign time with a much less
        // obvious message.
        if (typeof (jwk as JWK).d !== 'string') {
            throw new Error(
                'SESSION_JWT_PRIVATE_KEY entry has no "d" — that is a public JWK, not a private one',
            );
        }
    }

    return jwks as JWK[];
}

/**
 * Build the signing key for one JWK.
 *
 * The `kid` is the JWK thumbprint (RFC 7638) unless the JWK carries one
 * explicitly. Deriving it from the key material means two services that load
 * the same key always agree on its id — no coordination, and no way to publish
 * a JWKS whose `kid`s don't match the tokens being signed.
 */
async function toSigningKey(jwk: JWK): Promise<SigningKey> {
    const kid = jwk.kid ?? (await calculateJwkThumbprint(jwk, 'sha256'));
    const privateKey = await importJWK(jwk, SESSION_JWT_ALG);

    // Strip the private scalar before this ever reaches the JWKS response.
    // Building the public view here — rather than at serve time — means the
    // endpoint cannot leak `d` even if it is later refactored carelessly.
    const { d: _d, ...publicFields } = jwk;
    void _d;

    const publicJwk: JWK = { ...publicFields, kid, alg: SESSION_JWT_ALG, use: 'sig' };
    const publicKey = await importJWK(publicJwk, SESSION_JWT_ALG);

    return { kid, privateKey, publicKey, publicJwk };
}

async function generateEphemeralKey(): Promise<SigningKey> {
    // `extractable` so the public half can be exported for the JWKS response.
    const { privateKey, publicKey } = await generateKeyPair(SESSION_JWT_ALG, {
        extractable: true,
    });
    const exported = await exportJWK(publicKey);
    const kid = await calculateJwkThumbprint(exported, 'sha256');

    logger.warn(
        { kid },
        '[auth] SESSION_JWT_PRIVATE_KEY unset — generated an EPHEMERAL session signing key. ' +
            'Sessions will not survive a restart. Never expect this line in production.',
    );

    return {
        kid,
        privateKey,
        publicKey,
        publicJwk: { ...exported, kid, alg: SESSION_JWT_ALG, use: 'sig' },
    };
}

async function buildKeyRing(): Promise<KeyRing> {
    const configured = readConfiguredJwks();
    if (!configured) {
        assertProductionKeyConfigured();
        const ephemeral = await generateEphemeralKey();
        return { active: ephemeral, all: [ephemeral] };
    }
    const all = await Promise.all(configured.map(toSigningKey));

    return { active: all[0], all };
}

/**
 * Memoized key ring. Cached on the promise, not the value, so concurrent
 * first-hits share one keygen/import rather than racing to produce several
 * *different* ephemeral keys — which would make a token signed by one worker
 * unverifiable by the next.
 */
function getKeyRing(): Promise<KeyRing> {
    if (!keyRingPromise) {
        keyRingPromise = buildKeyRing().catch((err) => {
            // Don't cache a failure: a transient bad state at boot shouldn't
            // poison every later request.
            keyRingPromise = null;
            throw err;
        });
    }
    return keyRingPromise;
}

/** Test seam — drops the memoized ring so a test can swap the env var. */
export function resetSessionKeyRingForTests(): void {
    keyRingPromise = null;
}

/**
 * The active key, for the *other* short-lived credential this service mints.
 *
 * `lib/media-token.ts` signs download capability tokens, and it uses this ring
 * rather than a key of its own so that key rotation stays one operation. Two
 * rings would mean two secrets to rotate and a second way to get it wrong, for
 * no isolation benefit — a token minted with this key is not interchangeable
 * with a session, because the two differ by `iss` and `aud` and both verifiers
 * pin theirs. See `media-token.ts` for that argument in full.
 *
 * Deliberately narrower than exporting the ring: callers get the material they
 * need to sign and verify, and nothing that would let them mint a *session*.
 */
export async function activeSigningKey(): Promise<{ kid: string; privateKey: CryptoKey | Uint8Array }> {
    const { active } = await getKeyRing();
    return { kid: active.kid, privateKey: active.privateKey };
}

/**
 * The public half for one `kid`, or null when the ring has never held it.
 *
 * Null rather than throwing: the caller is verifying an attacker-supplied
 * token, where an unknown `kid` is an ordinary rejection and not an error.
 */
export async function verificationKeyForKid(kid: string | undefined): Promise<CryptoKey | Uint8Array | null> {
    if (!kid) return null;
    const { all } = await getKeyRing();
    return all.find((k) => k.kid === kid)?.publicKey ?? null;
}

/**
 * Fail fast in production when no key is configured.
 *
 * Called from server startup rather than lazily, because the ephemeral
 * fallback's failure mode is quiet: everything works until Cloud Run starts a
 * second instance, and then sessions break for whichever half of the traffic
 * lands on the wrong one. Better to refuse to boot.
 */
export function assertProductionKeyConfigured(): void {
    const isProd = process.env.NODE_ENV === 'production';
    const localDev = process.env.VOXPOP_LOCAL_DEV === 'true';
    if (!isProd || localDev) return;

    if (!process.env.SESSION_JWT_PRIVATE_KEY?.trim()) {
        throw new Error(
            'SESSION_JWT_PRIVATE_KEY is required in production. Without it the BFF signs ' +
                'session JWTs with a per-instance ephemeral key, so a user authenticated on one ' +
                'Cloud Run instance is rejected by every other.',
        );
    }
}

/**
 * Health summary for `GET /health` — mirrors `piiKeysHealth()` so a production
 * deploy missing `SESSION_JWT_PRIVATE_KEY` surfaces immediately on `/health`.
 */
export async function sessionJwtKeyHealth(): Promise<{ ok: boolean }> {
    try {
        await getKeyRing();
        return { ok: true };
    } catch {
        return { ok: false };
    }
}

/** Claims carried beyond the registered ones. Kept deliberately small. */
export interface SessionJwtClaims {
    /** Active organization, when the user has one. Mirrors the Firebase custom claim. */
    currentOrg?: string | null;
    /**
     * The verified AT Protocol DID, set only when the session was established
     * through the OAuth ceremony.
     *
     * ## Why the *human* identity is worth a claim of its own
     *
     * `sub` is a Firebase Auth uid — a join key for app data, and nothing a
     * person holds. Three doors mint sessions (OAuth, phone OTP, the mobile
     * handoff) and all three resolve to a bare uid, so a verifier downstream
     * cannot tell which one a credential came through. That is fine for reading
     * your own replies and wrong for anything gated on *who you are*.
     *
     * `requireAdmin()` (`middleware/admin-auth.ts`) is the first consumer, and
     * it gates on this claim rather than on the uid precisely because only the
     * OAuth path can set it: a phone-OTP responder session carries a uid like
     * any other and must never satisfy an admin check, whatever that uid is.
     * Making the allowlist DID-keyed turns the token-flavor question from a
     * caveat into a non-issue.
     *
     * Absent on OTP and dev sessions that did not come through a DID. Absence
     * is meaningful — never default it.
     */
    did?: string;
}

export interface MintedSessionJwt {
    token: string;
    /** Absolute expiry, for the caller's cookie `maxAge` and for logging. */
    expiresAt: Date;
}

/**
 * Sign a session JWT for `uid`.
 *
 * `sub` is the uid — the same field Firebase used, which is why
 * `VerifiedSession.uid` needed no change on the consuming side.
 *
 * `audience` picks both the `aud` claim and the TTL, from the single table in
 * `@vox-pop/shared`. It defaults to `creator` so that every pre-existing call
 * site keeps minting exactly the token it minted before — this function had one
 * flavor when it was written, and the default is what makes adding the second
 * one a non-event for the first.
 *
 * Prefer `issueSession()` in `lib/identity/` over calling this directly: a bare
 * access token with no refresh behind it is a session that ends in 15 minutes
 * with no way to continue it.
 */
export async function mintSessionJwt(
    uid: string,
    claims: SessionJwtClaims = {},
    audience: SessionAudience = 'creator',
): Promise<MintedSessionJwt> {
    const { active } = await getKeyRing();

    const issuedAt = Math.floor(Date.now() / 1000);
    const expiresAtSeconds = issuedAt + SESSION_POLICY[audience].accessTtlSeconds;

    const payload: Record<string, unknown> = {};
    if (claims.currentOrg !== undefined) payload.currentOrg = claims.currentOrg;
    // Omitted rather than set to null when absent, unlike `currentOrg`: a null
    // `did` would read as "verified to have no DID", and the whole value of the
    // claim is that its presence is proof of the OAuth path.
    if (claims.did !== undefined) payload.did = claims.did;

    const token = await new SignJWT(payload)
        .setProtectedHeader({ alg: SESSION_JWT_ALG, kid: active.kid, typ: 'JWT' })
        .setSubject(uid)
        .setIssuer(SESSION_JWT_ISSUER)
        .setAudience(SESSION_AUDIENCES[audience])
        .setIssuedAt(issuedAt)
        .setExpirationTime(expiresAtSeconds)
        .sign(active.privateKey);

    return { token, expiresAt: new Date(expiresAtSeconds * 1000) };
}

/**
 * Verify a session JWT this service issued.
 *
 * The BFF has to do this because `serverProxy` forwards the session cookie to
 * `/api/v1/*` as a bearer — so the same credential is presented both to
 * apps/web's RSC gate and back here. It resolves against the in-memory key
 * ring, so unlike apps/web it needs no JWKS fetch.
 *
 * ## Why this accepts every audience and apps/web accepts one
 *
 * The BFF is the origin for *all* clients, so a responder token reaching it is
 * routine — `POST /replies` is exactly what one is for. apps/web's verifier is
 * the creator dashboard's RSC gate, where a responder token arriving is either a
 * bug or an escalation attempt, so it pins `aud` to the creator value alone.
 * Two verifiers with two different accepted sets is the `aud` claim doing its
 * job, not a drift between them.
 *
 * The verified `aud` is returned on the session so a route that must *not*
 * serve responders can say so, rather than every route having to trust that
 * some middleware upstream already checked.
 *
 * Throws on anything invalid; the caller decides what that means.
 */
export async function verifySessionJwt(token: string): Promise<VerifiedSession> {
    const { all } = await getKeyRing();

    // Pick the key by `kid` so a rotation doesn't cost a failed verification
    // per retired key. An unknown `kid` is a hard reject: with the ring fully
    // in memory there is nothing to refresh, and trying every key would just
    // burn CPU on a token we did not sign.
    const { kid } = decodeProtectedHeader(token);
    const key = all.find((k) => k.kid === kid);
    if (!key) {
        throw new Error(`No session signing key for kid ${kid ?? '<none>'}`);
    }

    const { payload } = await jwtVerify(token, key.publicKey, {
        issuer: SESSION_JWT_ISSUER,
        // An array is an OR: the token's `aud` must match one of these. `jose`
        // rejects anything else, so an unrecognised audience never reaches the
        // return below.
        audience: [...ALL_SESSION_AUDIENCES],
        algorithms: [SESSION_JWT_ALG],
    });

    if (typeof payload.sub !== 'string' || !payload.sub) {
        throw new Error('Session JWT has no sub');
    }

    return { ...payload, uid: payload.sub, audience: readAudience(payload.aud) };
}

/**
 * Map the verified `aud` back to its audience *name*.
 *
 * `jwtVerify` has already established the claim is one of ours, so this is a
 * lookup and not a validation — but it is written total anyway, because the one
 * way it could return a wrong answer (a `string[]` audience, which the JWT spec
 * permits and we never mint) would otherwise silently produce `creator`.
 */
function readAudience(aud: unknown): SessionAudience {
    const value = Array.isArray(aud) ? aud[0] : aud;
    const name = (Object.keys(SESSION_AUDIENCES) as SessionAudience[]).find(
        (key) => SESSION_AUDIENCES[key] === value,
    );
    if (!name) {
        // Unreachable via `verifySessionJwt`. Throwing rather than defaulting
        // keeps it that way: a default here would hand creator privilege to
        // whatever shape slipped past.
        throw new Error(`Session JWT carries an unrecognised audience: ${String(value)}`);
    }
    return name;
}

/**
 * Cheap shape test: is this plausibly one of our session JWTs?
 *
 * Used by `session-verifier` to route a credential to the right verifier
 * without paying failed attempts first. It reads the *unverified* header and
 * issuer, which is fine — the only thing riding on the answer is which
 * verifier runs next, and every one of them checks the signature itself.
 */
export function looksLikeSessionJwt(token: string): boolean {
    // Three dot-separated segments, and an `EdDSA` header. Firebase tokens are
    // RS256, so the alg alone separates the two families.
    if (token.split('.').length !== 3) return false;
    try {
        return decodeProtectedHeader(token).alg === SESSION_JWT_ALG;
    } catch {
        return false;
    }
}

/**
 * The public JWKS document served at `/.well-known/jwks.json`.
 *
 * Every key in the ring, not just the active one, so a token signed moments
 * before a rotation still verifies for the rest of its 15 minutes.
 */
export async function publicJwks(): Promise<{ keys: JWK[] }> {
    const { all } = await getKeyRing();
    return { keys: all.map((k) => k.publicJwk) };
}
