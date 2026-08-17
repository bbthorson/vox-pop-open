import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import type { z } from 'zod';
import { getAdminDb } from '../../../lib/firebase-admin.js';
import { BadgeResetRequestSchema } from 'shared/api-codecs';

/** Inferred rather than hand-written so the enum can only be widened in one place. */
type BadgeType = z.infer<typeof BadgeResetRequestSchema>['type'];

/**
 * Notification-badge counters on `users/{uid}`.
 *
 * Extracted from `adapters/inbound/rest/users-actions.ts`, which carried this
 * as an inline Firestore write under a "no service-layer method for badge
 * resets yet; fine to keep as a route-local pattern for now" note
 * (`docs/tech-debt.md` § Architecture Drift #7 is that note coming due).
 *
 * No service / port abstraction — same call as `fcm-token-store.ts`. Two
 * counters on one document. If badges grow real rules (per-channel counts,
 * server-driven badge math), lift this into a service then.
 */

/** Which counter a reset clears, and the field it zeroes. */
const COUNTER_FIELD: Record<BadgeType, string> = {
    new_replier: 'newReplierCount',
    unread_reply: 'unreadReplyCount',
};

/**
 * Zero one badge counter and stamp `lastSeenAt`.
 *
 * `update` (not `set`): a badge reset for a uid with no `users/` doc is
 * incoherent — the counter it would clear could never have been incremented —
 * so NOT_FOUND surfacing as a 500 is the honest outcome rather than quietly
 * creating a stub. This matches the pre-extraction behaviour.
 */
/**
 * Add one to the unread-reply badge and return the new value.
 *
 * The Firebase half of the counterpart in
 * `adapters/outbound/postgres/user-badge-counters.ts`, whose header explains
 * why this operation had to come behind the seam at all — it was writing this
 * collection directly from `reply-notifications.ts` while the reset went to
 * Postgres.
 *
 * Two differences from the Postgres version, both forced by the store:
 *
 *  - **It reads then increments.** Firestore's `FieldValue.increment` is atomic
 *    but returns nothing, and the APNs `aps.badge` payload needs the resulting
 *    value — so the count reported back is `current + 1`, computed locally.
 *    Two concurrent replies can therefore report the same badge number. The
 *    stored counter is still correct; only the number in the push is racy. This
 *    is the pre-existing behaviour, preserved rather than fixed, because the
 *    Postgres path gets it right and this half is deleted at the clean break.
 *  - **It merge-writes rather than `update`s**, so a missing user document is
 *    created rather than throwing. `resetBadgeCounter` below keeps the strict
 *    `update` — the asymmetry is deliberate: a reset for a nonexistent user is
 *    incoherent, but an increment for one is just a notification arriving
 *    before the profile write landed, and dropping it loses a badge.
 */
export async function incrementUnreadReplyCount(uid: string): Promise<number> {
    const ref = getAdminDb().collection('users').doc(uid);
    const snap = await ref.get();
    const current = (snap.data()?.unreadReplyCount as number | undefined) ?? 0;

    await ref.set(
        { unreadReplyCount: FieldValue.increment(1) },
        { merge: true },
    );

    return current + 1;
}

export async function resetBadgeCounter(
    uid: string,
    type: BadgeType,
): Promise<void> {
    await getAdminDb()
        .collection('users')
        .doc(uid)
        .update({
            [COUNTER_FIELD[type]]: 0,
            lastSeenAt: Timestamp.now(),
        });
}
