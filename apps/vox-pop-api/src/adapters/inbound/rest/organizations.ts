import { OpenAPIHono, z } from '@hono/zod-openapi';
import {
    CreateOrgRequestSchema,
    UpdateOrgRequestSchema,
    CreateOrgInviteRequestSchema,
    UpdateMemberRoleRequestSchema,
    TransferOrgOwnershipRequestSchema,
} from 'shared/api-codecs';
import {
    OrganizationMemberViewSchema,
    OrgInviteViewSchema,
    toOrganizationViewPublic,
} from 'shared/types/views';
import { ConflictError } from 'shared/errors';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { optionalAuth, requireAuth } from '../../../middleware/auth.js';
import { RESERVED_HANDLES } from '../../../lib/handle-validation.js';
import { deleteOrgGroupPrompt, removeOrgGroupContent } from '../../../lib/org-group-teardown.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { OrganizationView, OrganizationViewPublic } from '../../../lib/openapi-components.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { registerOrgPeopleRoutes } from './org-people.js';
import { registerOrgFollowSettingsRoutes } from './org-follows-settings.js';
import { registerOrgGroupRoutes } from './org-group.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';
import { getAntiphonyPosts } from '../../../lib/antiphony-client.js';
import { getRemotePosts, remotePostViewToAntiphonyPostView } from '../../../lib/antiphony-remote-posts.js';
import type { Context } from 'hono';
import { logger } from '../../../lib/logger.js';
import { resolveAtprotoIdentifier } from '../../../lib/atproto-identity.js';
import { resolvePromptAuthors, unknownPromptAuthor, visibleAuthorDid } from '../../../lib/prompt-author.js';
import {
    AntiphonyPromptSummarySchema,
    postIdFromUri,
    type AntiphonyPostView,
} from '../../../lib/antiphony-post-view.js';
import {
    deleteOrgPrompts,
    findUserByDid,
    getOrgGroup,
    getOrgGroupByDid,
    getOrgGroupByHandle,
    getPromptAppStates,
    getPromptEnrichmentRollups,
    getFollowedOrgPromptIds,
    getOrgPromptOwnership,
    listOrgPrompts,
    loadUserProfile,
    organizationService,
    type OrgPromptPage,
} from '../../../lib/ports/bindings.js';

/**
 * Organization endpoints mounted at `/api/v1/organizations` (Vox Pop app).
 *
 * Lifted from `apps/core-api` in Stream 4 Phase A3. `OrganizationService`
 * relocated to `@vox-pop/hosted` (self-contained — it absorbed the org/member/
 * invite view hydration), so the CRUD/membership/invite endpoints are served
 * natively by the BFF's Postgres binding.
 *
 * **Every route here is now native.** Two used to proxy to core-api for the
 * legacy prompt/feed model, and both were broken by its deletion (Stream 4 E2)
 * — the proxy was re-pointed at Antiphony, which has no organizations surface
 * because orgs are a Vox Pop app construct, not a platform one:
 *
 *   - `GET /{orgId}/prompts` — reimplemented natively below (membership gate +
 *     the same Antiphony-composed prompt read `GET /api/v1/prompts` uses). Its
 *     failure was crashing the dashboard; see the note on the route.
 *   - `GET /slug/{slug}/profile` — reimplemented natively below. The org half
 *     comes straight from `OrganizationService`; the prompts half waits on the
 *     same `orgId` facet the org-prompts route documents.
 *
 * Route ordering: more-specific paths first so the parameter matcher doesn't
 * capture a literal segment ("slug") as {orgId}.
 */

// Direct add-member (admin bypass of the email-invite flow). Kept inline rather
// than promoted to api-codecs because it has no other consumers yet.
const AddMemberSchema = z.object({
    userId: z.string().min(1, 'userId is required'),
    role: z.enum(['admin', 'member'], { message: 'role must be admin or member' }),
});

const SlugParam = z.object({ slug: z.string().openapi({ param: { name: 'slug', in: 'path' } }) });
const OrgIdParam = z.object({ orgId: z.string().openapi({ param: { name: 'orgId', in: 'path' } }) });
const OrgMemberParams = z.object({
    orgId: z.string().openapi({ param: { name: 'orgId', in: 'path' } }),
    userId: z.string().openapi({ param: { name: 'userId', in: 'path' } }),
});
const OrgInviteParams = z.object({
    orgId: z.string().openapi({ param: { name: 'orgId', in: 'path' } }),
    inviteId: z.string().openapi({ param: { name: 'inviteId', in: 'path' } }),
});

const jsonBody = <T extends z.ZodTypeAny>(schema: T) => ({
    body: { content: { 'application/json': { schema } } },
});

/** How many of an org's newest prompts its public profile page shows. */
const ORG_PROFILE_PROMPTS = 50;

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

// ---------------------------------------------------------------------------
// GET /slug/{slug}/profile — public org profile page payload
// ---------------------------------------------------------------------------
//
// Backs the org branch of apps/public's `[handle]` page. Served NATIVELY: it
// used to proxy to core-api's `FeedService.getOrgProfileData`, and when that was
// deleted the proxy pointed at Antiphony, which has no organizations surface —
// so the upstream 404'd, `allowNull` mapped that to null, and the page called
// `notFound()`. The public org profile has therefore been dead (a hard 404 for
// every org) since the core-api removal, quietly, because the failure mode was
// indistinguishable from "no such org".
//
// `prompts` are the org's live, public prompts (`specs/organizations.md` § 6,
// phase 2), read from the `org_prompts` index and hydrated anonymously: the
// newest `ORG_PROFILE_PROMPTS` of them, minus anything archived or hidden by an
// operator. An org prompt cannot be unlisted yet, but the filter covers it so
// the day one can, this page already keeps it off.
//
// Public: no auth. Registered before `/slug/{slug}` so the literal `/profile`
// tail wins.

