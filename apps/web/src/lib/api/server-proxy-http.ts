import 'server-only';
import { cache } from 'react';
import { cookies, headers } from 'next/headers';
import { z } from 'zod';
import { EnrichedReplierSchema, HandleResolutionSchema, OrganizationMemberViewSchema, OrganizationViewSchema, OrgProfileDataSchema, ProfileViewSchema, PromptViewSchema, ReplyViewSchema, UserProfileDataSchema } from 'shared/types';
import { APP_CONFIG } from '@/config/app';
import { SESSION_COOKIE_NAME } from '@/lib/constants';
import { coreApiFetch, withQuery as withQueryCoreApi } from './core-api-fetch';
import type { ReplyFeedFilters } from '@vox-pop/core/services/replies';
import type { InprocessImpl } from './server-proxy-types';

/**
 * Convert a Date to ISO string, returning undefined for missing or Invalid
 * Date inputs. Defends the orchestrator URL-builders against malformed Date
 * filters — `Invalid Date.toISOString()` throws RangeError, which would
 * surface as an opaque client crash instead of just omitting the filter.
 */
function toIsoIfValid(d: Date | undefined): string | undefined {
    if (!d || Number.isNaN(d.getTime())) return undefined;
    return d.toISOString();
}

/**
 * HTTP transport for `serverProxy`. Each method here calls a core-api
 * `/api/v1/*` endpoint. The session cookie is forwarded as a `Bearer`
 * Authorization header so authenticated endpoints pick up the same session
 * the RSC render has.
 *
 * Every method on the `InprocessImpl` contract is implemented here — PR #411
 * completed the strangler, and the inprocess shim was retired. The
 * `PartialHttpImpl` typing is retained as a safety net during future ports
 * (e.g. a brand-new method added to the contract may temporarily lack an
 * httpImpl entry while the corresponding core-api route is being built —
 * `satisfies PartialHttpImpl` makes that intermediate state typecheckable).
 *
 * Template for porting a new method:
 * 1. Confirm the parity endpoint exists under `/api/v1/*` and returns
 *    `{ success: true, data: <exact shape the serverProxy method returns> }`.
 * 2. Make sure a shared Zod schema exists for the return payload (see
 *    `packages/shared/types/views.ts` for the Handle/UserProfileData
 *    template). If not, add one — the inner `data` is schema-validated, not
 *    cast, so every ported method owns a runtime schema.
 * 3. Check how the endpoint signals "not found". Two patterns are in play:
 *    a. 200 with `{ success: true, data: null }` — pass `Schema.nullable()`.
 *    b. 404 with `{ success: false, error: '...' }` — pass `Schema.nullable()`
 *       AND `{ allowNull: true }`; the option maps 404 back to `null` so the
 *       return shape matches the in-process impl.
 * 4. Add an entry to `httpImpl` calling `getJson(path, schema, options?)`.
 *    Wrap in `cache()` if the original method is `getCached*`
 *    (request-scoped dedup).
 * 5. Add a unit test in `server-proxy-http.test.ts`.
 * 6. Verify both flag states in preview — see `specs/decoupling-migration.md
 *    § Phase 3.1 step 2`.
 */

interface GetJsonOptions {
    /**
     * If true, a 404 response maps to `null` instead of throwing. Use for
     * endpoints whose route handler returns 404 on not-found but whose
     * in-process counterpart returns `null` — e.g. `/users/[handle]/profile`.
     */
    allowNull?: boolean;
}

/**
 * Runtime-validated envelope shape all `/api/v1/*` parity endpoints use.
 * The envelope is deliberately agnostic about `data`'s shape — callers of
 * `getJson` supply a Zod schema for the payload so envelope drift and
 * payload drift are both caught at the transport layer.
 */
const EnvelopeSchema = z.object({
    success: z.boolean(),
    data: z.unknown().optional(),
    error: z.unknown().optional(),
});

