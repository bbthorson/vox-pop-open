import { OpenAPIHono, z } from '@hono/zod-openapi';
import {
    CreateOrgRequestSchema,
    UpdateOrgRequestSchema,
    CreateOrgInviteRequestSchema,
    UpdateMemberRoleRequestSchema,
} from 'shared/api-codecs';
import {
    OrganizationMemberViewSchema,
    OrgInviteViewSchema,
    toOrganizationViewPublic,
} from 'shared/types/views';
import { ConflictError } from 'shared/errors';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { optionalAuth, requireAuth } from '../../../middleware/auth.js';
import { requireCreatorPro } from '../../../middleware/require-tier.js';
import { RESERVED_HANDLES } from '../../../lib/handle-validation.js';
import { errorEnvelope, narrowUpstreamStatus } from '../../../lib/error-envelope.js';
import { OrganizationView, OrganizationViewPublic } from '../../../lib/openapi-components.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';
import { callAntiphonyJson } from '../../../lib/antiphony-client.js';
import { resolvePromptAuthors, unknownPromptAuthor } from '../../../lib/prompt-author.js';
import {
    AntiphonyPromptSummarySchema,
    postIdFromUri,
    type AntiphonyPostView,
} from '../../../lib/antiphony-post-view.js';
import {
    getPromptAppStates,
    organizationService,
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
// `prompts` is empty for the same reason `GET /{orgId}/prompts` is viewer-scoped
// — no post carries an `orgId` facet yet and the platform has no filter for one
// (see that route's note). Returning the org with an empty prompt list restores
// the page and degrades honestly; it fills in on its own once org-tagged posts
// exist. The alternative — keep 404ing — hides a real org behind a "not found"
// that is simply untrue.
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
        'Public (no auth). Returns the organization plus its public prompts. `prompts` is currently ' +
        'always empty pending the `orgId` post facet — see the note above this route.',
    security: [],
    middleware: [rateLimit(RATE_LIMITS.read)] as const,
    request: { params: SlugParam },
    responses: {
        200: jsonResponse(
            z.object({ org: OrganizationViewPublic, prompts: z.array(z.unknown()) }),
            'The organization and its public prompts',
        ),
        404: errorResponse('Organization not found'),
    },
});

