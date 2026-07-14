import 'server-only';
import { cache } from 'react';
import { cookies, headers } from 'next/headers';
import { z } from 'zod';
import {
    EnrichedReplierSchema,
    HandleResolutionSchema,
    OrganizationViewSchema,
    OrgProfileDataSchema,
    ProfileViewSchema,
    PromptViewSchema,
    PromptViewPublicSchema,
    ReplyViewSchema,
    ReplyViewPublicSchema,
    UserProfileDataSchema,
} from 'shared/types/views';
import type { PromptView, UserProfileData } from 'shared/types/views';
import { APP_CONFIG } from './config/app';
import { SESSION_COOKIE_NAME } from './constants';
import { coreApiFetch, withQuery as withQueryCoreApi } from './core-api-fetch';
import {
    PromptSummaryWireSchema,
    ComposedReplyViewWireSchema,
    promptSummaryToPromptView,
    antiphonyReplyToReplyView,
} from './antiphony-view-adapter';
import type { ReplyFeedFilters } from '@antiphony/core/services/replies';
import type { InprocessImpl } from './server-proxy-types';

/**
 * Stream 4 F5: when `VOXPOP_API_BASE_URL` is set, the dashboard's core read
 * path (prompt list, single prompt, reply thread) is served by the Vox Pop BFF
 * — which composes Antiphony `audio.post` reads — instead of core-api's legacy
 * prompt/reply endpoints. Returns the BFF base or `undefined` (⇒ keep the
 * legacy core-api path). Opt-in + reversible: unset the env to fall back.
 *
 * These BFF reads carry the "thin" Antiphony shapes; `antiphony-view-adapter`
 * maps them onto the `PromptView`/`ReplyView` the components still expect. The
 * F4 enrichment cluster (analytics/sentiment/AI/CRM) is not on these reads yet,
 * so those fields arrive empty until F4 lands.
 */
function bffBase(): string | undefined {
    return process.env.VOXPOP_API_BASE_URL || undefined;
}

/**
 * F5: fetch a single prompt from the BFF (`GET /api/v1/prompts/{id}` →
 * `PromptSummaryView`; 404 ⇒ null) and map it onto `PromptView`. Shared by the
 * cached + uncached `getPromptData` twins. Declared here (not inline) so both
 * twins stay one line.
 */
async function fetchPromptViaBff(promptId: string, bff: string): Promise<PromptView | null> {
    const v = await getJson(
        `/api/v1/prompts/${encodeURIComponent(promptId)}`,
        PromptSummaryWireSchema.nullable(),
        { allowNull: true, base: bff },
    );
    return v ? promptSummaryToPromptView(v) : null;
}

/**
 * Resolve the bearer token this request should carry upstream: the incoming
 * `Authorization` header when middleware set one (the SSR pipeline does), else
 * the session cookie. Returns the RAW token — no `Bearer ` prefix — so callers
 * can both forward it and inspect it.
 *
 * Extracted so `getJson` and `fetchViewerProfile` cannot drift apart about
 * *which* token is in play. That drift is not hypothetical: reading only the
 * cookie here would make the viewer check below silently fail in the SSR
 * pipeline (where the header, not the cookie, is the source), which would
 * quietly disable the BFF route for every profile read.
 */
async function resolveBearerToken(): Promise<string | null> {
    try {
        const h = await headers();
        const fromHeader = h.get('authorization');
        if (fromHeader) return fromHeader.replace(/^Bearer\s+/i, '');
    } catch {
        // headers() can throw outside a request scope — fall through to cookie.
    }

    try {
        const cookieStore = await cookies();
        return cookieStore.get(SESSION_COOKIE_NAME)?.value ?? null;
    } catch {
        // cookies() can throw in some edge contexts — treat as unauthenticated.
        return null;
    }
}

/**
 * Read the `sub` (uid) claim out of a Firebase ID token / session cookie
 * WITHOUT verifying it.
 *
 * ⚠️ The result is untrusted, and is used for exactly one thing: deciding which
 * *endpoint* to call. It never grants access. Both candidate endpoints verify
 * the token server-side, so a forged cookie claiming someone else's `sub` buys
 * nothing — it routes to the BFF's `/users/me`, which rejects the bad token with
 * a 401. Never promote this to an authorization decision.
 */
function decodeUidClaim(token: string): string | null {
    try {
        const payload = token.split('.')[1];
        if (!payload) return null;
        const json = Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString(
            'utf8',
        );
        const sub = (JSON.parse(json) as { sub?: unknown }).sub;
        return typeof sub === 'string' && sub.length > 0 ? sub : null;
    } catch {
        return null;
    }
}

