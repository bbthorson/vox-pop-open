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
 * Drop every push token for a uid, so nothing is pushed to a deactivated
 * account's devices. A device registers again on its next sign-in, which a
 * deactivated account cannot make.
 */
export async function deleteAllFcmTokens(uid: string): Promise<void> {
    await getSql()`DELETE FROM fcm_tokens WHERE uid = ${uid}`;
}

/**
 * Is `token` currently registered for `uid`?
 *
 * Scoped by `uid` as well as `token`, exactly as the Firestore version was by
 * living under the user's document. The browser calls this to decide whether to
 * show notifications as enabled, and answering "yes" because *somebody* has
 * that token would be both wrong and a small information leak.
 */
/**
 * Every device token registered for `uid`, for a multicast push.
 *
 * Added when `reply-notifications.ts` came behind the seam: it was reading the
 * Firestore `users/{uid}/private_data/fcm` document directly, so with
 * `DATABASE_URL` bound it saw none of the tokens `registerFcmToken` had written
 * here — push stopped silently, since "no tokens registered" is a normal state
 * that logs at debug and returns.
 *
 * Ordered so a multicast's token list is stable between calls. Nothing depends
 * on the order, but an unordered `SELECT` makes the stale-token pruning in the
 * caller harder to reason about, since it indexes responses positionally.
 */
export async function listFcmTokens(uid: string): Promise<string[]> {
    const rows = (await getSql()`
        SELECT token FROM fcm_tokens
        WHERE uid = ${uid}
        ORDER BY created_at, token
    `) as { token: string }[];
    return rows.map((r) => r.token);
}

export async function isFcmTokenRegistered(uid: string, token: string): Promise<boolean> {
    const rows = await getSql()`
        SELECT 1 FROM fcm_tokens
        WHERE uid = ${uid} AND token = ${token}
    `;
    return rows.length > 0;
}
