import { getAdmin, getAdminDb } from '../../../lib/firebase-admin.js';
import type {
    IdempotencyClaim,
    IdempotencyKey,
    IdempotencyPolicy,
    IdempotencyStore,
} from '../../../lib/ports/idempotency.js';

/**
 * Firestore-wired `IdempotencyStore`.
 *
 * Storage path: `idempotency_keys/{uid}_{keyHash}`, holding `{status, response,
 * createdAt, completedAt, expiresAt}`. Extracted from `lib/idempotency.ts`
 * unchanged — same doc ids (so records written before the extraction still
 * resolve), same fields, same branch order.
 *
 * The claim is a `runTransaction` read-modify-write, which is what Firestore
 * offers. `specs/future/cloudflare-migration.md` § 5 notes Postgres does the
 * same job in one `INSERT … ON CONFLICT DO NOTHING RETURNING`; that difference
 * is the reason the port names the *claim* rather than a read and a write.
 *
 * Firestore's TTL policy on `expiresAt` is the garbage collector, not the
 * enforcement: it deletes lazily, so every expiry decision below is made from
 * `createdAt` against the clock, exactly as it was before the extraction.
 */

const COLLECTION = 'idempotency_keys';

/**
 * `uid` stays readable and the client's key is carried only as its digest —
 * the raw header never reaches storage, and the pairing keeps two callers
 * presenting the same key value strictly apart (the M5 fix, carried over from
 * core-api). This concatenation *is* the composite key Postgres would express
 * as `PRIMARY KEY (uid, key_hash)`.
 */
function keyRef(key: IdempotencyKey) {
    return getAdminDb().collection(COLLECTION).doc(`${key.uid}_${key.keyHash}`);
}

/** A fresh `processing` marker: claims the key and restarts the TTL. */
function processingMarker(ttlMs: number) {
    return {
        status: 'processing',
        createdAt: getAdmin().firestore.FieldValue.serverTimestamp(),
        expiresAt: getAdmin().firestore.Timestamp.fromMillis(Date.now() + ttlMs),
    };
}

/**
 * Age of a record in ms, or null if it has no readable `createdAt`.
 *
 * A record we cannot date is never *aged out* — neither expired nor stale — so
 * it keeps whatever its status says. That is deliberate: the only writer of
 * `createdAt` is `processingMarker`, and a `serverTimestamp()` sentinel reads
 * back as null inside the very transaction that wrote it, so "undatable" means
 * "just written", not "ancient".
 */
function ageMs(data: FirebaseFirestore.DocumentData | undefined): number | null {
    const createdMs = (data?.createdAt as { toMillis?: () => number } | undefined)?.toMillis?.();
    return createdMs ? Date.now() - createdMs : null;
}

export const firebaseIdempotencyStore: IdempotencyStore = {
    async claim(key: IdempotencyKey, policy: IdempotencyPolicy): Promise<IdempotencyClaim> {
        const db = getAdminDb();
        const docRef = keyRef(key);

        return db.runTransaction(async (t): Promise<IdempotencyClaim> => {
            const doc = await t.get(docRef);
            if (!doc.exists) {
                // First time we've seen the key — mark as processing.
                t.set(docRef, processingMarker(policy.ttlMs));
                return { outcome: 'claimed' };
            }

            const data = doc.data();
            const age = ageMs(data);

            // Past the TTL the record is as good as unseen. Overwrite it with a
            // fresh processing marker rather than reading its stale status.
            if (age !== null && age > policy.ttlMs) {
                t.set(docRef, processingMarker(policy.ttlMs));
                return { outcome: 'claimed' };
            }

            if (data?.status === 'processing') {
                // Orphaned claim (the holder crashed between claiming and
                // finishing, so `release` never ran). Take it over instead of
                // refusing every retry for the rest of the 24h TTL.
                if (age !== null && age > policy.processingTimeoutMs) {
                    t.set(docRef, processingMarker(policy.ttlMs));
                    return { outcome: 'claimed' };
                }
                return { outcome: 'in-progress' };
            }

            if (data?.status === 'completed') {
                return { outcome: 'replay', response: data.response };
            }

            // A live record with neither status — nothing to replay and nothing
            // holding the key. Let the caller proceed without re-marking it;
            // `complete`'s merge write will finish the record either way.
            return { outcome: 'claimed' };
        });
    },

    async complete(key: IdempotencyKey, response: unknown, policy: { ttlMs: number }): Promise<void> {
        await keyRef(key).set(
            {
                status: 'completed',
                response,
                completedAt: getAdmin().firestore.FieldValue.serverTimestamp(),
                expiresAt: getAdmin().firestore.Timestamp.fromMillis(Date.now() + policy.ttlMs),
            },
            { merge: true },
        );
    },

    async release(key: IdempotencyKey): Promise<void> {
        // Deleted outright rather than marked `failed`: the next claim then
        // sees no record and proceeds as a fresh request, with no extra status
        // for `claim` to keep in sync.
        await keyRef(key).delete();
    },
};
