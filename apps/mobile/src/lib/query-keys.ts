/**
 * Centralized React Query keys.
 *
 * One module so invalidation stays honest: a mutation that needs to refresh the
 * inbox references `queryKeys.inbox.feed()` rather than restating a literal
 * array that silently stops matching when the shape changes.
 *
 * Keys are hierarchical — `['inbox']` invalidates every inbox query, while
 * `['inbox', 'feed', filters]` targets one page. This mirrors the convention in
 * apps/web so the two clients stay legible to the same reader.
 */

export const queryKeys = {
    inbox: {
        all: ['inbox'] as const,
        feed: (filters?: Record<string, unknown>) =>
            filters ? (['inbox', 'feed', filters] as const) : (['inbox', 'feed'] as const),
        detail: (replyId: string) => ['inbox', 'detail', replyId] as const,
    },
    prompts: {
        all: ['prompts'] as const,
        list: (filters?: Record<string, unknown>) =>
            filters ? (['prompts', 'list', filters] as const) : (['prompts', 'list'] as const),
        detail: (promptId: string) => ['prompts', 'detail', promptId] as const,
    },
} as const;
