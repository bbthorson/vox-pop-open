import 'server-only';
import {
    jwtVerify,
    createRemoteJWKSet,
    decodeJwt,
    importX509,
    type JWTPayload,
    type JWSHeaderParameters,
    type FlattenedJWSInput,
    type KeyLike,
} from 'jose';

/**
 * Represents an authenticated session on the server, in a form portable across
 * identity providers.
 *
 * Shape is intentionally compatible with Firebase's `DecodedIdToken`: `uid` is
 * always present, and custom claims (e.g. `currentOrg`) are accessed as
 * properties on the session object. A non-Firebase `SessionVerifier` (generic
 * OIDC, self-hosted auth) can produce the same shape from its claims.
 */
export interface VerifiedSession {
    uid: string;
    [claim: string]: unknown;
}

/**
 * SessionVerifier is the portable interface between server code and whatever
 * identity provider is in use. The default implementation is `jose`-backed
 * Firebase JWT validation (PR-F3b stage 3) — no `firebase-admin` dependency.
 * Alternative implementations (generic OIDC, self-hosted auth) can be plugged
 * in when Phase 2 of the decoupling migration lands.
 *
 * Server Components MUST call through this interface rather than importing
 * `firebase-admin` directly. See `specs/decoupling-migration.md`.
 */
export interface SessionVerifier {
    /**
     * Verify a Firebase session cookie. Throws on invalid/expired/tampered
     * cookies. Used by RSC server-side gating (page render auth).
     */
    verifySessionCookie(cookie: string): Promise<VerifiedSession>;

    /**
     * Verify any Firebase JWT — ID token OR session cookie. Tries ID-token
     * verification first (hotter path: mobile + embed + browser), falls
     * back to session-cookie. Used by `/api/v1/*` route handlers via
     * `lib/api/auth-helper.ts`.
     */
    verifyToken(token: string): Promise<VerifiedSession>;
}

// =============================================================================
// Project ID + Firebase issuer endpoints
// =============================================================================

function getProjectId(): string {
    const projectId =
        process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || process.env.GCLOUD_PROJECT;
    if (!projectId) {
        throw new Error(
            'SessionVerifier: NEXT_PUBLIC_FIREBASE_PROJECT_ID or GCLOUD_PROJECT must be set',
        );
    }
    return projectId;
}

// Firebase ID token signing keys are published as a standard JWKS endpoint.
const ID_TOKEN_JWKS_URL = new URL(
    'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com',
);

// Firebase session cookies are signed with x509 certs published as a
// `{ kid: pem }` dictionary — NOT standard JWKS. Custom key resolver below.
const SESSION_COOKIE_CERTS_URL =
    'https://www.googleapis.com/identitytoolkit/v3/relyingparty/publicKeys';

function idTokenIssuer(projectId: string): string {
    return `https://securetoken.google.com/${projectId}`;
}

function sessionCookieIssuer(projectId: string): string {
    return `https://session.firebase.google.com/${projectId}`;
}

// =============================================================================
// Emulator mode
// =============================================================================

/**
 * Whether the Firebase Auth Emulator is in use.
 *
 * Duplicated from `lib/firebase/admin.ts` (which is being retired in
 * stages 4 + 5) rather than imported, so this file doesn't transitively
 * pull `firebase-admin` back in via that module. Same env var; same
 * semantics.
 */
function isUsingEmulator(): boolean {
    return process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATOR === 'true';
}

// =============================================================================
// Session cookie cert resolver (custom JWKS-like surface for x509 PEM dict)
// =============================================================================

interface CertCache {
    expiresAt: number;
    certs: Record<string, string>; // kid → PEM
}

let sessionCertCache: CertCache | null = null;

// Single-flight guard: when a refresh is in flight, every other caller
// awaits the same promise instead of kicking off a parallel fetch.
// Prevents a thundering-herd against Google's certs endpoint if the
// cache expires under concurrent request load.
let sessionCertRefreshInflight: Promise<CertCache> | null = null;

// Rate-limit refreshes triggered by an unknown `kid` so a flood of
// requests with malicious / random kids can't drive unbounded refetches.
// Honest kid rotations are very infrequent (Firebase rotates daily-ish);
// 60s between unknown-kid refresh attempts is plenty.
const UNKNOWN_KID_REFRESH_MIN_INTERVAL_MS = 60 * 1000;
let lastUnknownKidRefreshAt = 0;

// Default cert-cache TTL in ms when the server's `Cache-Control: max-age`
// header is missing or unparseable. Matches the typical Firebase
// session-cookie cert rotation cadence (multiple hours).
const SESSION_CERT_DEFAULT_TTL_MS = 60 * 60 * 1000; // 1h

