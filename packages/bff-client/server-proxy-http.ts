import 'server-only';
import { cache } from 'react';
import { runtimeRegistry } from './runtime-registry';

import { z } from 'zod';
import {
    AdminAuditPageSchema,
    AdminEnrichmentQueueSchema,
    AdminIdentitySchema,
    AdminOverviewSchema,
    AdminUserDetailSchema,
    AdminUserSearchSchema,
    AdminContentDetailSchema,
    AdminContentListSchema,
    type AdminContentList,
    type AdminEnrichmentQueueStatus,
} from 'shared/api-codecs';
import {
    EnrichedReplierSchema,
    HandleResolutionSchema,
    OrganizationViewSchema,
    OrgProfileDataSchema,
    ProfileViewSchema,
    PromptViewPublicSchema,
    ReplyViewPublicSchema,
} from 'shared/types/views';
import type { PromptView, UserProfileData } from 'shared/types/views';
import {
    PromptSummaryWireSchema,
    ComposedReplyViewWireSchema,
    promptSummaryToPromptView,
    antiphonyReplyToReplyView,
} from './antiphony-view-adapter';
import type { InprocessImpl, ReplyFeedFilters } from './server-proxy-types';

/**
 * The RSC read path, served entirely by the **Vox Pop BFF** (Stream 4 E2).
 *
 * Every method here used to carry a second arm: "if `VOXPOP_API_BASE_URL` is
 * set, read the BFF; otherwise read core-api". That gate was the reversible,
 * ship-dark seam the migration needed — and with core-api deleted, the fallback
 * arm now points at nothing. Keeping it would mean a missing env var silently
 * degrades to a service that no longer exists, which is a 404 storm dressed up
 * as a config option.
 *
 * So the base is **required**, and its absence throws at the first read rather
 * than at the tenth confusing symptom.
 */
function bffBase(): string {
    const base = process.env.VOXPOP_API_BASE_URL;
    if (!base) {
        throw new Error(
            'VOXPOP_API_BASE_URL is not set — the RSC read path has no API to call. ' +
                '(core-api, the old fallback, was deleted in Stream 4 E2.)',
        );
    }
    return base;
}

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
 * Supplies the bearer token this request should carry upstream. Null until an
 * app registers one, which means "anonymous" — the correct default for a
 * surface with no session concept.
 *
 * This was a direct `cookies()`/`headers()` read from `next/headers`, which made
 * this module — shared with apps/public, an Astro app on Cloudflare Workers —
 * statically depend on Next. It dragged Next's request-async-storage runtime
 * into the Worker bundle to call an API that throws there on every request, and
 * it broke any build that did not install `next` (Cloudflare Pages' own Git
 * builder installs a narrower dependency set and died on
 * `Rollup failed to resolve import "next/headers"`).
 *
 * Same inversion as `setRouteResolver` in server-proxy-timing.ts and the
 * `next/server` removal from rate-limit.ts: the Next-only API lives in the Next
 * app.
 */
type BearerTokenResolver = () => string | null | Promise<string | null>;

/**
 * Register how to obtain the caller's session token for upstream BFF calls.
 *
 * Call once at server startup; the resolver itself runs per-request. apps/web
 * does this from its instrumentation hook, reading the `Authorization` header
 * the SSR pipeline sets and falling back to the session cookie.
 *
 * An app that registers nothing reads anonymously. That is exactly what
 * apps/public wants — public profiles and prompts are anonymous-to-read, and
 * the BFF's `GET /prompts/{postId}` is `optionalAuth()` for that reason.
 */
export function setBearerTokenResolver(resolver: BearerTokenResolver): void {
    // Stored on the shared runtime registry, NOT in a module-level `let` — a Next
    // production build emits several copies of this module and only the registry
    // is common to all of them. See runtime-registry.ts for the full account.
    runtimeRegistry().bearerTokenResolver = resolver;
}

/**
 * Resolve the bearer token this request should carry upstream. Returns the RAW
 * token — no `Bearer ` prefix — so callers can both forward it and inspect it.
 *
 * Kept as one function so `getJson` and `fetchViewerProfile` cannot drift apart
 * about *which* token is in play. That drift is not hypothetical: reading only
 * the cookie would make the viewer check below silently fail in the SSR
 * pipeline (where the header, not the cookie, is the source), which would
 * quietly disable the BFF route for every profile read.
 */
async function resolveBearerToken(): Promise<string | null> {
    const bearerTokenResolver = runtimeRegistry().bearerTokenResolver;
    if (!bearerTokenResolver) return null;
    try {
        return await bearerTokenResolver();
    } catch {
        // A request context that cannot produce a token is an anonymous read,
        // not an error. Never let credential lookup break the fetch.
        return null;
    }
}

