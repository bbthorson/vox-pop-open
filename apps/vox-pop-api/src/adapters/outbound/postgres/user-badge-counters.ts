import type { z } from 'zod';
import { BadgeResetRequestSchema } from 'shared/api-codecs';
import { getSql } from '../../../lib/neon.js';

/** Inferred rather than hand-written so the enum can only be widened in one place. */
type BadgeType = z.infer<typeof BadgeResetRequestSchema>['type'];

/**
 * Notification-badge counters on `users` — the Postgres half of
 * `adapters/outbound/firebase/user-badge-counters.ts`.
 *
 * ## The one behavioural change in Wave 1, and why it is deliberate
 *
 * The Firestore version used `update()` rather than `set()`, with this
 * reasoning: "a badge reset for a uid with no `users/` doc is incoherent — the
 * counter it would clear could never have been incremented — so NOT_FOUND
 * surfacing as a 500 is the honest outcome rather than quietly creating a
 * stub."
 *
 * That reasoning held because Firestore's `users/{uid}` document always existed
 * by the time anyone could authenticate: `user-identity-write.ts` created it at
 * sign-up. In Postgres it does **not** yet, and will not until Wave 4 ports that
 * writer. Between the two waves, a user who signs up has a Firestore user
 * document and no `users` row — and an `UPDATE` matching zero rows would turn
 * every badge reset for them into a 500.
 *
 * So this upserts. The premise that made the strict version honest ("a missing
 * row means a nonexistent user") is false during the strangler window, and
 * keeping a strict `UPDATE` would preserve the letter of the old behaviour
 * while inverting its intent. The `uid` reaching here has already been through
 * `requireAuth`, so an upsert cannot mint a row for a user who does not exist —
 * which was the actual thing the strict version was protecting against.
 *
 * **Wave 4 should revisit this.** Once `users` rows are created at sign-up by
 * the ported identity writer, a strict update becomes meaningful again, and the
 * upsert stops being a safety net and starts being a way to miss a real bug.
 */

/**
 * Zero one badge counter and stamp `last_seen_at`.
 *
 * Written as a `switch` over two literal statements rather than one statement
 * with an interpolated column name. Column identifiers cannot be parameterized,
 * so a single "generic" version would have to build SQL by concatenation —
 * which is the one thing `lib/neon.ts` explicitly warns off, and a needless
 * habit to establish over an enum with two members.
 */
/**
 * Add one to the unread-reply badge and return the new value.
 *
 * ## Why this exists at all — it closes a split-brain Wave 1 opened
 *
 * Until this landed, the only badge operation behind the seam was
 * `resetBadgeCounter`. The *increment* lived inline in
 * `adapters/outbound/firebase/reply-notifications.ts`, writing the Firestore
 * `users/{uid}` document directly. With `DATABASE_URL` bound that meant the
 * badge incremented in Firestore and reset in Postgres — so it never rose, and
 * nothing errored. Wave 1's audit enumerated adapters and missed a *consumer*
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
 * ## Why it upserts, and why it does not touch `last_seen_at`
 *
 * Upsert for exactly the reason spelled out in this file's header: between Wave
 * 1 and Wave 4 a real user can have no `users` row, and a strict `UPDATE`
 * matching zero rows would silently drop every notification badge. **Wave 4
 * should revisit this together with `resetBadgeCounter`'s.**
 *
 * `last_seen_at` is deliberately untouched — it tracks the recipient's *own*
 * activity, bumped when they open the app. Receiving someone else's reply is
 * not activity, and stamping it here would mark the notification as seen at the
 * moment it was created.
 */
export async function incrementUnreadReplyCount(uid: string): Promise<number> {
    const rows = (await getSql()`
        INSERT INTO users (uid, unread_reply_count)
        VALUES (${uid}, 1)
        ON CONFLICT (uid) DO UPDATE
            SET unread_reply_count = users.unread_reply_count + 1,
                updated_at         = now()
        RETURNING unread_reply_count
    `) as { unread_reply_count: number }[];
    return rows[0]?.unread_reply_count ?? 0;
}

export async function resetBadgeCounter(uid: string, type: BadgeType): Promise<void> {
    const sql = getSql();
    switch (type) {
        case 'new_replier':
            await sql`
                INSERT INTO users (uid, new_replier_count, last_seen_at)
                VALUES (${uid}, 0, now())
                ON CONFLICT (uid) DO UPDATE
                    SET new_replier_count = 0,
                        last_seen_at      = now(),
                        updated_at        = now()
            `;
            return;
        case 'unread_reply':
            await sql`
                INSERT INTO users (uid, unread_reply_count, last_seen_at)
                VALUES (${uid}, 0, now())
                ON CONFLICT (uid) DO UPDATE
                    SET unread_reply_count = 0,
                        last_seen_at       = now(),
                        updated_at         = now()
            `;
            return;
        default: {
            // Exhaustiveness: widening `BadgeResetRequestSchema` without adding
            // a branch here is a compile error, not a silently-ignored reset.
            const unreachable: never = type;
            throw new Error(`Unknown badge type: ${String(unreachable)}`);
        }
    }
}
