import { getAdminDb } from '@/lib/firebase/admin';
import {
    OrganizationRecord,
    OrganizationRecordSchema,
    OrganizationMemberRecord,
    OrganizationMemberRecordSchema,
    OrgInviteRecord,
    OrgInviteRecordSchema,
} from 'shared/types/records';
import type { OrganizationView, OrganizationMemberView, OrgInviteView } from 'shared/types/views';
import { hydrationService } from './hydration';
import * as admin from 'firebase-admin';

class OrganizationService {
    private db = getAdminDb();

    // =========================================================================
    // Organization CRUD
    // =========================================================================

    /**
     * Creates a new organization and adds the creator as the owner.
     */
    async createOrganization(ownerId: string, data: { name: string; slug: string; avatarUrl?: string; rssFeedUrl?: string; websiteUrl?: string; description?: string }): Promise<OrganizationRecord> {
        const orgRef = this.db.collection('organizations').doc();
        const now = admin.firestore.Timestamp.now();

        const orgData = {
            id: orgRef.id,
            ownerId,
            createdAt: now as unknown as Date,
            domainVerified: false,
            tier: 'business' as const,
            ...data,
        };

        const validatedOrg = OrganizationRecordSchema.parse(orgData);

        const memberRef = this.db.collection(`organizations/${orgRef.id}/members`).doc(ownerId);
        const memberData: OrganizationMemberRecord = {
            orgId: orgRef.id,
            userId: ownerId,
            role: 'owner',
            joinedAt: now as unknown as Date,
        };

        OrganizationMemberRecordSchema.parse(memberData);

        const batch = this.db.batch();
        batch.set(orgRef, validatedOrg);
        batch.set(memberRef, memberData);
        await batch.commit();

        return validatedOrg;
    }

    /**
     * Partially updates an organization. Only admin+ can call this.
     */
    async updateOrganization(orgId: string, data: Record<string, unknown>): Promise<OrganizationRecord> {
        const orgRef = this.db.collection('organizations').doc(orgId);
        const doc = await orgRef.get();
        if (!doc.exists) throw new Error('Organization not found');

        // Filter out undefined values
        const updates: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(data)) {
            if (value !== undefined) updates[key] = value;
        }

        await orgRef.update(updates);

