import type { OpenAPIHono } from '@hono/zod-openapi';
import { z } from '@hono/zod-openapi';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import {
    getOrgPromptOwnership,
    getOrgSettings,
    organizationService,
    setOrgPromptFollow,
    setOrgSettings,
} from '../../../lib/ports/bindings.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse } from '../../../lib/openapi-envelopes.js';

/**
 * Organizations, phase 5 (`specs/organizations.md` § 3, decided 2026-12-15),
 * registered on the organizations router:
 *
 *   PUT    /{orgId}/prompts/{postId}/follow — follow a teammate's org prompt
 *   DELETE /{orgId}/prompts/{postId}/follow — stop following it
 *   GET    /{orgId}/settings                — the org's switches, for its members
 *   PATCH  /{orgId}/settings                — change them (owners and admins)
 *
 * A follow is Slack's "join a public channel": it puts the prompt under the
 * member's "Mine and followed" and notifies them of its new replies. It grants
 * nothing, because hearing an org prompt's replies is membership.
 */

const OrgPromptParams = z.object({
    orgId: z.string().openapi({ param: { name: 'orgId', in: 'path' } }),
    postId: z.string().min(1).openapi({ param: { name: 'postId', in: 'path' }, description: 'The org prompt post id' }),
});
const OrgIdParam = z.object({ orgId: z.string().openapi({ param: { name: 'orgId', in: 'path' } }) });

const FollowStateSchema = z.object({ following: z.boolean() });

const OrgSettingsSchema = z
    .object({
        allowMemberUnlisting: z.boolean().openapi({
            description:
                "Whether the organization's prompts may be unlisted: by their author, or by an owner or admin. Off by default.",
        }),
    })
    .openapi('OrganizationSettings');
const OrgSettingsUpdateSchema = OrgSettingsSchema.partial();

const followResponses = {
    200: jsonResponse(FollowStateSchema, 'The follow as it now stands'),
    401: errorResponse('Not authenticated'),
    403: errorResponse('Not a member of this organization'),
    404: errorResponse('No such prompt in this organization'),
} as const;

const followRoute = createAppRoute({
    method: 'put',
    path: '/{orgId}/prompts/{postId}/follow',
    tags: ['Organizations'],
    operationId: 'followOrganizationPrompt',
    summary: "Follow an organization's prompt",
    description:
        'Requires membership. Idempotent. The prompt shows under the member\'s own prompts and its new replies ' +
        'notify them. Following grants no access: every member already hears every org prompt\'s replies.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.burst)] as const,
    request: { params: OrgPromptParams },
    responses: followResponses,
});

const unfollowRoute = createAppRoute({
    method: 'delete',
    path: '/{orgId}/prompts/{postId}/follow',
    tags: ['Organizations'],
    operationId: 'unfollowOrganizationPrompt',
    summary: "Stop following an organization's prompt",
    description: 'Requires membership. Idempotent.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.burst)] as const,
    request: { params: OrgPromptParams },
    responses: followResponses,
});

const getSettingsRoute = createAppRoute({
    method: 'get',
    path: '/{orgId}/settings',
    tags: ['Organizations'],
    operationId: 'getOrganizationSettings',
    summary: "Get an organization's settings",
    description: 'Requires membership: members read the settings so the app can offer only what is allowed.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    request: { params: OrgIdParam },
    responses: {
        200: jsonResponse(OrgSettingsSchema, "The organization's settings"),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not a member of this organization'),
    },
});

const patchSettingsRoute = createAppRoute({
    method: 'patch',
    path: '/{orgId}/settings',
    tags: ['Organizations'],
    operationId: 'updateOrganizationSettings',
    summary: "Change an organization's settings",
    description:
        'Owners and admins only. Merge-write: a field left out keeps its value. Turning `allowMemberUnlisting` off ' +
        'relists nothing; it only stops new unlisting.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: {
        params: OrgIdParam,
        body: { content: { 'application/json': { schema: OrgSettingsUpdateSchema } } },
    },
    responses: {
        200: jsonResponse(OrgSettingsSchema, 'The settings as stored'),
        400: errorResponse('Invalid request'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not an owner or admin of this organization'),
    },
});

export function registerOrgFollowSettingsRoutes(app: OpenAPIHono): void {
    for (const [route, following] of [[followRoute, true], [unfollowRoute, false]] as const) {
        app.openapi(route, async (c) => {
            const uid = c.get('viewerUid')!;
            const { orgId, postId } = c.req.valid('param');
            if (!(await organizationService.getMemberRole(orgId, uid))) {
                return c.json(errorEnvelope(c, 'Not a member of this organization'), 403);
            }
            // The path names the org; the index decides the prompt is its.
            const ownership = await getOrgPromptOwnership(postId);
            if (!ownership || ownership.orgId !== orgId) {
                return c.json(errorEnvelope(c, 'No such prompt in this organization'), 404);
            }
            await setOrgPromptFollow(postId, uid, following);
            return c.json({ success: true as const, data: { following } }, 200);
        });
    }

    app.openapi(getSettingsRoute, async (c) => {
        const uid = c.get('viewerUid')!;
        const { orgId } = c.req.valid('param');
        if (!(await organizationService.getMemberRole(orgId, uid))) {
            return c.json(errorEnvelope(c, 'Not a member of this organization'), 403);
        }
        return c.json({ success: true as const, data: await getOrgSettings(orgId) }, 200);
    });

    app.openapi(patchSettingsRoute, async (c) => {
        const uid = c.get('viewerUid')!;
        const { orgId } = c.req.valid('param');
        const role = await organizationService.getMemberRole(orgId, uid);
        if (role !== 'owner' && role !== 'admin') {
            return c.json(errorEnvelope(c, 'Insufficient permissions'), 403);
        }
        const stored = await setOrgSettings(orgId, c.req.valid('json'), uid);
        return c.json({ success: true as const, data: stored }, 200);
    });
}
