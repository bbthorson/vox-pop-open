import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { getAdminDb } from '../../../lib/firebase-admin.js';

/**
 * Opaque bearer sessions for the phone-OTP responders on apps/public.
 *
 * ## Why this exists instead of a Firebase custom token
 *
 * `POST /auth/otp/verify` used to answer with `createCustomToken(uid)` and the
 * browser sent that straight back as `Authorization: Bearer`. A custom token is
 * not an ID token, so `verifyIdToken` rejected it — and the fix shipped
 * alongside it was a `session-verifier` fallback that base64-decoded the JWT
 * payload and trusted whatever `uid` it found, **without checking the
 * signature**. That made every authenticated BFF endpoint forgeable by anyone
 * who could write `{"uid":"<victim>"}`.
 *
 * Firebase custom tokens are designed to be exchanged for an ID token by the
 * client SDK (as the AT Protocol sign-in flow correctly does). apps/public
 * deliberately ships no Firebase SDK, so it has nothing to exchange with. Since
 * the token is only ever presented back to the BFF that issued it, it does not
 * need to be a JWT at all: a random opaque string plus a server-side record is
 * simpler, actually verifiable, and revocable.
 *
 * Secondary benefit: `createCustomToken` needs the runtime service account to
 * hold `iam.serviceAccounts.signBlob`, an ops precondition this path no longer
 * depends on.
 *
 * ## Storage
 *
 * `otp_sessions/{sha256(token)}` → `{ uid, createdAt, expiresAt }`.
 *
 * The document ID is the token's SHA-256, never the token itself — a Firestore
 * export or a console screenshot then leaks no usable credential, the same
 * reason password digests exist. The lookup is a single point read on a
 * 64-hex-char key.
 */

const COLLECTION = 'otp_sessions';

/**
 * 30 days. Responders come back to a creator's page days or weeks later and
 * should not have to re-verify by SMS every time (each round trip costs a real
 * Twilio message and is the single most abandonment-prone step in the reply
 * flow). Shorter than a password session would justify, because the credential
 * is held in `localStorage` on a shared-device-prone surface.
 */
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Prefix on every issued token. Purely a routing hint: `sessionVerifier` uses it
 * to send opaque tokens straight to Firestore instead of paying two failed
 * Firebase verifications first, and it makes the credential identifiable in a
 * log or a bug report.
 */
export const OTP_SESSION_TOKEN_PREFIX = 'vps_';

/** True when `token` has this module's shape. Cheap; no I/O. */
export function isOtpSessionToken(token: string): boolean {
    return token.startsWith(OTP_SESSION_TOKEN_PREFIX);
}

function hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
}

export interface OtpSession {
    token: string;
    expiresAt: Date;
}

/**
 * Mint a session for `uid` and persist its digest.
 *
 * 32 random bytes — 256 bits of entropy, so the token is not guessable and the
 * digest is not enumerable.
 */
export async function createOtpSession(uid: string): Promise<OtpSession> {
    const token = `${OTP_SESSION_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

    await getAdminDb()
        .collection(COLLECTION)
        .doc(hashToken(token))
        .set({
            uid,
            createdAt: new Date(),
            // Named `expiresAt` to match the Firestore TTL policy convention
            // used by `idempotency_keys` — the sweep is configured on the
            // collection, and `resolveOtpSession`'s explicit check means a
            // lagging sweep (Firestore's TTL deletes are best-effort, up to 24h
            // late) can never extend a session past its stated life.
            //
            // Plain `Date`s: the SDK stores them as Timestamps and reads them
            // back as Timestamps, so nothing here needs the `admin.firestore`
            // statics.
            expiresAt,
        });

    return { token, expiresAt };
}

/**
 * Resolve a presented token to its uid, or `null` if it is unknown or expired.
 *
 * The digest comparison is constant-time. It is belt-and-braces here (the
 * document ID lookup already did the matching, and the attacker controls the
 * input rather than observing the compare), but it costs nothing and keeps the
 * "never compare secrets with `===`" habit intact for whoever edits this next.
 */
export async function resolveOtpSession(token: string): Promise<{ uid: string } | null> {
    if (!isOtpSessionToken(token)) return null;

    const digest = hashToken(token);
    const snap = await getAdminDb().collection(COLLECTION).doc(digest).get();
    if (!snap.exists) return null;

    const data = snap.data() as { uid?: unknown; expiresAt?: { toMillis?: () => number } } | undefined;
    const uid = data?.uid;
    if (typeof uid !== 'string' || !uid) return null;

    const expiresAtMs = data?.expiresAt?.toMillis?.();
    if (typeof expiresAtMs !== 'number' || expiresAtMs <= Date.now()) return null;

    const expected = Buffer.from(snap.id, 'utf8');
    const actual = Buffer.from(digest, 'utf8');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;

    return { uid };
}

/** Drop a session (sign-out). Idempotent — deleting a missing doc is a no-op. */
export async function revokeOtpSession(token: string): Promise<void> {
    if (!isOtpSessionToken(token)) return;
    await getAdminDb().collection(COLLECTION).doc(hashToken(token)).delete();
}
