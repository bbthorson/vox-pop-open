import { FieldValue } from 'firebase-admin/firestore';
import { timingSafeEqual } from 'node:crypto';
import { getAdminDb } from '../../../lib/firebase-admin.js';
import { logger } from '../../../lib/logger.js';

/**
 * Firestore storage for the three AT Proto OAuth stores, extracted from the
 * `system-atproto-{state,session,handoff}` route handlers so the inbound REST
 * layer holds no Firebase wiring (`docs/tech-debt.md` § Architecture Drift).
 *
 * One module rather than three: the collections are distinct, but they share
 * the doc-id constraints, the `createdAt` normalization, and the fail-closed
 * TTL rule, and they exist only to serve one flow.
 *
 * No service / port abstraction — same call as `fcm-token-store.ts`. These are
 * fixed-shape key-value documents with no domain behaviour beyond expiry and
 * single-use. If the OAuth storage grows real rules (multi-device sessions,
 * revocation lists), lift it into a proper service then.
 *
 * ## What lives here vs. in the routes
 *
 * Here: collection names, document shapes, TTLs, timestamp normalization, the
 * single-use transaction, and every eviction. These are storage concerns, and
 * the TTL/verifier rules are inseparable from the stored shape.
 *
 * In the routes: key/body validation, status codes, and error envelopes.
 *
 * ## Fail-closed on indeterminate age
 *
 * Every store here holds credential material — DPoP keypairs, PKCE verifiers,
 * session tokens. A document whose `createdAt` is missing or malformed has
 * unknown age, and unknown age is treated as expired rather than returned.
 * Both the state and handoff readers apply this.
 *
 * TTL is enforced on read, with no background sweep: expired entries can never
 * resolve a real OAuth flow, and the read-side eviction keeps them from
 * accumulating.
 */

const STATES_COLLECTION = 'atproto_oauth_states';
const SESSIONS_COLLECTION = 'atproto_oauth_sessions';
const HANDOFF_COLLECTION = 'atproto_handoff_codes';

/** 10 minutes — the window for one OAuth authorize→callback round trip. */
const STATE_TTL_MS = 10 * 60 * 1000;

/**
 * 2 minutes, matching the `maxAge: 120` on the web flow's equivalent cookie:
 * the window only has to cover a redirect and one app round trip.
 */
const HANDOFF_TTL_MS = 120_000;

/**
 * Narrow a stored `createdAt` to a Firestore Timestamp. Documents written
 * before the store moved off core-api may hold a raw number instead, so both
 * are accepted on read.
 */
function hasToMillis(value: unknown): value is { toMillis: () => unknown } {
    return (
        typeof value === 'object' &&
        value !== null &&
        'toMillis' in value &&
        typeof (value as { toMillis: unknown }).toMillis === 'function'
    );
}

/**
 * Read a stored timestamp as epoch millis. Returns null when absent or
 * malformed — callers treat that as expired (see the fail-closed note above).
 */
function timestampMillis(raw: unknown): number | null {
    if (typeof raw === 'number') return raw;
    if (hasToMillis(raw)) {
        const millis = raw.toMillis();
        return typeof millis === 'number' ? millis : null;
    }
    return null;
}

/**
 * Best-effort eviction of a document we have already decided is unusable. A
 * transient Firestore error here must not surface as a 500 for a read whose
 * answer is "not found" either way.
 */
async function evict(
    ref: FirebaseFirestore.DocumentReference,
    context: string,
    key: string,
): Promise<void> {
    try {
        await ref.delete();
    } catch (err) {
        logger.warn(
            { key, err: err instanceof Error ? err.message : String(err) },
            `${context} cleanup delete failed`,
        );
    }
}

// ---------------------------------------------------------------------------
// OAuth state store — `atproto_oauth_states`, doc id = the OAuth state token.
// Shape: { state: <NodeSavedState JSON>, createdAt: <Timestamp> }.
// ---------------------------------------------------------------------------

/**
 * Distinguishes the three not-found reasons so the route can keep returning
 * the distinct messages it always has. All three are a 404 to the caller.
 */
