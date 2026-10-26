import { z } from 'zod';
import { BadgeResetRequestSchema } from 'shared/api-codecs';
import { getSql } from '../../../lib/neon.js';
import { parseRows, sqlNumber } from '../../../lib/sql-rows.js';

/** Inferred rather than hand-written so the enum can only be widened in one place. */
type BadgeType = z.infer<typeof BadgeResetRequestSchema>['type'];

/**
 * Notification-badge counters on `users` — the Postgres half of
 * `adapters/outbound/firebase/user-badge-counters.ts`.
 *
 * ## Wave 1 upserted. Wave 4 does not. This is that revisit.
 *
 * The Firestore version used `update()`, on the grounds that "a badge reset for
 * a uid with no `users/` doc is incoherent — the counter it would clear could
 * never have been incremented — so NOT_FOUND surfacing as a 500 is the honest
 * outcome rather than quietly creating a stub."
 *
 * That reasoning held because the Firestore document always existed by the time
 * anyone could authenticate: `user-identity-write.ts` created it at sign-up.
 * Between Wave 1 and Wave 4 it did not hold on this side — Postgres had the
 * counters but no writer for the row underneath them, so a user who signed up
 * mid-strangler had a Firestore document and no `users` row, and a strict
 * `UPDATE` matching zero rows would have turned every badge operation for them
 * into a failure. Both functions upserted for exactly that window, and both
 * headers said Wave 4 should revisit it.
 *
 * Wave 4 ported the writer, so the premise is true again — and
 * `0005_wave4_foreign_keys.sql` makes it *checkable* rather than merely
 * believed: `refresh_tokens.uid` and `fcm_tokens.uid` now reference this table,
 * so a uid that holds a session or a device token provably has a row here.
 *
 * With that in place the upsert stops being a safety net. It becomes the one
 * thing that can create a `users` row without going through the identity
 * writer — a profile-less row that reads back as a missing user everywhere else
 * and increments a badge nobody can see. Both functions are strict, and both
 * report a missing row rather than inventing one.
 *
 * The two callers absorb that differently, and both are correct:
 *
 *   - `resetBadgeCounter` runs behind `requireAuth` on `POST /badges/read`. A
 *     500 there is the honest answer and matches the pre-Wave-1 behaviour
 *     exactly.
 *   - `incrementUnreadReplyCount` runs inside `notifyNewReply`, which every
 *     caller wraps in try/catch and treats as fire-and-forget. A throw there
 *     costs one push notification and logs why — strictly better than
 *     incrementing a counter on a row the identity writer never created.
 */

/**
 * Raised when a badge operation names a uid with no `users` row.
 *
 * A distinct class rather than a bare `Error` so the reply-notification path
 * can tell "this recipient does not exist" from a connection failure — one is a
 * data-integrity bug worth alerting on, the other is a retry.
 */
export class UnknownUserError extends Error {
    constructor(uid: string) {
        super(`No users row for uid ${uid}`);
        this.name = 'UnknownUserError';
    }
}

/**
 * Add one to the unread-reply badge and return the new value.
 *
 * ## Why this exists at all — it closes a split-brain Wave 1 opened
 *
 * Until this landed, the only badge operation behind the seam was
 * `resetBadgeCounter`. The *increment* lived inline in
 * `reply-notifications.ts` (then a Firebase adapter, now
 * `adapters/outbound/fcm/`), writing the Firestore
 * `users/{uid}` document directly. With `DATABASE_URL` bound that meant the
 * badge incremented in Firestore and reset in Postgres — so it never rose, and
 * nothing errored. Wave 1's audit enumerated *adapters* and missed a *consumer*
 * reaching into the same collection, which is the same gap that put
 * `call-forwarding` in the wrong wave.
 *
 * ## Why it returns the count
 *
 * The APNs payload carries `aps.badge`, so the caller needs the post-increment
 * value. `RETURNING` gives it in the same statement that does the increment —
 * where the Firestore version had to read first and add one locally, which is
 * racy under concurrent replies. This is atomic for the same reason
 * `incrementPromptReplyCount` is: read and write are one statement.
 *
 * ## Why it does not touch `last_seen_at`
 *
 * That column tracks the recipient's *own* activity, bumped when they open the
 * app. Receiving someone else's reply is not activity, and stamping it here
 * would mark the notification as seen at the moment it was created.
 */
export async function incrementUnreadReplyCount(uid: string): Promise<number> {
    const rows = parseRows(z.object({ unread_reply_count: sqlNumber }), await getSql()`
        UPDATE users
            SET unread_reply_count = unread_reply_count + 1,
                updated_at         = now()
        WHERE uid = ${uid}
        RETURNING unread_reply_count
    `);
    if (rows.length === 0) throw new UnknownUserError(uid);
    return rows[0]!.unread_reply_count;
}

/**
 * Zero one badge counter and stamp `last_seen_at`.
 *
 * Written as a `switch` over two literal statements rather than one statement
 * with an interpolated column name. Column identifiers cannot be parameterized,
 * so a single "generic" version would have to build SQL by concatenation —
 * which is the one thing `lib/neon.ts` explicitly warns off, and a needless
 * habit to establish over an enum with two members.
 */
export async function resetBadgeCounter(uid: string, type: BadgeType): Promise<void> {
    const sql = getSql();
    let rows: unknown[];
    switch (type) {
        case 'new_replier':
            rows = await sql`
                UPDATE users
                    SET new_replier_count = 0,
                        last_seen_at      = now(),
                        updated_at        = now()
                WHERE uid = ${uid}
                RETURNING uid
            `;
            break;
        case 'unread_reply':
            rows = await sql`
                UPDATE users
                    SET unread_reply_count = 0,
                        last_seen_at       = now(),
                        updated_at         = now()
                WHERE uid = ${uid}
                RETURNING uid
            `;
            break;
        default: {
            // Exhaustiveness: widening `BadgeResetRequestSchema` without adding
            // a branch here is a compile error, not a silently-ignored reset.
            const unreachable: never = type;
            throw new Error(`Unknown badge type: ${String(unreachable)}`);
        }
    }
    if (rows.length === 0) throw new UnknownUserError(uid);
}
