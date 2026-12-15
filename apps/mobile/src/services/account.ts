import { apiClient } from '@/lib/api-client';
import {
    OrganizationListSchema,
    OrgInviteListSchema,
    toOrganizationItems,
    toOrgInviteItems,
    type OrganizationItem,
    type OrgInviteItem,
} from './account-wire';

/**
 * Account service — the BFF calls `/settings/account` and `/settings/organizations` make.
 *
 * **Nothing is cached in SQLite**, same as the profile: an org list and an
 * identity link are not things you read on a train, and a local table would owe
 * `sync/engine.ts` a reconciliation it has no reason to carry. React Query's
 * in-memory cache covers backgrounding the app.
 */

/**
 * The organizations the viewer belongs to. Empty array when they belong to
 * none — that is a 200, not a fault.
 */
export async function fetchOrganizations(): Promise<OrganizationItem[]> {
    const data = await apiClient.getData<unknown>('/organizations');
    return toOrganizationItems(OrganizationListSchema.parse(data));
}

/** Pending, unexpired org invitations addressed to the viewer's AT Protocol DID. */
export async function fetchMyOrgInvites(): Promise<OrgInviteItem[]> {
    const data = await apiClient.getData<unknown>('/organizations/invites/mine');
    return toOrgInviteItems(OrgInviteListSchema.parse(data));
}

/** Accept a pending org invitation. */
export async function acceptOrgInvite(orgId: string, inviteId: string): Promise<void> {
    await apiClient.postData<unknown>(
        `/organizations/${encodeURIComponent(orgId)}/invites/${encodeURIComponent(inviteId)}`,
    );
}

/** Decline a pending org invitation. */
export async function declineOrgInvite(orgId: string, inviteId: string): Promise<void> {
    await apiClient.deleteData<null>(
        `/organizations/${encodeURIComponent(orgId)}/invites/${encodeURIComponent(inviteId)}`,
    );
}

/**
 * Unlink the viewer's AT Protocol identity.
 *
 * Removes `bluesky.{did,handle}` from the user document and nothing else — it
 * does **not** revoke this device's session, and it does not touch the PDS-side
 * OAuth grant (that is the PDS's to revoke, from its own logout flow).
 *
 * The consequence the caller must surface: sign-in resolves an account by
 * `bluesky.did` (`findUserByDid` in the BFF's `user-identity-write.ts`), so once
 * the link is gone a Bluesky sign-in no longer finds this account. See the
 * confirmation copy in `AccountSettingsScreen`.
 */
export async function disconnectBluesky(): Promise<void> {
    await apiClient.postData<null>('/atproto/disconnect');
}

/**
 * Deactivate the account: releases the handle, revokes every refresh token, and
 * leaves prompts, replies and org memberships intact. Deactivate, not erase.
 *
 * `{ confirm: true }` is required by the route — a body-level guard against a
 * bare POST, not a substitute for asking the user.
 */
export async function deleteAccount(): Promise<void> {
    await apiClient.postData<null>('/users/me/delete', { confirm: true });
}
