import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useAuth } from '@/auth/AuthContext';
import type { OutboxRow } from '@/db';
import { queryKeys } from '@/lib/query-keys';
import { requestSync, startSyncTriggers } from '@/sync/scheduler';
import * as outbox from '@/sync/outbox';

/**
 * React's view of the sync engine.
 *
 * Two unrelated jobs, together because they are the engine's only two
 * appearances in the component tree:
 *
 *   - {@link useSyncTriggers} installs the triggers, once, for the session.
 *   - {@link useStuckWrites} / {@link useStuckWriteCount} render the writes the
 *     engine has given up on.
 */

/**
 * Install the sync triggers for as long as somebody is signed in.
 *
 * Gated on the session because every endpoint the engine touches is
 * `requireAuth`-gated: a pass before the session store has restored the user is a
 * guaranteed 401, and a 401 is a *permanent* failure (`sync/failure.ts`), so an
 * ungated pass would spend real attempts on the user's real writes at every
 * cold start. Tearing down on sign-out matters for the same reason.
 *
 * Mounted in `AppProviders`, inside `AuthProvider`.
 */
export function useSyncTriggers(): void {
    const { user } = useAuth();
    useEffect(() => {
        if (!user) return;
        return startSyncTriggers();
    }, [user]);
}

/** Writes past `MAX_ATTEMPTS`, with the two things the user can do about them. */
export function useStuckWrites() {
    const queryClient = useQueryClient();

    const query = useQuery<OutboxRow[]>({
        queryKey: queryKeys.sync.stuck(),
        // op-sqlite is synchronous over JSI, so this resolves within the tick.
        queryFn: async () => outbox.stuck(),
        // Local read against a table only this device writes — nothing can make
        // it stale behind our back, so it refetches on invalidation only.
        staleTime: Infinity,
    });

    const invalidate = () => queryClient.invalidateQueries({ queryKey: queryKeys.sync.all });

    const retryWrite = useMutation({
        mutationFn: async (id: number) => {
            outbox.retry(id);
            // Requeueing without asking for a pass would leave the row waiting
            // for the next foreground — the user just pressed Retry, so retry.
            requestSync();
        },
        onSettled: invalidate,
    });

    const discardWrite = useMutation({
        mutationFn: async (id: number) => {
            outbox.discard(id);
            // No pass needed: dropping the row is what releases the field back
            // to the server, and the next scheduled pull is what reconciles it.
        },
        onSettled: invalidate,
    });

    return {
        rows: query.data ?? [],
        isLoading: query.isLoading,
        refresh: invalidate,
        retryWrite: retryWrite.mutate,
        discardWrite: discardWrite.mutate,
        isBusy: retryWrite.isPending || discardWrite.isPending,
    };
}

/** How many writes are stuck — for the settings badge. */
export function useStuckWriteCount(): number {
    const { data } = useQuery({
        queryKey: queryKeys.sync.stuck(),
        queryFn: async () => outbox.stuck(),
        staleTime: Infinity,
    });
    return data?.length ?? 0;
}
