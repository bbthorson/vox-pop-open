import * as postgresProfileRead from '../../adapters/outbound/postgres/user-profile-read.js';
import * as postgresIdentityWrite from '../../adapters/outbound/postgres/user-identity-write.js';
import * as postgresUserAuth from '../../adapters/outbound/postgres/user-auth.js';
import * as postgresDevFixtures from '../../adapters/outbound/postgres/dev-fixtures.js';
import { postgresOrganizationDependencies } from '../../adapters/outbound/postgres/organizations-dependencies.js';
import { OrganizationService } from '@vox-pop/hosted';
import type { OrganizationDependencies } from '@vox-pop/hosted';
import type { ProfileView } from 'shared/types/views';
import type { DevUserFixture } from '../../adapters/outbound/postgres/dev-fixtures.js';
import * as postgresAdminAudit from '../../adapters/outbound/postgres/admin-audit-store.js';
import type { AdminAuditStart } from '../../adapters/outbound/postgres/admin-audit-store.js';
import type { AdminAuditEntry } from 'shared/api-codecs';
import * as postgresAdminUsers from '../../adapters/outbound/postgres/admin-user-directory.js';
import * as postgresErasure from '../../adapters/outbound/postgres/erasure-store.js';
import type { UserRowCounts } from '../../adapters/outbound/postgres/erasure-store.js';
import type {
    AdminOrgMembershipRow,
    AdminUserRow,
} from '../../adapters/outbound/postgres/admin-user-directory.js';

// ===========================================================================
// Wave 4 — identity, organizations, admin console, and erasure
// ===========================================================================

// --- users: the profile read surface -----------------------------------------

export const loadUserProfile = (uid: string): Promise<ProfileView | null> =>
    postgresProfileRead.loadUserProfile(uid);

export const loadUserProfiles = (uids: string[]): Promise<Map<string, ProfileView>> =>
    postgresProfileRead.loadUserProfiles(uids);

export const getUserProfileByHandle = (handle: string): Promise<ProfileView | null> =>
    postgresProfileRead.getUserProfileByHandle(handle);

export const getLinkedDid = (uid: string): Promise<string | null> =>
    postgresProfileRead.getLinkedDid(uid);

export const listAllHandles = (): Promise<string[]> =>
    postgresProfileRead.listAllHandles();

// --- users + handles: the identity write surface ------------------------------

export const findUserByDid = (did: string): Promise<string | null> =>
    postgresIdentityWrite.findUserByDid(did);

export const findUidsByDids = (dids: string[]): Promise<string[]> =>
    postgresIdentityWrite.findUidsByDids(dids);

export const ensureUserStub = (uid: string): Promise<boolean> =>
    postgresIdentityWrite.ensureUserStub(uid);

export const ensureUserForPhone = (
    phoneNumber: string,
): Promise<{ uid: string; created: boolean }> =>
    postgresIdentityWrite.ensureUserForPhone(phoneNumber);

export const ensureUnverifiedCallerForPhone = (
    phoneNumber: string,
): Promise<{ uid: string; created: boolean }> =>
    postgresIdentityWrite.ensureUnverifiedCallerForPhone(phoneNumber);

export const linkPhoneToUser = (uid: string, phoneNumber: string): Promise<void> =>
    postgresIdentityWrite.linkPhoneToUser(uid, phoneNumber);

export const purgeOrphanedUser = (uid: string): Promise<void> =>
    postgresIdentityWrite.purgeOrphanedUser(uid);

export const resolveHandleOwner = (handle: string): Promise<string | null> =>
    postgresIdentityWrite.resolveHandleOwner(handle);

export const claimHandle = (uid: string, handle: string): Promise<void> =>
    postgresIdentityWrite.claimHandle(uid, handle);

export const deactivateUser = (uid: string): Promise<void> =>
    postgresIdentityWrite.deactivateUser(uid);

export const setUserDisabled = (uid: string, disabled: boolean): Promise<boolean> =>
    postgresIdentityWrite.setUserDisabled(uid, disabled);

