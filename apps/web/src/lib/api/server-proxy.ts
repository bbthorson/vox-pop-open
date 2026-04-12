import { promptService } from '@/services/prompts';
import { feedService } from '@/services/feeds';
import { replyService } from '@/services/replies';
import { userService, getCachedUserByUid } from '@/services/users';

/**
 * serverProxy acts as the strict boundary between Next.js Server Components
 * and the database/backend layer. Server Components MUST NOT import from `services/*` directly.
 *
 * TODO(decoupling): Replace these internal service calls with network `fetch()` calls
 * to our API routes when moving to a decoupled AT Protocol / PDS architecture.
 * Because all Server Components use this cleanly decoupled API, migrating the architecture
 * will require zero changes to our React component tree.
 */
export const serverProxy = {
  prompts: {
    getPromptsForUser: (...args: Parameters<typeof promptService.getPromptsForUser>) => promptService.getPromptsForUser(...args),
    getPromptsForOrgContext: (...args: Parameters<typeof promptService.getPromptsForOrgContext>) => promptService.getPromptsForOrgContext(...args),
    getPromptData: (...args: Parameters<typeof promptService.getPromptData>) => promptService.getPromptData(...args),
  },
  replies: {
    getRepliesForPrompt: (...args: Parameters<typeof replyService.getRepliesForPrompt>) => replyService.getRepliesForPrompt(...args),
  },
  feeds: {
    getPeopleList: (...args: Parameters<typeof feedService.getPeopleList>) => feedService.getPeopleList(...args),
    getUserProfileDataByUid: (...args: Parameters<typeof feedService.getUserProfileDataByUid>) => feedService.getUserProfileDataByUid(...args),
  },
  users: {
    getCachedUserByUid: (...args: Parameters<typeof getCachedUserByUid>) => getCachedUserByUid(...args),
    getUserDataByUid: (...args: Parameters<typeof userService.getUserDataByUid>) => userService.getUserDataByUid(...args),
    getAllPublicHandles: (...args: Parameters<typeof userService.getAllPublicHandles>) => userService.getAllPublicHandles(...args),
  }
};
