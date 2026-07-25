'use client';

import { useCallback, useEffect, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { useAuthState } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { applyReplyReadToCaches, isReplyUnreadInCaches } from './reply-cache';

/**
 * Marks replies read, and clears the unread app badge.
 *
 * Until this landed nothing in `apps/web` called either endpoint, so every
 * reply rendered permanently bold, the inbox's **Unread** view filter returned
 * the same rows as **Live**, and `users/{uid}.unreadReplyCount` — which the BFF
 * increments on every incoming reply and `NotificationManager` pushes to
 * `navigator.setAppBadge` — could only ever count up.
 *
 * **Read is currently one-way.** The BFF has no mark-unread route (it needs
 * field-delete support in the enrichment port — see `docs/tech-debt.md`
 * § Reply read-state), so there is deliberately no undo affordance here rather
 * than a control that can't work. That's also why the mutation is fire-and-
 * forget: there is nothing a user could do about a failure, so a failed write
 * rolls the cache back quietly and the next refetch reconciles.
 */
export function useReplyRead() {
    const queryClient = useQueryClient();
    const authenticatedApi = useAuthenticatedApi();

    const mutation = useMutation({
        mutationFn: async (replyId: string) => {
            await authenticatedApi.post(`/replies/${encodeURIComponent(replyId)}/read`, {});
            return replyId;
        },
        onMutate: (replyId: string) => {
            applyReplyReadToCaches(queryClient, replyId);
        },
        onError: (err) => {
            // No toast: the user didn't ask for this, and a failure costs them
            // nothing they'd act on. Invalidate so the server's truth wins.
            console.error('[useReplyRead] failed to mark reply read:', err);
            queryClient.invalidateQueries({ queryKey: ['replies-feed'] });
            queryClient.invalidateQueries({ queryKey: ['reply'] });
        },
    });

    // Guards against re-POSTing for a reply already marked in this session —
    // selection fires on every click, including re-clicking the open reply.
    const markedRef = useRef<Set<string>>(new Set());
    const { mutate } = mutation;

    const markRead = useCallback(
        (replyId: string | null | undefined) => {
            if (!replyId || markedRef.current.has(replyId)) return;
            // Only spend a request when the cached copy is actually unread.
            if (!isReplyUnreadInCaches(queryClient, replyId)) return;
            markedRef.current.add(replyId);
            mutate(replyId);
        },
        [mutate, queryClient],
    );

    return { markRead };
}

/**
 * Clears `users/{uid}.unreadReplyCount` once per mount of the inbox.
 *
 * Separate from per-reply read state: the badge answers "is there anything new
 * since I last looked", so opening the inbox is the honest moment to zero it,
 * regardless of how many individual replies get opened.
 */
export function useClearUnreadBadgeOnMount() {
    const authenticatedApi = useAuthenticatedApi();
    const authState = useAuthState();
    const isSignedIn = authState.status === 'signed-in';
    const clearedRef = useRef(false);

    useEffect(() => {
        // Wait for auth — firing during hydration would 401 and burn the
        // one-shot guard, leaving the badge stuck for the whole session.
        if (!isSignedIn || clearedRef.current) return;
        clearedRef.current = true;
        void authenticatedApi
            .post('/users/badges/read', { type: 'unread_reply' })
            .catch((err: unknown) => {
                // Best-effort. `useBadgeCounts` keeps a live Firestore listener,
                // so a failure just means the badge clears on the next visit.
                console.error('[useClearUnreadBadgeOnMount] failed to reset badge:', err);
                clearedRef.current = false;
            });
    }, [isSignedIn, authenticatedApi]);
}
