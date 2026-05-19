import 'server-only';
import { cache } from 'react';
import type { CoreServices } from '@vox-pop/core/ports/core-services';
import { promptService } from './prompts';
import { userService } from './users';
import { organizationService } from './organizations';
import { replyService } from './replies';
import { rssService } from '@vox-pop/core/services/rss';
import { hydrationService } from './hydration';

/**
 * Firebase-wired implementation of the `CoreServices` interface.
 *
 * This file is the single place where core-service wiring touches the
 * concrete Firebase-backed singletons. Core-destined files depend only on
 * the contract interfaces in `core-services.ts` and receive this binding
 * via constructor injection. When those files physically move to
 * `packages/core/`, the import of this module stays in `apps/web/`.
 *
 * ## RSC caching
 *
 * `userService.getUserDataByUid` is wrapped with React `cache()` so that
 * multiple layers of a Server Component render (e.g., `generateMetadata`
 * and the page component resolving the same user) share a single fetch.
 * The contract interface is unwrapped on purpose: caching is a concern of
 * the binding, not the service surface.
 *
 * Other per-call React-cache wrappers live next to their call sites (e.g.,
 * `getCachedUserProfileData` in `feeds.ts`).
 */

const cachedGetUserDataByUid = cache((uid: string) => userService.getUserDataByUid(uid));

export const firebaseCoreServices: CoreServices = {
    hydration: {
        hydratePrompt: (document, prefetchedAuthor) =>
            hydrationService.hydratePrompt(document, prefetchedAuthor),
        hydrateReply: (record, knownRecipient, preloadedAuthor) =>
            hydrationService.hydrateReply(record, knownRecipient, preloadedAuthor),
        hydrateRepliesWithRecipient: (records, recipient, options) =>
            hydrationService.hydrateRepliesWithRecipient(records, recipient, options),
        hydrateOrganization: (record, currentUserRole) =>
            hydrationService.hydrateOrganization(record, currentUserRole),
        hydrateOrganizations: (records, currentUserId) =>
            hydrationService.hydrateOrganizations(records, currentUserId),
        hydrateMembers: (records) => hydrationService.hydrateMembers(records),
        hydrateInvite: (record, prefetchedOrgName) =>
            hydrationService.hydrateInvite(record, prefetchedOrgName),
    },
    prompts: {
        getPromptsForUser: (userId, limit, lastPromptId, publicOnly) =>
            promptService.getPromptsForUser(userId, limit, lastPromptId, publicOnly),
        getPromptsForOrgContext: (orgId, limit, lastPromptId, publicOnly) =>
            promptService.getPromptsForOrgContext(orgId, limit, lastPromptId, publicOnly),
        getPromptRecord: (promptId) => promptService.getPromptRecord(promptId),
        getPromptRecordsByIds: (ids) => promptService.getPromptRecordsByIds(ids),
        createPrompt: (input) => promptService.createPrompt(input),
    },
    users: {
        getUserData: (handle) => userService.getUserData(handle),
        getUserDataByUid: cachedGetUserDataByUid,
        getUsersByIds: (uids, options) => userService.getUsersByIds(uids, options),
        ensureUserExists: (uid) => userService.ensureUserExists(uid),
    },
    organizations: {
        getOrganizationBySlug: (slug, currentUserId) =>
            organizationService.getOrganizationBySlug(slug, currentUserId),
    },
    replies: {
        getRepliesForPrompts: (promptIds, recipient, options) =>
            replyService.getRepliesForPrompts(promptIds, recipient, options),
    },
    rss: {
        parseFeed: (url, limit) => rssService.parseFeed(url, limit),
    },
};