async function fetchSessionCookieCerts(): Promise<CertCache> {
    const res = await fetch(SESSION_COOKIE_CERTS_URL, {
        // Vercel/Cloud Run will otherwise cache via Next.js's data cache,
        // which conflicts with the in-process expiry tracking below.
        cache: 'no-store',
    });
    if (!res.ok) {
        throw new Error(`Failed to fetch Firebase session-cookie certs: ${res.status}`);
    }

    const cacheControl = res.headers.get('cache-control') || '';
    const maxAgeMatch = cacheControl.match(/max-age=(\d+)/);
    const maxAgeMs = maxAgeMatch
        ? Number(maxAgeMatch[1]) * 1000
        : SESSION_CERT_DEFAULT_TTL_MS;

    const certs = (await res.json()) as Record<string, string>;
    return {
        expiresAt: Date.now() + maxAgeMs,
        certs,
    };
}

/**
 * Single-flight wrapper: if a fetch is already in flight, the second
 * caller awaits the same promise. Updates the shared cache + clears the
 * in-flight slot when done.
 */
async function refreshSessionCookieCerts(): Promise<CertCache> {
    if (sessionCertRefreshInflight) return sessionCertRefreshInflight;

    sessionCertRefreshInflight = fetchSessionCookieCerts()
        .then((next) => {
            sessionCertCache = next;
            return next;
        })
        .finally(() => {
            sessionCertRefreshInflight = null;
        });

    return sessionCertRefreshInflight;
}

async function getSessionCookiePemForKid(kid: string): Promise<string> {
    if (!sessionCertCache || Date.now() > sessionCertCache.expiresAt) {
        await refreshSessionCookieCerts();
    }

    let pem = sessionCertCache!.certs[kid];
    if (!pem) {
        // kid may have rotated since our cache was populated. Refresh —
        // but rate-limit so a flood of requests with bogus kids can't
        // hammer the endpoint.
        const now = Date.now();
        if (now - lastUnknownKidRefreshAt > UNKNOWN_KID_REFRESH_MIN_INTERVAL_MS) {
            lastUnknownKidRefreshAt = now;
            await refreshSessionCookieCerts();
            pem = sessionCertCache!.certs[kid];
        }
    }
    if (!pem) {
        throw new Error(`No Firebase session-cookie cert found for kid ${kid}`);
    }
    return pem;
}

// Imported-key cache: `importX509` does non-trivial cryptographic
// parsing of the PEM, so we memoize the result by PEM string. The cert
// cache TTL bounds the lifetime of any single entry (a cert that ages
// out of the cert cache will also drop out of this cache the next time
// the underlying PEM changes).
const importedKeyCache = new Map<string, KeyLike | Uint8Array>();

/**
 * Key resolver for session cookies — looks up the PEM cert for the JWT's
 * `kid`, imports it, and returns the public key for verification.
 *
 * Shape matches the `getKey` callback `jwtVerify` accepts as its second
 * argument when the JWKS is non-standard.
 */
async function sessionCookieKeyResolver(
    header: JWSHeaderParameters,
    _input: FlattenedJWSInput,
): Promise<KeyLike | Uint8Array> {
    if (!header.kid) {
        throw new Error('Session cookie JWT is missing kid header');
    }
    if (!header.alg) {
        throw new Error('Session cookie JWT is missing alg header');
    }
    const pem = await getSessionCookiePemForKid(header.kid);

    const cached = importedKeyCache.get(pem);
    if (cached) return cached;

    const key = await importX509(pem, header.alg);
    importedKeyCache.set(pem, key);
    return key;
}

// =============================================================================
// Shared claim normalization
// =============================================================================

/**
 * Project a raw Firebase JWT payload into the `VerifiedSession` shape used
 * across the codebase. Mirrors the Firebase Admin SDK's `DecodedIdToken`
 * conveniences:
 *
 *   - `uid` is sourced from `sub` (standard JWT) or `user_id` (Firebase's
 *     legacy field — both are present in current Firebase JWTs).
 *   - `phone_number` is hoisted from the `firebase.identities.phone[0]`
 *     nested location to a top-level property, matching what callers expect.
 *
 * Custom claims (`currentOrg`, `orgs`, etc.) flow through as-is because
 * Firebase emits them at the top level of the JWT payload.
 */
