import type {
    OrganizationRecord,
    OrganizationMemberRecord,
    OrgInviteRecord,
} from 'shared/types/records';
import type { ProfileView } from 'shared/types/views';

/**
 * OrganizationDependencies is the portable interface that OrganizationService
 * uses to access the underlying data store. Storage-agnostic; the concrete
 * binding lives in the deployable — today `apps/vox-pop-api`, wired to Neon
 * under `src/adapters/outbound/postgres/`.
 *
 * Relocated from `@antiphony/core` to `@vox-pop/hosted` in Stream 4 Phase A3:
 * organizations are a Vox Pop **app** concern, not an Antiphony platform
 * service. See specs/archive/vox-pop-bff.md § "The dependency boundary".
 *
 * Member docs are keyed on `userId` (the caller supplies the ID), so there is
 * no `newMemberId()` — only `newOrganizationId()` and `newInviteId()`.
 *
 * The `countOrgMembers` / `loadUser` / `getOrgName` reads back the view
 * hydration folded into `OrganizationService` (previously reached through the
 * core `HydrationService`; orgs were its only consumer).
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

    /** Delete an organization and release its reserved slug. */
    deleteOrganization(orgId: string): Promise<void>;

    /**
     * Atomically transfer ownership from `currentOwnerId` (demoted to `admin`)
     * to `newOwnerId` (promoted to `owner`) and update `organizations.owner_id`.
     */
    transferOwnership(orgId: string, currentOwnerId: string, newOwnerId: string): Promise<void>;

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

    /** List pending invites for an organization, newest first. */
    listOrgInvites(orgId: string): Promise<OrgInviteRecord[]>;

    /** List pending, unexpired invites addressed to an AT Protocol DID, newest first. */
    listPendingInvitesForDid(targetDid: string, now: Date): Promise<OrgInviteRecord[]>;

    /** Update an invite's lifecycle status. */
    updateInviteStatus(
        orgId: string,
        inviteId: string,
        status: OrgInviteRecord['status'],
    ): Promise<void>;

    /**
     * Atomically verify recipient DID and claim a pending, unexpired invite and
     * insert the accepting user as a new member without overwriting an existing
     * membership.
     */
    acceptInviteTransaction?(
        orgId: string,
        inviteId: string,
        userId: string,
        callerDid: string,
        now: Date,
    ): Promise<OrganizationMemberRecord>;

    // --- View hydration reads (folded from HydrationService in Phase A3) ---

    /** Total member count for an organization. Backs `hydrateOrganization`. */
    countOrgMembers(orgId: string): Promise<number>;

    /**
     * Load a single user profile by UID, or null if missing. Backs member +
     * invite hydration (member profile, inviter name).
     */
    loadUser(id: string): Promise<ProfileView | null>;

    /** Human-readable org name by ID, or null if missing. Backs invite hydration. */
    getOrgName(orgId: string): Promise<string | null>;

    /**
     * Current server time as a `Date`. Service code uses `Date` uniformly; the
     * implementation converts to whatever the storage layer requires
     * (Firestore accepts `Date` on writes and stores as `Timestamp`).
     */
    now(): Date;
}