const orgProfileRoute = createAppRoute({
    method: 'get',
    path: '/slug/{slug}/profile',
    tags: ['Organizations'],
    operationId: 'getOrganizationProfileBySlug',
    summary: 'Public organization profile payload',
    description:
        'Public (no auth). Returns the organization plus its newest live, public prompts, in the same wire ' +
        'shape as `GET /api/v1/prompts/by-author/{authorId}`.',
    security: [],
    middleware: [rateLimit(RATE_LIMITS.read)] as const,
    request: { params: SlugParam },
    responses: {
        200: jsonResponse(
            z.object({ org: OrganizationViewPublic, prompts: z.array(AntiphonyPromptSummarySchema) }),
            'The organization and its public prompts',
        ),
        404: errorResponse('Organization not found'),
        502: errorResponse('Antiphony upstream error'),
    },
});

async function resolveOrgByHandleOrSlug(slugOrHandle: string, requesterId?: string) {
    let org = await organizationService.getOrganizationBySlug(slugOrHandle, requesterId);
    let group = null;
    if (!org) {
        group = slugOrHandle.startsWith('did:')
            ? await getOrgGroupByDid(slugOrHandle)
            : await getOrgGroupByHandle(slugOrHandle);
        if (group) {
            org = await organizationService.getOrganization(group.orgId, requesterId);
        }
    }
    if (!org) return null;
    const resolvedGroup = group ?? (await getOrgGroup(org.record.id));
    return { org, group: resolvedGroup };
}

app.openapi(orgProfileRoute, async (c) => {
    const { slug } = c.req.valid('param');
    // No requester: this is the anonymous public page, so `currentUserRole` on
    // the view is intentionally absent.
    const resolved = await resolveOrgByHandleOrSlug(slug);
    if (!resolved) {
        return c.json(errorEnvelope(c, 'Organization not found'), 404);
    }
    const { org, group } = resolved;
    // PROJECTED, never the raw view. `OrganizationView.record` is the whole
    // `OrganizationRecord` — billing email, Stripe customer id, subscription
    // status, owner uid, and the DNS verification token that proves control of
    // the org's domain. This route has no auth at all, so returning the view as
    // hydrated published every one of them to anyone who could guess a slug.
    const page = await listOrgPrompts(org.record.id, ORG_PROFILE_PROMPTS);
    const hydrated = await hydrateOrgPrompts(c, page.items, undefined);
    if (!hydrated.ok) {
        return c.json(errorEnvelope(c, 'Antiphony upstream error'), 502);
    }
    const [appStates, authors] = await Promise.all([
        getPromptAppStates(hydrated.items.map((item) => item.postId)),
        resolvePromptAuthors(hydrated.items.map((item) => item.authorId)),
    ]);
    const prompts = hydrated.items
        .filter((item) => item.kind === 'prompt')
        .map(({ postId, authorDid, ...item }) => {
            const state = appStates.get(postId);
            const author = authors.get(item.authorId) ?? unknownPromptAuthor(item.authorId);
            const did = visibleAuthorDid(authorDid, author, false);
            return {
                item: {
                    ...item,
                    ...(did ? { authorDid: did } : {}),
                    author,
                    replyCount: state?.replyCount ?? 0,
                    lastReplyAt: state?.lastReplyAt,
                    status: state?.status ?? 'live',
                    visibility: state?.unlisted ? ('unlisted' as const) : ('public' as const),
                },
                hidden: state?.moderationHidden === true,
            };
        })
        .filter(({ item, hidden }) => item.status === 'live' && !hidden && item.visibility === 'public')
        .map(({ item }) => item);

    return c.json(
        { success: true as const, data: { org: toOrganizationViewPublic(org, group), prompts } },
        200,
    );
});

// ---------------------------------------------------------------------------
// GET /slug/{slug} — resolve org by slug
// ---------------------------------------------------------------------------

const resolveSlugRoute = createAppRoute({
    method: 'get',
    path: '/slug/{slug}',
    tags: ['Organizations'],
    operationId: 'getOrganizationBySlug',
    summary: 'Resolve an organization by slug',
    description: 'Public — auth optional. When authenticated, `currentUserRole` on the returned view reflects the viewer\'s membership.',
    middleware: [optionalAuth(), rateLimit(RATE_LIMITS.read)] as const,
    request: { params: SlugParam },
    responses: {
        200: jsonResponse(OrganizationViewPublic, 'The organization'),
        404: errorResponse('Organization not found'),
    },
});

app.openapi(resolveSlugRoute, async (c) => {
    const { slug } = c.req.valid('param');
    const requesterId = c.get('viewerUid');
    const resolved = await resolveOrgByHandleOrSlug(slug, requesterId ?? undefined);
    if (!resolved) {
        return c.json(errorEnvelope(c, 'Organization not found'), 404);
    }
    const { org, group } = resolved;
    // Projected for EVERY caller, member or not — see the note on the profile
    // route above. A member who needs the full record has `GET /{orgId}`, which
    // is membership-gated; this one is reachable anonymously, so a per-viewer
    // branch here would mean the sensitive shape is one `if` away from the
    // anonymous path. One shape, no branch.
    //
    // `currentUserRole` goes with it. The signed-in caller who wants their own
    // role has `GET /organizations` (their memberships) — this route is the
    // public slug resolver, and it now answers only what a public page asks.
    return c.json({ success: true as const, data: toOrganizationViewPublic(org, group) }, 200);
});

