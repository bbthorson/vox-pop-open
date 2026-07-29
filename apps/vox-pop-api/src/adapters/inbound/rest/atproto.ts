import { OpenAPIHono, z } from '@hono/zod-openapi';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { removeBlueskyIdentity } from '../../outbound/firebase/user-identity-write.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';

/**
 * `/api/v1/atproto` — the one AT Proto route the BFF owns (Stream 4 F7 H).
 *
 *   POST /disconnect — unlink the viewer's AT Proto identity.
 *
 * The rest of the AT Proto cluster (`authorize`, `callback`,
 * `client-metadata.json`, `consume-token`) stays on **apps/web**, and must: those
 * are a DPoP-bound OAuth handshake held by the `@atproto/oauth-client-node` agent
 * on that origin, with a callback URL registered per-PDS. They're in the browser
 * client's `SAME_ORIGIN_PATHS` carve-out for exactly that reason.
 *
 * `disconnect` is the odd one out — it's a plain backend write against the
 * viewer's own profile with no OAuth handshake in it at all, which is why it was
 * on core-api rather than apps/web, and why the browser flip needs it here.
 * The OAuth *state* and *session* stores it leans on already moved in F7 A1.
 */

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

const disconnectRoute = createAppRoute({
    method: 'post',
    path: '/disconnect',
    tags: ['Auth'],
    operationId: 'disconnectAtprotoIdentity',
    summary: 'Disconnect the linked AT Protocol identity',
    description:
        "Removes the viewer's linked AT Protocol identity (DID + handle) from their profile. Does NOT revoke " +
        "the PDS-side OAuth session — that's the PDS's to revoke, via its own logout flow.",
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    responses: {
        200: jsonResponse(z.null(), 'AT Protocol identity disconnected'),
        401: errorResponse('Not authenticated'),
    },
});

app.openapi(disconnectRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    await removeBlueskyIdentity(uid);
    return c.json({ success: true as const, data: null }, 200);
});

export { app as atprotoRoute };