export const setUserTier = (
    ...args: Parameters<typeof postgresIdentityWrite.setUserTier>
): Promise<void> => postgresIdentityWrite.setUserTier(...args);

export const removeBlueskyIdentity = (uid: string): Promise<void> =>
    postgresIdentityWrite.removeBlueskyIdentity(uid);

export const setBlueskyIdentity = (
    uid: string,
    identity: { handle: string; did: string },
): Promise<void> =>
    postgresIdentityWrite.setBlueskyIdentity(uid, identity);

export const refreshBlueskyHandle = (
    uid: string,
    identity: { handle: string; did: string },
): Promise<boolean> =>
    postgresIdentityWrite.refreshBlueskyHandle(uid, identity);

export const updateUserProfile = (
    uid: string,
    updates: Parameters<typeof postgresIdentityWrite.updateUserProfile>[1],
): Promise<void> =>
    postgresIdentityWrite.updateUserProfile(uid, updates);

export type { ProfileWriteDto } from '../../adapters/outbound/postgres/user-identity-write.js';

// --- the user directory (what Firebase Auth was) ------------------------------

export const createAuthUser = (): Promise<string> =>
    postgresUserAuth.createAuthUser();

export const ensureAuthUser = (
    uid: string,
    profile?: { phoneNumber?: string; displayName?: string },
): Promise<boolean> => postgresUserAuth.ensureAuthUser(uid, profile);

export const findOrCreateAuthUserByPhone = (
    phoneNumber: string,
): Promise<{ uid: string; created: boolean }> =>
    postgresUserAuth.findOrCreateAuthUserByPhone(phoneNumber);

export const bindPhoneToAuthUser = (
    uid: string,
    phoneNumber: string,
): ReturnType<typeof postgresUserAuth.bindPhoneToAuthUser> =>
    postgresUserAuth.bindPhoneToAuthUser(uid, phoneNumber);

export const unbindPhoneFromAuthUser = (
    uid: string,
): ReturnType<typeof postgresUserAuth.unbindPhoneFromAuthUser> =>
    postgresUserAuth.unbindPhoneFromAuthUser(uid);

export const authUserHasBlueskyIdentity = (uid: string): Promise<boolean> =>
    postgresUserAuth.authUserHasBlueskyIdentity(uid);

export const revokeUserSessions = (uid: string): Promise<void> =>
    postgresUserAuth.revokeUserSessions(uid);

export const isUserDisabled = (uid: string): Promise<boolean> =>
    postgresUserAuth.isUserDisabled(uid);

export const getAccountBlock = (uid: string): Promise<'disabled' | 'deactivated' | null> =>
    postgresUserAuth.getAccountBlock(uid);

export const deleteAuthUser = (uid: string): Promise<void> =>
    postgresUserAuth.deleteAuthUser(uid);

// --- the emulator-only dev fixture --------------------------------------------

export const ensureDevUser = (fixture: DevUserFixture): Promise<{ created: boolean }> =>
    postgresDevFixtures.ensureDevUser(fixture);

export type { DevUserFixture } from '../../adapters/outbound/postgres/dev-fixtures.js';

// --- organizations -------------------------------------------------------------

