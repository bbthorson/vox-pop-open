import {
    OrganizationRecord,
    OrganizationRecordSchema,
    OrganizationMemberRecord,
    OrganizationMemberRecordSchema,
    OrgInviteRecord,
    OrgInviteRecordSchema,
} from 'shared/types/records';
import {
    toProfileViewBasic,
    type OrganizationView,
    type OrganizationMemberView,
    type OrgInviteView,
} from 'shared/types/views';
import { ConflictError, ForbiddenError, NotFoundError } from 'shared/errors';
import type { OrganizationDependencies } from '../ports/organizations-dependencies';

/**
 * OrganizationService is the business-logic layer for organizations, members,
 * and invites: validation, hydration, role enforcement. Data access is
 * delegated to an injected `OrganizationDependencies` binding.
 *
 * Relocated from `@antiphony/core` to `@vox-pop/hosted` in Stream 4 Phase A3.
 * Organizations are a Vox Pop **app** concern (not an Antiphony platform
 * service), so the service moves to the closed app-layer package alongside
 * connector-config / screening / call-forwarding. See specs/archive/vox-pop-bff.md.
 *
 * As part of the move it absorbed the org/member/invite **view hydration**
 * that previously lived on the core `HydrationService` — orgs were its only
 * consumer, so folding it in here removes the last `CoreServices` coupling
 * and makes the service self-contained (just its own `deps` binding). The
 * former `services.hydration.hydrate*` calls are now the public
 * `hydrateOrganization` / `hydrateOrganizations` / `hydrateMembers` /
 * `hydrateInvite` methods below.
 */
export class OrganizationService {
    constructor(private readonly deps: OrganizationDependencies) {}

    // =========================================================================
    // Organization CRUD
    // =========================================================================

    /**
     * Creates a new organization and adds the creator as the owner.
     */
    async createOrganization(
        ownerId: string,
        data: { name: string; slug: string; avatarUrl?: string; websiteUrl?: string; description?: string },
    ): Promise<OrganizationRecord> {
        const id = this.deps.newOrganizationId();
        const now = this.deps.now();

        const orgData = {
            id,
            ownerId,
            createdAt: now,
            domainVerified: false,
            // `free`, NOT the entry paid tier.
            //
            // This used to mint every org at `business` on the reasoning that
            // orgs are a business→enterprise product. The effect was that an
            // ungated create endpoint with no Stripe behind it produced records
            // that *looked* paid — no stripeCustomerId, no subscriptionStatus,
            // tier: 'business' — and any org-tier gate reading that field would
            // have waved through every org ever created.
            //
            // Creating an org is free (`organizations.create` in
            // `docs/features.yaml`); what an org plan buys is the proprietary
            // manager features in specs/open-core-placement.md § 6. Those gate
            // on this field, so an org must start at `free`. Billing promotes
            // an org from here; nothing else should.
            //
            // Note this is `OrganizationRecord.tier` — the ORG's plan — not
            // `UserRecord.tier` (what the individual gates check) and not
            // `CallForwardingConfig.tier` (shared vs. dedicated number). Three
            // unrelated fields, one name; see docs/feature-gates.md.
            tier: 'free' as const,
            ...data,
        };

        const validatedOrg = OrganizationRecordSchema.parse(orgData);

        const memberData: OrganizationMemberRecord = {
            orgId: id,
            userId: ownerId,
            role: 'owner',
            joinedAt: now,
        };
        const validatedMember = OrganizationMemberRecordSchema.parse(memberData);

        // Atomic: a partial write here would orphan the organization (no owner
        // can administer it) AND claim the slug, so retries hit conflicts.
        await this.deps.createOrganizationWithOwner(validatedOrg, validatedMember);

        return validatedOrg;
    }

    /**
     * Partially updates an organization. Only admin+ can call this.
     */
    async updateOrganization(orgId: string, data: Record<string, unknown>): Promise<OrganizationRecord> {
        const existing = await this.deps.getOrganizationById(orgId);
        if (!existing) throw new Error('Organization not found');

        // Filter out undefined values
        const updates: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(data)) {
            if (value !== undefined) updates[key] = value;
        }

