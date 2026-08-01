import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { useAuth } from '@/auth/AuthContext';
import { queryKeys } from '@/lib/query-keys';
import { findLivePrompt, type PromptItem } from '@/services/prompt-wire';
import * as prompts from '@/services/prompts';

/**
 * Prompt data hooks.
 *
 * No `placeholderData` here, unlike the inbox: prompts have no SQLite cache to
 * paint from, so a cold open genuinely has nothing to show and the screen
 * renders a skeleton. React Query's in-memory cache covers warm opens.
 */

/** Every prompt the viewer owns, newest first. */
export function usePrompts() {
    // Same auth gate as the inbox feed — see the note in `use-inbox.ts`.
    const { user } = useAuth();

    return useQuery<PromptItem[]>({
        queryKey: queryKeys.prompts.list(),
        queryFn: () => prompts.listPrompts(),
        enabled: user != null,
    });
}

/**
 * The prompt currently used as the voicemail greeting, plus the full list.
 *
 * Returned together because every screen that cares about one cares about the
 * other, and splitting them would fire the same query twice.
 */
export function useLivePrompt() {
    const query = usePrompts();
    const items = useMemo(() => query.data ?? [], [query.data]);
    const live = useMemo(() => findLivePrompt(items), [items]);
    return { ...query, items, live };
}

/** Archive or restore a prompt, then refresh the list. */
export function useSetPromptStatus() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: ({ promptId, status }: { promptId: string; status: 'live' | 'archived' }) =>
            prompts.setPromptStatus(promptId, status),
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.prompts.all });
        },
    });
}
