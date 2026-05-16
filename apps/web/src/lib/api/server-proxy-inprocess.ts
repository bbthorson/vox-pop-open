import 'server-only';
import { z } from 'zod';
import { promptService, getCachedPromptData } from '@/services/prompts';
import { feedService, getCachedUserProfileData, getCachedHandleResolution, getCachedOrgProfileData } from '@/services/feeds';
import { replyService } from '@/services/replies';
import { userService, getCachedUserByUid, getCachedUserData } from '@/services/users';
import { organizationService } from '@/services/organizations';
import { toReplyViewPublic, type ReplyView, ReplyViewSchema } from 'shared/types';
import type { ReplyFeedFilters } from '@vox-pop/core/services/replies';
import { coreApiFetch, CoreApiFetchError, withQuery } from './core-api-fetch';

/**
 * Convert a Date to ISO string, returning undefined for missing or Invalid
 * Date inputs. Defends the orchestrator URL-builders against malformed Date
 * filters — `Invalid Date.toISOString()` throws RangeError, which would
 * surface as an opaque client crash instead of just omitting the filter.
 */
function toIsoIfValid(d: Date | undefined): string | undefined {
    if (!d || Number.isNaN(d.getTime())) return undefined;
    return d.toISOString();
}

/**
 * In-process `serverProxy` implementation — direct service-layer calls, no
 * HTTP. This is the default transport and always the fallback for methods
 * the HTTP transport hasn't ported yet. Un-wrapped: `withTiming` is applied
 * in the router ([server-proxy.ts](./server-proxy.ts)) so both transports
 * share one instrumentation path.
 */
