import 'server-only';
import { getAdminDb } from '@/lib/firebase/admin';
import {
    OrganizationRecord,
    OrganizationRecordSchema,
    OrganizationMemberRecord,
    OrganizationMemberRecordSchema,
    OrgInviteRecord,
    OrgInviteRecordSchema,
} from 'shared/types/records';

/**
 * OrganizationDependencies is the portable interface that OrganizationService
 * uses to access the underlying data store. The default implementation is
 * Firestore-backed; alternative implementations (Postgres, in-memory for tests)
 * can be plugged in during Phase 2 of the decoupling migration.
 *
 * See `specs/decoupling-migration.md`. Pattern precedent:
 * `services/prompts-dependencies.ts`.
 *
 * Member docs are keyed on `userId` (the caller supplies the ID), so there is
 * no `newMemberId()` — only `newOrganizationId()` and `newInviteId()`.
 */
export interface OrganizationDependencies {
    // --- Organizations ---

    /** Generate a new unique organization ID without creating the document. */
    newOrganizationId(): string;

    /** Persist an organization record (upsert). */
    saveOrganization(record: OrganizationRecord): Promise<void>;

    /**
     * Atomically create an organization together with its owner member record.
     * Both writes succeed or neither does — preventing orphaned organizations
     * (org exists, no one can access it because no members). Use this instead
     * of sequential `saveOrganization` + `saveMember` for initial creation.
     */
    createOrganizationWithOwner(
        org: OrganizationRecord,
        owner: OrganizationMemberRecord,
    ): Promise<void>;

    /** Fetch an organization by ID, or null if missing. */
    getOrganizationById(orgId: string): Promise<OrganizationRecord | null>;

    /** Fetch an organization by its slug, or null if missing. */
    getOrganizationBySlug(slug: string): Promise<OrganizationRecord | null>;

    /**
     * Fetch every organization the given user is a member of.
     * Implementations should perform the membership lookup + org fetch
     * atomically from the caller's perspective (order of results not specified).
     */
    getOrganizationsForMember(userId: string): Promise<OrganizationRecord[]>;

    /** Apply a partial update to an existing organization. */
    updateOrganization(orgId: string, updates: Partial<OrganizationRecord>): Promise<void>;

    // --- Members ---

    /** Get a member's role in an organization, or null if not a member. */
    getMemberRole(orgId: string, userId: string): Promise<'owner' | 'admin' | 'member' | null>;

    /** List all members of an organization. */
    listMembers(orgId: string): Promise<OrganizationMemberRecord[]>;

    /** Persist a member record (upsert). */
    saveMember(record: OrganizationMemberRecord): Promise<void>;

    /** Update an existing member's role. */
    updateMemberRole(orgId: string, userId: string, role: 'admin' | 'member'): Promise<void>;

    /** Remove a member from an organization. */
    deleteMember(orgId: string, userId: string): Promise<void>;

    // --- Invites ---

    /** Generate a new unique invite ID without creating the document. */
    newInviteId(orgId: string): string;

    /** Persist an invite record (upsert). */
    saveInvite(record: OrgInviteRecord): Promise<void>;

    /** Fetch an invite by ID, or null if missing. */
    getInviteById(orgId: string, inviteId: string): Promise<OrgInviteRecord | null>;

    /** Update an invite's lifecycle status. */
    updateInviteStatus(
        orgId: string,
        inviteId: string,
        status: OrgInviteRecord['status'],
    ): Promise<void>;

    /**
     * Current server time as a `Date`. Service code uses `Date` uniformly; the
     * implementation converts to whatever the storage layer requires
     * (Firestore accepts `Date` on writes and stores as `Timestamp`).
     */
    now(): Date;
}

// --- Firestore-backed default implementation ---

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

        const refs = orgIds.map(id => orgsCollection().doc(id));
        const orgDocs = await db.getAll(...refs);

        return orgDocs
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