const organizationDependencies: OrganizationDependencies = {
    newOrganizationId: () =>
        postgresOrganizationDependencies.newOrganizationId(),
    saveOrganization: (...args) =>
        postgresOrganizationDependencies.saveOrganization(...args),
    createOrganizationWithOwner: (...args) =>
        postgresOrganizationDependencies.createOrganizationWithOwner(...args),
    getOrganizationById: (...args) =>
        postgresOrganizationDependencies.getOrganizationById(...args),
    getOrganizationBySlug: (...args) =>
        postgresOrganizationDependencies.getOrganizationBySlug(...args),
    getOrganizationsForMember: (...args) =>
        postgresOrganizationDependencies.getOrganizationsForMember(...args),
    updateOrganization: (...args) =>
        postgresOrganizationDependencies.updateOrganization(...args),
    deleteOrganization: (...args) =>
        postgresOrganizationDependencies.deleteOrganization(...args),
    transferOwnership: (...args) =>
        postgresOrganizationDependencies.transferOwnership(...args),
    getMemberRole: (...args) =>
        postgresOrganizationDependencies.getMemberRole(...args),
    listMembers: (...args) =>
        postgresOrganizationDependencies.listMembers(...args),
    saveMember: (...args) =>
        postgresOrganizationDependencies.saveMember(...args),
    updateMemberRole: (...args) =>
        postgresOrganizationDependencies.updateMemberRole(...args),
    deleteMember: (...args) =>
        postgresOrganizationDependencies.deleteMember(...args),
    newInviteId: (...args) =>
        postgresOrganizationDependencies.newInviteId(...args),
    saveInvite: (...args) =>
        postgresOrganizationDependencies.saveInvite(...args),
    getInviteById: (...args) =>
        postgresOrganizationDependencies.getInviteById(...args),
    listOrgInvites: (...args) =>
        postgresOrganizationDependencies.listOrgInvites(...args),
    listPendingInvitesForDid: (...args) =>
        postgresOrganizationDependencies.listPendingInvitesForDid(...args),
    updateInviteStatus: (...args) =>
        postgresOrganizationDependencies.updateInviteStatus(...args),
    acceptInviteTransaction: (...args) =>
        postgresOrganizationDependencies.acceptInviteTransaction!(...args),
    countOrgMembers: (...args) =>
        postgresOrganizationDependencies.countOrgMembers(...args),
    loadUser: (...args) =>
        postgresOrganizationDependencies.loadUser(...args),
    getOrgName: (...args) =>
        postgresOrganizationDependencies.getOrgName(...args),
    now: () => postgresOrganizationDependencies.now(),
};

export const organizationService = new OrganizationService(organizationDependencies);

// --- Admin console — the audit log (`specs/admin-dashboard.md` § 7) ----------

export const beginAdminAudit = (entry: AdminAuditStart): Promise<string> =>
    postgresAdminAudit.beginAdminAudit(entry);

export const completeAdminAudit = (id: string, result: Record<string, unknown>): Promise<void> =>
    postgresAdminAudit.completeAdminAudit(id, result);

export const listAdminAudit = (opts: {
    cursor?: string | null;
    limit: number;
}): Promise<{ items: AdminAuditEntry[]; nextCursor: string | null }> =>
    postgresAdminAudit.listAdminAudit(opts);

export type { AdminAuditStart };

// --- Admin console — user lookups (`specs/admin-dashboard.md` § 6.2) ---------

export const searchAdminUsers = (q: string, limit: number): Promise<AdminUserRow[]> =>
    postgresAdminUsers.searchAdminUsers(q, limit);

export const getAdminUser = (uid: string): Promise<AdminUserRow | null> =>
    postgresAdminUsers.getAdminUser(uid);

export const getDedicatedNumber = (uid: string): Promise<string | null> =>
    postgresAdminUsers.getDedicatedNumber(uid);

export const listAdminUserOrgs = (uid: string): Promise<AdminOrgMembershipRow[]> =>
    postgresAdminUsers.listAdminUserOrgs(uid);

export { classifyUserQuery } from '../../adapters/outbound/postgres/admin-user-directory.js';
export type { AdminUserRow, AdminOrgMembershipRow };

// --- Erasure (`specs/drafts/partner-readiness.md` § 2.4) ---------------------

export type { UserRowCounts };

export const deletePostAppState = (postIds: readonly string[]): Promise<void> =>
    postgresErasure.deletePostAppState(postIds);

export const detachKeptReplies = (replyIds: readonly string[]): Promise<void> =>
    postgresErasure.detachKeptReplies(replyIds);

export const forgetReplyCounters = (input: { rootPostId: string; ownerUid?: string; replierUid: string }): Promise<void> =>
    postgresErasure.forgetReplyCounters(input);

export const deleteUserRows = (uid: string): Promise<UserRowCounts> =>
    postgresErasure.deleteUserRows(uid);
