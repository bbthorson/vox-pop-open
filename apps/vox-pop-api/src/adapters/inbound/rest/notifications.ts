import { OpenAPIHono, z } from '@hono/zod-openapi';
import { FcmTokenRequestSchema } from 'shared/api-codecs';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';
import {
    registerFcmToken,
    disableFcmToken,
    isFcmTokenRegistered,
} from '../../outbound/firebase/fcm-token-store.js';

/**
 * Notification endpoints mounted at `/api/v1/notifications`.
 *
 *   POST /register-token  — append an FCM device token to the viewer's
 *                           per-user token list.
 *   POST /disable-token   — remove an FCM token from the list.
 *
 * Both auth-required; both per-viewer (no cross-user writes).
 * Idempotent at the Firestore level — re-registering or
 * double-disabling the same token is a no-op.
 *
 * Body validation is declarative (`request.body`), so the OpenAPIHono
 * `defaultHook` emits the 400 envelope. That replaced a hand-rolled
 * `c.req.json()` + `safeParse` pair in each handler, which produced the same
 * two 400s with more code and no schema in the document.
 *
 * Parity sources (deleted in PR-F3a):
 *   apps/web/src/app/api/v1/notifications/register-token/route.ts
 *   apps/web/src/app/api/v1/notifications/disable-token/route.ts
 */

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

/** Both routes share a body, a response, and their failure modes. */
const tokenRequestBody = {
    content: { 'application/json': { schema: FcmTokenRequestSchema } },
    description: 'The FCM device token',
} as const;

const registerTokenRoute = createAppRoute({
    method: 'post',
    path: '/register-token',
    tags: ['Notifications'],
    operationId: 'registerFcmToken',
    summary: 'Register a device for push',
    description:
        "Appends an FCM device token to the viewer's token list. Idempotent — re-registering a " +
        'token already on the list is a no-op, so a client may call this on every app start.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: { body: tokenRequestBody },
    responses: {
        200: jsonResponse(z.null(), 'Token registered'),
        400: errorResponse('Malformed body or missing token'),
    },
});

app.openapi(registerTokenRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { token } = c.req.valid('json');
    await registerFcmToken(uid, token);
    return c.json({ success: true as const, data: null }, 200);
});

const disableTokenRoute = createAppRoute({
    method: 'post',
    path: '/disable-token',
    tags: ['Notifications'],
    operationId: 'disableFcmToken',
    summary: 'Deregister a device from push',
    description:
        "Removes an FCM device token from the viewer's token list. Idempotent — disabling a token " +
        'that is not on the list is a no-op.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: { body: tokenRequestBody },
    responses: {
        200: jsonResponse(z.null(), 'Token disabled'),
        400: errorResponse('Malformed body or missing token'),
    },
});

app.openapi(disableTokenRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { token } = c.req.valid('json');
    await disableFcmToken(uid, token);
    return c.json({ success: true as const, data: null }, 200);
});

const tokenStatusRoute = createAppRoute({
    method: 'post',
    path: '/token-status',
    tags: ['Notifications'],
    operationId: 'fcmTokenStatus',
    summary: 'Is this device registered for push?',
    description:
        "Reports whether an FCM device token is on the viewer's token list. Lets a client show an " +
        'accurate notifications toggle without reading the private token document directly.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    request: { body: tokenRequestBody },
    responses: {
        200: jsonResponse(z.object({ registered: z.boolean() }), 'Token registration status'),
        400: errorResponse('Malformed body or missing token'),
    },
});

/**
 * POST rather than GET despite being a read: the FCM token is a ~160-char
 * device credential, and a GET would put it in the query string, where it lands
 * in access logs and `Referer` headers. Same reason the two routes above take
 * it in a body.
 */
app.openapi(tokenStatusRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { token } = c.req.valid('json');
    const registered = await isFcmTokenRegistered(uid, token);
    return c.json({ success: true as const, data: { registered } }, 200);
});

export { app as notificationsRoute };
