import { OpenAPIHono, z } from '@hono/zod-openapi';
import {
    StartOrgGroupOAuthRequestSchema,
    StartOrgGroupOAuthResponseSchema,
} from 'shared/api-codecs';
import { OrgGroupConnectionSchema, httpsUrl } from 'shared/types/records';
import { requireAuth } from '../../../middleware/auth.js';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { runAfterResponse } from '../../../lib/after-response.js';
import { disconnectOrgGroupByOwner } from '../../../lib/org-group-teardown.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse } from '../../../lib/openapi-envelopes.js';
import { getOrgGroup, loadUserProfile, organizationService } from '../../../lib/ports/bindings.js';
import {
    GROUP_OAUTH_BASE_PATH,
    createGroupOAuthStartToken,
    getAllowedGroupHosts,
    getDefaultGroupHostUrl,
    groupOAuthHealth,
    normalizeGroupHostOrigin,
    verifyOrgGroupSession,
} from '../../../lib/atmosphere-groups/oauth.js';

/**
 * Organization Atmosphere Group routes (`/{orgId}/group*`), mounted onto
 * `/api/v1/organizations` via {@link registerOrgGroupRoutes}.
 */

const OrgIdParam = z.object({
    orgId: z.string().min(1).openapi({ param: { name: 'orgId', in: 'path' } }),
});

const jsonBody = <T extends z.ZodTypeAny>(schema: T) => ({
    body: {
        content: { 'application/json': { schema } },
        required: true,
    },
});

const OrgGroupStatusResponseSchema = z.object({
    connection: OrgGroupConnectionSchema.nullable(),
    oauthConfigured: z.boolean(),
    linkingEnabled: z.boolean(),
    confidential: z.boolean(),
    defaultGroupHostUrl: httpsUrl().nullable(),
});

