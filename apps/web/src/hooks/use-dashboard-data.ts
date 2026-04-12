import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { PromptView, ReplyView } from 'shared/types';
import { useMemo } from 'react';
import { api } from '@/lib/api/client';

interface PromptPage {
    data: PromptView[];
    nextCursor: string | null;
}

// API Fetchers
async function fetchPrompts({ pageParam, query }: { pageParam?: string; query?: string }): Promise<PromptPage> {
    const params = new URLSearchParams({ limit: '20' });
    if (pageParam) params.set('cursor', pageParam);
    if (query) params.set('q', query);

    return api.get<PromptPage>(`/prompts?${params.toString()}`);
}

async function fetchReplies(promptId: string, includeArchived = false) {
    const params = new URLSearchParams({ promptId });
    if (includeArchived) params.set('includeArchived', 'true');
    const data = await api.get<{ replies: ReplyView[] }>(`/replies?${params.toString()}`);
    return data.replies;
}

async function fetchSinglePrompt(promptId: string) {
    try {
        const data = await api.get<{ prompt: PromptView }>(`/prompts/${promptId}`);
        return data.prompt;
    } catch {
        return null;
    }
}

interface UseDashboardDataProps {
    searchQuery?: string;
    activePromptId?: string | null;
    showArchived?: boolean;
}

export function useDashboardData({ searchQuery = '', activePromptId, showArchived = false }: UseDashboardDataProps = {}) {
    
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
        queryFn: ({ pageParam }) => fetchPrompts({ pageParam, query: searchQuery }),
        getNextPageParam: (lastPage) => lastPage.nextCursor,
        initialPageParam: undefined as string | undefined,
        refetchOnMount: false,
    });

    const allPrompts = useMemo(() => {
        return promptsData?.pages.flatMap((page) => page.data) || [];
    }, [promptsData]);

    // 2. Deep Linked Prompt Query (if not in list)
    const { data: deepLinkedPrompt } = useQuery({
        queryKey: ['prompt', activePromptId],
        queryFn: () => activePromptId ? fetchSinglePrompt(activePromptId) : null,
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
        queryFn: () => activePromptId ? fetchReplies(activePromptId, showArchived) : [],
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