// `S extends z.ZodTypeAny` (rather than `z.ZodType<T>`) matters: schemas with
// `.default()` or `.transform()` have input != output types, which breaks the
// invariant `Input = Output = T` that `z.ZodType<T>` imposes. Letting the
// caller pass any Zod schema and inferring the output from it keeps the
// validation contract intact without wedging the callsite.
async function getJson<S extends z.ZodTypeAny>(
    path: string,
    schema: S,
    options: GetJsonOptions = {},
): Promise<z.infer<S>> {
    // Base URL: if CORE_API_BASE_URL is set, route to the standalone core-api
    // backend (Phase 4a step C — transport flip). When unset, falls back to
    // APP_CONFIG.BASE_URL (same-origin; the historical Phase 3.1 behavior).
    //
    // NEVER read the host from incoming request headers — that's an SSRF /
    // Host Header Injection vector. Both env vars are controlled config.
    const base = process.env.CORE_API_BASE_URL || APP_CONFIG.BASE_URL;

    // Auth: forward the session cookie value in an `Authorization: Bearer`
    // header. core-api's SessionVerifier accepts either an ID token or a
    // session cookie under this header; apps/web's getAuthenticatedUid is
    // now widened to do the same, so same-origin fallback still works.
    //
    // Cookie forwarding (the old mechanism) is dropped here — when we're
    // calling core-api cross-origin, browsers wouldn't attach the
    // apps/web session cookie anyway, and Authorization: Bearer is the
    // portable transport.
    const h = await headers();
    const authFromHeader = h.get('authorization');
    let authHeader: string | null = authFromHeader;
    if (!authHeader) {
        // No upstream Authorization — pull the session cookie value and
        // re-wrap it as a Bearer token. In the RSC context, `cookies()`
        // returns the incoming cookie store.
        try {
            const cookieStore = await cookies();
            const sessionCookie = cookieStore.get(SESSION_COOKIE_NAME)?.value;
            if (sessionCookie) {
                authHeader = `Bearer ${sessionCookie}`;
            }
        } catch {
            // cookies() can throw in some edge contexts — silent fallthrough.
        }
    }

    const res = await fetch(`${base}${path}`, {
        headers: authHeader ? { authorization: authHeader } : {},
        // Rely on React `cache()` at each method for per-render dedup.
        // `no-store` avoids Next's Data Cache layering another cache on top.
        cache: 'no-store',
    });
    if (res.status === 404 && options.allowNull) {
        // Run the caller's schema against `null` so `allowNull` is only
        // honored when the schema actually accepts null. A developer who
        // passes `allowNull: true` with a non-nullable schema (e.g.
        // `z.string()`) gets a clear error here instead of a runtime null
        // leaking past a type that forbids it downstream.
        const parsed = schema.safeParse(null);
        if (!parsed.success) {
            throw new Error(`serverProxy HTTP allowNull=true on ${path} but schema rejects null: ${parsed.error.message}`);
        }
        return parsed.data;
    }
    if (!res.ok) {
        throw new Error(`serverProxy HTTP ${res.status} on ${path}`);
    }
    const raw = await res.json();
    const envelope = EnvelopeSchema.safeParse(raw);
    if (!envelope.success) {
        throw new Error(`serverProxy HTTP malformed envelope on ${path}: ${envelope.error.message}`);
    }
    if (!envelope.data.success) {
        throw new Error(`serverProxy HTTP non-success body on ${path}: ${JSON.stringify(envelope.data.error ?? null)}`);
    }
    const parsed = schema.safeParse(envelope.data.data);
    if (!parsed.success) {
        throw new Error(`serverProxy HTTP invalid data on ${path}: ${parsed.error.message}`);
    }
    return parsed.data;
}

