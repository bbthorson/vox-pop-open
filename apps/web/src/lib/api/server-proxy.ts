import 'server-only';
import { withTiming } from './server-proxy-timing';
import { inprocessImpl, type InprocessImpl } from './server-proxy-inprocess';
import { httpImpl } from './server-proxy-http';

/**
 * serverProxy acts as the strict boundary between Next.js Server Components
 * and the database/backend layer. Server Components MUST NOT import from
 * `services/*` directly.
 *
 * Dispatches to one of two transports based on `SERVER_PROXY_TRANSPORT`:
 *   - `inprocess` (default) — direct service-layer calls.
 *   - `http` — calls the `/api/v1/*` parity endpoints over fetch. The HTTP
 *     transport is being rolled out one method at a time; un-ported methods
 *     silently fall back to in-process so the flag can be flipped without
 *     requiring all 17 methods to be ported at once.
 *
 * Convention: methods named `getCached*` use React's `cache()` for
 * request-scoped deduplication. Prefer these in Server Components when the
 * same data may be read more than once per request.
 *
 * Both transports go through `withTiming`, so Cloud Logging rollups
 * (per-method + per-render p95) keep working across the flag-flip. See
 * specs/decoupling-migration.md § Phase 3.1.
 */

const useHttp = process.env.SERVER_PROXY_TRANSPORT === 'http';

// `any[]` in the generic constraint is load-bearing: it lets `pick` accept
// any async-function signature while `withTiming` preserves that exact
// signature end-to-end. Stricter constraints here fight TypeScript's
// function-parameter variance.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyAsyncFn = (...args: any[]) => Promise<unknown>;

function pick<Fn extends AnyAsyncFn>(
    name: string,
    http: Fn | undefined,
    inproc: Fn,
): Fn {
    const chosen = useHttp && http ? http : inproc;
    return withTiming(name, chosen) as Fn;
}

export const serverProxy: InprocessImpl = {
    prompts: {
        getPromptsForUser: pick('prompts.getPromptsForUser', httpImpl.prompts?.getPromptsForUser, inprocessImpl.prompts.getPromptsForUser),
        getPromptsForOrgContext: pick('prompts.getPromptsForOrgContext', httpImpl.prompts?.getPromptsForOrgContext, inprocessImpl.prompts.getPromptsForOrgContext),
        getPromptData: pick('prompts.getPromptData', httpImpl.prompts?.getPromptData, inprocessImpl.prompts.getPromptData),
        getCachedPromptData: pick('prompts.getCachedPromptData', httpImpl.prompts?.getCachedPromptData, inprocessImpl.prompts.getCachedPromptData),
    },
    replies: {
        getRepliesForPrompt: pick('replies.getRepliesForPrompt', httpImpl.replies?.getRepliesForPrompt, inprocessImpl.replies.getRepliesForPrompt),
    },
    feeds: {
        getPeopleList: pick('feeds.getPeopleList', httpImpl.feeds?.getPeopleList, inprocessImpl.feeds.getPeopleList),
        getUserProfileDataByUid: pick('feeds.getUserProfileDataByUid', httpImpl.feeds?.getUserProfileDataByUid, inprocessImpl.feeds.getUserProfileDataByUid),
        getCachedUserProfileData: pick('feeds.getCachedUserProfileData', httpImpl.feeds?.getCachedUserProfileData, inprocessImpl.feeds.getCachedUserProfileData),
        getCachedHandleResolution: pick('feeds.getCachedHandleResolution', httpImpl.feeds?.getCachedHandleResolution, inprocessImpl.feeds.getCachedHandleResolution),
        getCachedOrgProfileData: pick('feeds.getCachedOrgProfileData', httpImpl.feeds?.getCachedOrgProfileData, inprocessImpl.feeds.getCachedOrgProfileData),
    },
    users: {
        getCachedUserByUid: pick('users.getCachedUserByUid', httpImpl.users?.getCachedUserByUid, inprocessImpl.users.getCachedUserByUid),
        getCachedUserData: pick('users.getCachedUserData', httpImpl.users?.getCachedUserData, inprocessImpl.users.getCachedUserData),
        getUserDataByUid: pick('users.getUserDataByUid', httpImpl.users?.getUserDataByUid, inprocessImpl.users.getUserDataByUid),
        getAllPublicHandles: pick('users.getAllPublicHandles', httpImpl.users?.getAllPublicHandles, inprocessImpl.users.getAllPublicHandles),
    },
    organizations: {
        getUserOrganizations: pick('organizations.getUserOrganizations', httpImpl.organizations?.getUserOrganizations, inprocessImpl.organizations.getUserOrganizations),
        getOrganization: pick('organizations.getOrganization', httpImpl.organizations?.getOrganization, inprocessImpl.organizations.getOrganization),
        getOrganizationBySlug: pick('organizations.getOrganizationBySlug', httpImpl.organizations?.getOrganizationBySlug, inprocessImpl.organizations.getOrganizationBySlug),
        getMembers: pick('organizations.getMembers', httpImpl.organizations?.getMembers, inprocessImpl.organizations.getMembers),
    },
};