/**
 * F5: load a user profile, from the BFF when the gate is on AND the requested
 * uid is the viewer's own.
 *
 * The two sides are shaped differently on purpose. core-api exposes
 * `/api/v1/users/{uid}` — an *addressable* read taking the uid as a path param.
 * The BFF deliberately exposes only `/api/v1/users/me`, scoped to the verified
 * token: a viewer can read their own profile and nobody else's, which removes
 * profile enumeration as a capability instead of merely guarding it.
 *
 * That asymmetry means a naive swap would make the `uid` argument a lie — a
 * caller asking for *someone else's* profile would silently receive their own.
 * Silent wrong data is the worst failure mode available here, and it would be
 * invisible in review, so we don't rely on "no caller does that today". Instead
 * we compare the requested uid against the token's own `sub` claim and only take
 * the `/me` route when they agree; anything else keeps the addressable core-api
 * path, where the uid still means what it says.
 *
 * When core-api retires (F7) that fallback disappears, and this must become an
 * explicit failure rather than a silent `/me` — either a BFF `/users/{uid}` that
 * 403s on a non-viewer uid, or a throw here.
 */
async function fetchViewerProfile(uid: string): Promise<UserByUidResult> {
    const bff = bffBase();

    if (bff) {
        const token = await resolveBearerToken();
        const viewerUid = token ? decodeUidClaim(token) : null;
        if (viewerUid && viewerUid === uid) {
            return getJson(`/api/v1/users/me`, ProfileViewSchema.nullable(), {
                allowNull: true,
                base: bff,
            });
        }
    }

    return getJson(`/api/v1/users/${encodeURIComponent(uid)}`, ProfileViewSchema.nullable(), {
        allowNull: true,
    });
}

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
    /**
     * Override the base URL. Defaults to `CORE_API_BASE_URL` (core-api). Set to
     * the Vox Pop BFF base (`VOXPOP_API_BASE_URL`) for the Stream 4 F5
     * Antiphony-backed reads. Same `{ success, data }` envelope + Bearer-auth
     * transport on both, so only the host differs.
     */
    base?: string;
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
    const base = options.base || process.env.CORE_API_BASE_URL || APP_CONFIG.BASE_URL;

    // Auth: forward the session cookie value in an `Authorization: Bearer`
    // header. core-api's SessionVerifier accepts either an ID token or a
    // session cookie under this header; apps/web's getAuthenticatedUid is
    // now widened to do the same, so same-origin fallback still works.
    //
    // Cookie forwarding (the old mechanism) is dropped here — when we're
    // calling core-api cross-origin, browsers wouldn't attach the
    // apps/web session cookie anyway, and Authorization: Bearer is the
    // portable transport.
    const token = await resolveBearerToken();
    const authHeader = token ? `Bearer ${token}` : null;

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
            const bff = bffBase();
            if (bff) {
                // F5: the viewer's cross-prompt inbox — the BFF's `/replies/feed`
                // fronts Antiphony `GET /posts?rootAuthor=<viewer>` ("replies to
                // my prompts"), returning the same `{ items: AntiphonyPostView[],
                // nextCursor }` shape as the other reads. The app-layer filters
                // (status/readStatus/promptId/date) have no Antiphony analogue —
                // they're F4 enrichment concerns (per-reply app-state) — so they
                // are NOT applied here; the feed returns all replies to the
                // viewer's prompts, reverse-chronological. `recipient` maps to ''
                // (the viewer uid isn't threaded into this method; the feed UI
                // renders the responder, not the recipient).
                const path = withQuery('/api/v1/replies/feed', {
                    limit: pagination?.limit,
                    cursor: pagination?.cursor ?? undefined,
                });
                // Per-item parse (mirrors the legacy feed): one malformed reply
                // shouldn't crash the whole inbox — skip + log it and render the rest.
                const page = await getJson(
                    path,
                    z.object({
                        items: z.array(z.unknown()),
                        nextCursor: z.string().nullable(),
                    }),
                    { base: bff },
                );
                const feedItems: ReplyFeedResult['items'] = [];
                for (const raw of page.items) {
                    const parsed = ComposedReplyViewWireSchema.safeParse(raw);
                    if (parsed.success) {
                        feedItems.push(antiphonyReplyToReplyView(parsed.data, ''));
                    } else {
                        const recordId = (raw as { record?: { id?: unknown } })?.record?.id;
                        console.warn(
                            `[server-proxy] BFF inbox reply parse failed (recordId=${typeof recordId === 'string' ? recordId : 'unknown'}):`,
                            parsed.error.flatten(),
                        );
                    }
                }
                return { items: feedItems, nextCursor: page.nextCursor };
            }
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
            const bff = bffBase();
            if (bff) {
                // F7 G3: the BFF's `GET /api/v1/replies/{id}` fronts a single
                // Antiphony post and composes it (identity + app-enrichment,
                // owner-tier gated server-side). 404 ⇒ null (deep-link "gone"
                // state); map the composed wire shape onto `ReplyView`. The
                // recipient slot is '' (as in `getFeed`) — the composed view
                // carries no recipient and the deep-link pane doesn't read it.
                const v = await getJson(
                    `/api/v1/replies/${encodeURIComponent(replyId)}`,
                    ComposedReplyViewWireSchema.nullable(),
                    { allowNull: true, base: bff },
                );
                return v ? antiphonyReplyToReplyView(v, '') : null;
            }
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
            const bff = bffBase();
            if (bff) {
                // F5: read the thread from the BFF's Antiphony-backed relay
                // (`{ items: AudioPostView[], nextCursor }`) and map each reply
                // post onto `ReplyView`. `_viewerUid` fills the recipient slot;
                // it's the prompt owner in the dashboard. `includeArchived` has
                // no Antiphony analogue (no per-post status yet) — ignored.
                //
                // The BFF thread endpoint is cursor-paginated (max 100/page);
                // the dashboard's thread view expects the WHOLE thread, so page
                // through to the end rather than truncating at the first page.
                // Per-item parse: one malformed reply shouldn't crash the thread.
                const replies: RepliesForPromptResult = [];
                let cursor: string | undefined;
                do {
                    const path = withQuery(`/api/v1/prompts/${encodeURIComponent(promptId)}/replies`, {
                        limit: 100,
                        cursor,
                    });
                    const page = await getJson(
                        path,
                        z.object({
                            items: z.array(z.unknown()),
                            nextCursor: z.string().nullable(),
                        }),
                        { base: bff },
                    );
                    for (const raw of page.items) {
                        const parsed = ComposedReplyViewWireSchema.safeParse(raw);
                        if (parsed.success) {
                            replies.push(antiphonyReplyToReplyView(parsed.data, _viewerUid ?? ''));
                        } else {
                            const recordId = (raw as { record?: { id?: unknown } })?.record?.id;
                            console.warn(
                                `[server-proxy] BFF thread reply parse failed (recordId=${typeof recordId === 'string' ? recordId : 'unknown'}):`,
                                parsed.error.flatten(),
                            );
                        }
                    }
                    cursor = page.nextCursor ?? undefined;
                } while (cursor);
                return replies;
            }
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
            const bff = bffBase();
            if (bff) {
                // F5: the BFF list endpoint (`GET /api/v1/prompts`) derives the
                // viewer from auth and returns the viewer's OWN prompts, so the
                // `userId`/`_publicOnly` params are authoritative server-side and
                // ignored here (matches the single-user slice). Composed shape:
                // `{ items: PromptSummaryView[], nextCursor }`.
                const path = withQuery('/api/v1/prompts', {
                    limit,
                    cursor: lastPromptId,
                });
                // Per-item parse: one malformed prompt shouldn't crash the list.
                const page = await getJson(
                    path,
                    z.object({
                        items: z.array(z.unknown()),
                        nextCursor: z.string().nullable(),
                    }),
                    { base: bff },
                );
                const prompts: PromptsForUserResult = [];
                for (const raw of page.items) {
                    const parsed = PromptSummaryWireSchema.safeParse(raw);
                    if (parsed.success) {
                        prompts.push(promptSummaryToPromptView(parsed.data));
                    } else {
                        const recordId = (raw as { record?: { id?: unknown } })?.record?.id;
                        console.warn(
                            `[server-proxy] BFF prompt parse failed (recordId=${typeof recordId === 'string' ? recordId : 'unknown'}):`,
                            parsed.error.flatten(),
                        );
                    }
                }
                return prompts;
            }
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
            const bff = bffBase();
            if (bff) return fetchPromptViaBff(promptId, bff);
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
            const bff = bffBase();
            if (bff) return fetchPromptViaBff(promptId, bff);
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
            // F7 G3: point at the BFF's org-prompts route (which relays the
            // legacy envelope onward) so apps/web is off core-api. Same shape.
            const bff = bffBase();
            const page = await getJson(
                path,
                z.object({
                    items: z.array(PromptViewSchema),
                    nextCursor: z.string().nullable(),
                }),
                bff ? { base: bff } : undefined,
            );
            return page.items;
        },
    },
    feeds: {
        getCachedHandleResolution: cache(async (handle: string): Promise<ResolveHandleResult> => {
            // F7 G3: the BFF owns handle resolution natively (Stance A) —
            // `/resolve/:handle` composes its Firestore identity + org half.
            // Same `{ success, data: <resolution|null> }` contract as core-api
            // (200 with data:null on miss), so only the base URL swaps.
            const bff = bffBase();
            return getJson(
                `/api/v1/resolve/${encodeURIComponent(handle)}`,
                HandleResolutionSchema.nullable(),
                bff ? { base: bff } : undefined,
            );
        }),
        getCachedUserProfileData: cache(async (handle: string): Promise<UserProfileDataResult> => {
            const bff = bffBase();
            if (bff) {
                // F5.5: serve the public profile's prompt LIST from the BFF so
                // its links carry Antiphony post ids — which the single-prompt
                // read (already on the BFF) can resolve. Before this, the list
                // came from legacy core-api (Firestore ids) while the prompt
                // page read Antiphony, so every profile link 404'd.
                //
                // Identity (handle→uid + basic profile) deliberately STAYS on
                // legacy core-api's `/resolve` — the same boundary
                // getCachedHandleResolution uses. Profile identity isn't an
                // Antiphony concern; only the prompt list moves.
                const resolution = await getJson(
                    `/api/v1/resolve/${encodeURIComponent(handle)}`,
                    HandleResolutionSchema.nullable(),
                    // F7 G3: resolve now lives on the BFF too (Stance A) — keep
                    // the identity read on the same origin as the prompt list
                    // below, rather than reaching back to the retiring core-api.
                    { allowNull: true, base: bff },
                );
                // Org handles keep their own getCachedOrgProfileData path; the
                // profile page only calls THIS in its user branch, so a non-user
                // (or unresolved) handle is a null.
                if (!resolution || resolution.type !== 'user') return null;
                const profileUser = resolution.profile;

                // Per-item parse (matches getPromptsForUser/getFeed): one
                // malformed prompt must not crash the whole public profile —
                // skip + log it and render the rest. This applies at BOTH layers:
                // the wire parse below, and the public-shape validation after
                // mapping (a valid-wire prompt can still fail the narrower public
                // schema, e.g. a title under its min length), so neither is
                // all-or-nothing.
                const page = await getJson(
                    `/api/v1/prompts/by-author/${encodeURIComponent(profileUser.id)}`,
                    z.object({
                        items: z.array(z.unknown()),
                        nextCursor: z.string().nullable(),
                    }),
                    { base: bff },
                );

                // Each prompt's author IS the profile owner (matches legacy
                // hydration + gives the card a real handle); the empty `replies`
                // slot isn't read by the public profile. `profileUser` is already
                // validated by the resolve getJson, so the assembled result needs
                // no further whole-object parse.
                const publicPromptSchema = PromptViewPublicSchema.extend({
                    replies: z.array(ReplyViewPublicSchema),
                });
                const allPromptsWithReplies: UserProfileData['allPromptsWithReplies'] = [];
                for (const raw of page.items) {
                    const wire = PromptSummaryWireSchema.safeParse(raw);
                    if (!wire.success) {
                        const recordId = (raw as { record?: { id?: unknown } })?.record?.id;
                        console.warn(
                            `[server-proxy] BFF profile prompt parse failed (recordId=${typeof recordId === 'string' ? recordId : 'unknown'}):`,
                            wire.error.flatten(),
                        );
                        continue;
                    }
                    const view = promptSummaryToPromptView(wire.data);
                    const item = publicPromptSchema.safeParse({ ...view, author: profileUser, replies: [] });
                    if (item.success) {
                        allPromptsWithReplies.push(item.data);
                    } else {
                        console.warn(
                            `[server-proxy] BFF profile prompt failed public-shape validation (recordId=${view.record.id}):`,
                            item.error.flatten(),
                        );
                    }
                }

                return { profileUser, allPromptsWithReplies, repliers: [] };
            }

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
            // The viewer's audience (enriched repliers). Rehomed off the retired
            // `/api/v1/people/*` surface to `/api/v1/users/me/audience` — the
            // person derives from auth, so it's a "me" read. Endpoint requires
            // auth; truthy orgId scopes to org context, null / undefined /
            // empty string = personal context.
            //
            // F5: the BFF serves the same `EnrichedReplier[]` contract from a
            // write-time rollup instead of recomputing it from every prompt and
            // reply. It takes NO orgId — org scoping existed only to point the
            // recompute at an org's prompts, and orgs are deferred; when they
            // land, the projection gains an owner dimension rather than the read
            // gaining a filter. A caller in org context therefore falls back to
            // core-api, so the org path keeps working until core-api retires.
            const bff = bffBase();
            if (bff && !orgId) {
                return getJson('/api/v1/people', z.array(EnrichedReplierSchema), { base: bff });
            }

            const path = withQuery('/api/v1/users/me/audience', {
                orgId: orgId || undefined,
            });
            return getJson(path, z.array(EnrichedReplierSchema));
        },
        getCachedOrgProfileData: cache(async (slug: string): Promise<CachedOrgProfileDataResult> => {
            // Aggregated org-profile-page payload (org details + public prompts
            // + RSS summary). Endpoint returns 404 on not-found; in-process
            // counterpart returns null.
            //
            // F7 G3: point at the BFF's org route (which relays the same
            // envelope) so apps/web no longer talks to core-api directly. The
            // BFF still fronts the legacy org aggregation onward — org-context
            // prompts aren't modeled as Antiphony posts yet — but that onward
            // hop is the BFF's concern; apps/web's origin is now the BFF.
            const bff = bffBase();
            return getJson(
                `/api/v1/organizations/slug/${encodeURIComponent(slug)}/profile`,
                OrgProfileDataSchema.nullable(),
                bff ? { allowNull: true, base: bff } : { allowNull: true },
            );
        }),
    },
    users: {
        getAllPublicHandles: async (): Promise<AllPublicHandlesResult> => {
            // No params, no cache wrap. Sitemap-style enumeration.
            // F7 G3: served natively by the BFF (`/users/handles`, Stance A).
            const bff = bffBase();
            return getJson(
                `/api/v1/users/handles`,
                z.array(z.string()),
                bff ? { base: bff } : undefined,
            );
        },
        // Three methods below all hit the same `/api/v1/users/{handle}`
        // endpoint. Endpoint accepts handle OR uid in the slot (service's
        // UID fallback) and returns an owner-aware projection: self
        // viewer gets the full profile, non-self viewer gets a stripped
        // ProfileViewBasic shape. Both parse through `ProfileViewSchema`
        // (admin-tier) because all extensions above Basic are optional.
        getCachedUserByUid: cache(async (uid: string): Promise<UserByUidResult> => {
            return fetchViewerProfile(uid);
        }),
        getCachedUserData: cache(async (handle: string): Promise<UserDataResult> => {
            // F7 G3: the BFF serves the public actor profile natively
            // (`/users/:handle`, Stance A) — the PII-stripped basic projection,
            // which is all the public callers (OG image, etc.) need. 404 ⇒ null.
            const bff = bffBase();
            return getJson(
                `/api/v1/users/${encodeURIComponent(handle)}`,
                ProfileViewSchema.nullable(),
                bff ? { allowNull: true, base: bff } : { allowNull: true },
            );
        }),
        getUserDataByUid: async (uid: string): Promise<UserDataByUidResult> => {
            // Non-cached variant — twins above wrap; this one exists for
            // callers that want to skip per-render dedup.
            return fetchViewerProfile(uid);
        },
    },
    organizations: {
        getUserOrganizations: async (_userId: string): Promise<UserOrganizationsResult> => {
            // Endpoint is `/users/me/organizations` — userId is derived from
            // the session cookie server-side, so the arg is ignored. Matches
            // the canonical behavior: you can only list the orgs for
            // yourself. First authenticated port: requires a valid session
            // cookie to forward, or the endpoint 401s.
            //
            // F5: the BFF's equivalent (`GET /api/v1/organizations`) is
            // viewer-scoped the same way — uid comes from the verified token,
            // never the path — so the ignored arg means the same thing on both
            // sides and the swap is behaviour-preserving.
            const bff = bffBase();
            return getJson(
                bff ? `/api/v1/organizations` : `/api/v1/users/me/organizations`,
                z.array(OrganizationViewSchema),
                bff ? { base: bff } : undefined,
            );
        },
    },
} satisfies PartialHttpImpl;