type ResolveHandleResult = Awaited<ReturnType<InprocessImpl['feeds']['getCachedHandleResolution']>>;
type UserProfileDataResult = Awaited<ReturnType<InprocessImpl['feeds']['getCachedUserProfileData']>>;
// Both `getPromptData` and `getCachedPromptData` resolve to the same
// `PromptView | null`, so one alias serves both HTTP impls.
type PromptDataResult = Awaited<ReturnType<InprocessImpl['prompts']['getPromptData']>>;
type UserProfileDataByUidResult = Awaited<ReturnType<InprocessImpl['feeds']['getUserProfileDataByUid']>>;
type AllPublicHandlesResult = Awaited<ReturnType<InprocessImpl['users']['getAllPublicHandles']>>;
type UserByUidResult = Awaited<ReturnType<InprocessImpl['users']['getCachedUserByUid']>>;
type UserDataResult = Awaited<ReturnType<InprocessImpl['users']['getCachedUserData']>>;
type UserDataByUidResult = Awaited<ReturnType<InprocessImpl['users']['getUserDataByUid']>>;
type UserOrganizationsResult = Awaited<ReturnType<InprocessImpl['organizations']['getUserOrganizations']>>;
type PromptsForUserResult = Awaited<ReturnType<InprocessImpl['prompts']['getPromptsForUser']>>;
type RepliesForPromptResult = Awaited<ReturnType<InprocessImpl['replies']['getRepliesForPrompt']>>;
type ReplyByIdResult = Awaited<ReturnType<InprocessImpl['replies']['getById']>>;
type ReplyFeedResult = Awaited<ReturnType<InprocessImpl['replies']['getFeed']>>;
type OrganizationResult = Awaited<ReturnType<InprocessImpl['organizations']['getOrganization']>>;
type OrganizationBySlugResult = Awaited<ReturnType<InprocessImpl['organizations']['getOrganizationBySlug']>>;
type OrganizationMembersResult = Awaited<ReturnType<InprocessImpl['organizations']['getMembers']>>;
type PromptsForOrgContextResult = Awaited<ReturnType<InprocessImpl['prompts']['getPromptsForOrgContext']>>;
type CachedOrgProfileDataResult = Awaited<ReturnType<InprocessImpl['feeds']['getCachedOrgProfileData']>>;
type PeopleListResult = Awaited<ReturnType<InprocessImpl['feeds']['getPeopleList']>>;

/**
 * HTTP-backed serverProxy methods. Shape is a partial of `InprocessImpl` —
 * only methods actually ported to HTTP are present. The router treats
 * missing entries as "fall back to in-process".
 */
export type PartialHttpImpl = {
    [K in keyof InprocessImpl]?: Partial<InprocessImpl[K]>;
};

/**
 * Append numeric/string query params to a path, skipping `undefined`. Keeps
 * call sites readable when only a subset of params is set.
 */
function withQuery(path: string, params: Record<string, string | number | boolean | undefined>): string {
    const qs = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (value !== undefined) qs.set(key, String(value));
    }
    const s = qs.toString();
    return s ? `${path}?${s}` : path;
}

