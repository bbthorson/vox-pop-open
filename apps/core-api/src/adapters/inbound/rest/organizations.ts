import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import { OrgProfileDataSchema, PromptViewSchema } from 'shared/types/views';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import {
    organizationService,
    promptService,
    feedService,
} from '../../outbound/firebase/core-services-firebase.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';

/**
 * Organization endpoints retained on `apps/core-api` after Stream 4 Phase A3.
 *
 * The org CRUD / membership / invite surface (10 endpoints) moved to the Vox Pop
 * BFF (`@vox-pop/api`) along with `OrganizationService` (relocated to
 * `@vox-pop/hosted`). What stays here are the **two** endpoints coupled to the
 * legacy prompt/feed model that core-api still owns and that Phase 5 retires:
 *
 *   GET /slug/{slug}/profile  — public org-profile aggregation (`FeedService`).
 *   GET /{orgId}/prompts       — org-context prompt list (`PromptService`).
 *
 * The BFF proxies these two over HTTP (its Antiphony client) so `apps/web`
 * still sees a single origin once it repoints (Phase B). They live here rather
 * than migrating because dragging `PromptService`/`FeedService` into the BFF
 * just to delete them in Phase 5 would be wasted churn. See specs/vox-pop-bff.md.
 *
 * Route ordering: more-specific paths first so the parameter matcher doesn't
 * capture a literal segment ("slug") as {orgId}.
 */

const PromptsQuerySchema = z.object({
    limit: z.coerce.number().int().min(1).max(100).default(20),
    cursor: z.string().min(1).optional(),
    publicOnly: z.preprocess((v) => v === 'true', z.boolean()).default(false),
});

const SlugParam = z.object({ slug: z.string().openapi({ param: { name: 'slug', in: 'path' } }) });
const OrgIdParam = z.object({ orgId: z.string().openapi({ param: { name: 'orgId', in: 'path' } }) });

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

// ---------------------------------------------------------------------------
// GET /slug/{slug}/profile — public aggregated payload
// ---------------------------------------------------------------------------

const getProfileRoute = createRoute({
    method: 'get',
    path: '/slug/{slug}/profile',
    tags: ['Organizations'],
    summary: 'Get the public org-profile payload',
    description: 'Public aggregated payload for the org-profile page: org details, public (live) prompts in the org context, and an RSS summary if configured.',
    middleware: [rateLimit(RATE_LIMITS.read)] as const,
    request: { params: SlugParam },
    responses: {
        200: jsonResponse(OrgProfileDataSchema, 'Org-profile payload'),
        404: errorResponse('Organization not found'),
    },
});

app.openapi(getProfileRoute, async (c) => {
    const { slug } = c.req.valid('param');
    const data = await feedService.getOrgProfileData(slug);
    if (!data) {
        return c.json(errorEnvelope(c, 'Organization not found'), 404);
    }
    return c.json({ success: true as const, data }, 200);
});

// ---------------------------------------------------------------------------
// GET /{orgId}/prompts — list prompts in org context
// ---------------------------------------------------------------------------

const PromptsPageSchema = z.object({
    items: z.array(PromptViewSchema),
    nextCursor: z.string().nullable(),
});

const listOrgPromptsRoute = createRoute({
    method: 'get',
    path: '/{orgId}/prompts',
    tags: ['Organizations'],
    summary: 'List prompts in the organization context',
    description: 'Requires membership. Paginated (cursor); `publicOnly=true` restricts to live prompts. Non-members get 403 — the public live subset is on the org-profile projection.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    request: { params: OrgIdParam, query: PromptsQuerySchema },
    responses: {
        200: jsonResponse(PromptsPageSchema, 'Paginated org prompts'),
        400: errorResponse('Invalid query parameters'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not a member of this organization'),
    },
});

app.openapi(listOrgPromptsRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { orgId } = c.req.valid('param');

    const isMember = await organizationService.isMember(orgId, uid);
    if (!isMember) {
        return c.json(errorEnvelope(c, 'Not a member of this organization'), 403);
    }

    const { limit, cursor, publicOnly } = c.req.valid('query');
    const prompts = await promptService.getPromptsForOrgContext(orgId, limit, cursor, publicOnly);

    return c.json({
        success: true as const,
        data: {
            items: prompts,
            nextCursor:
                prompts.length > 0 && prompts.length === limit
                    ? prompts[prompts.length - 1].record.id
                    : null,
        },
    }, 200);
});

export { app as organizationsRoute };
