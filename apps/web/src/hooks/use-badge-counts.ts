"use client";

import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import type { ProfileView } from 'shared/types/views';
import { useAuthedQuery } from './use-authed-query';

interface BadgeCounts {
  unreadCount: number;
  newReplierCount: number;
}

const EMPTY: BadgeCounts = { unreadCount: 0, newReplierCount: 0 };

/**
 * How often to re-check the badge counts. 60s is a deliberate trade: the counts
 * are a nav-chrome affordance ("you have unread replies"), not a value anyone
 * acts on to the second, and this replaced a Firestore `onSnapshot` that pushed
 * changes instantly.
 *
 * Losing that push is the one real cost of taking the Firebase client SDK out
 * of the browser (identity phase 1) — the counts now lag by up to a minute.
 * Both are already on `ProfileViewSchema`, so no new endpoint was needed;
 * `refetchOnWindowFocus` covers the case that actually matters in practice
 * (tabbing back after replying elsewhere).
 */
const BADGE_POLL_MS = 60_000;

export const useBadgeCounts = () => {
  const authenticatedApi = useAuthenticatedApi();

  const { data, isPending, isAuthHydrating, isAuthReady } = useAuthedQuery<ProfileView, Error, BadgeCounts>({
    queryKey: ['badge-counts'],
    queryFn: () => authenticatedApi.getData<ProfileView>('/users/me'),
    select: (profile) => ({
      unreadCount: profile.unreadReplyCount ?? 0,
      newReplierCount: profile.newReplierCount ?? 0,
    }),
    refetchInterval: BADGE_POLL_MS,
    refetchOnWindowFocus: true,
    // The counts are chrome; a failed poll should retry quietly rather than
    // surface an error state in the nav.
    retry: 1,
  });

  return {
    counts: data ?? EMPTY,
    // Signed-out resolves to the empty state rather than a stuck spinner —
    // matching the gate contract the dashboard's other hooks follow.
    loading: isAuthHydrating || (isAuthReady && isPending),
  };
};
