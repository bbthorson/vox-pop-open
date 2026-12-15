import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/auth/AuthContext';
import { queryKeys } from '@/lib/query-keys';
import * as account from '@/services/account';
import type { OrganizationItem, OrgInviteItem } from '@/services/account-wire';

/**
 * Account hooks — the data layer behind `/settings/account`, plus the
 * memberships & pending invites behind `/settings/organizations`.
 *
 * The two destructive mutations here are not wrapped in optimistic updates:
 * confirmed server state is the only state worth showing.
 */

/** The viewer's organization memberships. */
export function useOrganizations() {
    // Same auth gate as `useProfile`/`useInboxFeed`: a cold start would
    // otherwise fire before the session store restores the user and spend a 401 plus
    // both retries.
    const { user } = useAuth();

    return useQuery<OrganizationItem[]>({
        queryKey: queryKeys.organizations.mine(),
        queryFn: () => account.fetchOrganizations(),
        enabled: user != null,
    });
}

/** Pending organization invitations addressed to the viewer's AT Protocol DID. */
export function useMyOrgInvites() {
    const { user } = useAuth();

    return useQuery<OrgInviteItem[]>({
        queryKey: queryKeys.organizations.invites(),
        queryFn: () => account.fetchMyOrgInvites(),
        enabled: user != null,
    });
}

export function useAcceptOrgInvite() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: ({ orgId, inviteId }: { orgId: string; inviteId: string }) =>
            account.acceptOrgInvite(orgId, inviteId),
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.organizations.all });
        },
    });
}

export function useDeclineOrgInvite() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: ({ orgId, inviteId }: { orgId: string; inviteId: string }) =>
            account.declineOrgInvite(orgId, inviteId),
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.organizations.invites() });
        },
    });
}

/**
 * Unlink the AT Protocol identity.
 *
 * Invalidates the profile subtree rather than patching `bluesky` out of the
 * cache: the same document backs the public-profile screen's "Show my Bluesky"
 * toggle, and refetching is how that screen learns its switch now has nothing
 * to publish.
 */
export function useDisconnectBluesky() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: () => account.disconnectBluesky(),
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.profile.all });
        },
    });
}

/**
 * Deactivate the account.
 *
 * No `onSuccess` invalidation on purpose — every query this cache holds belongs
 * to an account that no longer exists, so refetching them would spend a round
 * of 401s on the way out. The caller signs out, which clears the cache wholesale.
 */
export function useDeleteAccount() {
    return useMutation({ mutationFn: () => account.deleteAccount() });
}