function toVerifiedSession(payload: JWTPayload): VerifiedSession {
    const uid =
        (typeof payload.sub === 'string' ? payload.sub : undefined) ||
        (typeof payload.user_id === 'string' ? payload.user_id : undefined);
    if (!uid) {
        throw new Error('Firebase JWT is missing uid (sub/user_id)');
    }

    // Hoist phone_number from `firebase.identities.phone[0]` if not already
    // a top-level claim. Firebase Admin SDK does this internally;
    // mirror it here so caller code stays unchanged.
    let phoneNumber: string | undefined;
    if (typeof payload.phone_number === 'string') {
        phoneNumber = payload.phone_number;
    } else {
        const firebase = payload.firebase as
            | { identities?: { phone?: string[] } }
            | undefined;
        const phone = firebase?.identities?.phone?.[0];
        if (typeof phone === 'string') phoneNumber = phone;
    }

    const session: VerifiedSession = { ...payload, uid };
    if (phoneNumber !== undefined) {
        session.phone_number = phoneNumber;
    }
    return session;
}

// =============================================================================
// Token verification — production path (real signatures) + emulator path
// =============================================================================

const idTokenJwks = createRemoteJWKSet(ID_TOKEN_JWKS_URL);

async function verifyIdToken(token: string): Promise<VerifiedSession> {
    const projectId = getProjectId();
    const { payload } = await jwtVerify(token, idTokenJwks, {
        issuer: idTokenIssuer(projectId),
        audience: projectId,
        algorithms: ['RS256'],
    });
    return toVerifiedSession(payload);
}

async function verifySessionCookieJwt(cookie: string): Promise<VerifiedSession> {
    const projectId = getProjectId();
    const { payload } = await jwtVerify(cookie, sessionCookieKeyResolver, {
        issuer: sessionCookieIssuer(projectId),
        audience: projectId,
        algorithms: ['RS256'],
    });
    return toVerifiedSession(payload);
}

/**
 * Emulator-mode verifier: decodes the JWT without signature validation
 * (the emulator signs with a dummy key) but still enforces structural
 * claim validation — issuer, audience, expiry. This is the same posture
 * the Firebase Admin SDK takes against the emulator.
 *
 * Accepts either an ID token (`securetoken.google.com/...` issuer) or a
 * session cookie (`session.firebase.google.com/...` issuer); rejects
 * anything else as malformed.
 */
async function decodeForEmulator(token: string): Promise<VerifiedSession> {
    const projectId = getProjectId();
    const payload = decodeJwt(token);

    if (typeof payload.aud !== 'string' || payload.aud !== projectId) {
        throw new Error('Emulator JWT audience mismatch');
    }

    const expectedIssuers = [idTokenIssuer(projectId), sessionCookieIssuer(projectId)];
    if (typeof payload.iss !== 'string' || !expectedIssuers.includes(payload.iss)) {
        throw new Error('Emulator JWT issuer mismatch');
    }

    if (typeof payload.exp !== 'number' || payload.exp * 1000 < Date.now()) {
        throw new Error('Emulator JWT expired');
    }

    return toVerifiedSession(payload);
}

// =============================================================================
// SessionVerifier implementation
// =============================================================================

const joseSessionVerifier: SessionVerifier = {
    async verifySessionCookie(cookie: string): Promise<VerifiedSession> {
        if (isUsingEmulator()) return decodeForEmulator(cookie);
        return verifySessionCookieJwt(cookie);
    },

    async verifyToken(token: string): Promise<VerifiedSession> {
        if (isUsingEmulator()) return decodeForEmulator(token);

        // Try ID token first (hotter path). On failure, fall back to
        // session-cookie verification. Mirrors core-api's pattern so
        // the same bearer-credential value works in both backends.
        try {
            return await verifyIdToken(token);
        } catch (idTokenErr) {
            try {
                return await verifySessionCookieJwt(token);
            } catch (sessionCookieErr) {
                // Both failed. Surface the session-cookie error (the
                // last attempted path); the ID-token attempt's failure
                // detail is rarely actionable for the caller.
                void idTokenErr;
                throw sessionCookieErr;
            }
        }
    },
};

/**
 * Active SessionVerifier. Swappable for tests via module-level override
 * (vi.mock) or for Phase 2 generic-OIDC swap-out.
 */
export const sessionVerifier: SessionVerifier = joseSessionVerifier;

/**
 * Convenience function — the single entry point Server Components should
 * use for session verification. Throws on invalid/expired/tampered
 * sessions; the caller is responsible for catching and redirecting.
 */
export async function verifySessionCookie(cookie: string): Promise<VerifiedSession> {
    return sessionVerifier.verifySessionCookie(cookie);
}