export type OAuthStateLookup =
    | { status: 'found'; state: unknown }
    | { status: 'missing' }
    | { status: 'expired' }
    | { status: 'invalid' };

/** Fetch a state value, evicting and reporting it if expired or unusable. */
export async function readOAuthState(key: string): Promise<OAuthStateLookup> {
    const ref = getAdminDb().collection(STATES_COLLECTION).doc(key);
    const doc = await ref.get();
    if (!doc.exists) return { status: 'missing' };

    const data = doc.data();
    if (!data) return { status: 'missing' };

    const createdAt = timestampMillis(data.createdAt);
    if (createdAt === null || Date.now() - createdAt > STATE_TTL_MS) {
        await evict(ref, 'atproto-state TTL', key);
        return { status: createdAt === null ? 'invalid' : 'expired' };
    }

    return { status: 'found', state: data.state };
}

/**
 * Store a state value, stamping `createdAt` for the TTL. The value is opaque:
 * its shape is owned by `@atproto/oauth-client-node` and may change with a
 * library upgrade, so it round-trips through JSON untouched.
 */
export async function writeOAuthState(key: string, state: unknown): Promise<void> {
    await getAdminDb().collection(STATES_COLLECTION).doc(key).set({
        state,
        createdAt: FieldValue.serverTimestamp(),
    });
}

/** Remove a state doc. Idempotent — Firestore `delete` on a missing doc is a no-op. */
export async function deleteOAuthState(key: string): Promise<void> {
    await getAdminDb().collection(STATES_COLLECTION).doc(key).delete();
}

// ---------------------------------------------------------------------------
// Session store — `atproto_oauth_sessions`, doc id = the user's AT Proto DID.
// Shape: { ciphertext: <string>, updatedAt: <Timestamp> }.
//
// No TTL: unlike the state store's 10-minute crypto material, DPoP sessions
// are long-lived and the OAuth client refreshes them on demand. The doc goes
// away when the user disconnects their identity.
//
// The ciphertext is opaque here by design. apps/web encrypts with
// `SESSION_ENCRYPTION_KEY` (AES-256-GCM) before writing, so this store never
// sees plaintext and never holds the key.
// ---------------------------------------------------------------------------

/**
 * Fetch a session ciphertext, or null if absent. A document that exists but
 * carries no usable ciphertext is corrupt or half-written; it is evicted here
 * rather than left as an orphan, because the client reads null as "not found"
 * and will never issue the DELETE that would clean it up.
 */
export async function readOAuthSession(key: string): Promise<string | null> {
    const ref = getAdminDb().collection(SESSIONS_COLLECTION).doc(key);
    const doc = await ref.get();
    if (!doc.exists) return null;

    const data = doc.data();
    if (!data || typeof data.ciphertext !== 'string') {
        await evict(ref, 'atproto-session corrupt-doc', key);
        return null;
    }

    return data.ciphertext;
}

/** Store a session ciphertext. */
export async function writeOAuthSession(key: string, ciphertext: string): Promise<void> {
    await getAdminDb().collection(SESSIONS_COLLECTION).doc(key).set({
        ciphertext,
        updatedAt: FieldValue.serverTimestamp(),
    });
}

/** Remove a session doc. Idempotent. */
export async function deleteOAuthSession(key: string): Promise<void> {
    await getAdminDb().collection(SESSIONS_COLLECTION).doc(key).delete();
}

// ---------------------------------------------------------------------------
// Mobile handoff store — `atproto_handoff_codes`, doc id = the one-time code.
// Shape: { uid, accessToken, accessExpiresAt, refreshToken, refreshExpiresAt,
//          verifier: <string>, createdAt: <Timestamp> }.
//
// The parked value was `customToken` until identity phase 4, then the opaque
// `vps_` bearer, and is now the session JWT pair — collapse phase 3c. See
// `system-atproto-handoff.ts`.
//
// `uid` rides along because the app needs it locally the moment it signs in (the
// onboarding flag table and the push registration are both keyed by uid) and
// `GET /users/me` answers with the PII-stripped `ProfileView`. It is not a
// secret — it is an opaque Firebase Auth id, useless without the credential
// stored beside it — and carrying it here costs one field against an extra
// authenticated round trip inside the login flow.
// ---------------------------------------------------------------------------

