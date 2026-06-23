import type { PromptView, ReplyView } from 'shared/types/views';
import { useMemo } from 'react';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { useAuthedInfiniteQuery, useAuthedQuery } from '@/hooks/use-authed-query';

// Paginated standard shape post envelope-Phase-3: `data.items` holds
// the array, `data.nextCursor` the cursor. `apiData<PromptPage>` unwraps
// the outer `{success, data}`.
interface PromptPage {
    items: PromptView[];
    nextCursor: string | null;
}

interface UseDashboardDataProps {
    searchQuery?: string;
    activePromptId?: string | null;
    showArchived?: boolean;
}

export function useDashboardData({ searchQuery = '', activePromptId, showArchived = false }: UseDashboardDataProps = {}) {
    const authenticatedApi = useAuthenticatedApi();

    // 1. Prompts Query
    // Note: RecentPromptsListClient's onSnapshot listener writes into this cache
    // via queryClient.setQueryData(['prompts', '']). This hook reads from cache
    // and only fetches from the API as a fallback (e.g., search queries).
    const {
        data: promptsData,
        fetchNextPage,
        hasNextPage,
        isFetchingNextPage,
        isLoading: isLoadingPrompts,
        isError: isErrorPrompts,
        refetch: refetchPrompts,
        isAuthHydrating,
    } = useAuthedInfiniteQuery({
        queryKey: ['prompts', searchQuery],
        queryFn: ({ pageParam }) => {
            const params = new URLSearchParams({ limit: '20' });
            if (pageParam) params.set('cursor', pageParam);
            if (searchQuery) params.set('q', searchQuery);
            return authenticatedApi.getData<PromptPage>(`/prompts?${params.toString()}`);
        },
        getNextPageParam: (lastPage) => lastPage.nextCursor,
        initialPageParam: undefined as string | undefined,
        refetchOnMount: false,
    });

    const allPrompts = useMemo(() => {
        return promptsData?.pages.flatMap((page) => page.items) || [];
    }, [promptsData]);

    // 2. Deep Linked Prompt Query (if not in list)
    const { data: deepLinkedPrompt } = useAuthedQuery({
        queryKey: ['prompt', activePromptId],
        queryFn: async () => {
            if (!activePromptId) return null;
            try {
                // `getData` unwraps the standard `{ success, data }` envelope.
                return await authenticatedApi.getData<PromptView>(`/prompts/${activePromptId}`);
            } catch {
                return null;
            }
        },
        enabled: !!activePromptId && !allPrompts.find(p => p.record.id === activePromptId),
    });

    // Resolve the full prompt object
    const activePrompt = useMemo(() =>
        allPrompts.find(p => p.record.id === activePromptId) || deepLinkedPrompt || null,
    [allPrompts, activePromptId, deepLinkedPrompt]);

    // 3. Replies Query
    const {
        data: replies = [],
        isLoading: isLoadingReplies,
        refetch: refetchReplies
    } = useAuthedQuery({
        queryKey: ['replies', activePromptId, showArchived],
        queryFn: async () => {
            if (!activePromptId) return [];
            const params = new URLSearchParams({ promptId: activePromptId });
            if (showArchived) params.set('includeArchived', 'true');
            // `/api/v1/replies` returns the standard `{ success, data: ReplyView[] }`
            // envelope; `getData` unwraps it to the array. (The previous `.get`
            // read a non-existent `res.replies`, silently yielding `undefined`.)
            return await authenticatedApi.getData<ReplyView[]>(`/replies?${params.toString()}`);
        },
        enabled: !!activePromptId,
    });

    return {
        allPrompts,
        activePrompt,
        replies,
        // Treat the auth-hydration window as loading so the list shows skeletons
        // rather than an empty flash before the gated query fires.
        isLoadingPrompts: isLoadingPrompts || isAuthHydrating,
        isErrorPrompts,
        refetchPrompts,
        // Same guard for the replies query, but only when a prompt is actually
        // selected — otherwise replies are legitimately empty, not loading.
        isLoadingReplies: isLoadingReplies || (isAuthHydrating && !!activePromptId),
        fetchNextPage,
        hasNextPage,
        isFetchingNextPage,
        refetchReplies
    };
}
