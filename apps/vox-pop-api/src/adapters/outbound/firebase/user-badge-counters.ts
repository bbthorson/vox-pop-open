import { Timestamp } from 'firebase-admin/firestore';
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
