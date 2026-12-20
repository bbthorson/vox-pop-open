import 'server-only';
import { cache } from 'react';

import { z } from 'zod';
import {
    AdminAuditPageSchema,
    AdminEnrichmentQueueSchema,
    AdminProcessingHealthSchema,
    AdminIdentitySchema,
    AdminOverviewSchema,
    AdminUserDetailSchema,
    AdminUserSearchSchema,
    AdminContentDetailSchema,
    AdminContentListSchema,
    AdminReportQueueSchema,
    type AdminContentList,
    type AdminEnrichmentQueueStatus,
} from 'shared/api-codecs';
import {
    EnrichedReplierSchema,
    HandleResolutionSchema,
    OrganizationViewSchema,
    OrgProfileDataSchema,
    ProfileViewBasicSchema,
    ProfileViewSchema,
    PromptViewPublicSchema,
    ReplyViewPublicSchema,
} from 'shared/types/views';
import type { OrgProfileData, PromptView, UserProfileData } from 'shared/types/views';
import {
    OrgPromptSummaryWireSchema,
    PromptSummaryWireSchema,
    ComposedReplyViewWireSchema,
    promptSummaryToPromptView,
    antiphonyReplyToReplyView,
} from './antiphony-view-adapter';
import type { InprocessImpl, ReplyFeedFilters } from './server-proxy-types';
import {
    ADMIN_NULL_STATUSES,
    ServerProxyHttpError,
    decodeUidClaim,
    getJson,
    resolveBearerToken,
    setBearerTokenResolver,
    setClientIpResolver,
    withQuery,
} from './server-proxy-transport';

export { ServerProxyHttpError, setBearerTokenResolver, setClientIpResolver };

/**
 * Fetch a single prompt (`GET /api/v1/prompts/{id}` → `PromptSummaryView`;
 * 404 ⇒ null) and map it onto `PromptView`. Shared by the cached + uncached
 * `getPromptData` twins so both stay one line.
 */
async function fetchPrompt(promptId: string): Promise<PromptView | null> {
    const v = await getJson(
        `/api/v1/prompts/${encodeURIComponent(promptId)}`,
        PromptSummaryWireSchema.nullable(),
        { allowNull: true },
    );
    return v ? promptSummaryToPromptView(v) : null;
}

/**
 * Load a user profile by uid — and ONLY the viewer's own.
 */
async function fetchViewerProfile(uid: string): Promise<UserByUidResult> {
    const token = await resolveBearerToken();
    const viewerUid = token ? decodeUidClaim(token) : null;

    if (!viewerUid || viewerUid !== uid) {
        throw new Error(
            `serverProxy: profile-by-uid is viewer-scoped — refusing to read uid ${uid} ` +
                'as a different (or absent) viewer. Read another user by handle instead.',
        );
    }

    return getJson('/api/v1/users/me', ProfileViewSchema.nullable(), { allowNull: true });
}

/**
 * Parse one wire item and map it to a view, or return null (logging why) if it
 * doesn't parse. Every list read does per-item parsing for the same reason: one
 * malformed record must cost that one row, not the whole page.
 */
function adaptReply(raw: unknown, viewerUid: string, where: string) {
    const parsed = ComposedReplyViewWireSchema.safeParse(raw);
    if (parsed.success) return antiphonyReplyToReplyView(parsed.data, viewerUid);
    const recordId = (raw as { record?: { id?: unknown } })?.record?.id;
    console.warn(
        `[server-proxy] BFF ${where} reply parse failed (recordId=${typeof recordId === 'string' ? recordId : 'unknown'}):`,
        parsed.error.flatten(),
    );
    return null;
}

function adaptPrompt(raw: unknown, where: string) {
    const parsed = OrgPromptSummaryWireSchema.safeParse(raw);
    if (parsed.success) return promptSummaryToPromptView(parsed.data);
    const recordId = (raw as { record?: { id?: unknown } })?.record?.id;
    console.warn(
        `[server-proxy] BFF ${where} prompt parse failed (recordId=${typeof recordId === 'string' ? recordId : 'unknown'}):`,
        parsed.error.flatten(),
    );
    return null;
}

