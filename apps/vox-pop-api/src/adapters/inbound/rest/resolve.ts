import { OpenAPIHono, z } from '@hono/zod-openapi';
import {
    toProfileViewBasic,
    toOrganizationViewPublic,
    HandleResolutionSchema,
} from 'shared/types/views';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';
import {
    getOrgGroup,
    getOrgGroupByDid,
    getOrgGroupByHandle,
    getUserProfileByHandle,
    organizationService,
} from '../../../lib/ports/bindings.js';

/**
 * GET /api/v1/resolve/:handle — public identity lookup over the unified handle
 * space (Stream 4 F7 G3).
 *
 * Ported off the retiring core-api's `resolve.ts` + `feedService.resolveHandle`.
 * Per Stance A (specs/archive/vox-pop-bff.md § "Identity ownership") the BFF owns the
 * client-facing identity surface: it resolves the USER half natively over its
 * own `handles`/`users` collections and composes the ORG half on top via the
 * (hosted) OrganizationService. Handle space is unified — `@name` may be a user
 * or an org slug/group handle/group DID — so it tries users first, then orgs.
 *
 * Public (no auth), rate-limited per `RATE_LIMITS.read`. The user case projects
 * to the PII-free basic shape (see `HandleResolutionSchema`), so nothing
 * sensitive crosses this anonymous boundary. Returns `{ success, data: null }`
 * (200) when the handle resolves to neither — same contract as core-api, so
 * apps/web's `getCachedHandleResolution` only swaps its base URL.
 */

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

const resolveHandleRoute = createAppRoute({
    method: 'get',
    path: '/{handle}',
    tags: ['Users'],
    operationId: 'resolveHandle',
    summary: 'Resolve a handle to a user or org (public)',
    description:
        'Looks a handle up across the unified handle space — it may name a user or an org slug / group handle / group DID, ' +
        'users first. A user is found by their atproto handle, their DID, or a handle they used to ' +
        'have; the profile\'s `handle` is the current, canonical one. Public and unauthenticated; ' +
        'the user case is projected to the PII-free basic ' +
        'profile shape. A handle matching neither resolves to `data: null` with a 200, not a 404, ' +
        'so callers can distinguish "no such handle" from a transport failure.',
    // No auth of any kind: this is a public identity lookup. Anonymous callers
    // are the point, so there is no 401 to document.
    security: [],
    middleware: [rateLimit(RATE_LIMITS.read)] as const,
    request: {
        params: z.object({
            handle: z.string().openapi({
                description: 'The handle to resolve, without a leading `@`: an atproto handle, a DID, or an org slug',
                example: 'voxpop.audio',
            }),
        }),
    },
    responses: {
        200: jsonResponse(
            HandleResolutionSchema.nullable(),
            'The resolved user or org, or null when the handle matches neither',
        ),
    },
});

app.openapi(resolveHandleRoute, async (c) => {
    const { handle } = c.req.valid('param');

    // Path-separator guard (defense-in-depth): a `/`-bearing handle must never
    // reach a Firestore `.doc(...)` on either the user OR the org lookup.
    // `getUserProfileByHandle` guards its own reads, but short-circuit here so
    // the org resolver below is never called with a path-shaped slug either.
    if (handle.includes('/')) return c.json({ success: true as const, data: null }, 200);

    const user = await getUserProfileByHandle(handle);
    if (user) {
        return c.json(
            { success: true as const, data: { type: 'user' as const, profile: toProfileViewBasic(user) } },
            200,
        );
    }

    let org = await organizationService.getOrganizationBySlug(handle);
    let group = null;
    if (!org) {
        group = handle.startsWith('did:')
            ? await getOrgGroupByDid(handle)
            : await getOrgGroupByHandle(handle);
        if (group) {
            org = await organizationService.getOrganization(group.orgId);
        }
    }
    if (org) {
        const resolvedGroup = group ?? (await getOrgGroup(org.record.id));
        // Projected, exactly as the user branch above is — see
        // `toOrganizationViewPublic`. This is an anonymous route.
        return c.json(
            { success: true as const, data: { type: 'org' as const, org: toOrganizationViewPublic(org, resolvedGroup) } },
            200,
        );
    }

    return c.json({ success: true as const, data: null }, 200);
});

export { app as resolveRoute };
