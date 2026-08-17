import { OpenAPIHono, z } from '@hono/zod-openapi';
import { SwitchOrgRequestSchema, BadgeResetRequestSchema } from 'shared/api-codecs';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { organizationService, resetBadgeCounter } from '../../../lib/ports/bindings.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';

/**
 * Viewer-action endpoints mounted at `/api/v1/users`.
 *
 *   POST /switch-org      — verify + report the viewer's org context
 *   POST /badges/read     — reset notification badge counters
 *
 * Mounted BEFORE the `/:handle` catch-all so Hono matches the literal
 * paths first.
 *
 * Parity sources:
 *   apps/web/src/app/api/v1/users/switch-org/route.ts
 *   apps/web/src/app/api/v1/users/badges/read/route.ts
 */

const SwitchOrgResponseSchema = z.object({
    currentOrg: z.string().nullable(),
    orgs: z.record(z.string(), z.string()),
});

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

const switchOrgRoute = createAppRoute({
    method: 'post',
    path: '/switch-org',
    tags: ['Users'],
    operationId: 'switchActiveOrganization',
    summary: 'Switch active organization context',
    description:
        "Verifies the viewer's membership of the target organization and returns their full " +
        'org map. **Does not yet persist the selection** — see the handler note.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.burst)] as const,
    request: {
        body: {
            content: {
                'application/json': { schema: SwitchOrgRequestSchema },
            },
        },
    },
    responses: {
        200: jsonResponse(SwitchOrgResponseSchema, "The viewer's org context"),
        400: errorResponse('Invalid request body'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not a member of the target organization'),
    },
});

/**
 * ## What Wave 4 removed here, and why the route stays
 *
 * This handler used to end with `setActiveOrgClaims(uid, orgId, orgsMap)`, a
 * Firebase custom-claim write. Wave 4 deleted that function rather than porting
 * it, because **nothing has ever read the claim**: this service authenticates
 * with its own Ed25519 JWTs, and `currentOrg` rides in that token, minted by
 * `system-atproto-signin` through `system-auth-mint.ts`. A custom claim is not
 * in the token's path. See `adapters/outbound/postgres/user-auth.ts`.
 *
 * So the selection was never taking effect, and this endpoint has always been —
 * in observable terms — a membership check that returns an org map. It has no
 * caller in `apps/web` or `apps/mobile`, which is presumably why nobody noticed.
 *
 * The route is kept rather than deleted because its contract is unchanged and
 * removing a published endpoint is a separate decision from porting a store.
 * Making the switch actually take effect means re-issuing the session with a new
 * `currentOrg` claim — a small change, and the right one to make the day
 * something is actually scoped by org (`specs/organizations.md`: the container
 * ships, nothing is scoped by it yet).
 */
app.openapi(switchOrgRoute, async (c) => {
    const uid = c.get('viewerUid')!;

    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const validation = SwitchOrgRequestSchema.safeParse(body);
    if (!validation.success) {
        return c.json(
            errorEnvelope(c, 'Invalid data', { issues: validation.error.issues }),
            400,
        );
    }

    const { orgId } = validation.data;

    if (orgId) {
        // Verify membership. Kept even though nothing is granted on the back of
        // it: the 403 is a real answer, and the check is what makes the response
        // trustworthy.
        const role = await organizationService.getMemberRole(orgId, uid);
        if (!role) {
            return c.json(errorEnvelope(c, 'Not a member of this organization'), 403);
        }
    }

    // Read straight from the source-of-truth memberships. This used to be
    // described as "re-denormalizing the claim map", which it no longer is —
    // there is no claim to denormalize into, and Postgres can just join.
    const userOrgs = await organizationService.getUserOrganizations(uid);
    const orgsMap: Record<string, string> = {};
    for (const org of userOrgs) {
        if (org.currentUserRole) orgsMap[org.record.id] = org.currentUserRole;
    }

    return c.json({
        success: true as const,
        data: { currentOrg: orgId, orgs: orgsMap },
    }, 200);
});

const badgesReadRoute = createAppRoute({
    method: 'post',
    path: '/badges/read',
    tags: ['Users'],
    operationId: 'resetNotificationBadge',
    summary: 'Reset a notification badge counter',
    description: 'Resets the `new_replier` or `unread_reply` badge for the authenticated viewer.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: {
        body: {
            content: {
                'application/json': { schema: BadgeResetRequestSchema },
            },
        },
    },
    responses: {
        200: jsonResponse(z.null(), 'Badge counter reset'),
        400: errorResponse('Invalid type'),
        401: errorResponse('Not authenticated'),
    },
});

app.openapi(badgesReadRoute, async (c) => {
    const uid = c.get('viewerUid')!;

    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const validation = BadgeResetRequestSchema.safeParse(body);
    if (!validation.success) {
        return c.json(errorEnvelope(c, 'Invalid type'), 400);
    }

    await resetBadgeCounter(uid, validation.data.type);

    // Fire-and-forget reset; `data: null` for the standard envelope.
    return c.json({ success: true as const, data: null }, 200);
});

export { app as usersActionsRoute };
