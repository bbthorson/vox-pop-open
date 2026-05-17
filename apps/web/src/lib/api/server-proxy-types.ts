import type { PromptService } from '@vox-pop/core/services/prompts';
import type { FeedService } from '@vox-pop/core/services/feeds';
import type { UserService } from '@vox-pop/core/services/users';
import type { OrganizationService } from '@vox-pop/core/services/organizations';
import type { ReplyFeedFilters } from '@vox-pop/core/services/replies';
import type { ReplyView } from 'shared/types';

/**
 * Contract for the `serverProxy` API surface — what RSC code can call.
 *
 * Historically this type was `typeof inprocessImpl` (derived from the
 * in-process Firebase-bound shim that lived in `server-proxy-inprocess.ts`).
 * That shim was retired once every method moved to `httpImpl` (PR #411
 * completed the strangler), so the contract now lives in its own file —
 * decoupled from any implementation. The name `InprocessImpl` is preserved
 * for diff minimality; a future PR can rename to `ServerProxyContract` if
 * we want.
 *
 * Where signatures come from:
 *   - Most methods reuse the corresponding service-class method types via
 *     indexed access (e.g. `PromptService['getPromptData']`). When the
 *     service signature changes, the proxy contract picks it up automatically.
 *   - The three reply orchestrators (`getRepliesForPrompt`, `getFeed`,
 *     `getById`) have hand-written signatures because they don't 1:1 map
 *     to a single underlying service method — the proxy collapses
 *     orchestration into the caller-facing shape.
 *   - The `getCached*` methods (React `cache()` wrappers) reuse the
 *     underlying service method's signature; the cache wrapper is
 *     transparent.
 */
export interface InprocessImpl {
    prompts: {
        getPromptsForUser: PromptService['getPromptsForUser'];
        getPromptsForOrgContext: PromptService['getPromptsForOrgContext'];
        getPromptData: PromptService['getPromptData'];
        getCachedPromptData: PromptService['getPromptData'];
    };
    replies: {
        // Caller-facing shape — the orchestrator collapses the service's
        // `(viewerUid, prompt, recipient, options?)` signature down to the
        // identifiers needed to re-derive server-side.
        getRepliesForPrompt: (
            promptId: string,
            viewerUid: string | null,
            options?: { includeArchived?: boolean },
        ) => Promise<ReplyView[]>;
        getFeed: (
            filters?: ReplyFeedFilters,
            pagination?: { limit?: number; cursor?: string | null },
        ) => Promise<{ replies: ReplyView[]; nextCursor: string | null }>;
        getById: (replyId: string) => Promise<ReplyView | null>;
    };
    feeds: {
        getPeopleList: FeedService['getPeopleList'];
        getUserProfileDataByUid: FeedService['getUserProfileDataByUid'];
        // `getCached*` are React `cache()` wrappers around the underlying
        // FeedService methods; same signatures.
        getCachedUserProfileData: FeedService['getUserProfileData'];
        getCachedHandleResolution: FeedService['resolveHandle'];
        getCachedOrgProfileData: FeedService['getOrgProfileData'];
    };
    users: {
        getCachedUserByUid: UserService['getUserDataByUid'];
        getCachedUserData: UserService['getUserData'];
        getUserDataByUid: UserService['getUserDataByUid'];
        getAllPublicHandles: UserService['getAllPublicHandles'];
    };
    organizations: {
        getUserOrganizations: OrganizationService['getUserOrganizations'];
        getOrganization: OrganizationService['getOrganization'];
        getOrganizationBySlug: OrganizationService['getOrganizationBySlug'];
        getMembers: OrganizationService['getMembers'];
    };
}
