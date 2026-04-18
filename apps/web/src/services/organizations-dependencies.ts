import 'server-only';
import { getAdminDb } from '@/lib/firebase/admin';
import {
    OrganizationRecordSchema,
    OrganizationMemberRecordSchema,
    OrgInviteRecordSchema,
} from 'shared/types/records';
import type { OrganizationDependencies } from '@vox-pop/core/services/organizations-dependencies';

// Re-export so apps/web callers can import the interface from the same path
// they always have.
export type { OrganizationDependencies };

// --- Firestore-backed default implementation ---

/**
 * Firestore `db.getAll()` accepts at most 1000 document references per call.
 * Bulk fetches chunk against this limit rather than hoping callers don't
 * exceed it.
 */
const FIRESTORE_GETALL_LIMIT = 1000;

function orgsCollection() {
    return getAdminDb().collection('organizations');
}

function membersCollection(orgId: string) {
    return getAdminDb().collection(`organizations/${orgId}/members`);
}

function invitesCollection(orgId: string) {
    return getAdminDb().collection(`organizations/${orgId}/invites`);
}

export const firebaseOrganizationDependencies: OrganizationDependencies = {
    newOrganizationId() {
        return orgsCollection().doc().id;
    },

    async saveOrganization(record) {
        await orgsCollection().doc(record.id).set(record);
    },

    async createOrganizationWithOwner(org, owner) {
        const db = getAdminDb();
        const batch = db.batch();
        batch.set(orgsCollection().doc(org.id), org);
        batch.set(membersCollection(org.id).doc(owner.userId), owner);
        await batch.commit();
    },

    async getOrganizationById(orgId) {
        const doc = await orgsCollection().doc(orgId).get();
        if (!doc.exists) return null;
        return OrganizationRecordSchema.parse(doc.data());
    },

    async getOrganizationBySlug(slug) {
        const snapshot = await orgsCollection().where('slug', '==', slug).limit(1).get();
        if (snapshot.empty) return null;
        return OrganizationRecordSchema.parse(snapshot.docs[0].data());
    },

    async getOrganizationsForMember(userId) {
        const db = getAdminDb();
        const membersSnapshot = await db
            .collectionGroup('members')
            .where('userId', '==', userId)
            .get();

        if (membersSnapshot.empty) return [];

        const orgIds = membersSnapshot.docs
            .map(doc => doc.data().orgId as string | undefined)
            .filter((id): id is string => Boolean(id));
        if (orgIds.length === 0) return [];

        // `getAll` caps at 1000 refs per call; chunk for safety. Practically
        // unreachable (no user is in 1000+ orgs today), but the binding is
        // the right place to handle the provider limit.
        const allDocs: FirebaseFirestore.DocumentSnapshot[] = [];
        for (let i = 0; i < orgIds.length; i += FIRESTORE_GETALL_LIMIT) {
            const refs = orgIds.slice(i, i + FIRESTORE_GETALL_LIMIT).map(id => orgsCollection().doc(id));
            const chunk = await db.getAll(...refs);
            allDocs.push(...chunk);
        }

        return allDocs
            .filter(doc => doc.exists)
            .map(doc => OrganizationRecordSchema.parse(doc.data()));
    },

    async updateOrganization(orgId, updates) {
        await orgsCollection().doc(orgId).update(updates);
    },

    async getMemberRole(orgId, userId) {
        const doc = await membersCollection(orgId).doc(userId).get();
        if (!doc.exists) return null;
        const data = doc.data();
        const role = data?.role;
        if (role === 'owner' || role === 'admin' || role === 'member') return role;
        return null;
    },

    async listMembers(orgId) {
        const snapshot = await membersCollection(orgId).get();
        return snapshot.docs.map(doc => OrganizationMemberRecordSchema.parse(doc.data()));
    },

    async saveMember(record) {
        await membersCollection(record.orgId).doc(record.userId).set(record);
    },

    async updateMemberRole(orgId, userId, role) {
        await membersCollection(orgId).doc(userId).update({ role });
    },

    async deleteMember(orgId, userId) {
        await membersCollection(orgId).doc(userId).delete();
    },

    newInviteId(orgId) {
        return invitesCollection(orgId).doc().id;
    },

    async saveInvite(record) {
        await invitesCollection(record.orgId).doc(record.id).set(record);
    },

    async getInviteById(orgId, inviteId) {
        const doc = await invitesCollection(orgId).doc(inviteId).get();
        if (!doc.exists) return null;
        return OrgInviteRecordSchema.parse(doc.data());
    },

    async updateInviteStatus(orgId, inviteId, status) {
        await invitesCollection(orgId).doc(inviteId).update({ status });
    },

    now() {
        return new Date();
    },
};