// ---------------------------------------------------------------------------
// GET /{orgId}/members — list members
// ---------------------------------------------------------------------------

const listMembersRoute = createAppRoute({
    method: 'get',
    path: '/{orgId}/members',
    tags: ['Organizations'],
    operationId: 'listOrganizationMembers',
    summary: 'List organization members',
    description: 'Requires membership (owner, admin, or member).',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    request: { params: OrgIdParam },
    responses: {
        200: jsonResponse(z.array(OrganizationMemberViewSchema), 'The members'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not a member of this organization'),
    },
});

app.openapi(listMembersRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { orgId } = c.req.valid('param');
    const role = await organizationService.getMemberRole(orgId, uid);
    if (!role) {
        return c.json(errorEnvelope(c, 'Not a member of this organization'), 403);
    }
    const members = await organizationService.getMembers(orgId);
    return c.json({ success: true as const, data: members }, 200);
});

// ---------------------------------------------------------------------------
// Org prompt hydration — shared by the member list and the public profile
// ---------------------------------------------------------------------------
//
// An org's prompts are the `org_prompts` index (`specs/organizations.md` § 6,
// phase 2): Antiphony has no org filter, so the index names the posts and
// `getAntiphonyPosts` reads them back by id, 25 to a batch, the batches in
// parallel. Everything Vox Pop holds (app state, authors) is one batched read
// each too.
//
// A post Antiphony leaves out is gone (deleted upstream, its author erased, or
// never ours): it is dropped from the answer and its index row pruned (§ 7).
// Antiphony answers an error rather than leaving a post out when a read
// fails, so pruning on `missing` is safe. Any failed batch fails the whole
// read rather than returning a page with holes, since a short page reads as
// "the org has fewer prompts", which is untrue.

/** The most prompts one org page or profile render reads: two `getPosts` batches. */
const ORG_PROMPT_PAGE_MAX = 50;

type HydratedOrgPrompts =
    | { ok: true; items: (AntiphonyPostView & { postId: string })[] }
    | { ok: false; status: number };

async function hydrateOrgPrompts(
    c: Context,
    items: OrgPromptPage['items'],
    actingActor: string | undefined,
): Promise<HydratedOrgPrompts> {
    if (items.length === 0) return { ok: true, items: [] };

    const hostedItems = items.filter((item) => !item.remoteUri);
    const remoteItems = items.filter((item): item is OrgPromptPage['items'][number] & { remoteUri: string } =>
        Boolean(item.remoteUri),
    );

    const [hostedResult, remoteResult] = await Promise.all([
        hostedItems.length > 0
            ? getAntiphonyPosts(c, hostedItems.map((i) => i.postId), { actingActor })
            : Promise.resolve({ ok: true as const, status: 200, data: { posts: [], missing: [] as string[] } }),
        remoteItems.length > 0
            ? getRemotePosts(c, remoteItems.map((i) => i.remoteUri))
            : Promise.resolve({ ok: true as const, status: 200, data: { posts: [] } }),
    ]);

    if (!hostedResult.ok || !hostedResult.data) {
        logger.warn(
            { requestId: c.get('requestId'), upstreamStatus: hostedResult.status },
            '[organizations/prompts] org prompt read failed',
        );
        return { ok: false, status: hostedResult.status };
    }
    if (!remoteResult.ok) {
        const status = remoteResult.kind === 'invalid' ? 502 : remoteResult.status || 502;
        logger.warn(
            { requestId: c.get('requestId'), upstreamStatus: status },
            '[organizations/prompts] remote org prompt read failed',
        );
        return { ok: false, status };
    }

    const byPostId = new Map<string, AntiphonyPostView & { postId: string }>();
    for (const p of hostedResult.data.posts) {
        const postId = postIdFromUri(p.uri);
        byPostId.set(postId, { ...p, postId });
    }
    const remoteByUri = new Map(remoteResult.data.posts.map((p) => [p.uri, p]));
    const missingRemote: string[] = [];
    for (const item of remoteItems) {
        const remoteView = remoteByUri.get(item.remoteUri);
        if (!remoteView) {
            missingRemote.push(item.postId);
            continue;
        }
        const adapted = remotePostViewToAntiphonyPostView(remoteView, {
            authorId: item.authorUid,
            viewerUid: actingActor,
        });
        byPostId.set(item.postId, { ...adapted, postId: item.postId });
    }

    const missing = [...hostedResult.data.missing, ...missingRemote];
    if (missing.length > 0) {
        // Best effort: a failed prune only means the next read prunes again.
        await deleteOrgPrompts(missing).catch((err: unknown) =>
            logger.warn({ requestId: c.get('requestId'), missing, err }, '[organizations/prompts] prune failed'),
        );
    }

    const ordered: (AntiphonyPostView & { postId: string })[] = [];
    for (const item of items) {
        const found = byPostId.get(item.postId);
        if (found) ordered.push(found);
    }
    return { ok: true, items: ordered };
}

