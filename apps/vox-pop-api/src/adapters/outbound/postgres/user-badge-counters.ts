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