app.openapi(orgProfileRoute, async (c) => {
    const { slug } = c.req.valid('param');
    // No requester: this is the anonymous public page, so `currentUserRole` on
    // the view is intentionally absent.
    const org = await organizationService.getOrganizationBySlug(slug);
    if (!org) {
        return c.json(errorEnvelope(c, 'Organization not found'), 404);
    }
    // PROJECTED, never the raw view. `OrganizationView.record` is the whole
    // `OrganizationRecord` — billing email, Stripe customer id, subscription
    // status, owner uid, and the DNS verification token that proves control of
    // the org's domain. This route has no auth at all, so returning the view as
    // hydrated published every one of them to anyone who could guess a slug.
    return c.json(
        { success: true as const, data: { org: toOrganizationViewPublic(org), prompts: [] } },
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
    const org = await organizationService.getOrganizationBySlug(slug, requesterId ?? undefined);
    if (!org) {
        return c.json(errorEnvelope(c, 'Organization not found'), 404);
    }
    // Projected for EVERY caller, member or not — see the note on the profile
    // route above. A member who needs the full record has `GET /{orgId}`, which
    // is membership-gated; this one is reachable anonymously, so a per-viewer
    // branch here would mean the sensitive shape is one `if` away from the
    // anonymous path. One shape, no branch.
    //
    // `currentUserRole` goes with it. The signed-in caller who wants their own
    // role has `GET /organizations` (their memberships) — this route is the
    // public slug resolver, and it now answers only what a public page asks.
    return c.json({ success: true as const, data: toOrganizationViewPublic(org) }, 200);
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
// GET /{orgId}/prompts — the viewer's prompts in an org context
// ---------------------------------------------------------------------------
//
// Served NATIVELY. It previously proxied to `/api/v1/organizations/{orgId}/
// prompts` on core-api; when core-api was deleted (Stream 4 E2) the call was
// re-pointed at Antiphony along with everything else, but Antiphony has no
// organizations surface at all — orgs are a Vox Pop app construct. So the proxy
// could only ever fail, and because apps/web's `getPromptsForOrgContext` reads
// this without `allowNull`, that failure THREW and took the whole dashboard RSC
// render down for any user with an active org.
//
// ## What it returns today, and why it isn't org-wide yet
//
// The target model is: a post is always authored BY the individual who recorded
// it, but may be created UNDER an org, and is then visible to that org's other
// members. The storage facet for exactly this already exists — `orgId` on
// `AudioPostRecordSchema` ("Optional org context (facet)"), indexed but not part
// of the public lexicon.
//
// Two things are missing before org-wide listing can work, and BOTH are outside
// this service:
//   1. Nothing writes the facet — `CreateAudioPostRequestSchema` has no `orgId`,
//      so no post carries one.
//   2. Nothing can query it — Antiphony's `GET /posts` takes only
//      `kind`/`rootAuthor`/`limit`/`cursor` (verified 2026-07-17; see the note
//      in `replies.ts`). There is no `?orgId=` filter to call.
//
// Until Antiphony grows that filter, this returns the VIEWER'S OWN prompts,
// behind a real org-membership gate. That is honest and useful (the dashboard
// shows you your prompts) rather than empty, it keeps the endpoint a live seam
// instead of a stub, and widening it later is a one-line query change here —
// swap the `kind=prompt` acting-actor read for an `orgId=<orgId>` read once the
// upstream supports it. The membership gate below is already the correct gate
// for that wider result, so it does not need revisiting then.
//
// Registered before `/{orgId}` so the literal `/prompts` tail wins.

const orgPromptsRoute = createAppRoute({
    method: 'get',
    path: '/{orgId}/prompts',
    tags: ['Organizations'],
    operationId: 'listOrganizationPrompts',
    summary: "List the viewer's prompts in an organization context",
    description:
        "Requires membership of `{orgId}` (403 otherwise). Returns the viewer's own prompts, composed " +
        "with the BFF's `replyCount`/`lastReplyAt` app-enrichment — the same wire shape as " +
        '`GET /api/v1/prompts`. Org-WIDE listing (other members\' posts created under this org) is ' +
        'pending an `orgId` filter on the platform; see the note above this route.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    request: {
        params: OrgIdParam,
        query: z.object({
            limit: z.coerce.number().int().min(1).max(100).optional().openapi({ description: '1–100 (default 20)' }),
            cursor: z.string().optional().openapi({ description: 'Pagination cursor — the last post id from the prior page' }),
        }),
    },
    responses: {
        200: jsonResponse(
            z.object({ items: z.array(AntiphonyPromptSummarySchema), nextCursor: z.string().nullable() }),
            'Composed prompts for the org context',
        ),
        400: errorResponse('Invalid query parameters'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not a member of this organization'),
        502: errorResponse('Antiphony upstream error'),
        503: errorResponse('Antiphony client not configured'),
    },
});

app.openapi(orgPromptsRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { orgId } = c.req.valid('param');
    const { limit, cursor } = c.req.valid('query');

    // Membership gate — the same check `GET /{orgId}/members` uses. core-api ran
    // this upstream; serving natively means we own it, and it is the gate the
    // eventual org-wide read needs too.
    const role = await organizationService.getMemberRole(orgId, uid);
    if (!role) {
        return c.json(errorEnvelope(c, 'Not a member of this organization'), 403);
    }

    const effectiveLimit = limit ?? 20;
    const qs = new URLSearchParams({ kind: 'prompt', limit: String(effectiveLimit) });
    if (cursor) qs.set('cursor', cursor);

    const result = await callAntiphonyJson<{ items: AntiphonyPostView[]; nextCursor: string | null }>(
        c,
        'GET',
        `/api/v1/posts?${qs.toString()}`,
        { actingActor: uid },
    );
    if (!result.ok || !result.data) {
        return c.json(
            result.errorBody ?? errorEnvelope(c, 'Antiphony upstream error'),
            narrowUpstreamStatus(result.status, [400, 401, 503] as const),
        );
    }

    // Same composition as `GET /api/v1/prompts` — one batched app-state read and
    // one batched author read, no per-item hydration.
    const { items, nextCursor } = result.data;
    const [appStates, authors] = await Promise.all([
        getPromptAppStates(items.map((item) => postIdFromUri(item.uri))),
        resolvePromptAuthors(items.map((item) => item.authorId)),
    ]);
    const composed = items.map((item) => {
        const state = appStates.get(postIdFromUri(item.uri));
        return {
            ...item,
            author: authors.get(item.authorId) ?? unknownPromptAuthor(item.authorId),
            replyCount: state?.replyCount ?? 0,
            lastReplyAt: state?.lastReplyAt,
            status: state?.status ?? 'live',
            // Absent stays absent — see `AntiphonyPromptSummarySchema`. A `?? 0`
            // here would report "seen zero times" for every prompt that predates
            // the counters.
            views: state?.viewCount,
            listens: state?.listenCount,
        };
    });

    return c.json({ success: true as const, data: { items: composed, nextCursor } }, 200);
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
    description: 'Creator Pro users can create an org and become its owner. The slug is reserved transactionally; a collision returns 409.',
    middleware: [requireAuth(), requireCreatorPro('organizations.create'), rateLimit(RATE_LIMITS.sensitive)] as const,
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
// POST /{orgId}/invites — create an invite
// ---------------------------------------------------------------------------

const createInviteRoute = createAppRoute({
    method: 'post',
    path: '/{orgId}/invites',
    tags: ['Organizations'],
    operationId: 'createOrganizationInvite',
    summary: 'Create an invite',
    description: 'Admin+ only. 7-day expiry.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: { params: OrgIdParam, ...jsonBody(CreateOrgInviteRequestSchema) },
    responses: {
        200: jsonResponse(OrgInviteViewSchema, 'The created invite'),
        400: errorResponse('Invalid request body'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Insufficient permissions'),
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
    const inviteRecord = await organizationService.createInvite(orgId, {
        email: input.email,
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
    description: 'Any authenticated user can accept an invite addressed to them. Returns the new membership.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: { params: OrgInviteParams },
    responses: {
        200: jsonResponse(z.record(z.string(), z.unknown()), 'The new membership'),
        401: errorResponse('Not authenticated'),
    },
});

app.openapi(acceptInviteRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { orgId, inviteId } = c.req.valid('param');
    const member = await organizationService.acceptInvite(orgId, inviteId, uid);
    return c.json({ success: true as const, data: member }, 200);
});

export { app as organizationsRoute };
