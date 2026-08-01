import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/auth/AuthContext';
import type { InboxRow } from '@/db';
import { queryKeys } from '@/lib/query-keys';
import * as inbox from '@/services/inbox';

/**
 * Inbox data hooks — the app's read path to the BFF.
 *
 * **Cache-first, network-refreshed.** `placeholderData` paints the SQLite cache
 * on the very first frame (op-sqlite is synchronous over JSI, so this costs
 * nothing) while the fetch runs behind it. `placeholderData` rather than
 * `initialData` on purpose: `initialData` is treated as fresh and would sit
 * under `staleTime` without ever hitting the network, which is exactly the bug
 * that makes a cache look like a data layer while never refreshing.
 *
 * **Offline is not a special case.** `refreshFeed()` returns `listCached()`, so
 * the online and offline renders run the same code; a failed fetch just leaves
 * the last good cache on screen (see `cachedRows` below).
 */

/** The feed, newest first. */
export function useInboxFeed() {
    // Gated on a resolved session. `(tabs)/_layout` calls this above its own
    // auth guard (hooks cannot sit behind an early return), so without
    // `enabled` a cold start fires the request before Firebase has restored the
    // user — an unauthenticated call that 401s and burns both retries. The
    // cached rows still render meanwhile, so gating costs nothing visually.
    const { user } = useAuth();

    const query = useQuery<InboxRow[]>({
        queryKey: queryKeys.inbox.feed(),
        queryFn: () => inbox.refreshFeed(),
        placeholderData: () => inbox.listCached(),
        enabled: user != null,
    });

    // On a failed refresh React Query hands back `undefined`, not the
    // placeholder — so read the cache directly rather than showing an empty
    // inbox to someone who is merely offline.
    const rows = query.data ?? inbox.listCached();

    return { ...query, rows };
}

/** One voicemail, served from the cache the feed already populated. */
export function useReply(replyId: string) {
    return useQuery<InboxRow | null>({
        queryKey: queryKeys.inbox.detail(replyId),
        queryFn: async () => inbox.getCached(replyId),
        placeholderData: () => inbox.getCached(replyId),
    });
}

/** Unread badge count, recomputed from the cache. */
export function useUnreadCount(): number {
    const { rows } = useInboxFeed();
    return rows.reduce((n, r) => n + (r.is_unread ? 1 : 0), 0);
}

/**
 * Mark a voicemail read (local write + BFF call).
 *
 * Republishes both caches straight from SQLite rather than invalidating them.
 * Invalidating would mark the feed stale and — because the inbox tab is still
 * mounted underneath the pushed detail route — immediately refetch it over the
 * network, turning every voicemail you open into an extra feed request. The
 * local write has already happened, so SQLite is the freshest source available
 * and a round-trip could only return the same rows.
 */
export function useMarkRead() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: (replyId: string) => inbox.markReadSynced(replyId),
        onSuccess: (_data, replyId) => {
            queryClient.setQueryData(queryKeys.inbox.feed(), inbox.listCached());
            queryClient.setQueryData(queryKeys.inbox.detail(replyId), inbox.getCached(replyId));
        },
    });
}