// ---------------------------------------------------------------------------
// GET /{orgId}/prompts — the org's prompts, for its members
// ---------------------------------------------------------------------------
//
// Served natively (orgs are a Vox Pop construct; Antiphony has no organizations
// surface). Every member sees every prompt the org owns, whoever recorded it —
// the org is the owner, the recorder is only the author (§ 1). Archived prompts
// stay in, like the owner's own `GET /api/v1/prompts`: it is the org's
// inventory, and the dashboard's "show archived" toggle filters client-side.
//
// The engagement rollup stays the recorder's: it is AI enrichment of replies
// addressed to them, part of the prompter's own layer (§ 3, "What a teammate
// hears"). `following` is the viewer's follow (phase 5): with "did I record
// it", it is the dashboard's "Mine and followed" filter.
//
// Registered before `/{orgId}` so the literal `/prompts` tail wins.

/** An org prompt as its members' list carries it: the summary plus the viewer's relation to it. */
const OrgPromptSummarySchema = AntiphonyPromptSummarySchema.extend({
    viewerIsAuthor: z.boolean().openapi({
        description: 'Whether the viewer recorded this prompt. Decided by the BFF from the session, not by Antiphony.',
    }),
    following: z.boolean().openapi({
        description: 'Whether the viewer follows this prompt. Always false on a prompt the viewer recorded.',
    }),
}).openapi('OrganizationPromptSummary');

const orgPromptsRoute = createAppRoute({
    method: 'get',
    path: '/{orgId}/prompts',
    tags: ['Organizations'],
    operationId: 'listOrganizationPrompts',
    summary: "List an organization's prompts",
    description:
        'Requires membership of `{orgId}` (403 otherwise). Returns every prompt the organization owns, ' +
        'whoever recorded it, newest first, composed with the same app state as `GET /api/v1/prompts`. ' +
        '`engagement` is present only on prompts the viewer recorded; `following` says whether the viewer follows it.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    request: {
        params: OrgIdParam,
        query: z.object({
            limit: z.coerce
                .number()
                .int()
                .min(1)
                .max(ORG_PROMPT_PAGE_MAX)
                .optional()
                .openapi({ description: `1–${ORG_PROMPT_PAGE_MAX} (default 20)` }),
            cursor: z.string().optional().openapi({ description: 'Pagination cursor — `nextCursor` from the prior page' }),
        }),
    },
    responses: {
        200: jsonResponse(
            z.object({ items: z.array(OrgPromptSummarySchema), nextCursor: z.string().nullable() }),
            "The organization's prompts",
        ),
        400: errorResponse('Invalid query parameters'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not a member of this organization'),
        502: errorResponse('Antiphony upstream error'),
    },
});

app.openapi(orgPromptsRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { orgId } = c.req.valid('param');
    const { limit, cursor } = c.req.valid('query');

    const role = await organizationService.getMemberRole(orgId, uid);
    if (!role) {
        return c.json(errorEnvelope(c, 'Not a member of this organization'), 403);
    }

    const page = await listOrgPrompts(orgId, limit ?? 20, cursor);
    const hydrated = await hydrateOrgPrompts(c, page.items, uid);
    if (!hydrated.ok) {
        return c.json(errorEnvelope(c, 'Antiphony upstream error'), 502);
    }

    // One batched read per Vox Pop source, never per item.
    const postIds = hydrated.items.map((item) => item.postId);
    const ownPostIds = hydrated.items.filter((item) => item.authorId === uid).map((item) => item.postId);
    const [appStates, authors, rollups, followed] = await Promise.all([
        getPromptAppStates(postIds),
        resolvePromptAuthors(hydrated.items.map((item) => item.authorId)),
        getPromptEnrichmentRollups(ownPostIds),
        getFollowedOrgPromptIds(uid, postIds),
    ]);
    const composed = hydrated.items.map(({ postId, authorDid, ...item }) => {
        const state = appStates.get(postId);
        const author = authors.get(item.authorId) ?? unknownPromptAuthor(item.authorId);
        const isAuthor = item.authorId === uid;
        const did = visibleAuthorDid(authorDid, author, isAuthor);
        return {
            ...item,
            ...(did ? { authorDid: did } : {}),
            author,
            replyCount: state?.replyCount ?? 0,
            lastReplyAt: state?.lastReplyAt,
            status: state?.status ?? 'live',
            visibility: state?.unlisted ? ('unlisted' as const) : ('public' as const),
            // Absent stays absent — see `AntiphonyPromptSummarySchema`. A `?? 0`
            // here would report "seen zero times" for every prompt that predates
            // the counters.
            views: state?.viewCount,
            listens: state?.listenCount,
            engagement: isAuthor ? rollups.get(postId) : undefined,
            viewerIsAuthor: isAuthor,
            following: !isAuthor && followed.has(postId),
        };
    });

    return c.json({ success: true as const, data: { items: composed, nextCursor: page.nextCursor } }, 200);
});

// The org's shared audience and notes (phases 3 and 4) — `org-people.ts`.
registerOrgPeopleRoutes(app);
// Follows and the org's settings (phase 5) — `org-follows-settings.ts`.
registerOrgFollowSettingsRoutes(app);
// Atmosphere Group OAuth and connection lifecycle (phase 6 M1) — `org-group.ts`.
registerOrgGroupRoutes(app);

async function resolveCallerDid(c: Context, uid: string): Promise<string | null> {
    const session = c.get('viewerSession') as { did?: string } | null | undefined;
    if (typeof session?.did === 'string' && session.did.length > 0) return session.did;
    const profile = await loadUserProfile(uid);
    return profile?.bluesky?.did ?? null;
}

