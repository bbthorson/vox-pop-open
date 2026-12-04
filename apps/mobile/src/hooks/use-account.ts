import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/auth/AuthContext';
import { queryKeys } from '@/lib/query-keys';
import * as account from '@/services/account';
import type { OrganizationItem } from '@/services/account-wire';

/**
 * Account hooks — the data layer behind `/settings/account`, plus the
 * memberships list behind `/settings/organizations`.
 *
 * The two mutations here are the destructive pair. Neither is wrapped in an
 * optimistic update: an identity unlink and a deactivation are exactly the
 * writes whose confirmed server state is the only state worth showing.
 */

/** The viewer's organization memberships. Read-only — see `services/account.ts`. */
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