export function registerOrgGroupRoutes(app: OpenAPIHono): void {
    // -----------------------------------------------------------------------
    // GET /{orgId}/group — fetch Atmosphere Group link and session health
    // -----------------------------------------------------------------------
    const getOrgGroupRoute = createAppRoute({
        method: 'get',
        path: '/{orgId}/group',
        tags: ['Organizations'],
        operationId: 'getOrganizationGroup',
        summary: 'Get the organization Atmosphere Group connection',
        description: 'Member+ only. Returns the linked Atmosphere Group DID, host URL, and shared OAuth session status.',
        middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
        request: { params: OrgIdParam },
        responses: {
            200: jsonResponse(OrgGroupStatusResponseSchema, 'Organization Atmosphere Group status'),
            401: errorResponse('Not authenticated'),
            403: errorResponse('Not a member of this organization'),
        },
    });

    app.openapi(getOrgGroupRoute, async (c) => {
        const uid = c.get('viewerUid')!;
        const { orgId } = c.req.valid('param');

        const role = await organizationService.getMemberRole(orgId, uid);
        if (!role) {
            return c.json(errorEnvelope(c, 'Not a member of this organization'), 403);
        }

        const connection = await getOrgGroup(orgId);
        const health = groupOAuthHealth();
        return c.json(
            {
                success: true as const,
                data: {
                    connection,
                    oauthConfigured: health.configured,
                    linkingEnabled: health.linkingEnabled,
                    confidential: health.confidential,
                    defaultGroupHostUrl: health.defaultGroupHostUrl,
                },
            },
            200,
        );
    });

    // -----------------------------------------------------------------------
    // POST /{orgId}/group/oauth/start — begin create / link / reauthorize flow
    // -----------------------------------------------------------------------
    const startOrgGroupOAuthRoute = createAppRoute({
        method: 'post',
        path: '/{orgId}/group/oauth/start',
        tags: ['Organizations'],
        operationId: 'startOrganizationGroupOAuth',
        summary: 'Start Atmosphere Group OAuth flow',
        description:
            'Admin+ only. Returns a short-lived redirect URL on this API origin that starts an AT Protocol ' +
            'group-account OAuth flow to create a new group (prompt=create), link an existing group, or ' +
            're-authorize the linked group session.',
        middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
        request: { params: OrgIdParam, ...jsonBody(StartOrgGroupOAuthRequestSchema) },
        responses: {
            200: jsonResponse(StartOrgGroupOAuthResponseSchema, 'Group OAuth start URL'),
            400: errorResponse('Invalid request or host not allowed'),
            401: errorResponse('Not authenticated'),
            403: errorResponse('Insufficient permissions'),
            404: errorResponse('Organization or group connection not found'),
            409: errorResponse('Organization already has a linked group'),
            503: errorResponse('Group OAuth is not configured, or linking groups is turned off'),
        },
    });

    app.openapi(startOrgGroupOAuthRoute, async (c) => {
        const uid = c.get('viewerUid')!;
        const { orgId } = c.req.valid('param');

        const role = await organizationService.getMemberRole(orgId, uid);
        if (!role || (role !== 'owner' && role !== 'admin')) {
            return c.json(errorEnvelope(c, 'Insufficient permissions'), 403);
        }

        const health = groupOAuthHealth();
        if (!health.configured) {
            return c.json(errorEnvelope(c, 'Atmosphere Group OAuth is not configured on this server'), 503);
        }

        const org = await organizationService.getOrganization(orgId);
        if (!org) {
            return c.json(errorEnvelope(c, 'Organization not found'), 404);
        }

        const existing = await getOrgGroup(orgId);
        const input = c.req.valid('json');
        if (input.mode !== 'reauthorize' && !health.linkingEnabled) {
            return c.json(errorEnvelope(c, 'Linking Atmosphere Groups is turned off for now'), 503);
        }
        const user = await loadUserProfile(uid);
        const authorizedByDid = user?.bluesky?.did ?? undefined;

        let target: { kind: 'server'; server: string } | { kind: 'handle'; handle: string };
        let prompt: 'create' | 'consent' | undefined;
        let requestedHostUrl: string | undefined;
        let expectedGroupDid: string | undefined;

        if (input.mode === 'create') {
            if (existing) {
                return c.json(
                    errorEnvelope(c, 'Organization is already linked to an Atmosphere Group; disconnect it first'),
                    409,
                );
            }
            const allowedHosts = getAllowedGroupHosts();
            const rawHost = input.groupHostUrl ?? getDefaultGroupHostUrl();
            const hostOrigin = rawHost ? normalizeGroupHostOrigin(rawHost) : null;
            if (!hostOrigin) {
                return c.json(errorEnvelope(c, 'No group host URL is configured for creating new groups'), 400);
            }
            if (!allowedHosts.includes(hostOrigin)) {
                return c.json(errorEnvelope(c, 'Requested group host is not in the server allowlist'), 400);
            }
            target = { kind: 'server', server: hostOrigin };
            prompt = 'create';
            requestedHostUrl = hostOrigin;
        } else if (input.mode === 'link') {
            if (existing) {
                return c.json(
                    errorEnvelope(c, 'Organization is already linked to an Atmosphere Group; disconnect it first'),
                    409,
                );
            }
            const cleaned = input.groupIdentifier.trim().replace(/^@/, '');
            if (!cleaned) {
                return c.json(errorEnvelope(c, 'Group handle or DID is required'), 400);
            }
            target = { kind: 'handle', handle: cleaned };
        } else {
            if (!existing) {
                return c.json(errorEnvelope(c, 'Organization does not have a linked Atmosphere Group'), 404);
            }
            target = { kind: 'handle', handle: existing.groupDid };
            prompt = 'consent';
            requestedHostUrl = existing.groupHostUrl;
            expectedGroupDid = existing.groupDid;
        }

        const startToken = await createGroupOAuthStartToken({
            target,
            ...(prompt ? { prompt } : {}),
            context: {
                orgId,
                orgSlug: org.record.slug,
                mode: input.mode,
                authorizedByUserId: uid,
                ...(authorizedByDid ? { authorizedByDid } : {}),
                ...(requestedHostUrl ? { requestedHostUrl } : {}),
                ...(expectedGroupDid ? { expectedGroupDid } : {}),
            },
        });

        const apiOrigin = (process.env.API_PUBLIC_URL?.trim() || new URL(c.req.url).origin).replace(/\/+$/, '');
        const authorizeUrl = `${apiOrigin}${GROUP_OAUTH_BASE_PATH}/start?t=${encodeURIComponent(startToken)}`;

        return c.json({ success: true as const, data: { authorizeUrl } }, 200);
    });

    // -----------------------------------------------------------------------
    // POST /{orgId}/group/verify — verify stored group OAuth session health
    // -----------------------------------------------------------------------
    const verifyOrgGroupRoute = createAppRoute({
        method: 'post',
        path: '/{orgId}/group/verify',
        tags: ['Organizations'],
        operationId: 'verifyOrganizationGroupSession',
        summary: 'Verify the organization Atmosphere Group OAuth session',
        description:
            'Admin+ only. Restores the stored group OAuth session and updates its health status. A host that ' +
            "doesn't answer changes nothing.",
        middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
        request: { params: OrgIdParam },
        responses: {
            200: jsonResponse(OrgGroupConnectionSchema, 'Updated Atmosphere Group connection'),
            401: errorResponse('Not authenticated'),
            403: errorResponse('Insufficient permissions'),
            404: errorResponse('Organization does not have a linked Atmosphere Group'),
            502: errorResponse("The group host didn't answer; the stored status is unchanged"),
        },
    });

    app.openapi(verifyOrgGroupRoute, async (c) => {
        const uid = c.get('viewerUid')!;
        const { orgId } = c.req.valid('param');

        const role = await organizationService.getMemberRole(orgId, uid);
        if (!role || (role !== 'owner' && role !== 'admin')) {
            return c.json(errorEnvelope(c, 'Insufficient permissions'), 403);
        }

        const result = await verifyOrgGroupSession(orgId, {
            origin: new URL(c.req.url).origin,
            runAfterResponse: (work) => runAfterResponse(c, work),
        });
        if (result.status === 'not_linked') {
            return c.json(errorEnvelope(c, 'Organization does not have a linked Atmosphere Group'), 404);
        }
        if (result.status === 'unreachable') {
            return c.json(errorEnvelope(c, "The group host didn't answer. Try again in a few minutes."), 502);
        }

        return c.json({ success: true as const, data: result.connection }, 200);
    });

    // -----------------------------------------------------------------------
    // DELETE /{orgId}/group — disconnect group & revoke local session (owner)
    // -----------------------------------------------------------------------
    const disconnectOrgGroupRoute = createAppRoute({
        method: 'delete',
        path: '/{orgId}/group',
        tags: ['Organizations'],
        operationId: 'disconnectOrganizationGroup',
        summary: 'Disconnect the organization Atmosphere Group',
        description:
            'Owner only. Revokes the stored group OAuth session and unlinks the group from this organization. ' +
            'Does not delete the group on its group host. Writes still waiting for the host are tried first; if any ' +
            'are left this answers 409, because they can only finish while the group is linked. `force=true` ' +
            'disconnects anyway.',
        middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
        request: { params: OrgIdParam, query: z.object({ force: z.enum(['true', 'false']).optional() }) },
        responses: {
            200: jsonResponse(z.null(), 'Atmosphere Group disconnected'),
            401: errorResponse('Not authenticated'),
            403: errorResponse('Only the organization owner can disconnect the Atmosphere Group'),
            404: errorResponse('Organization does not have a linked Atmosphere Group'),
            409: errorResponse('Deleted or waiting replies have not reached the group host yet (`writes_pending`)'),
        },
    });

    app.openapi(disconnectOrgGroupRoute, async (c) => {
        const uid = c.get('viewerUid')!;
        const { orgId } = c.req.valid('param');

        const role = await organizationService.getMemberRole(orgId, uid);
        if (role !== 'owner') {
            return c.json(
                errorEnvelope(c, 'Only the organization owner can disconnect the Atmosphere Group'),
                403,
            );
        }

        const result = await disconnectOrgGroupByOwner(orgId, {
            origin: new URL(c.req.url).origin,
            force: c.req.valid('query').force === 'true',
        });
        if (!result.ok && result.reason === 'not_linked') {
            return c.json(errorEnvelope(c, 'Organization does not have a linked Atmosphere Group'), 404);
        }
        if (!result.ok) {
            const message =
                "Some changes haven't reached the group host yet. If you disconnect now, deleted replies stay on the " +
                `host (${result.removals}) and waiting replies are never published (${result.replies}).`;
            return c.json(errorEnvelope(c, message, { code: 'writes_pending' }), 409);
        }

        return c.json({ success: true as const, data: null }, 200);
    });
}
