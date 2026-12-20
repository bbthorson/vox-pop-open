import { OpenAPIHono, z } from '@hono/zod-openapi';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';
import {
    deleteOAuthSessionForDid,
    getLinkedDid,
    removeBlueskyIdentity,
} from '../../../lib/ports/bindings.js';

/**
 * `/api/v1/atproto` — the one AT Proto route the BFF owns (Stream 4 F7 H).
 *
 *   POST /disconnect — unlink the viewer's AT Proto identity.
 *
 * The rest of the AT Proto cluster (`authorize-login`, `callback`,
 * `client-metadata.json`) stays on **apps/web**, and must: the OAuth client is
 * that origin (its metadata URL and redirect URIs), and the nonce cookie binding
 * a sign-in to the browser is set there (`apps/web/src/lib/atproto/auth.ts`).
 * They're in the browser client's `SAME_ORIGIN_PATHS` carve-out for exactly that
 * reason.
 *
 * `disconnect` is the odd one out — it's a plain backend write against the
 * viewer's own profile with no OAuth handshake in it at all, which is why it was
 * on core-api rather than apps/web, and why the browser flip needs it here.
 * The OAuth *state* store sign-in keeps in-flight flows in moved here in F7 A1.
 */

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

const disconnectRoute = createAppRoute({
    method: 'post',
    path: '/disconnect',
    tags: ['Auth'],
    operationId: 'disconnectAtprotoIdentity',
    summary: 'Disconnect the linked AT Protocol identity',
    description:
        "Removes the viewer's linked AT Protocol identity (DID + handle) from their profile and deletes " +
        "any stored Atmosphere posting session.",
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    responses: {
        200: jsonResponse(z.null(), 'AT Protocol identity disconnected'),
        401: errorResponse('Not authenticated'),
    },
});

app.openapi(disconnectRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const did = await getLinkedDid(uid);
    if (did) await deleteOAuthSessionForDid(did);
    await removeBlueskyIdentity(uid);
    return c.json({ success: true as const, data: null }, 200);
});

export { app as atprotoRoute };