// ---------------------------------------------------------------------------
// GET /invites/mine — pending invites addressed to the authenticated viewer
// ---------------------------------------------------------------------------

const myInvitesRoute = createAppRoute({
    method: 'get',
    path: '/invites/mine',
    tags: ['Organizations'],
    operationId: 'listMyOrganizationInvites',
    summary: 'List pending invites for the authenticated user',
    description:
        'Returns pending, unexpired organization invites addressed to the viewer\'s AT Protocol DID.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    responses: {
        200: jsonResponse(z.array(OrgInviteViewSchema), 'Pending invites addressed to the viewer'),
        401: errorResponse('Not authenticated'),
    },
});

app.openapi(myInvitesRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const did = await resolveCallerDid(c, uid);
    if (!did) {
        return c.json({ success: true as const, data: [] }, 200);
    }
    const invites = await organizationService.listInvitesForDid(did);
    return c.json({ success: true as const, data: invites }, 200);
});

// ---------------------------------------------------------------------------
// GET /{orgId} — org details
// ---------------------------------------------------------------------------

const getOrgRoute = createAppRoute({
    method: 'get',
    path: '/{orgId}',
    tags: ['Organizations'],
    operationId: 'getOrganization',
    summary: 'Get organization details',
    description: 'Requires membership (owner, admin, or member).',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    request: { params: OrgIdParam },
    responses: {
        200: jsonResponse(OrganizationView, 'The organization'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not a member of this organization'),
        404: errorResponse('Organization not found'),
    },
});

app.openapi(getOrgRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { orgId } = c.req.valid('param');
    const role = await organizationService.getMemberRole(orgId, uid);
    if (!role) {
        return c.json(errorEnvelope(c, 'Not a member of this organization'), 403);
    }
    const org = await organizationService.getOrganization(orgId, uid);
    if (!org) {
        return c.json(errorEnvelope(c, 'Organization not found'), 404);
    }
    return c.json({ success: true as const, data: org }, 200);
});

// ---------------------------------------------------------------------------
// POST / — create an organization
// ---------------------------------------------------------------------------

/**
 * Stream 4 F5. The viewer's own org memberships — the list the dashboard and
 * settings pages use to render the org switcher. Distinct from `GET /{orgId}`,
 * which resolves ONE org the viewer already knows the id of; there was no way
 * to ask "which orgs am I in?", so apps/web still had to reach core-api for it.
 *
 * Scoped to the caller by construction: the uid comes from the verified token,
 * never a parameter, so this cannot be used to enumerate someone else's orgs.
 */
const listMyOrgsRoute = createAppRoute({
    method: 'get',
    path: '/',
    tags: ['Organizations'],
    operationId: 'listOrganizations',
    summary: "List the authenticated viewer's organizations",
    description:
        "Returns every organization the viewer is a member of (owner, admin, or member). Scoped to the caller's own uid; empty array when they belong to none.",
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    responses: {
        200: jsonResponse(z.array(OrganizationView), "The viewer's organizations"),
        401: errorResponse('Not authenticated'),
    },
});

app.openapi(listMyOrgsRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const orgs = await organizationService.getUserOrganizations(uid);
    return c.json({ success: true as const, data: orgs }, 200);
});

const createOrgRoute = createAppRoute({
    method: 'post',
    path: '/',
    tags: ['Organizations'],
    operationId: 'createOrganization',
    summary: 'Create an organization',
    // Free on every plan since 2026-12-22 (specs/open-core-placement.md, decision 2):
    // the org code is open source, so a self-hoster has orgs anyway, and the
    // organization plans charge for proprietary manager features, not for the org.
    // The `sensitive` rate limit is what bounds slug squatting.
    description: 'Any signed-in user can create an org and become its owner. The slug is reserved transactionally; a collision returns 409.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.sensitive)] as const,
    request: jsonBody(CreateOrgRequestSchema),
    responses: {
        200: jsonResponse(OrganizationView, 'The created organization'),
        400: errorResponse('Invalid request body'),
        401: errorResponse('Not authenticated'),
        409: errorResponse('Handle already taken'),
    },
});

app.openapi(createOrgRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const input = c.req.valid('json');

    if (RESERVED_HANDLES.has(input.slug.toLowerCase()) || input.slug.toLowerCase() === 'slug') {
        return c.json(errorEnvelope(c, 'This handle is reserved'), 400);
    }

    const existing = await organizationService.getOrganizationBySlug(input.slug);
    if (existing) {
        return c.json(errorEnvelope(c, 'Handle already taken'), 409);
    }

    // The pre-check above only sees other ORGS. `handles` is shared with user
    // handles, so the transactional reservation inside the binding is the
    // authoritative check — a slug already held by a USER lands here, and it is
    // a 409 like any other collision, not an unhandled 500.
    let record: Awaited<ReturnType<typeof organizationService.createOrganization>>;
    try {
        record = await organizationService.createOrganization(uid, input);
    } catch (err) {
        if (err instanceof ConflictError) {
            return c.json(errorEnvelope(c, 'Handle already taken'), 409);
        }
        throw err;
    }

    const view = await organizationService.hydrateOrganization(record, 'owner');
    return c.json({ success: true as const, data: view }, 200);
});

// ---------------------------------------------------------------------------
// PATCH /{orgId} — update an organization
// ---------------------------------------------------------------------------