/**
 * Read the `sub` (uid) claim out of the session JWT / session cookie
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
 * Load a user profile by uid — and ONLY the viewer's own.
 *
 * core-api exposed `/api/v1/users/{uid}`: an *addressable* read taking the uid
 * as a path param. The BFF deliberately exposes only `/api/v1/users/me`, scoped
 * to the verified token — a viewer can read their own profile and nobody else's,
 * which removes profile enumeration as a capability instead of merely guarding it.
 *
 * That asymmetry means a naive swap would make the `uid` argument a lie: a caller
 * asking for *someone else's* profile would silently receive their own. Silent
 * wrong data is the worst failure mode available here and would be invisible in
 * review, so a non-viewer uid **throws** (this is exactly what the pre-E2 version
 * of this comment said must happen once the addressable core-api route retired).
 *
 * Public profiles are reachable by HANDLE (`users.getCachedUserData` →
 * `/users/:handle`, the PII-stripped projection) — that's the supported way to
 * read someone else, and it's a different question with a different answer.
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
 * malformed record — a historical row with a busted `createdAt`, a prompt whose
 * embed never finished processing — must cost that one row, not the whole page.
 *
 * `where` is only for the log line, so a bad record leaves a locatable breadcrumb.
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
    const parsed = PromptSummaryWireSchema.safeParse(raw);
    if (parsed.success) return promptSummaryToPromptView(parsed.data);
    const recordId = (raw as { record?: { id?: unknown } })?.record?.id;
    console.warn(
        `[server-proxy] BFF ${where} prompt parse failed (recordId=${typeof recordId === 'string' ? recordId : 'unknown'}):`,
        parsed.error.flatten(),
    );
    return null;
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
     * endpoints whose route handler returns 404 on not-found but whose caller
     * expects `null` — e.g. an unknown handle.
     */
    allowNull?: boolean;
    /**
     * Which statuses `allowNull` covers. Defaults to 404 alone.
     *
     * Widened for the admin surface, where **401 and 404 mean the same thing to
     * the caller**: the console renders nothing either way. A signed-out visitor
     * gets 401 and a signed-in non-admin gets 404 (`requireAdmin()` hides the
     * surface deliberately), and if the layout distinguished them it would leak
     * exactly what that 404 exists to conceal — the signed-out case would bounce
     * to a login page and thereby confirm `/admin` is real.
     *
     * Only widen this where the caller genuinely treats the statuses alike.
     * Swallowing a 401 on an ordinary read would turn "your session expired"
     * into "you have no data", which is the worst kind of silent failure.
     */
    nullStatuses?: number[];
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
/**
 * Statuses that mean "the console is not available to you" rather than "an
 * error occurred": 401 (no session) and 404 (a session that is not an admin).
 * The layout renders a 404 page for both, which is what keeps the admin
 * surface's existence unconfirmable.
 */
const ADMIN_NULL_STATUSES = [401, 404];

/**
 * A non-2xx response from the BFF, carrying the status.
 *
 * The status used to be legible only inside the message string
 * (`serverProxy HTTP 429 on /api/v1/users/me`), so a caller wanting to treat
 * "your session ended" differently from "the API is refusing right now" had to
 * regex server-authored prose. `requireProfile` did not try, and so treated
 * every failure as "this user has not onboarded" — a 429 on the profile read
 * reached an existing creator as an invitation to pick a username.
 *
 * Only thrown for a status; transport failures (DNS, timeout, connection reset)
 * still surface as whatever `fetch` rejected with, because there is no status to
 * report and pretending otherwise would invent one.
 */
export class ServerProxyHttpError extends Error {
    readonly status: number;
    readonly path: string;

    constructor(status: number, path: string) {
        super(`serverProxy HTTP ${status} on ${path}`);
        this.name = 'ServerProxyHttpError';
        this.status = status;
        this.path = path;
    }
}

async function getJson<S extends z.ZodTypeAny>(
    path: string,
    schema: S,
    options: GetJsonOptions = {},
): Promise<z.infer<S>> {
    // NEVER read the host from incoming request headers — that's an SSRF /
    // Host Header Injection vector. The base is controlled config, and only that.
    const base = bffBase();

    // Auth: forward the session cookie value in an `Authorization: Bearer`
    // header. The BFF's SessionVerifier accepts either an ID token or a session
    // cookie there. Cookie forwarding isn't an option — the BFF is a different
    // origin, so the browser would never attach the cookie anyway, and Bearer is
    // the portable transport.
    const token = await resolveBearerToken();
    const authHeader = token ? `Bearer ${token}` : null;

    const res = await fetch(`${base}${path}`, {
        headers: authHeader ? { authorization: authHeader } : {},
        // Rely on React `cache()` at each method for per-render dedup.
        // `no-store` avoids Next's Data Cache layering another cache on top.
        cache: 'no-store',
    });
    if (options.allowNull && (options.nullStatuses ?? [404]).includes(res.status)) {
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
        throw new ServerProxyHttpError(res.status, path);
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
type PartialHttpImpl = {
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

/**
 * Every prompt behind a paginated BFF list route, `pageSize` at a time (the BFF
 * caps a page at 100), adapted to `PromptView`. Same loop as
 * `getRepliesForPrompt`'s.
 */
async function getAllPromptPages(
    path: string,
    pageSize: number,
    startCursor: string | undefined,
    where: string,
): Promise<PromptView[]> {
    const prompts: PromptView[] = [];
    let cursor = startCursor;
    do {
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
            do {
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
            limit: number = 100,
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
        // `orgId` is accepted and ignored. It only ever existed to point
        // core-api's per-request recompute at an org's prompts; the BFF reads a
        // viewer-keyed projection and orgs are deferred. When orgs land, the
        // rollup gains an owner dimension rather than this read gaining a filter.
        getPeopleList: async (
            _userId: string,
            _orgId?: string | null,
        ): Promise<PeopleListResult> => {
            return getJson('/api/v1/people', z.array(EnrichedReplierSchema));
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
        // `prompts` is empty until posts carry an `orgId` facet; see the BFF
        // route's note.
        getCachedOrgProfileData: cache(async (slug: string): Promise<CachedOrgProfileDataResult> => {
            return getJson(
                `/api/v1/organizations/slug/${encodeURIComponent(slug)}/profile`,
                OrgProfileDataSchema.nullable(),
                { allowNull: true },
            );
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
                ProfileViewSchema.nullable(),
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
        getEnrichmentQueue: async (status: AdminEnrichmentQueueStatus) => {
            return getJson(
                `/api/v1/admin/ops/replies?status=${encodeURIComponent(status)}`,
                AdminEnrichmentQueueSchema.nullable(),
                { allowNull: true, nullStatuses: ADMIN_NULL_STATUSES },
            );
        },
    },
} satisfies PartialHttpImpl;
