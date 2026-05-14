import 'server-only';
import { cache } from 'react';
import { cookies, headers } from 'next/headers';
import { z } from 'zod';
import { EnrichedReplierSchema, HandleResolutionSchema, OrganizationMemberViewSchema, OrganizationViewSchema, OrgProfileDataSchema, ProfileViewSchema, PromptViewSchema, ReplyViewSchema, UserProfileDataSchema } from 'shared/types';
import { APP_CONFIG } from '@/config/app';
import { SESSION_COOKIE_NAME } from '@/lib/constants';
import type { InprocessImpl } from './server-proxy-inprocess';

/**
 * HTTP transport for `serverProxy`. Each method here calls the `/api/v1/*`
 * parity endpoint (built in Phase 3.0) instead of the in-process service.
 * Same-origin fetch forwards the session cookie via the `Cookie:` header so
 * authenticated endpoints pick up the same session the RSC render has.
 *
 * Not every method is ported yet — this object is `Partial<InprocessImpl>`
 * shaped. The router in [server-proxy.ts](./server-proxy.ts) falls back to
 * the in-process impl for un-ported methods, so the HTTP transport can roll
 * out one method at a time behind the `SERVER_PROXY_TRANSPORT=http` flag.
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
type OrganizationBySlugResult = Awaited<ReturnType<InprocessImpl['organizations']['getOrganizationBySlug']>>;
type OrganizationResult = Awaited<ReturnType<InprocessImpl['organizations']['getOrganization']>>;
type OrgMembersResult = Awaited<ReturnType<InprocessImpl['organizations']['getMembers']>>;
type UserOrganizationsResult = Awaited<ReturnType<InprocessImpl['organizations']['getUserOrganizations']>>;
type PromptsForUserResult = Awaited<ReturnType<InprocessImpl['prompts']['getPromptsForUser']>>;
type PromptsForOrgContextResult = Awaited<ReturnType<InprocessImpl['prompts']['getPromptsForOrgContext']>>;
type OrgProfileDataResult = Awaited<ReturnType<InprocessImpl['feeds']['getCachedOrgProfileData']>>;
type RepliesForPromptResult = Awaited<ReturnType<InprocessImpl['replies']['getRepliesForPrompt']>>;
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

export const httpImpl: PartialHttpImpl = {
    replies: {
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
            const path = withQuery(`/api/v1/users/${encodeURIComponent(userId)}/prompts`, {
                limit,
                cursor: lastPromptId,
            });
            return getJson(path, z.array(PromptViewSchema));
        },
        getPromptsForOrgContext: async (
            orgId: string,
            limit: number = 20,
            lastPromptId?: string,
            publicOnly: boolean = false,
        ): Promise<PromptsForOrgContextResult> => {
            // Auth-required endpoint (protectedRoute, member-only). Unlike
            // the user-prompts endpoint, `publicOnly` IS an accepted query
            // param here — the service caller can choose live-only or
            // live-or-archived explicitly.
            const path = withQuery(`/api/v1/organizations/${encodeURIComponent(orgId)}/prompts`, {
                limit,
                cursor: lastPromptId,
                publicOnly,
            });
            return getJson(path, z.array(PromptViewSchema));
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
    },
    feeds: {
        getPeopleList: async (
            _userId: string,
            orgId?: string | null,
        ): Promise<PeopleListResult> => {
            // Auth-required endpoint — user is derived from session cookie.
            // The `_userId` arg in the serverProxy signature is kept for the
            // in-process shim; ignored here. `orgId` is a real query param:
            // `null`/missing = personal context, string = org context.
            const path = withQuery(`/api/v1/people/list`, {
                orgId: orgId ?? undefined,
            });
            return getJson(path, z.array(EnrichedReplierSchema));
        },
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
        getCachedOrgProfileData: cache(async (slug: string): Promise<OrgProfileDataResult> => {
            // Endpoint returns 404 when the slug doesn't resolve; in-process
            // counterpart returns null. Aggregated payload: org + live
            // prompts + RSS summary (all sourced server-side).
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
        getOrganization: async (orgId: string, _currentUserId?: string): Promise<OrganizationResult> => {
            // Protected route (member-only). 403 if non-member (surfaced as
            // thrown error), 404 if not found (mapped to null). The in-process
            // counterpart returns null ONLY for not-found; the HTTP variant
            // maps a 404 envelope to null to match that contract. A 403 is
            // NOT swallowed because it indicates the caller shouldn't be
            // reading this org at all; letting it throw is the correct
            // semantic.
            //
            // `_currentUserId` is ignored — the endpoint uses the session
            // cookie for both membership assertion and the `currentUserRole`
            // projection on the view.
            return getJson(
                `/api/v1/organizations/${encodeURIComponent(orgId)}`,
                OrganizationViewSchema.nullable(),
                { allowNull: true },
            );
        },
        getMembers: async (orgId: string): Promise<OrgMembersResult> => {
            // Protected route (member-only). In-process returns
            // `OrganizationMemberView[]` (never null); HTTP mirrors that,
            // so no `allowNull` here — a 404 would be unexpected and
            // should throw.
            return getJson(
                `/api/v1/organizations/${encodeURIComponent(orgId)}/members`,
                z.array(OrganizationMemberViewSchema),
            );
        },
        getOrganizationBySlug: async (slug: string, _currentUserId?: string): Promise<OrganizationBySlugResult> => {
            // The `currentUserId` arg in the in-process signature is ignored
            // here — the endpoint derives the viewer from the forwarded
            // session cookie, so callers who pass a uid can only "see as
            // themselves". This is a deliberate tightening: the HTTP path
            // can't be tricked into producing another user's `currentUserRole`.
            return getJson(
                `/api/v1/organizations/slug/${encodeURIComponent(slug)}`,
                OrganizationViewSchema.nullable(),
                { allowNull: true },
            );
        },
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
    },
};