export const inprocessImpl = {
    prompts: {
        getPromptsForUser: (...args: Parameters<typeof promptService.getPromptsForUser>) => promptService.getPromptsForUser(...args),
        getPromptsForOrgContext: (...args: Parameters<typeof promptService.getPromptsForOrgContext>) => promptService.getPromptsForOrgContext(...args),
        getPromptData: (...args: Parameters<typeof promptService.getPromptData>) => promptService.getPromptData(...args),
        getCachedPromptData: (...args: Parameters<typeof getCachedPromptData>) => getCachedPromptData(...args),
    },
    replies: {
        // Adapts the simplified `(promptId, viewerUid, options?)` serverProxy
        // signature to `replyService.getRepliesForPrompt`'s 4-arg service
        // contract. The service stays pure business logic; orchestration
        // (prompt lookup, recipient derivation, owner-aware projection)
        // lives here and in the HTTP endpoint so both transports behave
        // identically: author gets full `ReplyView[]` with CRM fields;
        // everyone else gets `ReplyViewPublic[]`.
        getRepliesForPrompt: async (
            promptId: string,
            viewerUid: string | null,
            options?: { includeArchived?: boolean },
        ): Promise<ReplyView[]> => {
            const prompt = await promptService.getPromptData(promptId);
            if (!prompt) return [];

            const isAuthor = viewerUid !== null && viewerUid === prompt.record.authorId;

            // Non-live prompts return an empty list for non-authors so the
            // method doesn't leak reply existence on archived / deleted /
            // draft prompts.
            if (!isAuthor && prompt.record.status !== 'live') return [];

            const replies = await replyService.getRepliesForPrompt(
                viewerUid ?? '',
                { id: prompt.record.id, authorId: prompt.record.authorId, status: prompt.record.status },
                prompt.author,
                options,
            );

            return isAuthor ? replies : replies.map(toReplyViewPublic);
        },
        /**
         * Cross-prompt reply feed — paginated, reverse-chronological. Hybrid
         * orchestrator per `specs/data-separation.md` §12: HTTP-fetches the
         * canonical primitive from core-api's `/replies/feed`. Today there's
         * no enrichment merge step because reply enrichments
         * (`enrichments/replies/{id}`) haven't been split out yet (spec's
         * active migration candidate #1). When they are, this method gains a
         * Firestore-read leg for the enrichment fields and merges before
         * returning.
         *
         * Lives in `inprocessImpl` (not `server-proxy-http.ts`) deliberately:
         * orchestration is apps/web's job; the HTTP transport is reserved
         * for pure pass-throughs.
         */
        getFeed: async (
            filters?: ReplyFeedFilters,
            pagination?: { limit?: number; cursor?: string | null },
        ): Promise<{ replies: ReplyView[]; nextCursor: string | null }> => {
            const path = withQuery('/api/v1/replies/feed', {
                limit: pagination?.limit,
                cursor: pagination?.cursor ?? undefined,
                promptId: filters?.promptId,
                status: filters?.status,
                readStatus: filters?.readStatus,
                // Dates are serialized as ISO so they round-trip through the
                // URLSearchParams encoding; the endpoint's Zod refine accepts
                // any `Date.parse`-compatible string. Validity-check before
                // serializing — `Invalid Date.toISOString()` throws
                // RangeError, which would surface as an opaque client error
                // instead of just omitting the filter.
                dateFrom: toIsoIfValid(filters?.dateFrom),
                dateTo: toIsoIfValid(filters?.dateTo),
            });
            return coreApiFetch(
                path,
                z.object({
                    // Endpoint returns `ReplyViewPublic[]` — owner-only fields
                    // (top-level `notes`, `listenerPhoneNumber`) are stripped
                    // at the route layer. ReplyViewSchema accepts the stripped
                    // shape because those fields are optional on the wider schema;
                    // matching the same trick `replies.getRepliesForPrompt`
                    // uses in `server-proxy-http.ts`.
                    replies: z.array(ReplyViewSchema),
                    nextCursor: z.string().nullable(),
                }),
            );
        },
        /**
         * Single-reply lookup. HTTP-fetches `/api/v1/replies/{replyId}` from
         * core-api. Used to recover the detail pane when the URL deep-links
         * to a reply that has already scrolled past the loaded feed pages —
         * `useReplyFeed` is cursor-paginated and `find()` over the loaded
         * pages misses anything further back.
         *
         * Mirrors the `getFeed` envelope shape: returns the parsed
         * `ReplyView` on success, `null` on 404 (so callers can branch on a
         * "not found" without try/catch). 403 (foreign-owned private prompt)
         * still throws because that's an unexpected state for a deep-link
         * the user just clicked — surfacing it loudly is correct.
         */
        getById: async (replyId: string): Promise<ReplyView | null> => {
            try {
                const { reply } = await coreApiFetch(
                    `/api/v1/replies/${encodeURIComponent(replyId)}`,
                    z.object({
                        success: z.literal(true),
                        // Same ReplyViewSchema-accepts-public-shape trick the
                        // feed orchestrator uses: the endpoint strips
                        // owner-only fields server-side, but those slots are
                        // optional on the wider schema so parsing succeeds.
                        reply: ReplyViewSchema,
                    }),
                );
                return reply;
            } catch (err) {
                // `coreApiFetch` throws CoreApiFetchError on non-2xx with
                // the upstream status as a structured field. Map 404 to
                // `null` here so the deep-link hook can render a "this
                // reply is gone" state instead of an error toast.
                if (err instanceof CoreApiFetchError && err.status === 404) {
                    return null;
                }
                throw err;
            }
        },
    },
    feeds: {
        getPeopleList: (...args: Parameters<typeof feedService.getPeopleList>) => feedService.getPeopleList(...args),
        getUserProfileDataByUid: (...args: Parameters<typeof feedService.getUserProfileDataByUid>) => feedService.getUserProfileDataByUid(...args),
        getCachedUserProfileData: (...args: Parameters<typeof getCachedUserProfileData>) => getCachedUserProfileData(...args),
        getCachedHandleResolution: (...args: Parameters<typeof getCachedHandleResolution>) => getCachedHandleResolution(...args),
        getCachedOrgProfileData: (...args: Parameters<typeof getCachedOrgProfileData>) => getCachedOrgProfileData(...args),
    },
    users: {
        getCachedUserByUid: (...args: Parameters<typeof getCachedUserByUid>) => getCachedUserByUid(...args),
        getCachedUserData: (...args: Parameters<typeof getCachedUserData>) => getCachedUserData(...args),
        getUserDataByUid: (...args: Parameters<typeof userService.getUserDataByUid>) => userService.getUserDataByUid(...args),
        getAllPublicHandles: (...args: Parameters<typeof userService.getAllPublicHandles>) => userService.getAllPublicHandles(...args),
    },
    organizations: {
        getUserOrganizations: (...args: Parameters<typeof organizationService.getUserOrganizations>) => organizationService.getUserOrganizations(...args),
        getOrganization: (...args: Parameters<typeof organizationService.getOrganization>) => organizationService.getOrganization(...args),
        getOrganizationBySlug: (...args: Parameters<typeof organizationService.getOrganizationBySlug>) => organizationService.getOrganizationBySlug(...args),
        getMembers: (...args: Parameters<typeof organizationService.getMembers>) => organizationService.getMembers(...args),
    },
} as const;

export type InprocessImpl = typeof inprocessImpl;
