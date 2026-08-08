import { createHash, randomBytes } from 'node:crypto';
import {
    REFRESH_GRACE_WINDOW_SECONDS,
    REFRESH_TOKEN_PREFIX,
    REFRESH_TOKEN_TTL_SECONDS,
} from '@vox-pop/shared';
import { getAdminDb } from '../../../lib/firebase-admin.js';
import { logger } from '../../../lib/logger.js';

/**
 * Refresh tokens for apps/web creator sessions.
 *
 * ## Why a second credential at all
 *
 * The session JWT (`lib/auth/session-jwt.ts`) is verified offline, so nothing
 * consults a revocation list when it is presented — its 15-minute TTL *is* its
 * revocation window. That is only acceptable if something longer-lived can mint
 * replacements, and that something has to be checkable server-side. Hence this:
 * opaque, stored, revocable, and never accepted as an API credential.
 *
 * The split mirrors `otp-sessions.ts` (opaque `vps_` browser tokens) in
 * storage, and differs from it in kind: a `vps_` token authenticates requests,
 * a `vpr_` token only buys a new session JWT. Keeping the prefixes distinct is
 * what stops one from being mistaken for the other by a future verifier.
 *
 * ## Rotation and reuse detection
 *
 * Every redemption spends the presented token and issues a successor in the
 * same **family**. A family is one login: it starts at sign-in and ends at
 * sign-out, expiry, or theft.
 *
 * Spending them means a stolen token is detectable. If a token that has already
 * been consumed is presented again, either the attacker is using a copy the
 * legitimate client already spent, or the client is replaying one the attacker
 * spent — we cannot tell which, and in both cases the family is compromised. So
 * the whole family dies and both parties have to re-authenticate. This is the
 * OAuth 2.1 refresh-token-rotation recommendation, and the reason rotation
 * without reuse detection is barely better than no rotation at all.
 *
 * The exception is {@link REFRESH_GRACE_WINDOW_SECONDS} — see below.
 *
 * ## Storage
 *
 * `web_refresh_tokens/{sha256(token)}` → `{ uid, familyId, createdAt,
 * expiresAt, consumedAt }`.
 *
 * The document ID is the digest, never the token, for the same reason
 * `otp_sessions` does it: a Firestore export or a console screenshot then
 * leaks nothing usable. Consumed documents are kept (not deleted) until they
 * expire — they are precisely the evidence reuse detection runs on.
 */

const COLLECTION = 'web_refresh_tokens';

const TTL_MS = REFRESH_TOKEN_TTL_SECONDS * 1000;
const GRACE_MS = REFRESH_GRACE_WINDOW_SECONDS * 1000;

/** True when `token` has this module's shape. Cheap; no I/O. */
export function isRefreshToken(token: string): boolean {
    return token.startsWith(REFRESH_TOKEN_PREFIX);
}

function hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
}

