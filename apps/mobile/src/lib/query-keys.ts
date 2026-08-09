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
    /**
     * The signed-in viewer's own profile. Keyed without a uid: there is exactly
     * one viewer per session, and sign-out clears the whole cache — a uid in the
     * key would only make invalidation from the settings form more verbose.
     */
    profile: {
        all: ['profile'] as const,
        me: () => ['profile', 'me'] as const,
    },
    /**
     * Call routing. Two different services answer these — forwarding comes from
     * apps/telephony, voicemail routing from the BFF — but they are one screen
     * and one product concept, so they share a subtree and a single
     * invalidation.
     */
    callRouting: {
        all: ['call-routing'] as const,
        forwarding: () => ['call-routing', 'forwarding'] as const,
        /** Carrier dial codes, derived server-side from the forwarding config. */
        instructions: () => ['call-routing', 'instructions'] as const,
        voicemail: () => ['call-routing', 'voicemail'] as const,
    },
    /**
     * The viewer's organization memberships. Keyed without a uid for the same
     * reason `profile` is: one viewer per session, and sign-out clears the cache.
     */
    organizations: {
        all: ['organizations'] as const,
        mine: () => ['organizations', 'mine'] as const,
    },
    prompts: {
        all: ['prompts'] as const,
        list: (filters?: Record<string, unknown>) =>
            filters ? (['prompts', 'list', filters] as const) : (['prompts', 'list'] as const),
        detail: (promptId: string) => ['prompts', 'detail', promptId] as const,
    },
} as const;