/**
 * Constant-time verifier comparison. The window is short and the entropy high
 * enough that a timing oracle is not a realistic attack here, but the correct
 * primitive costs one function and removes the question.
 *
 * `timingSafeEqual` throws on length mismatch, so compare lengths first — that
 * check is itself non-constant-time, which is fine: the verifier's length is
 * not the secret.
 */
function verifierMatches(stored: unknown, presented: string): boolean {
    if (typeof stored !== 'string') return false;
    const a = Buffer.from(stored, 'utf8');
    const b = Buffer.from(presented, 'utf8');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
}

export interface HandoffEntry {
    uid: string;
    /**
     * The session JWT pair — the whole credential set since collapse phase 3c.
     *
     * The opaque `vps_` `credential` field that used to sit beside these is
     * gone: apps/mobile presents the access token now, so parking a second
     * credential would mean minting a 30-day bearer nothing redeems.
     *
     * Required. An earlier draft made these optional so a mobile build
     * mid-rollout could park an entry an older reader still understood; with a
     * single user on the system that hedge buys nothing, and requiring them
     * means a half-written entry fails at the write rather than at redemption
     * two minutes later on a device.
     */
    accessToken: string;
    accessExpiresAt: string;
    refreshToken: string;
    refreshExpiresAt: string;
}

/** Park a session credential against a one-time code, stamping `createdAt` for the TTL. */
export async function writeHandoffCode(
    code: string,
    entry: HandoffEntry & { verifier: string },
): Promise<void> {
    await getAdminDb()
        .collection(HANDOFF_COLLECTION)
        .doc(code)
        .set({
            uid: entry.uid,
            verifier: entry.verifier,
            createdAt: FieldValue.serverTimestamp(),
            accessToken: entry.accessToken,
            accessExpiresAt: entry.accessExpiresAt,
            refreshToken: entry.refreshToken,
            refreshExpiresAt: entry.refreshExpiresAt,
        });
}

/**
 * Redeem a code, returning the credential exactly once. Null covers missing,
 * expired, already-consumed and wrong-verifier alike — the route collapses
 * them into one response so this can't become an oracle telling an attacker
 * whether a stolen code is still live.
 *
 * A transaction, not a read-then-delete: single-use is the whole security
 * property of this store, and two concurrent redemptions of the same code
 * would otherwise both observe the doc and both return the token.
 */
export async function consumeHandoffCode(
    code: string,
    verifier: string,
): Promise<HandoffEntry | null> {
    const db = getAdminDb();
    const ref = db.collection(HANDOFF_COLLECTION).doc(code);

    return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return null;

        const data = snap.data();
        if (!data) return null;

        const createdAt = timestampMillis(data.createdAt);
        if (createdAt === null || Date.now() - createdAt > HANDOFF_TTL_MS) {
            tx.delete(ref);
            return null;
        }

        if (!verifierMatches(data.verifier, verifier)) {
            // Deliberately NOT deleted. A mismatched verifier is the scheme-
            // hijack case — some other app intercepted the deep link and is
            // presenting the code without the secret. Burning the doc here
            // would let it deny the legitimate app its sign-in; leaving it
            // lets the real exchange still land inside the TTL.
            logger.warn({ code }, '[atproto-handoff] verifier mismatch on consume');
            return null;
        }

        tx.delete(ref);
        // All or nothing. A half-written document would hand the app a session
        // it cannot key its local state to, which fails later and less legibly
        // than failing here.
        const fields = [
            data.uid,
            data.accessToken,
            data.accessExpiresAt,
            data.refreshToken,
            data.refreshExpiresAt,
        ];
        if (!fields.every((f) => typeof f === 'string' && f)) return null;

        const [uid, accessToken, accessExpiresAt, refreshToken, refreshExpiresAt] =
            fields as string[];
        return { uid, accessToken, accessExpiresAt, refreshToken, refreshExpiresAt };
    });
}
