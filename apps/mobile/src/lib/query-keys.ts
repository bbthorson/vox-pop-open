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
        /**
         * One filtered feed. Called with no argument it is the PREFIX matching
         * every filter combination — which is how `useMarkRead` patches the
         * cleared dot into whichever feeds happen to be cached without knowing
         * what the screen is currently filtered by.
         */
        feed: (filters?: Record<string, unknown>) =>
            filters ? (['inbox', 'feed', filters] as const) : (['inbox', 'feed'] as const),
        /** Search results. Same prefix trick as `feed` when called bare. */
        search: (query?: string, filters?: Record<string, unknown>) =>
            query != null
                ? (['inbox', 'search', query, filters ?? {}] as const)
                : (['inbox', 'search'] as const),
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
        invites: () => ['organizations', 'invites'] as const,
    },
    /**
     * Push registration for THIS device — OS permission plus whether the BFF
     * holds this device's FCM token. Device-scoped rather than viewer-scoped,
     * but it still belongs to the session: the token list is per-user, so
     * sign-out clearing the cache is correct here too.
     */
    notifications: {
        all: ['notifications'] as const,
        push: () => ['notifications', 'push'] as const,
    },
    /**
     * The viewer's audience — the Relationships tab.
     *
     * `list` holds the collapsed people roster (one network entry for the whole
     * tab; the device-contact join happens on read, see `use-people.ts`).
     * `notes` and `activity` are per-person and keyed by the target's immutable
     * uid, never the mutable handle.
     */
    people: {
        all: ['people'] as const,
        list: () => ['people', 'list'] as const,
        notes: (targetUid: string) => ['people', 'notes', targetUid] as const,
        activity: (targetUid: string) => ['people', 'activity', targetUid] as const,
    },
    /**
     * The sync engine's own state. Reads local SQLite rather than the network,
     * but it belongs here anyway: the settings badge and the stuck-writes
     * screen both render it, and a retry from one has to refresh the other.
     */
    sync: {
        all: ['sync'] as const,
        /** Writes the engine has given up on. */
        stuck: () => ['sync', 'stuck'] as const,
    },
    prompts: {
        all: ['prompts'] as const,
        list: (filters?: Record<string, unknown>) =>
            filters ? (['prompts', 'list', filters] as const) : (['prompts', 'list'] as const),
        detail: (promptId: string) => ['prompts', 'detail', promptId] as const,
    },
} as const;
