import type {
    AdminAuditPage,
    AdminEnrichmentQueue,
    AdminProcessingHealth,
    AdminEnrichmentQueueStatus,
    AdminIdentity,
    AdminOverview,
    AdminContentDetail,
    AdminContentList,
    AdminReportQueue,
    AdminUserDetail,
    AdminUserSearch,
} from 'shared/api-codecs';
import type {
    PromptView,
    ReplyView,
    EnrichedReplier,
    HandleResolution,
    UserProfileData,
    OrganizationView,
    OrganizationViewPublic,
    ProfileView,
    ProfileViewBasic,
} from 'shared/types/views';

/**
 * Filters for the cross-prompt reply feed.
 *
 * **Relocated here from `@antiphony/core/services/replies` in Stream 4 E2**, when
 * `packages/core` was deleted with core-api. The BFF feed doesn't apply these
 * server-side (they're app-layer enrichment concerns with no Antiphony analogue,
 * so the client filters), but the type still shapes the SSR-seed / client-hook
 * cache key, so it lives on next to the contract that uses it.
 */
export interface ReplyFeedFilters {
    promptId?: string;
    status?: 'live' | 'archived' | 'all';
    dateFrom?: Date;
    dateTo?: Date;
    readStatus?: 'read' | 'unread' | 'all';
    /** Restrict to replies authored by this uid across the viewer's prompts. */
    authorUid?: string;
}

/**
 * Contract for the `serverProxy` API surface — what RSC code can call.
 *
 * The name `InprocessImpl` is historical: this used to be `typeof
 * inprocessImpl`, derived from an in-process Firebase-bound shim (retired in PR
 * #411 when the strangler completed). It later derived its signatures via
 * indexed access from the `@antiphony/core` service classes — until **Stream 4
 * E2** deleted that package with core-api, at which point the signatures became
 * the explicit, self-contained shapes below. That's a strict improvement: the
 * contract is now stated in terms of the shared VIEW types the methods actually
 * return, not the internal service methods that used to produce them.
 */
export interface InprocessImpl {
    prompts: {
        getPromptsForUser: (
            userId: string,
            limit?: number,
            lastPromptId?: string,
            publicOnly?: boolean,
        ) => Promise<PromptView[]>;
        getPromptsForOrgContext: (
            orgId: string,
            limit?: number,
            lastPromptId?: string,
            publicOnly?: boolean,
        ) => Promise<PromptView[]>;
        getPromptData: (promptId: string) => Promise<PromptView | null>;
        getCachedPromptData: (promptId: string) => Promise<PromptView | null>;
    };
    replies: {
        // Caller-facing shape — the orchestrator collapses the underlying
        // `(viewerUid, prompt, recipient, options?)` down to the identifiers
        // needed to re-derive server-side.
        getRepliesForPrompt: (
            promptId: string,
            viewerUid: string | null,
            options?: { includeArchived?: boolean },
        ) => Promise<ReplyView[]>;
        getFeed: (
            filters?: ReplyFeedFilters,
            pagination?: { limit?: number; cursor?: string | null },
        ) => Promise<{ items: ReplyView[]; nextCursor: string | null }>;
        getById: (replyId: string) => Promise<ReplyView | null>;
    };
    feeds: {
        getPeopleList: (userId: string, orgId?: string | null) => Promise<EnrichedReplier[]>;
        getCachedUserProfileData: (handle: string) => Promise<UserProfileData | null>;
        getCachedHandleResolution: (handle: string) => Promise<HandleResolution | null>;
        getCachedOrgProfileData: (
            slug: string,
        ) => Promise<{ org: OrganizationViewPublic; prompts: PromptView[] } | null>;
    };
    users: {
        getCachedUserByUid: (uid: string) => Promise<ProfileView | null>;
        getCachedUserData: (handle: string) => Promise<ProfileViewBasic | null>;
        getUserDataByUid: (uid: string) => Promise<ProfileView | null>;
        getAllPublicHandles: () => Promise<string[]>;
    };
    organizations: {
        getUserOrganizations: (userId: string) => Promise<OrganizationView[]>;
    };
    /**
     * The internal operator console (`specs/admin-dashboard.md`).
     *
     * **Both methods resolve to `null` when the BFF answers 404, and 404 is what
     * `requireAdmin()` returns to a non-admin.** So null here means "you are not
     * an admin" *or* "the surface isn't there" — indistinguishable by design
     * (§ 3.5), and the console treats them identically: render nothing.
     *
     * That is why neither method throws on rejection. A gate that has to
     * distinguish an authorization failure from a transport failure would need
     * the BFF to tell the two apart, which is exactly what the 404 posture
     * refuses to do.
     */
    admin: {
        getIdentity: () => Promise<AdminIdentity | null>;
        getOverview: () => Promise<AdminOverview | null>;
        getAudit: (cursor: string | null) => Promise<AdminAuditPage | null>;
        searchUsers: (q: string) => Promise<AdminUserSearch | null>;
        getUser: (uid: string) => Promise<AdminUserDetail | null>;
        getContent: (filter: AdminContentList['filter']) => Promise<AdminContentList | null>;
        getContentItem: (postId: string) => Promise<AdminContentDetail | null>;
        getReports: () => Promise<AdminReportQueue | null>;
        getEnrichmentQueue: (
            status: AdminEnrichmentQueueStatus,
        ) => Promise<AdminEnrichmentQueue | null>;
        getProcessingHealth: () => Promise<AdminProcessingHealth | null>;
    };
}