const updateOrgRoute = createAppRoute({
    method: 'patch',
    path: '/{orgId}',
    tags: ['Organizations'],
    operationId: 'updateOrganization',
    summary: 'Update an organization',
    description: 'Admin+ only. A slug rename is collision-checked against other orgs (409 on conflict).',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: { params: OrgIdParam, ...jsonBody(UpdateOrgRequestSchema) },
    responses: {
        200: jsonResponse(OrganizationView, 'The updated organization'),
        400: errorResponse('Invalid request body'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Insufficient permissions'),
        409: errorResponse('Slug already taken'),
    },
});

app.openapi(updateOrgRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { orgId } = c.req.valid('param');

    const role = await organizationService.getMemberRole(orgId, uid);
    if (!role || (role !== 'owner' && role !== 'admin')) {
        return c.json(errorEnvelope(c, 'Insufficient permissions'), 403);
    }

    const input = c.req.valid('json');
    if (input.slug) {
        const existing = await organizationService.getOrganizationBySlug(input.slug);
        if (existing && existing.record.id !== orgId) {
            return c.json(errorEnvelope(c, 'Slug already taken'), 409);
        }
    }

    // As on create, the pre-check sees only orgs — a rename colliding with a
    // USER handle is caught by the binding's transactional claim-and-release.
    let updated: Awaited<ReturnType<typeof organizationService.updateOrganization>>;
    try {
        updated = await organizationService.updateOrganization(orgId, input);
    } catch (err) {
        if (err instanceof ConflictError) {
            return c.json(errorEnvelope(c, 'Slug already taken'), 409);
        }
        throw err;
    }

    const view = await organizationService.hydrateOrganization(updated, role);
    return c.json({ success: true as const, data: view }, 200);
});

// ---------------------------------------------------------------------------
// POST /{orgId}/members — direct-add a member
// ---------------------------------------------------------------------------

const addMemberRoute = createAppRoute({
    method: 'post',
    path: '/{orgId}/members',
    tags: ['Organizations'],
    operationId: 'addOrganizationMember',
    summary: 'Directly add a member',
    description: 'Admin+ only. Bypasses the email-invite flow (caller already knows the target UID).',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: { params: OrgIdParam, ...jsonBody(AddMemberSchema) },
    responses: {
        200: jsonResponse(z.record(z.string(), z.unknown()), 'The added member'),
        400: errorResponse('Invalid request body'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Insufficient permissions'),
    },
});

app.openapi(addMemberRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { orgId } = c.req.valid('param');

    const role = await organizationService.getMemberRole(orgId, uid);
    if (!role || (role !== 'owner' && role !== 'admin')) {
        return c.json(errorEnvelope(c, 'Insufficient permissions'), 403);
    }

    const input = c.req.valid('json');
    const member = await organizationService.addMember(orgId, input.userId, input.role, uid);
    return c.json({ success: true as const, data: member }, 200);
});

// ---------------------------------------------------------------------------
// PATCH /{orgId}/members/{userId} — change a member's role
// ---------------------------------------------------------------------------

const updateMemberRoleRoute = createAppRoute({
    method: 'patch',
    path: '/{orgId}/members/{userId}',
    tags: ['Organizations'],
    operationId: 'updateOrganizationMemberRole',
    summary: 'Change a member\'s role',
    description: 'Admin+ only. The owner\'s role cannot be changed.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: { params: OrgMemberParams, ...jsonBody(UpdateMemberRoleRequestSchema) },
    responses: {
        200: jsonResponse(z.null(), 'Role updated'),
        400: errorResponse('Invalid request body'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Insufficient permissions'),
    },
});

app.openapi(updateMemberRoleRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { orgId, userId } = c.req.valid('param');

    const role = await organizationService.getMemberRole(orgId, uid);
    if (!role || (role !== 'owner' && role !== 'admin')) {
        return c.json(errorEnvelope(c, 'Insufficient permissions'), 403);
    }

    const input = c.req.valid('json');
    await organizationService.updateMemberRole(orgId, userId, input.role);
    return c.json({ success: true as const, data: null }, 200);
});

// ---------------------------------------------------------------------------
// DELETE /{orgId}/members/{userId} — remove a member
// ---------------------------------------------------------------------------

const removeMemberRoute = createAppRoute({
    method: 'delete',
    path: '/{orgId}/members/{userId}',
    tags: ['Organizations'],
    operationId: 'removeOrganizationMember',
    summary: 'Remove a member',
    description: 'Self-removal (leave) is allowed for any member; admin+ can remove others. The owner cannot be removed.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: { params: OrgMemberParams },
    responses: {
        200: jsonResponse(z.null(), 'Member removed'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Insufficient permissions'),
    },
});

app.openapi(removeMemberRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { orgId, userId } = c.req.valid('param');

    const callerRole = await organizationService.getMemberRole(orgId, uid);
    if (!callerRole) {
        return c.json(errorEnvelope(c, 'Not a member of this organization'), 403);
    }

    const isSelf = uid === userId;
    if (!isSelf && callerRole !== 'owner' && callerRole !== 'admin') {
        return c.json(errorEnvelope(c, 'Insufficient permissions'), 403);
    }

    await organizationService.removeMember(orgId, userId);
    return c.json({ success: true as const, data: null }, 200);
});

// ---------------------------------------------------------------------------
// DELETE /{orgId}/prompts/{postId} — delete a prompt from the group host
// ---------------------------------------------------------------------------
//
// Only for a prompt on a group host. Everywhere else Vox Pop archives prompts
// and never deletes one; but a record on the group's own host is public to every
// AT Protocol app, and archiving, which is Vox Pop's own state, can't hide it.

