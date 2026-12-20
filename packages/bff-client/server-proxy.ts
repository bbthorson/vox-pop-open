import 'server-only';
import { withTiming } from './server-proxy-timing';
import type { InprocessImpl } from './server-proxy-types';
import { httpImpl } from './server-proxy-http';

/**
 * serverProxy is the strict boundary between Next.js Server Components and the
 * BFF (`apps/vox-pop-api`). Server Components MUST NOT reach for data access
 * directly; they go through serverProxy, which fans out to `httpImpl` → the
 * BFF over HTTP for every method.
 *
 * The contract (`InprocessImpl`) lives in `server-proxy-types.ts`. The name
 * `InprocessImpl` is historical — there is no longer an in-process binding;
 * every method is HTTP-bound. PR #411 retired the last 8 inprocess methods.
 *
 * Convention: methods named `getCached*` use React's `cache()` for
 * request-scoped deduplication. Prefer these in Server Components when the
 * same data may be read more than once per request.
 *
 * Calls go through `withTiming`, so Cloud Logging rollups (per-method + per-
 * render p95) keep working regardless of binding.
 */

// `any[]` in the generic constraint is load-bearing: it lets `wrap` accept
// any async-function signature while `withTiming` preserves that exact
// signature end-to-end. Stricter constraints here fight TypeScript's
// function-parameter variance.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyAsyncFn = (...args: any[]) => Promise<unknown>;

function wrap<Fn extends AnyAsyncFn>(name: string, fn: Fn): Fn {
    return withTiming(name, fn) as Fn;
}

export const serverProxy: InprocessImpl = {
    prompts: {
        getPromptsForUser: wrap('prompts.getPromptsForUser', httpImpl.prompts.getPromptsForUser),
        getPromptsForOrgContext: wrap('prompts.getPromptsForOrgContext', httpImpl.prompts.getPromptsForOrgContext),
        getPromptData: wrap('prompts.getPromptData', httpImpl.prompts.getPromptData),
        getCachedPromptData: wrap('prompts.getCachedPromptData', httpImpl.prompts.getCachedPromptData),
    },
    replies: {
        getRepliesForPrompt: wrap('replies.getRepliesForPrompt', httpImpl.replies.getRepliesForPrompt),
        getFeed: wrap('replies.getFeed', httpImpl.replies.getFeed),
        getById: wrap('replies.getById', httpImpl.replies.getById),
    },
    feeds: {
        getPeopleList: wrap('feeds.getPeopleList', httpImpl.feeds.getPeopleList),
        getCachedUserProfileData: wrap('feeds.getCachedUserProfileData', httpImpl.feeds.getCachedUserProfileData),
        getCachedHandleResolution: wrap('feeds.getCachedHandleResolution', httpImpl.feeds.getCachedHandleResolution),
        getCachedOrgProfileData: wrap('feeds.getCachedOrgProfileData', httpImpl.feeds.getCachedOrgProfileData),
    },
    users: {
        getCachedUserByUid: wrap('users.getCachedUserByUid', httpImpl.users.getCachedUserByUid),
        getCachedUserData: wrap('users.getCachedUserData', httpImpl.users.getCachedUserData),
        getUserDataByUid: wrap('users.getUserDataByUid', httpImpl.users.getUserDataByUid),
        getAllPublicHandles: wrap('users.getAllPublicHandles', httpImpl.users.getAllPublicHandles),
    },
    organizations: {
        getUserOrganizations: wrap('organizations.getUserOrganizations', httpImpl.organizations.getUserOrganizations),
    },
    admin: {
        getIdentity: wrap('admin.getIdentity', httpImpl.admin.getIdentity),
        getOverview: wrap('admin.getOverview', httpImpl.admin.getOverview),
        getAudit: wrap('admin.getAudit', httpImpl.admin.getAudit),
        searchUsers: wrap('admin.searchUsers', httpImpl.admin.searchUsers),
        getUser: wrap('admin.getUser', httpImpl.admin.getUser),
        getContent: wrap('admin.getContent', httpImpl.admin.getContent),
        getContentItem: wrap('admin.getContentItem', httpImpl.admin.getContentItem),
        getReports: wrap('admin.getReports', httpImpl.admin.getReports),
        getEnrichmentQueue: wrap('admin.getEnrichmentQueue', httpImpl.admin.getEnrichmentQueue),
        getProcessingHealth: wrap('admin.getProcessingHealth', httpImpl.admin.getProcessingHealth),
    },
};
