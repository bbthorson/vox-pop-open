import { promptService, getCachedPromptData } from '@/services/prompts';
import { feedService, getCachedUserProfileData, getCachedHandleResolution, getCachedOrgProfileData } from '@/services/feeds';
import { replyService } from '@/services/replies';
import { userService, getCachedUserByUid, getCachedUserData } from '@/services/users';
import { organizationService } from '@/services/organizations';

/**
 * serverProxy acts as the strict boundary between Next.js Server Components
 * and the database/backend layer. Server Components MUST NOT import from `services/*` directly.
 *
 * TODO(decoupling): Replace these internal service calls with network `fetch()` calls
 * to our API routes when moving to a decoupled AT Protocol / PDS architecture.
 * Because all Server Components use this cleanly decoupled API, migrating the architecture
 * will require zero changes to our React component tree.
 *
 * Convention: methods named `getCached*` use React's `cache()` for request-scoped
 * deduplication. Prefer these in Server Components when the same data may be read
 * more than once per request (e.g., page + generateMetadata + opengraph-image).
 */
export const serverProxy = {
  prompts: {
    getPromptsForUser: (...args: Parameters<typeof promptService.getPromptsForUser>) => promptService.getPromptsForUser(...args),
    getPromptsForOrgContext: (...args: Parameters<typeof promptService.getPromptsForOrgContext>) => promptService.getPromptsForOrgContext(...args),
    getPromptData: (...args: Parameters<typeof promptService.getPromptData>) => promptService.getPromptData(...args),
    getCachedPromptData: (...args: Parameters<typeof getCachedPromptData>) => getCachedPromptData(...args),
  },
  replies: {
    getRepliesForPrompt: (...args: Parameters<typeof replyService.getRepliesForPrompt>) => replyService.getRepliesForPrompt(...args),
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
};
