import 'server-only';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import {
    SESSION_AUDIENCES,
    SESSION_JWKS_PATH,
    SESSION_JWT_ALG,
    SESSION_JWT_ISSUER,
} from '@vox-pop/shared';

/**
 * Represents an authenticated session on the server, in a form portable across
 * identity providers.
 *
 * `uid` is always present, and custom claims (e.g. `currentOrg`) are accessed
 * as properties on the session object. The shape was originally chosen to be
 * compatible with Firebase's `DecodedIdToken` so that swapping the provider
 * underneath would not ripple into callers — which is exactly what happened in
 * identity phase 2, at a cost of zero changes to the consuming code.
 */
export interface VerifiedSession {
    uid: string;
    [claim: string]: unknown;
}

/**
 * SessionVerifier is the portable interface between server code and whatever
 * identity provider is in use.
 *
 * The implementation below is the **second** one. The first verified Firebase
 * session cookies — `jose` against Google's x509 cert dictionary, with a
 * hand-written cache, single-flight guard, and unknown-`kid` refresh throttle,
 * because Firebase publishes `{ kid: pem }` rather than a standard JWKS.
 * Identity phase 2 replaced Firebase as the issuer with the Vox Pop BFF, which
 * publishes a real JWKS — so all of that machinery is now `jose`'s
 * `createRemoteJWKSet`, and the ~150 lines it replaced are gone rather than
 * kept warm behind a flag.
 *
 * Server Components MUST call through this interface rather than reaching for
 * a provider SDK directly. See `specs/auth-architecture.md`.
 */
interface SessionVerifier {
    /**
     * Verify the session credential from the `__session` cookie. Throws on
     * invalid/expired/tampered values. Used by RSC server-side gating
     * (`requireSession`) on every protected page render.
     */
    verifySessionCookie(cookie: string): Promise<VerifiedSession>;

    /**
     * Verify a credential presented as a bearer token. Same credential class
     * as above — apps/web's remaining same-origin `/api/v1/*` handlers accept
     * the session JWT either from the cookie or from an `Authorization`
     * header. Kept as a distinct method because the two have different
     * *callers*, and a future provider may verify them differently.
     */
    verifyToken(token: string): Promise<VerifiedSession>;
}

// =============================================================================
// JWKS
// =============================================================================

/**
 * Where to fetch the BFF's public signing keys.
 *
 * Derived from `VOXPOP_API_BASE_URL` — the same base `serverProxy` uses, and
 * required with no fallback for the same reason: a silently-wrong API origin
 * is worse than a startup crash.
 */
function jwksUrl(): URL {
    const base = process.env.VOXPOP_API_BASE_URL;
    if (!base) {
        throw new Error(
            'SessionVerifier: VOXPOP_API_BASE_URL must be set — it is where the ' +
                'session-JWT signing keys are published.',
        );
    }
    return new URL(SESSION_JWKS_PATH, base);
}

/**
 * Lazily-constructed remote key set.
 *
 * `createRemoteJWKSet` caches the fetched keys in-process, coalesces concurrent
 * fetches, and re-fetches (rate-limited) when it sees an unknown `kid` — which
 * is what makes a BFF-side key rotation invisible here. Steady state is zero
 * network I/O, which matters because this runs on every gated render.
 *
 * Built on first use rather than at module load so that importing this module
 * doesn't throw in environments that never verify anything (build-time route
 * collection, unit tests for unrelated code).
 */
let remoteJwks: ReturnType<typeof createRemoteJWKSet> | null = null;

function getJwks(): ReturnType<typeof createRemoteJWKSet> {
    if (!remoteJwks) {
        remoteJwks = createRemoteJWKSet(jwksUrl(), {
            // Bound the wait so a slow/unreachable BFF surfaces as a failed
            // auth rather than a hung page render.
            timeoutDuration: 5_000,
            // How long a fetched key set is trusted before a background
            // refresh. Keys rotate on the order of months; 10 minutes is
            // already far more eager than needed and costs one request.
            cacheMaxAge: 10 * 60 * 1000,
            // Minimum gap between refreshes triggered by an unknown `kid`, so
            // a flood of tokens carrying bogus kids can't hammer the BFF.
            cooldownDuration: 30_000,
        });
    }
    return remoteJwks;
}

/** Test seam — drops the cached key set so a test can point at a new URL. */
export function resetJwksCacheForTests(): void {
    remoteJwks = null;
}

// =============================================================================
// Verification
// =============================================================================

/**
 * Project a verified JWT payload into `VerifiedSession`.
 *
 * `uid` comes from `sub`. The old Firebase implementation also accepted
 * `user_id` and hoisted `phone_number` out of `firebase.identities` — both were
 * Firebase-specific shims, and neither has a counterpart in a token we sign
 * ourselves. Phone numbers now come from the profile, not the credential.
 */
function toVerifiedSession(payload: JWTPayload): VerifiedSession {
    if (typeof payload.sub !== 'string' || !payload.sub) {
        throw new Error('Session JWT is missing sub');
    }
    return { ...payload, uid: payload.sub };
}

/**
 * Verify a Vox Pop session JWT.
 *
 * `algorithms` is pinned to a single value on purpose: accepting whatever the
 * token's own header declares is the JWT algorithm-confusion bug, and an
 * allow-list of one is the cheapest possible defence. Issuer and audience are
 * checked for the same reason — a signature alone only proves the BFF minted
 * *something*, not that it minted this credential for this consumer.
 *
 * ## `audience` is the creator value alone, and that is the point
 *
 * Since credential collapse § 3.1 the BFF also signs **responder** tokens for
 * apps/public — same issuer, same key, same algorithm, longer TTL, lower
 * privilege. The only thing standing between one of those and a creator's
 * dashboard is this line. It must stay a single value even though the BFF's own
 * verifier accepts the set: this is the RSC gate, where a responder token is
 * never legitimate.
 *
 * So `SESSION_AUDIENCES.creator` rather than the deprecated
 * `SESSION_JWT_AUDIENCE` — the two are the same string today, and naming the
 * one that means "creator" is what stops a later widening of the alias from
 * quietly widening this gate with it.
 */
async function verifyVoxPopSessionJwt(token: string): Promise<VerifiedSession> {
    const { payload } = await jwtVerify(token, getJwks(), {
        issuer: SESSION_JWT_ISSUER,
        audience: SESSION_AUDIENCES.creator,
        algorithms: [SESSION_JWT_ALG],
    });
    return toVerifiedSession(payload);
}

/**
 * Active SessionVerifier.
 *
 * Both methods verify the same credential class, so they share an
 * implementation. There is deliberately **no emulator branch**: the previous
 * implementation needed one because the Firebase Auth emulator signs with a
 * dummy key, so local dev had to skip signature validation entirely. We sign
 * our own tokens now — with a real (if ephemeral) key even locally — so dev and
 * production run the identical code path, and a signature bug can no longer
 * hide until deploy.
 */
const voxPopSessionVerifier: SessionVerifier = {
    verifySessionCookie: verifyVoxPopSessionJwt,
    verifyToken: verifyVoxPopSessionJwt,
};

export const sessionVerifier: SessionVerifier = voxPopSessionVerifier;

/**
 * Convenience function — the single entry point Server Components should use
 * for session verification. Throws on invalid/expired/tampered sessions; the
 * caller is responsible for catching and redirecting.
 */
export async function verifySessionCookie(cookie: string): Promise<VerifiedSession> {
    return sessionVerifier.verifySessionCookie(cookie);
}