/** 32 random bytes — 256 bits, so neither the token nor its digest is enumerable. */
function generateToken(): string {
    return `${REFRESH_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
}

export interface IssuedRefreshToken {
    token: string;
    expiresAt: Date;
    familyId: string;
}

interface RefreshTokenDoc {
    uid?: unknown;
    familyId?: unknown;
    expiresAt?: { toMillis?: () => number };
    consumedAt?: { toMillis?: () => number } | null;
}

function readDoc(data: RefreshTokenDoc | undefined): {
    uid: string;
    familyId: string;
    expiresAtMs: number;
    consumedAtMs: number | null;
} | null {
    if (!data) return null;
    const { uid, familyId } = data;
    if (typeof uid !== 'string' || !uid) return null;
    if (typeof familyId !== 'string' || !familyId) return null;

    const expiresAtMs = data.expiresAt?.toMillis?.();
    if (typeof expiresAtMs !== 'number') return null;

    const consumedAtMs = data.consumedAt?.toMillis?.() ?? null;
    return { uid, familyId, expiresAtMs, consumedAtMs: consumedAtMs ?? null };
}

/**
 * Mint the first refresh token of a new family (login), or a sibling in an
 * existing one (rotation).
 *
 * Omitting `familyId` starts a family, which is what makes "sign in again"
 * recover cleanly from a revoked one.
 */
export async function createRefreshToken(
    uid: string,
    familyId?: string,
): Promise<IssuedRefreshToken> {
    const token = generateToken();
    const expiresAt = new Date(Date.now() + TTL_MS);
    const family = familyId ?? randomBytes(16).toString('hex');

    await getAdminDb().collection(COLLECTION).doc(hashToken(token)).set({
        uid,
        familyId: family,
        createdAt: new Date(),
        // Named `expiresAt` to match the Firestore TTL-policy convention used
        // by `otp_sessions` and `idempotency_keys`. The explicit expiry check
        // in `rotateRefreshToken` means a lagging sweep (Firestore TTL deletes
        // are best-effort, up to 24h late) can never extend a token's life.
        expiresAt,
        consumedAt: null,
    });

    return { token, expiresAt, familyId: family };
}

export type RotateResult =
    | { ok: true; uid: string; next: IssuedRefreshToken }
    /**
     * `unknown` — never issued, or already swept. `expired` — past its TTL.
     * `reused` — presented after being spent, outside the grace window; the
     * family has been revoked. All three mean "send the user to /login", but
     * they are kept distinct because only `reused` is a security event worth
     * alerting on.
     */
    | { ok: false; reason: 'unknown' | 'expired' | 'reused' };

/**
 * Spend `token` and return its successor.
 *
 * The read-check-write runs in a Firestore transaction. Without one, two
 * concurrent redemptions could both read `consumedAt: null`, both succeed, and
 * leave two live successors in the family — which defeats the entire point of
 * rotation, since a stolen token would then never collide with the honest one.
 *
 * ## The grace window
 *
 * A token consumed less than {@link REFRESH_GRACE_WINDOW_SECONDS} ago mints
 * another sibling instead of tripping reuse detection. This is not a weakening
 * of the scheme so much as an acknowledgement that honest clients race: a
 * browser prefetch fires alongside the navigation that triggered it, a user
 * double-clicks, a retry lands after a slow response already committed. Without
 * the window those log the user out — a self-inflicted denial of service that,
 * in practice, is what pushes teams to abandon rotation altogether.
 */
export async function rotateRefreshToken(token: string): Promise<RotateResult> {
    if (!isRefreshToken(token)) return { ok: false, reason: 'unknown' };

    const db = getAdminDb();
    const ref = db.collection(COLLECTION).doc(hashToken(token));

    const outcome = await db.runTransaction(async (tx): Promise<RotateResult | { compromisedFamily: string }> => {
        const snap = await tx.get(ref);
        if (!snap.exists) return { ok: false, reason: 'unknown' as const };

        const record = readDoc(snap.data() as RefreshTokenDoc | undefined);
        if (!record) return { ok: false, reason: 'unknown' as const };

        const now = Date.now();
        if (record.expiresAtMs <= now) return { ok: false, reason: 'expired' as const };

        if (record.consumedAtMs !== null && now - record.consumedAtMs > GRACE_MS) {
            // Outside the grace window: this is replay. Signal the caller to
            // burn the family — done outside the transaction because it is a
            // multi-document query, and because the decision is already final.
            return { compromisedFamily: record.familyId };
        }

        // Mark spent. Within the grace window this is a no-op rewrite of an
        // existing timestamp, which is intentional: the window is measured from
        // the FIRST consumption, so a stream of racing retries cannot walk it
        // forward indefinitely.
        if (record.consumedAtMs === null) {
            tx.update(ref, { consumedAt: new Date(now) });
        }

        const nextToken = generateToken();
        const nextExpiresAt = new Date(now + TTL_MS);
        tx.set(db.collection(COLLECTION).doc(hashToken(nextToken)), {
            uid: record.uid,
            familyId: record.familyId,
            createdAt: new Date(now),
            expiresAt: nextExpiresAt,
            consumedAt: null,
        });

        return {
            ok: true as const,
            uid: record.uid,
            next: {
                token: nextToken,
                expiresAt: nextExpiresAt,
                familyId: record.familyId,
            },
        };
    });

    if ('compromisedFamily' in outcome) {
        logger.warn(
            { familyId: outcome.compromisedFamily },
            '[auth] refresh-token reuse detected — revoking the whole family',
        );
        await revokeRefreshFamily(outcome.compromisedFamily);
        return { ok: false, reason: 'reused' };
    }

    return outcome;
}

/**
 * Delete every token in a family — sign-out, or reuse detection.
 *
 * Batched because a long-lived session accumulates one document per rotation
 * (roughly one per 15 minutes of active use), so a family is realistically
 * dozens of documents, not two.
 */
export async function revokeRefreshFamily(familyId: string): Promise<void> {
    const db = getAdminDb();
    const snap = await db.collection(COLLECTION).where('familyId', '==', familyId).get();
    if (snap.empty) return;

    // Firestore caps a batch at 500 writes.
    const CHUNK = 400;
    for (let i = 0; i < snap.docs.length; i += CHUNK) {
        const batch = db.batch();
        for (const doc of snap.docs.slice(i, i + CHUNK)) batch.delete(doc.ref);
        await batch.commit();
    }
}

/**
 * Sign-out: revoke the family the presented token belongs to.
 *
 * Deliberately the whole family, not just this token. Revoking one link in a
 * rotation chain leaves its already-issued successor live, so "sign out" would
 * not actually end the session — the same not-really-sign-out bug that
 * `revokeOtpSession` went uncalled for.
 *
 * Idempotent, and silent on an unknown token: sign-out must never fail in a way
 * that strands a user signed in.
 */
export async function revokeRefreshTokenFamily(token: string): Promise<void> {
    if (!isRefreshToken(token)) return;

    const snap = await getAdminDb().collection(COLLECTION).doc(hashToken(token)).get();
    if (!snap.exists) return;

    const record = readDoc(snap.data() as RefreshTokenDoc | undefined);
    if (!record) return;

    await revokeRefreshFamily(record.familyId);
}
