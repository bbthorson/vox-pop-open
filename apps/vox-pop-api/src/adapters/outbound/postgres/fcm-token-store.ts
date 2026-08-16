import { getSql } from '../../../lib/neon.js';

/**
 * Per-user FCM device-token registry — Postgres `fcm_tokens`.
 *
 * The Postgres half of `adapters/outbound/firebase/fcm-token-store.ts`
 * (`specs/future/cloudflare-migration.md` § 6, Wave 1). Same three exported
 * functions, same signatures; `adapters/outbound/bindings.ts` picks between
 * them.
 *
 * Firestore stored `users/{uid}/private_data/fcm` as `{ tokens: string[] }` and
 * mutated it with `arrayUnion` / `arrayRemove`. Here it is a row per (uid,
 * token), which is what § 5 means by "fixes arrayUnion/arrayRemove at the same
 * time" — the array was only ever a set, and a set with a composite primary key
 * is a set the database enforces.
 *
 * **The idempotence is the contract, and it survives.** Registering a token
 * twice was a no-op and removing an absent one did not error; `ON CONFLICT DO
 * NOTHING` and a `DELETE` that matches nothing preserve both exactly. That
 * matters because the caller — `notifications.ts` — treats both as fire-and-
 * forget and has no error path to take if they started throwing.
 */

export async function registerFcmToken(uid: string, token: string): Promise<void> {
    await getSql()`
        INSERT INTO fcm_tokens (uid, token)
        VALUES (${uid}, ${token})
        ON CONFLICT (uid, token) DO NOTHING
    `;
}

export async function disableFcmToken(uid: string, token: string): Promise<void> {
    await getSql()`
        DELETE FROM fcm_tokens
        WHERE uid = ${uid} AND token = ${token}
    `;
}

/**
 * Is `token` currently registered for `uid`?
 *
 * Scoped by `uid` as well as `token`, exactly as the Firestore version was by
 * living under the user's document. The browser calls this to decide whether to
 * show notifications as enabled, and answering "yes" because *somebody* has
 * that token would be both wrong and a small information leak.
 */
export async function isFcmTokenRegistered(uid: string, token: string): Promise<boolean> {
    const rows = await getSql()`
        SELECT 1 FROM fcm_tokens
        WHERE uid = ${uid} AND token = ${token}
    `;
    return rows.length > 0;
}
