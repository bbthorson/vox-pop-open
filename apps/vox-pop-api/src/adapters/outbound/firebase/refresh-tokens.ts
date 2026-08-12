import { createHash, randomBytes } from 'node:crypto';
import {
    REFRESH_GRACE_WINDOW_SECONDS,
    REFRESH_TOKEN_PREFIX,
    refreshTtlSecondsFor,
    type SessionAudience,
    type SessionClient,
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
 * This storage shape was shared with `otp-sessions.ts`, which held the opaque
 * `vps_` browser token until credential-collapse phase 4 deleted it. The two
 * differed in kind, and the distinction is worth keeping in view now that only
 * one survives: a `vps_` token **authenticated requests**, a `vpr_` token only
 * buys a new session JWT and is never accepted as an API credential. That is
 * why the 30 days `vps_` carried could move here without moving the risk with
 * it — a stolen refresh token can be spent once before its family is burned.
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
 * `web_refresh_tokens/{sha256(token)}` → `{ uid, familyId, audience, createdAt,
 * expiresAt, consumedAt }`.
 *
 * The document ID is the digest, never the token: a Firestore export or a
 * console screenshot then leaks nothing usable. Consumed documents are kept
 * (not deleted) until they expire — they are precisely the evidence reuse
 * detection runs on.
 *
 * ## `audience` is stored, and it is a privilege boundary
 *
 * A refresh token buys an access token, so whatever decides *which* access
 * token has to survive the round trip — and the client presenting the refresh
 * token is the last thing that should get a say. Storing the audience on the
 * record means a responder's refresh mints a responder access token because the
 * server said so at login, not because the caller asked nicely. A rotation
 * carries it into the successor unchanged, so a family's privilege is fixed for
 * its whole life.
 *
 * A record missing the field is treated as invalid rather than defaulted — see
 * `readAudience`.
 *
 * Note that only tiers with `refreshTtlSeconds` set ever reach this module at
 * all. Responders have none, so in practice every family here is a creator one;
 * the audience is still stored because "every family is currently X" is not a
 * reason to stop recording X.
 *
 * ## `ttlSeconds` is stored too, and for a different reason
 *
 * The audience is stored so a rotation cannot be talked into a higher privilege
 * than the login granted. The TTL is stored so a rotation cannot silently
 * *shorten* the family: apps/mobile's families live 30 days idle (native client
 * parity with the `vps_` token it replaced) while apps/web's live 5, and that
 * difference is a property of the client that opened the family. Re-deriving it
 * at rotation time would need the rotating caller to say which client it is —
 * which is exactly the thing a client should not get a vote on. Reading it back
 * off the record means the length is fixed at login, like the audience.
 */

const COLLECTION = 'web_refresh_tokens';

const GRACE_MS = REFRESH_GRACE_WINDOW_SECONDS * 1000;

/**
 * TTL in ms for a new family of this audience and client.
 *
 * Throws for an audience whose policy is `refreshTtlSeconds: null` — responders
 * today. That is not defensive noise: it means "this tier has no renewal" is
 * enforced at the store rather than merely observed by the issuer, so a future
 * caller cannot quietly create a refresh family for a tier that is supposed to
 * expire and stop.
 */
function ttlSecondsForNewFamily(audience: SessionAudience, client: SessionClient): number {
    const ttl = refreshTtlSecondsFor(audience, client);
    if (ttl === null) {
        throw new Error(`Audience "${audience}" has no refresh tier — nothing to store`);
    }
    return ttl;
}

/**
 * Read a stored audience back, or `null` if the record does not carry a valid
 * one.
 *
 * Deliberately **not** defaulted. An earlier draft fell back to `creator` to
 * cover records written before the field existed, on the reasoning that it is
 * the narrower tier. Defaulting a privilege level is a bad habit to build even
 * when the default is the safe one — and it is unnecessary here, because a
 * record without an audience predates this code and the right answer for it is
 * "log in again", which is what `null` produces (`readDoc` → `unknown` →
 * `/login`). Cheap, since sessions are disposable at this stage.
 */
function readAudience(value: unknown): SessionAudience | null {
    if (value === 'creator' || value === 'responder') return value;
    return null;
}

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
    /** The audience this family mints access tokens for. */
    audience: SessionAudience;
}

interface RefreshTokenDoc {
    uid?: unknown;
    familyId?: unknown;
    audience?: unknown;
    ttlSeconds?: unknown;
    expiresAt?: { toMillis?: () => number };
    consumedAt?: { toMillis?: () => number } | null;
}

