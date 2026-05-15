import 'server-only';
import { withTiming } from './server-proxy-timing';
import { inprocessImpl, type InprocessImpl } from './server-proxy-inprocess';
import { httpImpl } from './server-proxy-http';

/**
 * serverProxy acts as the strict boundary between Next.js Server Components
 * and the database/backend layer. Server Components MUST NOT import from
 * `services/*` directly.
 *
 * Per-method routing (Phase 4a closure):
 *   - HTTP-bound methods call `httpImpl` → core-api over fetch. These are
 *     pure pass-throughs to core-api endpoints.
 *   - Inprocess-bound methods call `inprocessImpl` → apps/web's service
 *     layer. These are hybrid methods (people, organizations, org-context
 *     prompts) whose underlying data is apps/web-only per the
 *     data-separation rule. See specs/data-separation.md.
 *
 * Convention: methods named `getCached*` use React's `cache()` for
 * request-scoped deduplication. Prefer these in Server Components when the
 * same data may be read more than once per request.
 *
 * Both paths go through `withTiming`, so Cloud Logging rollups (per-method
 * + per-render p95) keep working regardless of binding.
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
        getPromptsForOrgContext: wrap('prompts.getPromptsForOrgContext', inprocessImpl.prompts.getPromptsForOrgContext),
        getPromptData: wrap('prompts.getPromptData', httpImpl.prompts.getPromptData),
        getCachedPromptData: wrap('prompts.getCachedPromptData', httpImpl.prompts.getCachedPromptData),
    },
    replies: {
        getRepliesForPrompt: wrap('replies.getRepliesForPrompt', httpImpl.replies.getRepliesForPrompt),
        // Hybrid orchestrator — HTTP-fetches the core-api primitive, will
        // gain an enrichment merge leg when reply notes split (per
        // specs/data-separation.md). Stays on inprocessImpl per §12.5.
        getFeed: wrap('replies.getFeed', inprocessImpl.replies.getFeed),
        getById: wrap('replies.getById', inprocessImpl.replies.getById),
    },
    feeds: {
        getPeopleList: wrap('feeds.getPeopleList', inprocessImpl.feeds.getPeopleList),
        getUserProfileDataByUid: wrap('feeds.getUserProfileDataByUid', httpImpl.feeds.getUserProfileDataByUid),
        getCachedUserProfileData: wrap('feeds.getCachedUserProfileData', httpImpl.feeds.getCachedUserProfileData),
        getCachedHandleResolution: wrap('feeds.getCachedHandleResolution', httpImpl.feeds.getCachedHandleResolution),
        getCachedOrgProfileData: wrap('feeds.getCachedOrgProfileData', inprocessImpl.feeds.getCachedOrgProfileData),
    },
    users: {
        getCachedUserByUid: wrap('users.getCachedUserByUid', httpImpl.users.getCachedUserByUid),
        getCachedUserData: wrap('users.getCachedUserData', httpImpl.users.getCachedUserData),
        getUserDataByUid: wrap('users.getUserDataByUid', httpImpl.users.getUserDataByUid),
        getAllPublicHandles: wrap('users.getAllPublicHandles', httpImpl.users.getAllPublicHandles),
    },
    organizations: {
        getUserOrganizations: wrap('organizations.getUserOrganizations', httpImpl.organizations.getUserOrganizations),
        getOrganization: wrap('organizations.getOrganization', inprocessImpl.organizations.getOrganization),
        getOrganizationBySlug: wrap('organizations.getOrganizationBySlug', inprocessImpl.organizations.getOrganizationBySlug),
        getMembers: wrap('organizations.getMembers', inprocessImpl.organizations.getMembers),
    },
};
