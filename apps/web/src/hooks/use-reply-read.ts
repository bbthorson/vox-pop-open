'use client';

import { useCallback, useEffect, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { useAuthState } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { applyReplyReadToCaches, isReplyUnreadInCaches } from './reply-cache';

/**
 * Marks replies read (implicitly, on select) and unread (explicitly, as an
 * undo), and clears the unread app badge.
 *
 * Until this landed nothing in `apps/web` called either endpoint, so every
 * reply rendered permanently bold, the inbox's **Unread** view filter returned
 * the same rows as **Live**, and `users/{uid}.unreadReplyCount` — which the BFF
 * increments on every incoming reply and `NotificationManager` pushes to
 * `navigator.setAppBadge` — could only ever count up.
 *
 * The two directions are deliberately asymmetric:
 *
 * - `markRead` is **implicit and fire-and-forget** — the user didn't ask for
 *   it, so a failure gets no toast; the cache rolls back and the next refetch
 *   reconciles.
 * - `markUnread` is an **explicit** action the user will check the result of,
 *   so it reports failure to its caller and lets the UI surface it.
 */
export function useReplyRead() {
    const queryClient = useQueryClient();
    const authenticatedApi = useAuthenticatedApi();

    // Guards against re-POSTing for a reply already marked in this session —
    // selection fires on every click, including re-clicking the open reply.
    const markedRef = useRef<Set<string>>(new Set());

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

    const unreadMutation = useMutation({
        mutationFn: async (replyId: string) => {
            await authenticatedApi.delete(`/replies/${encodeURIComponent(replyId)}/read`);
            return replyId;
        },
        onMutate: async (replyId: string) => {
            // Cancel in-flight reads first — same reason as the status
            // mutation: a response that left the server before our write can
            // land on top of the optimistic state and re-bold the row.
            await Promise.all([
                queryClient.cancelQueries({ queryKey: ['replies-feed'] }),
                queryClient.cancelQueries({ queryKey: ['reply'] }),
            ]);
            applyReplyReadToCaches(queryClient, replyId, false);
        },
        onError: (err, replyId) => {
            // Put the flip back immediately. Unlike mark-read, the user chose
            // this, so the row must not sit there lying about its state in the
            // gap before the refetch lands — and they get told.
            applyReplyReadToCaches(queryClient, replyId, true);
            console.error('[useReplyRead] failed to mark reply unread:', err);
            toast.error('Failed to mark unread');
            queryClient.invalidateQueries({ queryKey: ['replies-feed'] });
            queryClient.invalidateQueries({ queryKey: ['reply'] });
        },
    });

    const { mutate } = mutation;
    const { mutate: mutateUnread } = unreadMutation;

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

    const markUnread = useCallback(
        (replyId: string | null | undefined) => {
            if (!replyId) return;
            // The id stays in `markedRef` on purpose. The reply is usually still
            // selected, and RepliesTab re-runs its mark-on-select effect as soon
            // as the optimistic patch changes the cached object — without this
            // the auto-mark would immediately undo the user's undo.
            markedRef.current.add(replyId);
            mutateUnread(replyId);
        },
        [mutateUnread],
    );

    return { markRead, markUnread };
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
