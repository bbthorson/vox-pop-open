import 'server-only';
import { promptService, getCachedPromptData } from '@/services/prompts';
import { feedService, getCachedUserProfileData, getCachedHandleResolution, getCachedOrgProfileData } from '@/services/feeds';
import { replyService } from '@/services/replies';
import { userService, getCachedUserByUid, getCachedUserData } from '@/services/users';
import { organizationService } from '@/services/organizations';
import { toReplyViewPublic, type ReplyView } from 'shared/types';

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
