import { apiClient } from '@/lib/api-client';
import {
    OrganizationListSchema,
    toOrganizationItems,
    type OrganizationItem,
} from './account-wire';

/**
 * Account & security service — the three BFF calls `/settings/account` makes.
 *
 * All three already exist (`adapters/inbound/rest/atproto.ts`, `users-me.ts`,
 * `organizations.ts`); nothing here needed a new route.
 *
 * **Nothing is cached in SQLite**, same as the profile: an org list and an
 * identity link are not things you read on a train, and a local table would owe
 * `sync/engine.ts` a reconciliation it has no reason to carry. React Query's
 * in-memory cache covers backgrounding the app.
 */

/**
 * The organizations the viewer belongs to. Empty array when they belong to
 * none — that is a 200, not a fault.
 *
 * Read-only on purpose. The rest of the org surface — creating one
 * (`POST /organizations`), editing it (`PATCH /organizations/{orgId}`),
 * invites (`POST /organizations/{orgId}/invites`), and member management
 * (`GET|POST /organizations/{orgId}/members`,
 * `PATCH|DELETE /organizations/{orgId}/members/{userId}`) — is a much larger
 * slice with a role model behind it, and apps/web's Account screen is read-only
 * here too. Reading is what the section is for: knowing which teams you are in.
 */
export async function fetchOrganizations(): Promise<OrganizationItem[]> {
    const data = await apiClient.getData<unknown>('/organizations');
    return toOrganizationItems(OrganizationListSchema.parse(data));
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

export type { OrganizationItem };
