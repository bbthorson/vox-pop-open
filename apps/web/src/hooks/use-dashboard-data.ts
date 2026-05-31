import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { PromptView, ReplyView } from 'shared/types';
import { useMemo } from 'react';
import { useAuthenticatedApi } from '@/components/auth/use-authenticated-api';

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
    } = useInfiniteQuery({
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
    const { data: deepLinkedPrompt } = useQuery({
        queryKey: ['prompt', activePromptId],
        queryFn: async () => {
            if (!activePromptId) return null;
            try {
                // The API endpoint `/api/v1/prompts/:promptId` returns an envelope: `{ success: true, data: PromptView }`
                const res = await authenticatedApi.get<{ success: boolean; data: PromptView }>(`/prompts/${activePromptId}`);
                return res.data;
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
    } = useQuery({
        queryKey: ['replies', activePromptId, showArchived],
        queryFn: async () => {
            if (!activePromptId) return [];
            const params = new URLSearchParams({ promptId: activePromptId });
            if (showArchived) params.set('includeArchived', 'true');
            // The API endpoint `/api/v1/replies` returns an envelope: `{ success: true, replies: ReplyView[] }`
            const res = await authenticatedApi.get<{ success: boolean; replies: ReplyView[] }>(`/replies?${params.toString()}`);
            return res.replies;
        },
        enabled: !!activePromptId,
    });

    return {
        allPrompts,
        activePrompt,
        replies,
        isLoadingPrompts,
        isLoadingReplies,
        fetchNextPage,
        hasNextPage,
        isFetchingNextPage,
        refetchReplies
    };
}