// `satisfies` (not `:`) preserves the literal shape so consumers can index
// into `httpImpl.prompts.getPromptData` (etc.) without `!` non-null
// assertions — the compiler knows exactly which methods exist while still
// checking shape compatibility with `PartialHttpImpl`.
export const httpImpl = {
    replies: {
        // Cross-prompt reply feed — paginated, reverse-chronological. Per the
        // architecture reshape plan, all orchestration lives in core-api;
        // apps/web is a dumb client that just fetches and renders.
        //
        // Endpoint shape post envelope-Phase-2: `{ success: true, data:
        // { items, nextCursor } }`. We use `coreApiFetch` rather than
        // `getJson` because we do per-item safe-parse on the items: one
        // malformed reply (e.g. a historical row with a busted `createdAt`
        // that the strict `FirestoreTimestampSchema` rejects) shouldn't
        // crash the whole feed. Each failure is skipped + logged so bad
        // records leave a breadcrumb in Cloud Logging.
        getFeed: async (
            filters?: ReplyFeedFilters,
            pagination?: { limit?: number; cursor?: string | null },
        ): Promise<ReplyFeedResult> => {
            const path = withQueryCoreApi('/api/v1/replies/feed', {
                limit: pagination?.limit,
                cursor: pagination?.cursor ?? undefined,
                promptId: filters?.promptId,
                status: filters?.status,
                readStatus: filters?.readStatus,
                // Dates are serialized as ISO so they round-trip through the
                // URLSearchParams encoding; validity-check before serializing
                // — `Invalid Date.toISOString()` throws RangeError.
                dateFrom: toIsoIfValid(filters?.dateFrom),
                dateTo: toIsoIfValid(filters?.dateTo),
            });
            const envelope = await coreApiFetch(
                path,
                z.object({
                    success: z.literal(true),
                    data: z.object({
                        items: z.array(z.unknown()),
                        nextCursor: z.string().nullable(),
                    }),
                }),
            );
            const parsedItems: ReplyFeedResult['items'] = [];
            for (const raw of envelope.data.items) {
                const parsed = ReplyViewSchema.safeParse(raw);
                if (parsed.success) {
                    parsedItems.push(parsed.data);
                } else {
                    const recordId = (raw as { record?: { id?: unknown } })?.record?.id;
                    console.warn(
                        `[server-proxy] reply parse failed (recordId=${typeof recordId === 'string' ? recordId : 'unknown'}):`,
                        parsed.error.flatten(),
                    );
                }
            }
            return {
                items: parsedItems,
                nextCursor: envelope.data.nextCursor,
            };
        },
        // Single-reply lookup. Powers deep-link recovery in the Replies tab
        // when the URL carries a replyId that lives past the loaded feed
        // pages. 404 maps to `null` (via `allowNull: true`) so the
        // deep-link hook can render a "gone" state; 403 (foreign-owned
        // private prompt) still throws — that's unexpected for a deep-link
        // the user just clicked and surfacing it loudly is correct.
        //
        // Endpoint shape is now the standard `{ success: true, data: ReplyView }`
        // post envelope-Phase-1a, so we use `getJson` directly. Endpoint
        // strips owner-only fields server-side, but those slots are
        // optional on the wider schema so parsing succeeds (same trick
        // `getRepliesForPrompt` below uses).
        getById: async (replyId: string): Promise<ReplyByIdResult> => {
            return getJson(
                `/api/v1/replies/${encodeURIComponent(replyId)}`,
                ReplyViewSchema.nullable(),
                { allowNull: true },
            );
        },
        getRepliesForPrompt: async (
            promptId: string,
            _viewerUid: string | null,
            options?: { includeArchived?: boolean },
        ): Promise<RepliesForPromptResult> => {
            // Endpoint derives the viewer from the session cookie, does the
            // prompt + author orchestration server-side, and returns the
            // owner-aware projection (full `ReplyView[]` for author,
            // `ReplyViewPublic[]` for everyone else). The `_viewerUid` arg
            // stays in the signature so the inprocess shim can use it, but
            // it's ignored here.
            //
            // Wire schema is `ReplyViewSchema` (the wider, author-side
            // shape) — every CRM field it adds over `ReplyViewPublic` is
            // `.optional()`, so a stripped public response parses fine.
            const path = withQuery(`/api/v1/prompts/${encodeURIComponent(promptId)}/replies`, {
                includeArchived: options?.includeArchived,
            });
            return getJson(path, z.array(ReplyViewSchema));
        },
    },
    prompts: {
        getPromptsForUser: async (
            userId: string,
            limit: number = 20,
            lastPromptId?: string,
            // In-process flag exists but the endpoint derives `publicOnly`
            // server-side from viewer identity (`!isOwner`). The caller's
            // value is intentionally ignored here — the endpoint is
            // authoritative for visibility, so an RSC render can't trick
            // the transport into requesting another user's private prompts.
            _publicOnly: boolean = false,
        ): Promise<PromptsForUserResult> => {
            // Endpoint path param is `handle`, but `userService.getUserData`
            // has a UID fallback so passing a uid in that slot works.
            //
            // Paginated shape post envelope-Phase-3: `data.items` holds the
            // array, `data.nextCursor` the cursor (unused — the InprocessImpl
            // contract returns just the array, matching the underlying
            // PromptService method). Strip the wrapper here so callers stay
            // identical.
            const path = withQuery(`/api/v1/users/${encodeURIComponent(userId)}/prompts`, {
                limit,
                cursor: lastPromptId,
            });
            const page = await getJson(
                path,
                z.object({
                    items: z.array(PromptViewSchema),
                    nextCursor: z.string().nullable(),
                }),
            );
            return page.items;
        },
        getPromptData: async (promptId: string): Promise<PromptDataResult> => {
            // Shares `/api/v1/prompts/{id}` with the cached twin. No React
            // cache() wrap here — the twin wraps; this variant exists for
            // callers that explicitly want to skip per-render dedup.
            return getJson(
                `/api/v1/prompts/${encodeURIComponent(promptId)}`,
                PromptViewSchema.nullable(),
                { allowNull: true },
            );
        },
        getCachedPromptData: cache(async (promptId: string): Promise<PromptDataResult> => {
            // Endpoint returns 404 on not-found AND on non-live prompts for
            // non-owners; in-process counterpart returns null for not-found.
            // Using the widest PromptViewSchema because it accepts both the
            // owner response (full view) and the non-owner response
            // (PromptViewPublic — narrower, but all owner-only fields are
            // optional in the wider schema so it parses fine).
            return getJson(
                `/api/v1/prompts/${encodeURIComponent(promptId)}`,
                PromptViewSchema.nullable(),
                { allowNull: true },
            );
        }),
        getPromptsForOrgContext: async (
            orgId: string,
            limit: number = 20,
            lastPromptId?: string,
            publicOnly: boolean = false,
        ): Promise<PromptsForOrgContextResult> => {
            // Endpoint requires membership in the org; returns 403 for
            // non-members (which throws here). Paginated shape post
            // envelope-Phase-3: nested cursor inside `data` alongside
            // `items`. The InprocessImpl contract returns just the array
            // (matches PromptService.getPromptsForOrgContext), so strip
            // the nextCursor here.
            const path = withQuery(`/api/v1/organizations/${encodeURIComponent(orgId)}/prompts`, {
                limit,
                cursor: lastPromptId,
                publicOnly: publicOnly ? 'true' : undefined,
            });
            const page = await getJson(
                path,
                z.object({
                    items: z.array(PromptViewSchema),
                    nextCursor: z.string().nullable(),
                }),
            );
            return page.items;
        },
    },
    feeds: {
        getCachedHandleResolution: cache(async (handle: string): Promise<ResolveHandleResult> => {
            return getJson(
                `/api/v1/resolve/${encodeURIComponent(handle)}`,
                HandleResolutionSchema.nullable(),
            );
        }),
        getUserProfileDataByUid: async (uid: string): Promise<UserProfileDataByUidResult> => {
            // Same endpoint as the handle-based variant — `/api/v1/users/{handle}/profile`
            // accepts a UID in the handle slot (service has a UID fallback).
            // No cache() wrap because the method name doesn't carry the
            // `getCached*` prefix; callers wanting dedup should use the
            // cached twin.
            return getJson(
                `/api/v1/users/${encodeURIComponent(uid)}/profile`,
                UserProfileDataSchema.nullable(),
                { allowNull: true },
            );
        },
        getCachedUserProfileData: cache(async (handle: string): Promise<UserProfileDataResult> => {
            // Endpoint returns 404 on not-found; in-process counterpart returns null.
            return getJson(
                `/api/v1/users/${encodeURIComponent(handle)}/profile`,
                UserProfileDataSchema.nullable(),
                { allowNull: true },
            );
        }),
        getPeopleList: async (
            // userId is derived from auth server-side; arg kept for inprocess parity.
            _userId: string,
            orgId?: string | null,
        ): Promise<PeopleListResult> => {
            // Endpoint requires auth; truthy orgId scopes to org context,
            // null / undefined / empty string = personal context.
            const path = withQuery('/api/v1/people/list', {
                orgId: orgId || undefined,
            });
            return getJson(path, z.array(EnrichedReplierSchema));
        },
        getCachedOrgProfileData: cache(async (slug: string): Promise<CachedOrgProfileDataResult> => {
            // Aggregated org-profile-page payload (org details + public prompts
            // + RSS summary). Endpoint returns 404 on not-found; in-process
            // counterpart returns null.
            return getJson(
                `/api/v1/organizations/slug/${encodeURIComponent(slug)}/profile`,
                OrgProfileDataSchema.nullable(),
                { allowNull: true },
            );
        }),
    },
    users: {
        getAllPublicHandles: async (): Promise<AllPublicHandlesResult> => {
            // No params, no cache wrap. Sitemap-style enumeration.
            return getJson(
                `/api/v1/users/handles`,
                z.array(z.string()),
            );
        },
        // Three methods below all hit the same `/api/v1/users/{handle}`
        // endpoint. Endpoint accepts handle OR uid in the slot (service's
        // UID fallback) and returns an owner-aware projection: self
        // viewer gets the full profile, non-self viewer gets a stripped
        // ProfileViewBasic shape. Both parse through `ProfileViewSchema`
        // (admin-tier) because all extensions above Basic are optional.
        getCachedUserByUid: cache(async (uid: string): Promise<UserByUidResult> => {
            return getJson(
                `/api/v1/users/${encodeURIComponent(uid)}`,
                ProfileViewSchema.nullable(),
                { allowNull: true },
            );
        }),
        getCachedUserData: cache(async (handle: string): Promise<UserDataResult> => {
            return getJson(
                `/api/v1/users/${encodeURIComponent(handle)}`,
                ProfileViewSchema.nullable(),
                { allowNull: true },
            );
        }),
        getUserDataByUid: async (uid: string): Promise<UserDataByUidResult> => {
            // Non-cached variant — twins above wrap; this one exists for
            // callers that want to skip per-render dedup.
            return getJson(
                `/api/v1/users/${encodeURIComponent(uid)}`,
                ProfileViewSchema.nullable(),
                { allowNull: true },
            );
        },
    },
    organizations: {
        getUserOrganizations: async (_userId: string): Promise<UserOrganizationsResult> => {
            // Endpoint is `/users/me/organizations` — userId is derived from
            // the session cookie server-side, so the arg is ignored. Matches
            // the canonical behavior: you can only list the orgs for
            // yourself. First authenticated port: requires a valid session
            // cookie to forward, or the endpoint 401s.
            return getJson(
                `/api/v1/users/me/organizations`,
                z.array(OrganizationViewSchema),
            );
        },
        getOrganization: async (
            orgId: string,
            // Endpoint derives `currentUserId` from auth, so this arg is
            // ignored. Kept in the signature for inprocess parity.
            _currentUserId?: string,
        ): Promise<OrganizationResult> => {
            // Endpoint requires membership; returns 403 to non-members (throws
            // here), 404 for missing orgs (maps to null via allowNull).
            return getJson(
                `/api/v1/organizations/${encodeURIComponent(orgId)}`,
                OrganizationViewSchema.nullable(),
                { allowNull: true },
            );
        },
        getOrganizationBySlug: async (
            slug: string,
            _currentUserId?: string,
        ): Promise<OrganizationBySlugResult> => {
            // Public endpoint; auth optional (currentUserRole on the view is
            // computed from the forwarded session cookie when present). 404
            // for missing slugs maps to null.
            return getJson(
                `/api/v1/organizations/slug/${encodeURIComponent(slug)}`,
                OrganizationViewSchema.nullable(),
                { allowNull: true },
            );
        },
        getMembers: async (orgId: string): Promise<OrganizationMembersResult> => {
            // Endpoint requires membership; non-members get 403 (throws).
            return getJson(
                `/api/v1/organizations/${encodeURIComponent(orgId)}/members`,
                z.array(OrganizationMemberViewSchema),
            );
        },
    },
} satisfies PartialHttpImpl;