type ResolveHandleResult = Awaited<ReturnType<InprocessImpl['feeds']['getCachedHandleResolution']>>;
type UserProfileDataResult = Awaited<ReturnType<InprocessImpl['feeds']['getCachedUserProfileData']>>;
type PromptDataResult = Awaited<ReturnType<InprocessImpl['prompts']['getPromptData']>>;
type AllPublicHandlesResult = Awaited<ReturnType<InprocessImpl['users']['getAllPublicHandles']>>;
type UserByUidResult = Awaited<ReturnType<InprocessImpl['users']['getCachedUserByUid']>>;
type UserDataResult = Awaited<ReturnType<InprocessImpl['users']['getCachedUserData']>>;
type UserDataByUidResult = Awaited<ReturnType<InprocessImpl['users']['getUserDataByUid']>>;
type UserOrganizationsResult = Awaited<ReturnType<InprocessImpl['organizations']['getUserOrganizations']>>;
type PromptsForUserResult = Awaited<ReturnType<InprocessImpl['prompts']['getPromptsForUser']>>;
type RepliesForPromptResult = Awaited<ReturnType<InprocessImpl['replies']['getRepliesForPrompt']>>;
type ReplyByIdResult = Awaited<ReturnType<InprocessImpl['replies']['getById']>>;
type ReplyFeedResult = Awaited<ReturnType<InprocessImpl['replies']['getFeed']>>;
type PromptsForOrgContextResult = Awaited<ReturnType<InprocessImpl['prompts']['getPromptsForOrgContext']>>;
type CachedOrgProfileDataResult = Awaited<ReturnType<InprocessImpl['feeds']['getCachedOrgProfileData']>>;
type PeopleListResult = Awaited<ReturnType<InprocessImpl['feeds']['getPeopleList']>>;

type PartialHttpImpl = {
    [K in keyof InprocessImpl]?: Partial<InprocessImpl[K]>;
};

/**
 * Every prompt behind a paginated BFF list route, `pageSize` at a time (the BFF
 * caps a page at 100), adapted to `PromptView`.
 */
const MAX_PAGINATION_PAGES = 50;

