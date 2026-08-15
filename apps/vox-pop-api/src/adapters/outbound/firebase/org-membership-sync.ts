import { getAdminDb } from '../../../lib/firebase-admin.js';
import { UserRecordSchema } from 'shared/types/records';
import { logger } from '../../../lib/logger.js';
import { syncOrgClaims } from './user-auth.js';

/**
 * Rebuilds a user's denormalized org state after their membership changes.
 *
 * ## Why this lives here now
 *
 * This was `onOrgMembershipChanged` in `functions/` — an Eventarc-backed
 * Firestore trigger on `organizations/{orgId}/members/{userId}`. It was the
 * only genuine reason `functions/` needed a Firebase runtime at all, so folding
 * it into the BFF is Phase A step 2 of `specs/future/cloudflare-migration.md`.
 *
 * The BFF performs every membership write (see `organizations-dependencies.ts`),
 * so it can do the rebuild **inline and immediately** rather than eventually.
 *
 * ## The behaviour change, accepted deliberately
 *
 * The trigger fired on writes from *any* source, including a hand edit in the
 * Firebase console. Calling this from the write paths does not. Given the BFF
 * is the only writer, that is a correctness improvement — the sync now happens
 * in a known order relative to the write instead of racing it — but it is a
 * real difference and the spec calls for it to be a conscious one.
 *
 * ## Best-effort, exactly as the trigger was
 *
 * Failures are logged and swallowed. The membership doc is already committed by
 * the time this runs, so throwing would fail the caller's request *after* its
 * write succeeded — reporting an error for something that did happen. The
 * derived state repairs itself on the next successful sync.
 *
 * The caveat that buys: if a sync fails on member REMOVAL, the user keeps a
 * stale `orgs` claim until the next membership change. That was equally true of
 * the trigger, so this is not a regression, but it is the reason the claim is
 * a cache and not an authority — routes check `getMemberRole` against the
 * source-of-truth member docs.
 */

/**
 * The roles that may appear in a user's `orgMemberships` map.
 *
 * Derived from the schema rather than hand-listed. The trigger this replaced
 * kept its own `VALID_ROLES` set that included `'viewer'`, which
 * `UserRecordSchema.orgMemberships` does not permit — so a viewer membership
 * would have written a map that fails validation on the next read. No writer
 * creates viewer members today, so it never fired, but taking the list from the
 * schema means the two cannot drift apart again.
 */
const VALID_ROLES: ReadonlySet<string> = new Set(
    UserRecordSchema.shape.orgMemberships.unwrap().valueSchema.options,
);

/**
 * Read every membership this user holds, keyed by org id.
 *
 * The org id comes from the document PATH, not the `orgId` field in the body:
 * path segments are structural, body fields are client-writable. (Retained from
 * the trigger's L8 defense-in-depth fix.)
 *
 * `collectionGroup('members')` matches every `members` subcollection in the
 * database, so the grandparent collection is checked to be `organizations`
 * before an id is trusted — otherwise an unrelated `.../members` collection
 * added later would silently pollute the map.
 */
async function readMembershipMap(userId: string): Promise<Record<string, string>> {
    const snapshot = await getAdminDb()
        .collectionGroup('members')
        .where('userId', '==', userId)
        .get();

    const orgMemberships: Record<string, string> = {};
    for (const doc of snapshot.docs) {
        // Path shape: organizations/{orgId}/members/{userId}
        //   doc.ref.parent        → the "members" collection
        //   doc.ref.parent.parent → the org document (.id = orgId)
        //   …parent.parent.parent → the grandparent collection
        const orgDoc = doc.ref.parent.parent;
        const orgId = orgDoc?.id;
        const isOrgMembers = orgDoc?.parent.id === 'organizations';
        const role = doc.data().role;
        if (orgId && isOrgMembers && typeof role === 'string' && VALID_ROLES.has(role)) {
            orgMemberships[orgId] = role;
        }
    }
    return orgMemberships;
}

/**
 * Rebuild `users/{userId}.orgMemberships` and the user's org custom claims from
 * the source-of-truth member docs.
 *
 * Call after any write that adds, changes, or removes a membership. Never
 * throws.
 *
 * @param userId The user whose membership changed — NOT the acting user.
 */
export async function syncOrgMembership(userId: string): Promise<void> {
    if (!userId || !userId.trim()) return;

    try {
        const orgMemberships = await readMembershipMap(userId);

        // 1. The denormalized map on the user doc.
        //
        // Nothing in the tree reads this field today — it exists because
        // Firestore cannot join. `specs/future/cloudflare-migration.md` § 5
        // deletes it outright when `organizations-dependencies.ts` ports to
        // Postgres, where the join is free. Maintained here only so this step
        // is a move rather than a move plus a removal.
        const userRef = getAdminDb().collection('users').doc(userId);
        const userDoc = await userRef.get();
        if (userDoc.exists) {
            await userRef.update({ orgMemberships });
        } else {
            logger.warn({ userId }, 'org membership sync: user doc not found, skipped Firestore sync');
        }

        // 2. The Firebase Auth custom claims.
        //
        // Delegated to `user-auth.ts`, which owns every Firebase Auth SDK call
        // in the BFF. It drops `currentOrg` when this change removed the
        // membership backing it, and preserves unrelated claims.
        const claimsWritten = await syncOrgClaims(userId, orgMemberships);
        if (!claimsWritten) {
            logger.warn({ userId }, 'org membership sync: auth user not found, skipped claims sync');
            return;
        }

        logger.info(
            { userId, orgCount: Object.keys(orgMemberships).length },
            'org membership synced',
        );
    } catch (error) {
        logger.error({ userId, err: error }, 'org membership sync failed');
    }
}
