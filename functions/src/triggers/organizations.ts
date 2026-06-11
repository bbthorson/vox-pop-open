import { onDocumentWritten } from "firebase-functions/v2/firestore";
import * as logger from "firebase-functions/logger";
import * as admin from "firebase-admin";
import { db } from "../admin";

/**
 * Syncs org membership data when members are added, updated, or removed.
 *
 * On any write to organizations/{orgId}/members/{userId}:
 * 1. Rebuilds the user's `orgMemberships` map on their user doc
 * 2. Updates Firebase Auth custom claims with the full org map
 *
 * This keeps the denormalized data in sync with the source-of-truth subcollection.
 */
export const onOrgMembershipChanged = onDocumentWritten(
    "organizations/{orgId}/members/{userId}",
    async (event) => {
        const { userId } = event.params;

        try {
            // Read all memberships for this user across all orgs
            const membershipsSnapshot = await db.collectionGroup("members")
                .where("userId", "==", userId)
                .get();

            // Build the orgMemberships map (only accept known roles).
            // Use the Firestore document PATH to derive the orgId rather than
            // trusting the `orgId` field inside the doc body — path params are
            // authoritative (enforced by Firestore rules); body fields are
            // client-writable (L8 defense-in-depth fix).
            // Path shape: organizations/{orgId}/members/{userId}
            const VALID_ROLES = new Set(["owner", "admin", "member", "viewer"]);
            const orgMemberships: Record<string, string> = {};
            for (const doc of membershipsSnapshot.docs) {
                const data = doc.data();
                // Path shape: organizations/{orgId}/members/{userId}.
                //   doc.ref.parent        → the "members" collection
                //   doc.ref.parent.parent → the org document  (.id = orgId)
                //   …parent.parent.parent → the grandparent collection
                // The collectionGroup query matches EVERY "members" subcollection
                // in the database, so verify the grandparent collection is
                // "organizations" before trusting the id — otherwise a future
                // unrelated `.../members` collection could pollute the map.
                const orgDoc = doc.ref.parent.parent;
                const orgId = orgDoc?.id;
                const isOrgMembers = orgDoc?.parent.id === "organizations";
                if (orgId && isOrgMembers && data.role && VALID_ROLES.has(data.role)) {
                    orgMemberships[orgId] = data.role;
                }
            }

            // 1. Update the user's Firestore document
            const userRef = db.collection("users").doc(userId);
            const userDoc = await userRef.get();
            if (userDoc.exists) {
                await userRef.update({ orgMemberships });
                logger.info(`Updated orgMemberships for user ${userId}:`, orgMemberships);
            } else {
                logger.warn(`User doc ${userId} not found — skipping Firestore sync`);
            }

            // 2. Update Firebase Auth custom claims
            const auth = admin.auth();
            const existingUser = await auth.getUser(userId).catch(() => null);
            if (!existingUser) {
                logger.warn(`Auth user ${userId} not found — skipping claims sync`);
                return;
            }

            const existingClaims = existingUser.customClaims || {};
            const currentOrg = existingClaims.currentOrg as string | undefined;

            // If the user's currentOrg was removed from memberships, clear it
            const newCurrentOrg = currentOrg && orgMemberships[currentOrg] ? currentOrg : null;

            await auth.setCustomUserClaims(userId, {
                ...existingClaims,
                currentOrg: newCurrentOrg,
                orgs: orgMemberships,
            });

            logger.info(`Updated custom claims for user ${userId}: currentOrg=${newCurrentOrg}, orgs=${JSON.stringify(orgMemberships)}`);
        } catch (error) {
            logger.error(`Failed to sync membership for user ${userId}:`, error);
        }
    },
);