/**
 * Read the family's stored lifetime back, or `null` if it carries none.
 *
 * Not defaulted, for the same reason `readAudience` is not: a record written
 * before this field existed cannot have its length guessed, and the safe guess
 * (the shorter, browser value) would quietly shorten every mobile session at
 * its first rotation — a bug that looks like "the app logs me out sometimes"
 * and points nowhere near this file. `null` sends the holder back through
 * login, which is cheap and obvious.
 */
function readTtlSeconds(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function readDoc(data: RefreshTokenDoc | undefined): {
    uid: string;
    familyId: string;
    audience: SessionAudience;
    ttlSeconds: number;
    expiresAtMs: number;
    consumedAtMs: number | null;
} | null {
    if (!data) return null;
    const { uid, familyId } = data;
    if (typeof uid !== 'string' || !uid) return null;
    if (typeof familyId !== 'string' || !familyId) return null;

    const expiresAtMs = data.expiresAt?.toMillis?.();
    if (typeof expiresAtMs !== 'number') return null;

    const audience = readAudience(data.audience);
    if (!audience) return null;

    const ttlSeconds = readTtlSeconds(data.ttlSeconds);
    if (ttlSeconds === null) return null;

    const consumedAtMs = data.consumedAt?.toMillis?.() ?? null;
    return { uid, familyId, audience, ttlSeconds, expiresAtMs, consumedAtMs: consumedAtMs ?? null };
}

/**
 * Start a new refresh family — a login.
 *
 * `audience` is required and sits second, matching `RefreshTokenStore.create`
 * in `lib/identity/ports.ts`. It was briefly optional-and-last, which let the
 * port binding pass the audience straight into `familyId` — every login silently
 * joining a family literally named "creator". Required-and-second makes that
 * mistake a type error instead of a data bug.
 *
 * `client` decides how long the family survives idle: 5 days for a browser, 30
 * for a native app. See `NATIVE_REFRESH_TOKEN_TTL_SECONDS`. The chosen length
 * is written onto the record so every rotation inherits it — a client never
 * gets to restate it.
 *
 * It no longer takes a `familyId`. Continuing a family is `rotateRefreshToken`'s
 * job and only its job; the parameter existed so a caller *could* extend one,
 * which is precisely the capability that should not be reachable from outside
 * the rotation transaction.
 */
export async function createRefreshToken(
    uid: string,
    audience: SessionAudience,
    client: SessionClient = 'browser',
): Promise<IssuedRefreshToken> {
    const token = generateToken();
    const ttlSeconds = ttlSecondsForNewFamily(audience, client);
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    const family = randomBytes(16).toString('hex');

    await getAdminDb().collection(COLLECTION).doc(hashToken(token)).set({
        uid,
        familyId: family,
        audience,
        ttlSeconds,
        createdAt: new Date(),
        // Named `expiresAt` to match the Firestore TTL-policy convention used
        // by `idempotency_keys`. The explicit expiry check
        // in `rotateRefreshToken` means a lagging sweep (Firestore TTL deletes
        // are best-effort, up to 24h late) can never extend a token's life.
        expiresAt,
        consumedAt: null,
    });

    return { token, expiresAt, familyId: family, audience };
}

export type RotateResult =
    | { ok: true; uid: string; audience: SessionAudience; next: IssuedRefreshToken }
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
        // The successor inherits the family's audience AND its lifetime — never
        // a default, and never anything the caller supplied. See the module
        // note. Inheriting the TTL is what keeps a mobile family sliding by 30
        // days per use rather than collapsing to the browser's 5 the first time
        // it renews.
        const nextExpiresAt = new Date(now + record.ttlSeconds * 1000);
        tx.set(db.collection(COLLECTION).doc(hashToken(nextToken)), {
            uid: record.uid,
            familyId: record.familyId,
            audience: record.audience,
            ttlSeconds: record.ttlSeconds,
            createdAt: new Date(now),
            expiresAt: nextExpiresAt,
            consumedAt: null,
        });

        return {
            ok: true as const,
            uid: record.uid,
            audience: record.audience,
            next: {
                token: nextToken,
                expiresAt: nextExpiresAt,
                familyId: record.familyId,
                audience: record.audience,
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
 * not actually end the session.
 *
 * This is now the *only* server-side revocation in the system. The access token
 * is a JWT verified offline, so nothing can be revoked by presenting one; what
 * ends a session is killing the family that keeps minting them, after which the
 * access token's TTL is the longest anything survives.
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