async function getAllPromptPages(
    path: string,
    pageSize: number,
    startCursor: string | undefined,
    where: string,
): Promise<PromptView[]> {
    const prompts: PromptView[] = [];
    let cursor = startCursor;
    let pages = 0;
    do {
        if (++pages > MAX_PAGINATION_PAGES) break;
        const page = await getJson(
            withQuery(path, { limit: pageSize, cursor }),
            z.object({ items: z.array(z.unknown()), nextCursor: z.string().nullable() }),
        );
        for (const raw of page.items) {
            const view = adaptPrompt(raw, where);
            if (view) prompts.push(view);
        }
        cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return prompts;
}

// `satisfies` (not `:`) preserves the literal shape so consumers can index
// into `httpImpl.prompts.getPromptData` (etc.) without `!` non-null
// assertions — the compiler knows exactly which methods exist while still
// checking shape compatibility with `PartialHttpImpl`.
export const httpImpl = {
    replies: {
        // The viewer's cross-prompt inbox. `/replies/feed` fronts Antiphony
        // `GET /posts?rootAuthor=<viewer>` ("replies to my prompts"),
        // reverse-chronological and cursor-paginated.
        //
        // `filters` (status/readStatus/promptId/date) ARE forwarded and honored
        // server-side (the BFF applies them in-process after composition — see
        // `matchesReplyFilters` in the BFF's replies route). This SSR seed MUST
        // send the same filters the client hook (`use-reply-feed`'s `buildPath`)
        // will, or a deep-linked `?status=archived` would seed the archived cache
        // key with an unfiltered (live) first page and flash wrong data until the
        // client's refetch corrected it. `order` is intentionally not sent —
        // Antiphony has no sort param, so the BFF ignores it.
        getFeed: async (
            filters?: ReplyFeedFilters,
            pagination?: { limit?: number; cursor?: string | null },
        ): Promise<ReplyFeedResult> => {
            // Guard toISOString against an invalid Date (it throws RangeError) —
            // same defense the client hook's buildPath applies before serializing.
            const isoOrUndef = (d?: Date) => (d && !Number.isNaN(d.getTime()) ? d.toISOString() : undefined);
            const path = withQuery('/api/v1/replies/feed', {
                limit: pagination?.limit,
                cursor: pagination?.cursor ?? undefined,
                promptId: filters?.promptId,
                status: filters?.status,
                readStatus: filters?.readStatus,
                dateFrom: isoOrUndef(filters?.dateFrom),
                dateTo: isoOrUndef(filters?.dateTo),
            });
            // Per-item parse: one malformed reply (say, a historical row with a
            // busted `createdAt`) must not crash the whole inbox. Skip + log it
            // so bad records leave a breadcrumb, and render the rest.
            const page = await getJson(
                path,
                z.object({ items: z.array(z.unknown()), nextCursor: z.string().nullable() }),
            );
            const feedItems: ReplyFeedResult['items'] = [];
            for (const raw of page.items) {
                const view = adaptReply(raw, '', 'inbox');
                if (view) feedItems.push(view);
            }
            return { items: feedItems, nextCursor: page.nextCursor };
        },

        // Single-reply lookup — deep-link recovery in the Replies tab when the
        // URL carries a replyId that lives past the loaded feed pages. 404 ⇒
        // null (the "gone" state); the BFF gates visibility by acting actor, so
        // a reply the viewer may not see comes back as a 404 too.
        getById: async (replyId: string): Promise<ReplyByIdResult> => {
            const v = await getJson(
                `/api/v1/replies/${encodeURIComponent(replyId)}`,
                ComposedReplyViewWireSchema.nullable(),
                { allowNull: true },
            );
            return v ? antiphonyReplyToReplyView(v, '') : null;
        },

        // A prompt's whole thread. The endpoint is cursor-paginated (100/page)
        // but the dashboard's thread view wants ALL of it, so page to the end
        // rather than truncating at the first page.
        //
        // `includeArchived` is ignored: archived is per-REPLY app state the BFF
        // composes onto each item but doesn't filter on, so the caller filters.
        getRepliesForPrompt: async (
            promptId: string,
            viewerUid: string | null,
            _options?: { includeArchived?: boolean },
        ): Promise<RepliesForPromptResult> => {
            const replies: RepliesForPromptResult = [];
            let cursor: string | undefined;
            let pages = 0;
            do {
                if (++pages > MAX_PAGINATION_PAGES) break;
                const path = withQuery(`/api/v1/prompts/${encodeURIComponent(promptId)}/replies`, {
                    limit: 100,
                    cursor,
                });
                const page = await getJson(
                    path,
                    z.object({ items: z.array(z.unknown()), nextCursor: z.string().nullable() }),
                );
                for (const raw of page.items) {
                    const view = adaptReply(raw, viewerUid ?? '', 'thread');
                    if (view) replies.push(view);
                }
                cursor = page.nextCursor ?? undefined;
            } while (cursor);
            return replies;
        },
    },
    prompts: {
        // The viewer's own prompts. The BFF derives the viewer from auth, so
        // `userId`/`_publicOnly` are authoritative server-side and ignored here —
        // an RSC render can't talk the transport into listing someone else's
        // private prompts.
        //
        // EVERY prompt, not one page: `limit` is the page size and
        // `lastPromptId` where to start. Both callers want the whole list — the
        // Prompts tab sorts, searches and filters it client-side, and the
        // voicemail picker offers all of them — and stopping at the first page
        // silently hid every prompt past the newest 20.
        getPromptsForUser: async (
            _userId: string,
            limit: number = 100,
            lastPromptId?: string,
            _publicOnly: boolean = false,
        ): Promise<PromptsForUserResult> =>
            getAllPromptPages('/api/v1/prompts', limit, lastPromptId, 'list'),

        // Twins: the cached one wraps in React `cache()` for per-render dedup;
        // the plain one exists for callers that explicitly want to skip it.
        getPromptData: async (promptId: string): Promise<PromptDataResult> => fetchPrompt(promptId),
        getCachedPromptData: cache(
            async (promptId: string): Promise<PromptDataResult> => fetchPrompt(promptId),
        ),

        // Org-context prompt list — the dashboard's branch for a viewer with an
        // active org. The BFF now serves `/{orgId}/prompts` NATIVELY (membership
        // gate + the same Antiphony-composed read `/api/v1/prompts` uses), so this
        // parses the SAME wire shape as `getPromptsForUser` above and adapts it
        // through `adaptPrompt`.
        //
        // It previously parsed `PromptViewSchema` directly — core-api's legacy
        // shape — which is the tell that this path never made the Antiphony
        // migration: the BFF's proxy had been re-pointed at a service with no
        // organizations surface, so the call could only fail, and `getJson`
        // throws on non-2xx without `allowNull`. That throw reached the
        // dashboard's un-caught `Promise.all` and took the whole render down for
        // any user with an org. Both branches now speak one dialect.
        //
        // `publicOnly` is accepted for signature compatibility but no longer
        // forwarded: the BFF route scopes by membership + acting actor, and had
        // no `publicOnly` handling on the receiving end either.
        getPromptsForOrgContext: async (
            orgId: string,
            // The org list's page cap is 50 (two batched Antiphony reads).
            limit: number = 50,
            lastPromptId?: string,
            _publicOnly: boolean = false,
        ): Promise<PromptsForOrgContextResult> =>
            getAllPromptPages(
                `/api/v1/organizations/${encodeURIComponent(orgId)}/prompts`,
                limit,
                lastPromptId,
                'org-list',
            ),
    },
    feeds: {
        // Handle → user-or-org identity. The BFF owns this natively: it composes
        // its own Firestore identity with the org half.
        getCachedHandleResolution: cache(async (handle: string): Promise<ResolveHandleResult> => {
            // `allowNull` because this endpoint signals "no such handle" with a
            // 404, not a 200/null — pattern (b) in the getJson note above. Its
            // absence here was a live bug: `getCachedUserProfileData` below hits
            // the SAME URL with the option set, so one call mapped 404 to null
            // while this one threw. Every unknown handle therefore 500'd instead
            // of reaching the caller's not-found branch, which is why neither
            // Next's `notFound()` nor the Astro 404 path ever ran for the case
            // they exist to handle.
            return getJson(
                `/api/v1/resolve/${encodeURIComponent(handle)}`,
                HandleResolutionSchema.nullable(),
                { allowNull: true },
            );
        }),

        // The public creator profile: identity + their live prompts.
        getCachedUserProfileData: cache(async (handle: string): Promise<UserProfileDataResult> => {
            const resolution = await getJson(
                `/api/v1/resolve/${encodeURIComponent(handle)}`,
                HandleResolutionSchema.nullable(),
                { allowNull: true },
            );
            // Org handles are not served here (and, post-E2, not served at all —
            // see the org note on `getPeopleList`). A non-user handle is a null,
            // which the page renders as a 404.
            if (!resolution || resolution.type !== 'user') return null;
            const profileUser = resolution.profile;

            const page = await getJson(
                `/api/v1/prompts/by-author/${encodeURIComponent(profileUser.id)}`,
                z.object({ items: z.array(z.unknown()), nextCursor: z.string().nullable() }),
            );

            // Each prompt's author IS the profile owner; the empty `replies` slot
            // isn't read by the public profile. Two parse layers, and neither is
            // all-or-nothing: a valid wire prompt can still fail the narrower
            // PUBLIC shape (e.g. a title under its min length), and one bad prompt
            // must not blank the whole profile.
            const publicPromptSchema = PromptViewPublicSchema.extend({
                replies: z.array(ReplyViewPublicSchema),
            });
            const allPromptsWithReplies: UserProfileData['allPromptsWithReplies'] = [];
            for (const raw of page.items) {
                const view = adaptPrompt(raw, 'profile');
                if (!view) continue;
                const item = publicPromptSchema.safeParse({ ...view, author: profileUser, replies: [] });
                if (item.success) {
                    allPromptsWithReplies.push(item.data);
                } else {
                    console.warn(
                        `[server-proxy] profile prompt failed public-shape validation (recordId=${view.record.id}):`,
                        item.error.flatten(),
                    );
                }
            }

            return { profileUser, allPromptsWithReplies, repliers: [] };
        }),

        // The viewer's audience, from the BFF's write-time rollup.
        //
        // With an `orgId`, the org's shared audience (membership-gated by the
        // BFF, `specs/organizations.md` § 6 phase 3); without one, the viewer's
        // own. The viewer always comes from the forwarded session.
        getPeopleList: async (
            _userId: string,
            orgId?: string | null,
        ): Promise<PeopleListResult> => {
            return getJson(
                orgId ? `/api/v1/organizations/${encodeURIComponent(orgId)}/people` : '/api/v1/people',
                z.array(EnrichedReplierSchema),
            );
        },

        // Aggregated org-profile page, backing the org branch of apps/public's
        // `[handle]` route. The BFF now serves `/slug/{slug}/profile` NATIVELY
        // off OrganizationService.
        //
        // It previously proxied to core-api; after that deletion the proxy hit
        // Antiphony, which has no organizations surface, so this 404'd — and
        // because `allowNull` maps 404 to null, the page called `notFound()`.
        // Every org profile has been a silent hard 404 since. `allowNull` stays:
        // a genuinely unknown slug still 404s and still means null.
        //
        // `prompts` arrive in the BFF's wire shape and are adapted like the
        // user profile's, one at a time, so one bad prompt cannot blank the page.
        getCachedOrgProfileData: cache(async (slug: string): Promise<CachedOrgProfileDataResult> => {
            const data = await getJson(
                `/api/v1/organizations/slug/${encodeURIComponent(slug)}/profile`,
                OrgProfileDataSchema.extend({ prompts: z.array(z.unknown()) }).nullable(),
                { allowNull: true },
            );
            if (!data) return null;
            const prompts: OrgProfileData['prompts'] = [];
            for (const raw of data.prompts) {
                const view = adaptPrompt(raw, 'org-profile');
                if (!view) continue;
                const parsed = PromptViewPublicSchema.safeParse(view);
                if (parsed.success) {
                    prompts.push(parsed.data);
                } else {
                    console.warn(
                        `[server-proxy] org profile prompt failed public-shape validation (recordId=${view.record.id}):`,
                        parsed.error.flatten(),
                    );
                }
            }
            return { org: data.org, prompts };
        }),
    },
    users: {
        // Sitemap-style enumeration of every public handle.
        getAllPublicHandles: async (): Promise<AllPublicHandlesResult> => {
            return getJson('/api/v1/users/handles', z.array(z.string()));
        },

        // By UID: viewer-scoped, and throws for anyone else (see fetchViewerProfile).
        getCachedUserByUid: cache(async (uid: string): Promise<UserByUidResult> => {
            return fetchViewerProfile(uid);
        }),
        getUserDataByUid: async (uid: string): Promise<UserDataByUidResult> => {
            return fetchViewerProfile(uid);
        },

        // By HANDLE: the public, PII-stripped projection — this is the supported
        // way to read a user who isn't the viewer. 404 ⇒ null.
        getCachedUserData: cache(async (handle: string): Promise<UserDataResult> => {
            return getJson(
                `/api/v1/users/${encodeURIComponent(handle)}`,
                ProfileViewBasicSchema.nullable(),
                { allowNull: true },
            );
        }),
    },
    organizations: {
        // `GET /api/v1/organizations` is viewer-scoped — the uid comes from the
        // verified token, never the path — so the `_userId` arg is ignored and
        // means the same thing it always did: you can only list your own orgs.
        getUserOrganizations: async (_userId: string): Promise<UserOrganizationsResult> => {
            return getJson('/api/v1/organizations', z.array(OrganizationViewSchema));
        },
    },
    admin: {
        // `allowNull` turns the BFF's 404 into null rather than a throw. That
        // 404 is `requireAdmin()` refusing — the console's signed-out state, not
        // an error — so it must not surface as one; see the contract in
        // `server-proxy-types.ts` for why the two cases are deliberately
        // indistinguishable.
        getIdentity: async () => {
            return getJson('/api/v1/admin/me', AdminIdentitySchema.nullable(), {
                allowNull: true,
                nullStatuses: ADMIN_NULL_STATUSES,
            });
        },
        getOverview: async () => {
            return getJson('/api/v1/admin/overview', AdminOverviewSchema.nullable(), {
                allowNull: true,
                nullStatuses: ADMIN_NULL_STATUSES,
            });
        },
        getAudit: async (cursor: string | null) => {
            const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
            return getJson(`/api/v1/admin/audit${qs}`, AdminAuditPageSchema.nullable(), {
                allowNull: true,
                nullStatuses: ADMIN_NULL_STATUSES,
            });
        },
        searchUsers: async (q: string) => {
            return getJson(
                `/api/v1/admin/users?q=${encodeURIComponent(q)}`,
                AdminUserSearchSchema.nullable(),
                { allowNull: true, nullStatuses: ADMIN_NULL_STATUSES },
            );
        },
        // A 404 here is either "not an admin" or "no such account", and the
        // page renders its not-found for both — the same collapse as the rest
        // of this surface.
        getUser: async (uid: string) => {
            return getJson(
                `/api/v1/admin/users/${encodeURIComponent(uid)}`,
                AdminUserDetailSchema.nullable(),
                { allowNull: true, nullStatuses: ADMIN_NULL_STATUSES },
            );
        },
        getContent: async (filter: AdminContentList['filter']) => {
            return getJson(
                `/api/v1/admin/content?filter=${encodeURIComponent(filter)}`,
                AdminContentListSchema.nullable(),
                { allowNull: true, nullStatuses: ADMIN_NULL_STATUSES },
            );
        },
        // Null for "not an admin" and for "not a prompt", like `getUser`.
        getContentItem: async (postId: string) => {
            return getJson(
                `/api/v1/admin/content/${encodeURIComponent(postId)}`,
                AdminContentDetailSchema.nullable(),
                { allowNull: true, nullStatuses: ADMIN_NULL_STATUSES },
            );
        },
        getReports: async () => {
            return getJson('/api/v1/admin/reports', AdminReportQueueSchema.nullable(), {
                allowNull: true,
                nullStatuses: ADMIN_NULL_STATUSES,
            });
        },
        getEnrichmentQueue: async (status: AdminEnrichmentQueueStatus) => {
            return getJson(
                `/api/v1/admin/ops/replies?status=${encodeURIComponent(status)}`,
                AdminEnrichmentQueueSchema.nullable(),
                { allowNull: true, nullStatuses: ADMIN_NULL_STATUSES },
            );
        },
        getProcessingHealth: async () => {
            return getJson('/api/v1/admin/ops/processing', AdminProcessingHealthSchema.nullable(), {
                allowNull: true,
                nullStatuses: ADMIN_NULL_STATUSES,
            });
        },
    },
} satisfies PartialHttpImpl;
