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

/**
 * How often the list is re-read while a transcript it shows is being made.
 * Antiphony usually finishes in well under a minute; web polls at a similar pace.
 */
const TRANSCRIPT_POLL_MS = 5_000;

/**
 * Every prompt the viewer owns, newest first.
 *
 * Re-reads itself while any prompt's transcript is `pending`, and stops once
 * none is — so "Making captions…" turns into "Captions on" without a pull to
 * refresh, and an idle list costs nothing.
 */
export function usePrompts() {
    // Same auth gate as the inbox feed — see the note in `use-inbox.ts`.
    const { user } = useAuth();

    return useQuery<PromptItem[]>({
        queryKey: queryKeys.prompts.list(),
        queryFn: () => prompts.listPrompts(),
        enabled: user != null,
        refetchInterval: (query) =>
            query.state.data?.some((p) => p.transcriptStatus === 'pending') ? TRANSCRIPT_POLL_MS : false,
    });
}

/**
 * Ask for captions on a prompt that has none.
 *
 * On success the cached prompt is marked `pending` straight away rather than
 * waiting for the next read, which is what starts `usePrompts`' polling; that
 * read then reports the real status. A `ready` answer (a transcript existed
 * that this list had not seen) is written as-is.
 */
export function useRequestCaptions() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: (promptId: string) => prompts.requestTranscript(promptId),
        onSuccess: (status, promptId) => {
            queryClient.setQueryData<PromptItem[]>(queryKeys.prompts.list(), (items) =>
                items?.map((p) =>
                    p.id === promptId
                        ? { ...p, transcriptStatus: status === 'ready' ? 'ready' : 'pending' }
                        : p,
                ),
            );
            void queryClient.invalidateQueries({ queryKey: queryKeys.prompts.all });
        },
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