const deleteOrgPromptRoute = createAppRoute({
    method: 'delete',
    path: '/{orgId}/prompts/{postId}',
    tags: ['Organizations'],
    operationId: 'deleteOrganizationPrompt',
    summary: "Delete a prompt from the organization's Atmosphere Group",
    description:
        "The prompt's author, or an owner or admin. Permanently deletes the prompt and every reply to it from the " +
        'group host, Antiphony and Vox Pop. If a step fails the prompt is left archived and the call can be ' +
        'repeated. A prompt that is not on a group host can only be archived.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: {
        params: OrgIdParam.extend({
            postId: z.string().min(1).openapi({ param: { name: 'postId', in: 'path' }, description: 'The org prompt post id' }),
        }),
    },
    responses: {
        200: jsonResponse(z.null(), 'Prompt deleted'),
        400: errorResponse('The prompt is not on a group host; archive it instead'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not a member, or neither the author nor an owner or admin'),
        404: errorResponse('No such prompt in this organization'),
        409: errorResponse("The prompt's Atmosphere Group needs re-authorization, or is no longer linked"),
        502: errorResponse('The group host or Antiphony failed; try again'),
    },
});

app.openapi(deleteOrgPromptRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { orgId, postId } = c.req.valid('param');

    const role = await organizationService.getMemberRole(orgId, uid);
    if (!role) return c.json(errorEnvelope(c, 'Not a member of this organization'), 403);
    const prompt = await getOrgPromptOwnership(postId);
    if (prompt?.orgId !== orgId) return c.json(errorEnvelope(c, 'Prompt not found'), 404);
    if (role === 'member' && prompt.authorUid !== uid) {
        return c.json(errorEnvelope(c, "Only the prompt's author, or an owner or admin, can delete it"), 403);
    }
    if (!prompt.remoteUri) {
        return c.json(errorEnvelope(c, 'This prompt can only be archived'), 400);
    }

    const deleted = await deleteOrgGroupPrompt(orgId, postId, { origin: new URL(c.req.url).origin });
    if (!deleted.ok) return c.json(errorEnvelope(c, deleted.message), deleted.status);
    return c.json({ success: true as const, data: null }, 200);
});

// ---------------------------------------------------------------------------
// DELETE /{orgId} — delete an organization
// ---------------------------------------------------------------------------

const deleteOrgRoute = createAppRoute({
    method: 'delete',
    path: '/{orgId}',
    tags: ['Organizations'],
    operationId: 'deleteOrganization',
    summary: 'Delete an organization',
    description: 'Owner only. Deletes the organization, its memberships, invites, and org-scoped app state, and releases its slug. ' +
        "A linked Atmosphere Group's reply spaces are deleted from the group host first; if that fails, the organization is kept and the call can be repeated. Its prompts " +
        'there stay public, as the group\'s own, unless `groupPrompts=delete`.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.sensitive)] as const,
    request: {
        params: OrgIdParam,
        query: z.object({ groupPrompts: z.enum(['keep', 'delete']).optional() }),
    },
    responses: {
        200: jsonResponse(z.null(), 'Organization deleted'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Owner role required'),
        404: errorResponse('Organization not found'),
        409: errorResponse('The linked Atmosphere Group needs re-authorization, or disconnecting, first'),
        502: errorResponse('The group host or Antiphony failed; try again'),
    },
});

app.openapi(deleteOrgRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { orgId } = c.req.valid('param');

    const role = await organizationService.getMemberRole(orgId, uid);
    if (role !== 'owner') {
        return c.json(errorEnvelope(c, 'Only the organization owner can delete this organization'), 403);
    }

    const cleared = await removeOrgGroupContent(orgId, {
        origin: new URL(c.req.url).origin,
        deletePrompts: c.req.valid('query').groupPrompts === 'delete',
    });
    if (!cleared.ok) return c.json(errorEnvelope(c, cleared.message), cleared.status);

    await organizationService.deleteOrganization(orgId);
    return c.json({ success: true as const, data: null }, 200);
});

// ---------------------------------------------------------------------------
// POST /{orgId}/transfer-ownership — transfer ownership to another member
// ---------------------------------------------------------------------------

const transferOwnershipRoute = createAppRoute({
    method: 'post',
    path: '/{orgId}/transfer-ownership',
    tags: ['Organizations'],
    operationId: 'transferOrganizationOwnership',
    summary: 'Transfer organization ownership',
    description: 'Owner only. Promotes an existing member to owner and demotes the current owner to admin.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.sensitive)] as const,
    request: { params: OrgIdParam, ...jsonBody(TransferOrgOwnershipRequestSchema) },
    responses: {
        200: jsonResponse(z.null(), 'Ownership transferred'),
        400: errorResponse('Invalid request body'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Owner role required'),
        404: errorResponse('Target user is not a member'),
        409: errorResponse('Already the owner'),
    },
});

app.openapi(transferOwnershipRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { orgId } = c.req.valid('param');

    const role = await organizationService.getMemberRole(orgId, uid);
    if (role !== 'owner') {
        return c.json(errorEnvelope(c, 'Only the organization owner can transfer ownership'), 403);
    }

    const { newOwnerUserId } = c.req.valid('json');
    await organizationService.transferOwnership(orgId, uid, newOwnerUserId);
    return c.json({ success: true as const, data: null }, 200);
});

// ---------------------------------------------------------------------------
// GET /{orgId}/invites — list pending invites for an org
// ---------------------------------------------------------------------------