        await this.deps.updateOrganization(orgId, updates as Partial<OrganizationRecord>);

        const updated = await this.deps.getOrganizationById(orgId);
        if (!updated) throw new Error('Organization not found after update');
        return updated;
    }

    /**
     * Retrieves an organization by its ID, hydrated as a View.
     */
    async getOrganization(orgId: string, currentUserId?: string): Promise<OrganizationView | null> {
        const record = await this.deps.getOrganizationById(orgId);
        if (!record) return null;

        let role = undefined;
        if (currentUserId) {
            role = (await this.deps.getMemberRole(orgId, currentUserId)) || undefined;
        }
        return this.hydrateOrganization(record, role);
    }

    /**
     * Retrieves an organization by its slug, hydrated as a View.
     */
    async getOrganizationBySlug(slug: string, currentUserId?: string): Promise<OrganizationView | null> {
        const record = await this.deps.getOrganizationBySlug(slug);
        if (!record) return null;

        let role = undefined;
        if (currentUserId) {
            role = (await this.deps.getMemberRole(record.id, currentUserId)) || undefined;
        }
        return this.hydrateOrganization(record, role);
    }

    /**
     * Retrieves all organizations a user is a member of, hydrated as Views.
     */
    async getUserOrganizations(userId: string): Promise<OrganizationView[]> {
        const records = await this.deps.getOrganizationsForMember(userId);
        if (records.length === 0) return [];
        return this.hydrateOrganizations(records, userId);
    }

    // =========================================================================
    // Member Management
    // =========================================================================

    /**
     * Check if a user is a member of an organization.
     */
    async isMember(orgId: string, userId: string): Promise<boolean> {
        const role = await this.deps.getMemberRole(orgId, userId);
        return role !== null;
    }

    /**
     * Get a member's role in an organization. Returns null if not a member.
     */
    async getMemberRole(orgId: string, userId: string): Promise<'owner' | 'admin' | 'member' | null> {
        return this.deps.getMemberRole(orgId, userId);
    }

    /**
     * Lists all members of an organization, hydrated as Views.
     */
    async getMembers(orgId: string): Promise<OrganizationMemberView[]> {
        const records = await this.deps.listMembers(orgId);
        return this.hydrateMembers(records);
    }

    /**
     * Updates a member's role. Cannot change the owner's role.
     */
    async updateMemberRole(orgId: string, userId: string, role: 'admin' | 'member'): Promise<void> {
        const currentRole = await this.deps.getMemberRole(orgId, userId);
        if (currentRole === null) throw new NotFoundError('Member not found');
        if (currentRole === 'owner') throw new ForbiddenError('Cannot change owner role');

        await this.deps.updateMemberRole(orgId, userId, role);
    }

    /**
     * Removes a member from an organization. Owner cannot be removed.
     */
    async removeMember(orgId: string, userId: string): Promise<void> {
        const currentRole = await this.deps.getMemberRole(orgId, userId);
        if (currentRole === null) throw new NotFoundError('Member not found');
        if (currentRole === 'owner') throw new ForbiddenError('Cannot remove the owner');

        await this.deps.deleteMember(orgId, userId);
    }

    /**
     * Transfers ownership of an organization to an existing member.
     * The previous owner becomes an `admin`.
     */
    async transferOwnership(orgId: string, currentOwnerId: string, newOwnerId: string): Promise<void> {
        if (currentOwnerId === newOwnerId) {
            throw new ConflictError('You already own this organization');
        }
        const currentOwnerRole = await this.deps.getMemberRole(orgId, currentOwnerId);
        if (currentOwnerRole !== 'owner') {
            throw new ForbiddenError('Only the organization owner can transfer ownership');
        }
        const targetRole = await this.deps.getMemberRole(orgId, newOwnerId);
        if (targetRole === null) {
            throw new NotFoundError('Target user is not a member of this organization');
        }
        // A deactivated account keeps its membership but can't sign in, so it
        // would leave the organization with nobody able to run it.
        if (!(await this.deps.loadUser(newOwnerId))) {
            throw new ConflictError("This member's account is deactivated");
        }

        await this.deps.transferOwnership(orgId, currentOwnerId, newOwnerId);
    }

    /**
     * Deletes an organization and releases its slug reservation.
     */
    async deleteOrganization(orgId: string): Promise<void> {
        const org = await this.deps.getOrganizationById(orgId);
        if (!org) throw new NotFoundError('Organization not found');
        await this.deps.deleteOrganization(orgId);
    }

    // =========================================================================
    // Invites
    // =========================================================================

    /**
     * Creates an invite addressed to an AT Protocol DID to join an organization.
     */
    async createInvite(
        orgId: string,
        data: { targetDid: string; targetHandle?: string; role: 'admin' | 'member'; invitedBy: string },
    ): Promise<OrgInviteRecord> {
        const now = this.deps.now();
        const existingInvites = await this.deps.listOrgInvites(orgId);
        const alreadyPending = existingInvites.some(
            (inv) => inv.status === 'pending' && inv.expiresAt > now && inv.targetDid === data.targetDid,
        );
        if (alreadyPending) {
            throw new ConflictError('An invite is already pending for this account');
        }

        const id = this.deps.newInviteId(orgId);
        // Invite expires in 7 days.
        const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

        const inviteData: OrgInviteRecord = {
            id,
            orgId,
            targetDid: data.targetDid,
            ...(data.targetHandle ? { targetHandle: data.targetHandle } : {}),
            role: data.role,
            invitedBy: data.invitedBy,
            status: 'pending',
            createdAt: now,
            expiresAt,
        };

        const validated = OrgInviteRecordSchema.parse(inviteData);
        await this.deps.saveInvite(validated);
        return validated;
    }

    /**
     * Lists pending, unexpired invites for an organization, hydrated as Views.
     */
    async listOrgInvites(orgId: string): Promise<OrgInviteView[]> {
        const now = this.deps.now();
        const records = (await this.deps.listOrgInvites(orgId)).filter(
            (inv) => inv.status === 'pending' && inv.expiresAt > now,
        );
        if (records.length === 0) return [];
        const orgName = (await this.deps.getOrgName(orgId)) || 'Unknown Organization';
        return Promise.all(records.map((r) => this.hydrateInvite(r, orgName)));
    }

    /**
     * Lists pending, unexpired invites addressed to an AT Protocol DID, hydrated as Views.
     */
    async listInvitesForDid(targetDid: string): Promise<OrgInviteView[]> {
        const now = this.deps.now();
        const records = await this.deps.listPendingInvitesForDid(targetDid, now);
        if (records.length === 0) return [];
        return Promise.all(records.map((r) => this.hydrateInvite(r)));
    }

    /**
     * Revokes a pending invite (admin/owner action).
     */
    async revokeInvite(orgId: string, inviteId: string): Promise<void> {
        const invite = await this.deps.getInviteById(orgId, inviteId);
        if (!invite) throw new NotFoundError('Invite not found');
        if (invite.status !== 'pending') throw new ConflictError('Invite is no longer pending');
        await this.deps.updateInviteStatus(orgId, inviteId, 'revoked');
    }

    /**
     * Declines a pending invite (invitee action, verified against caller DID).
     */
    async declineInvite(orgId: string, inviteId: string, callerDid: string): Promise<void> {
        const invite = await this.deps.getInviteById(orgId, inviteId);
        if (!invite) throw new NotFoundError('Invite not found');
        if (invite.targetDid !== callerDid) {
            throw new ForbiddenError('This invite is addressed to a different account');
        }
        if (invite.status !== 'pending') throw new ConflictError('Invite is no longer pending');
        await this.deps.updateInviteStatus(orgId, inviteId, 'declined');
    }

    /**
     * Retrieves an invite by ID, hydrated as a View.
     */
    async getInvite(orgId: string, inviteId: string): Promise<OrgInviteView | null> {
        const record = await this.deps.getInviteById(orgId, inviteId);
        if (!record) return null;
        return this.hydrateInvite(record);
    }

    /**
     * Accepts an invite: verifies recipient DID & non-membership, marks the invite
     * accepted atomically when the backing store supports transactions, and
     * adds the user as a member without overwriting an existing role.
     */
    async acceptInvite(
        orgId: string,
        inviteId: string,
        userId: string,
        callerDid: string,
    ): Promise<OrganizationMemberRecord> {
        const now = this.deps.now();

        if (this.deps.acceptInviteTransaction) {
            return this.deps.acceptInviteTransaction(orgId, inviteId, userId, callerDid, now);
        }

        const invite = await this.deps.getInviteById(orgId, inviteId);
        if (!invite) throw new NotFoundError('Invite not found');
        if (invite.targetDid !== callerDid) {
            throw new ForbiddenError('This invite is addressed to a different account');
        }
        if (invite.status !== 'pending') throw new ConflictError('Invite is no longer valid');
        if (invite.expiresAt <= now) {
            await this.deps.updateInviteStatus(orgId, inviteId, 'expired');
            throw new ConflictError('Invite has expired');
        }

        const existingRole = await this.deps.getMemberRole(orgId, userId);
        if (existingRole !== null) throw new ConflictError('User is already a member');

        const memberData: OrganizationMemberRecord = {
            orgId,
            userId,
            role: invite.role,
            joinedAt: now,
            invitedBy: invite.invitedBy,
        };

        const validated = OrganizationMemberRecordSchema.parse(memberData);

        await this.deps.saveMember(validated);
        await this.deps.updateInviteStatus(orgId, inviteId, 'accepted');

        return validated;
    }

    // =========================================================================
    // View Hydration (folded from the core HydrationService in Phase A3 — orgs
    // were its only consumer). Pure record → View shaping over `deps` reads.
    // =========================================================================

    /** Hydrate an organization record into its client-facing View. */
    async hydrateOrganization(
        record: OrganizationRecord,
        currentUserRole?: 'owner' | 'admin' | 'member',
    ): Promise<OrganizationView> {
        const memberCount = await this.deps.countOrgMembers(record.id);
        return {
            record,
            memberCount,
            currentUserRole,
        };
    }

    /**
     * Hydrate many organization records. When `currentUserId` is supplied, each
     * View's `currentUserRole` reflects that viewer's membership.
     */
    async hydrateOrganizations(
        records: OrganizationRecord[],
        currentUserId?: string,
    ): Promise<OrganizationView[]> {
        if (!records.length) return [];
        return Promise.all(
            records.map(async (r) => {
                let role: 'owner' | 'admin' | 'member' | undefined = undefined;
                if (currentUserId) {
                    role = (await this.deps.getMemberRole(r.id, currentUserId)) ?? undefined;
                }
                return this.hydrateOrganization(r, role);
            }),
        );
    }

    /**
     * Hydrate a single member record into its View (record + profile).
     *
     * `loadUser` returns the full self profile, decrypted phone number included,
     * and nothing validates a response body against its schema at runtime. So the
     * projection here is what keeps a member's private fields from the rest of
     * the org: `OrganizationMemberView` being typed as basic does not, because
     * the wider profile is assignable to it.
     *
     * `loadUser` returns null for a deactivated account, whose membership row
     * stays. Such a member is listed by id alone: throwing here would fail the
     * whole list, and with it an admin's only way to remove them.
     */
    async hydrateMember(record: OrganizationMemberRecord): Promise<OrganizationMemberView> {
        const loaded = await this.deps.loadUser(record.userId);
        return {
            record,
            profile: toProfileViewBasic(loaded ?? { id: record.userId }),
        };
    }

    /** Hydrate many member records into Views. */
    async hydrateMembers(records: OrganizationMemberRecord[]): Promise<OrganizationMemberView[]> {
        return Promise.all(records.map((r) => this.hydrateMember(r)));
    }

    /** Hydrate an invite record into its View (inviter name + org name). */
    async hydrateInvite(record: OrgInviteRecord, prefetchedOrgName?: string): Promise<OrgInviteView> {
        const inviterProfile = await this.deps.loadUser(record.invitedBy);

        let orgName: string = prefetchedOrgName || '';
        if (!orgName) {
            const loaded = await this.deps.getOrgName(record.orgId);
            orgName = loaded || 'Unknown Organization';
        }

        return {
            record,
            inviterName: inviterProfile?.displayName || inviterProfile?.handle || 'Unknown User',
            orgName,
        };
    }
}