        const updated = await orgRef.get();
        return OrganizationRecordSchema.parse(updated.data());
    }

    /**
     * Retrieves an organization by its ID, hydrated as a View.
     */
    async getOrganization(orgId: string, currentUserId?: string): Promise<OrganizationView | null> {
        const doc = await this.db.collection('organizations').doc(orgId).get();
        if (!doc.exists) return null;
        
        const record = OrganizationRecordSchema.parse(doc.data());
        let role = undefined;
        if (currentUserId) {
            role = await this.getMemberRole(orgId, currentUserId) || undefined;
        }
        return hydrationService.hydrateOrganization(record, role);
    }

    /**
     * Retrieves an organization by its slug, hydrated as a View.
     */
    async getOrganizationBySlug(slug: string, currentUserId?: string): Promise<OrganizationView | null> {
        const snapshot = await this.db.collection('organizations')
            .where('slug', '==', slug)
            .limit(1)
            .get();

        if (snapshot.empty) return null;
        const record = OrganizationRecordSchema.parse(snapshot.docs[0].data());
        let role = undefined;
        if (currentUserId) {
            role = await this.getMemberRole(record.id, currentUserId) || undefined;
        }
        return hydrationService.hydrateOrganization(record, role);
    }

    /**
     * Retrieves all organizations a user is a member of, hydrated as Views.
     */
    async getUserOrganizations(userId: string): Promise<OrganizationView[]> {
        const membersSnapshot = await this.db.collectionGroup('members')
            .where('userId', '==', userId)
            .get();

        if (membersSnapshot.empty) return [];

        const orgIds = membersSnapshot.docs.map(doc => doc.data().orgId);
        if (orgIds.length === 0) return [];

        const refs = orgIds.map(id => this.db.collection('organizations').doc(id));
        const orgDocs = await this.db.getAll(...refs);

        const records = orgDocs
            .filter(doc => doc.exists)
            .map(doc => OrganizationRecordSchema.parse(doc.data()));
            
        return hydrationService.hydrateOrganizations(records, userId);
    }

    // =========================================================================
    // Member Management
    // =========================================================================

    /**
     * Check if a user is a member of an organization.
     */
    async isMember(orgId: string, userId: string): Promise<boolean> {
        const doc = await this.db.collection(`organizations/${orgId}/members`).doc(userId).get();
        return doc.exists;
    }

    /**
     * Get a member's role in an organization. Returns null if not a member.
     */
    async getMemberRole(orgId: string, userId: string): Promise<'owner' | 'admin' | 'member' | null> {
        const doc = await this.db.collection(`organizations/${orgId}/members`).doc(userId).get();
        if (!doc.exists) return null;
        return doc.data()?.role ?? null;
    }

    /**
     * Asserts the user has one of the allowed roles. Throws if not.
     */
    async assertOrgRole(orgId: string, userId: string, allowedRoles: ('owner' | 'admin' | 'member')[]): Promise<'owner' | 'admin' | 'member'> {
        const role = await this.getMemberRole(orgId, userId);
        if (!role || !allowedRoles.includes(role)) {
            throw new Error('Insufficient permissions');
        }
        return role;
    }

    /**
     * Lists all members of an organization, hydrated as Views.
     */
    async getMembers(orgId: string): Promise<OrganizationMemberView[]> {
        const snapshot = await this.db.collection(`organizations/${orgId}/members`).get();
        const records = snapshot.docs.map(doc => OrganizationMemberRecordSchema.parse(doc.data()));
        return hydrationService.hydrateMembers(records);
    }

    /**
     * Adds a user as a member of an organization.
     */
    async addMember(orgId: string, userId: string, role: 'admin' | 'member', invitedBy?: string): Promise<OrganizationMemberRecord> {
        const memberRef = this.db.collection(`organizations/${orgId}/members`).doc(userId);

        // Check if already a member
        const existing = await memberRef.get();
        if (existing.exists) throw new Error('User is already a member');

        const memberData: OrganizationMemberRecord = {
            orgId,
            userId,
            role,
            joinedAt: admin.firestore.Timestamp.now() as unknown as Date,
            invitedBy,
        };

        const validated = OrganizationMemberRecordSchema.parse(memberData);
        await memberRef.set(validated);
        return validated;
    }

    /**
     * Updates a member's role. Cannot change the owner's role.
     */
    async updateMemberRole(orgId: string, userId: string, role: 'admin' | 'member'): Promise<void> {
        const memberRef = this.db.collection(`organizations/${orgId}/members`).doc(userId);
        const doc = await memberRef.get();
        if (!doc.exists) throw new Error('Member not found');
        if (doc.data()?.role === 'owner') throw new Error('Cannot change owner role');

        await memberRef.update({ role });
    }

    /**
     * Removes a member from an organization. Owner cannot be removed.
     */
    async removeMember(orgId: string, userId: string): Promise<void> {
        const memberRef = this.db.collection(`organizations/${orgId}/members`).doc(userId);
        const doc = await memberRef.get();
        if (!doc.exists) throw new Error('Member not found');
        if (doc.data()?.role === 'owner') throw new Error('Cannot remove the owner');

        await memberRef.delete();
    }

    // =========================================================================
    // Invites
    // =========================================================================

    /**
     * Creates an invite for a user to join an organization.
     */
    async createInvite(orgId: string, data: { email: string; role: 'admin' | 'member'; invitedBy: string }): Promise<OrgInviteRecord> {
        const inviteRef = this.db.collection(`organizations/${orgId}/invites`).doc();
        const now = admin.firestore.Timestamp.now();

        // Invite expires in 7 days
        const expiresAt = new admin.firestore.Timestamp(now.seconds + 7 * 24 * 60 * 60, 0);

        const inviteData: OrgInviteRecord = {
            id: inviteRef.id,
            orgId,
            email: data.email,
            role: data.role,
            invitedBy: data.invitedBy,
            status: 'pending',
            createdAt: now as unknown as Date,
            expiresAt: expiresAt as unknown as Date,
        };

        const validated = OrgInviteRecordSchema.parse(inviteData);
        await inviteRef.set(validated);
        return validated;
    }

    /**
     * Retrieves an invite by ID, hydrated as a View.
     */
    async getInvite(orgId: string, inviteId: string): Promise<OrgInviteView | null> {
        const doc = await this.db.collection(`organizations/${orgId}/invites`).doc(inviteId).get();
        if (!doc.exists) return null;
        const record = OrgInviteRecordSchema.parse(doc.data());
        return hydrationService.hydrateInvite(record);
    }

    /**
     * Accepts an invite: marks it accepted and adds the user as a member.
     */
    async acceptInvite(orgId: string, inviteId: string, userId: string): Promise<OrganizationMemberRecord> {
        const inviteRef = this.db.collection(`organizations/${orgId}/invites`).doc(inviteId);
        const inviteDoc = await inviteRef.get();

        if (!inviteDoc.exists) throw new Error('Invite not found');
        const invite = OrgInviteRecordSchema.parse(inviteDoc.data());

        if (invite.status !== 'pending') throw new Error('Invite is no longer valid');

        // Check expiry
        const now = new Date();
        if (invite.expiresAt < now) {
            await inviteRef.update({ status: 'expired' });
            throw new Error('Invite has expired');
        }

        // Add member and mark invite accepted atomically
        const memberRef = this.db.collection(`organizations/${orgId}/members`).doc(userId);
        const memberData: OrganizationMemberRecord = {
            orgId,
            userId,
            role: invite.role,
            joinedAt: admin.firestore.Timestamp.now() as unknown as Date,
            invitedBy: invite.invitedBy,
        };

        const validated = OrganizationMemberRecordSchema.parse(memberData);

        const batch = this.db.batch();
        batch.set(memberRef, validated);
        batch.update(inviteRef, { status: 'accepted' });
        await batch.commit();

        return validated;
    }

    /**
     * Revokes a pending invite.
     */
    async revokeInvite(orgId: string, inviteId: string): Promise<void> {
        const inviteRef = this.db.collection(`organizations/${orgId}/invites`).doc(inviteId);
        const doc = await inviteRef.get();
        if (!doc.exists) throw new Error('Invite not found');
        if (doc.data()?.status !== 'pending') throw new Error('Can only revoke pending invites');

        await inviteRef.update({ status: 'revoked' });
    }
}

export const organizationService = new OrganizationService();
