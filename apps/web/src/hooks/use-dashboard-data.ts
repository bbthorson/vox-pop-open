import { useMemo } from 'react';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { adaptPrompt, adaptPromptPage, adaptReplyPage } from '@vox-pop/bff-client/bff-reads';
import { useAuthedInfiniteQuery, useAuthedQuery } from '@/hooks/use-authed-query';
import type { PromptView } from 'shared/types/views';
import { promptListPath, useActiveOrgId } from '@/components/features/dashboard/active-org';

/**
 * The Prompts tab's reads, all against the Vox Pop BFF (Stream 4 F7 H).
 * Every response is an Antiphony composed shape and is adapted to the legacy
 * `PromptView`/`ReplyView` the components render — see `bff-reads.ts`.
 */

/** A page of the BFF's list responses, before adaptation. */
interface WirePage {
    items: unknown[];
    nextCursor: string | null;
}

interface UseDashboardDataProps {
    searchQuery?: string;
    activePromptId?: string | null;
    showArchived?: boolean;
}

export function useDashboardData({ searchQuery = '', activePromptId, showArchived = false }: UseDashboardDataProps = {}) {
    const authenticatedApi = useAuthenticatedApi();
    // In an org context the list is the org's (`active-org.tsx`). The personal
    // key keeps its old shape, so `page.tsx`'s seed and every `['prompts']`
    // invalidation match either way.
    const orgId = useActiveOrgId();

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
        queryKey: orgId ? ['prompts', searchQuery, orgId] : ['prompts', searchQuery],
        // One "page" holding EVERY prompt, walked from the first cursor here.
        // The tab sorts, searches and filters this list client-side, so it has
        // to be complete — and `page.tsx` seeds the cache the same way. Fetching
        // 20 at a time meant a refetch (after archiving, say) re-ran page one
        // only and cut the seeded list back to the newest 20.
        queryFn: async ({ pageParam }) => {
            const items: PromptView[] = [];
            let cursor: string | undefined = pageParam;
            let pages = 0;
            do {
                if (++pages > 50) break;
                // The org list caps a page at 50 (two batched Antiphony reads).
                const params = new URLSearchParams({ limit: orgId ? '50' : '100' });
                if (cursor) params.set('cursor', cursor);
                // NOTE: `q` is accepted by the client but IGNORED by the BFF — its
                // prompt list has no text filter (Antiphony has no text query). The
                // prompt search box filters the loaded list client-side.
                if (searchQuery) params.set('q', searchQuery);
                const page = adaptPromptPage(
                    await authenticatedApi.getData<WirePage>(`${promptListPath(orgId)}?${params.toString()}`),
                );
                items.push(...page.items);
                cursor = page.nextCursor ?? undefined;
            } while (cursor);
            return { items, nextCursor: null };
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
                return adaptPrompt(await authenticatedApi.getData<unknown>(`/prompts/${encodeURIComponent(activePromptId)}`));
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
            // The BFF has no `GET /replies?promptId=` — a prompt's replies are a
            // THREAD read (`GET /prompts/:id/replies`), which is the same
            // question asked the way the protocol models it. The old flat form
            // 404s there, so this is a repoint, not a preference.
            const page = adaptReplyPage(
                await authenticatedApi.getData<WirePage>(
                    `/prompts/${encodeURIComponent(activePromptId)}/replies?limit=100`,
                ),
            );
            // Archived is app-layer state the BFF composes onto each reply but
            // does not filter on (its thread read has no status param), so the
            // "show archived" toggle is applied here.
            return showArchived
                ? page.items
                : page.items.filter((r) => r.record.status !== 'archived');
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