const listOrgInvitesRoute = createAppRoute({
    method: 'get',
    path: '/{orgId}/invites',
    tags: ['Organizations'],
    operationId: 'listOrganizationInvites',
    summary: 'List pending invites for an organization',
    description: 'Admin+ only. Returns pending, unexpired invites.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    request: { params: OrgIdParam },
    responses: {
        200: jsonResponse(z.array(OrgInviteViewSchema), 'Pending invites'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Insufficient permissions'),
    },
});

app.openapi(listOrgInvitesRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { orgId } = c.req.valid('param');

    const role = await organizationService.getMemberRole(orgId, uid);
    if (!role || (role !== 'owner' && role !== 'admin')) {
        return c.json(errorEnvelope(c, 'Insufficient permissions'), 403);
    }

    const invites = await organizationService.listOrgInvites(orgId);
    return c.json({ success: true as const, data: invites }, 200);
});

// ---------------------------------------------------------------------------
// POST /{orgId}/invites — create an invite
// ---------------------------------------------------------------------------

const createInviteRoute = createAppRoute({
    method: 'post',
    path: '/{orgId}/invites',
    tags: ['Organizations'],
    operationId: 'createOrganizationInvite',
    summary: 'Create an invite',
    description: 'Admin+ only. Addresses a Bluesky/AT Protocol handle or DID. 7-day expiry.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: { params: OrgIdParam, ...jsonBody(CreateOrgInviteRequestSchema) },
    responses: {
        200: jsonResponse(OrgInviteViewSchema, 'The created invite'),
        400: errorResponse('Invalid request body or unresolvable handle'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Insufficient permissions'),
        409: errorResponse('User is already a member or has a pending invite'),
    },
});

app.openapi(createInviteRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { orgId } = c.req.valid('param');

    const role = await organizationService.getMemberRole(orgId, uid);
    if (!role || (role !== 'owner' && role !== 'admin')) {
        return c.json(errorEnvelope(c, 'Insufficient permissions'), 403);
    }

    const input = c.req.valid('json');
    const resolved = await resolveAtprotoIdentifier(input.identifier);
    if (!resolved) {
        return c.json(errorEnvelope(c, 'Could not resolve AT Protocol handle or DID'), 400);
    }

    const existingUid = await findUserByDid(resolved.did);
    if (existingUid) {
        const existingRole = await organizationService.getMemberRole(orgId, existingUid);
        if (existingRole) {
            return c.json(errorEnvelope(c, 'User is already a member of this organization'), 409);
        }
    }

    const inviteRecord = await organizationService.createInvite(orgId, {
        targetDid: resolved.did,
        targetHandle: resolved.handle,
        role: input.role,
        invitedBy: uid,
    });
    const inviteView = await organizationService.hydrateInvite(inviteRecord);
    return c.json({ success: true as const, data: inviteView }, 200);
});

// ---------------------------------------------------------------------------
// POST /{orgId}/invites/{inviteId} — accept an invite
// ---------------------------------------------------------------------------

const acceptInviteRoute = createAppRoute({
    method: 'post',
    path: '/{orgId}/invites/{inviteId}',
    tags: ['Organizations'],
    operationId: 'acceptOrganizationInvite',
    summary: 'Accept an invite',
    description: 'Accepts a pending invite addressed to the viewer\'s AT Protocol DID. Returns the new membership.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: { params: OrgInviteParams },
    responses: {
        200: jsonResponse(z.record(z.string(), z.unknown()), 'The new membership'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Invite is addressed to a different account'),
        404: errorResponse('Invite not found'),
        409: errorResponse('Invite is expired, no longer valid, or user is already a member'),
    },
});

app.openapi(acceptInviteRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { orgId, inviteId } = c.req.valid('param');
    const callerDid = await resolveCallerDid(c, uid);
    if (!callerDid) {
        return c.json(errorEnvelope(c, 'An AT Protocol identity is required to accept an invite'), 403);
    }
    const member = await organizationService.acceptInvite(orgId, inviteId, uid, callerDid);
    return c.json({ success: true as const, data: member }, 200);
});

// ---------------------------------------------------------------------------
// DELETE /{orgId}/invites/{inviteId} — revoke (admin+) or decline (invitee)
// ---------------------------------------------------------------------------

const deleteInviteRoute = createAppRoute({
    method: 'delete',
    path: '/{orgId}/invites/{inviteId}',
    tags: ['Organizations'],
    operationId: 'deleteOrganizationInvite',
    summary: 'Revoke or decline an invite',
    description: 'Admin+ revokes a pending invite; the invitee (matching DID) declines it.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: { params: OrgInviteParams },
    responses: {
        200: jsonResponse(z.null(), 'Invite revoked or declined'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Insufficient permissions'),
        404: errorResponse('Invite not found'),
        409: errorResponse('Invite is no longer pending'),
    },
});

app.openapi(deleteInviteRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { orgId, inviteId } = c.req.valid('param');

    const role = await organizationService.getMemberRole(orgId, uid);
    if (role === 'owner' || role === 'admin') {
        await organizationService.revokeInvite(orgId, inviteId);
        return c.json({ success: true as const, data: null }, 200);
    }

    const callerDid = await resolveCallerDid(c, uid);
    if (!callerDid) {
        return c.json(errorEnvelope(c, 'Insufficient permissions'), 403);
    }
    await organizationService.declineInvite(orgId, inviteId, callerDid);
    return c.json({ success: true as const, data: null }, 200);
});

export { app as organizationsRoute };
