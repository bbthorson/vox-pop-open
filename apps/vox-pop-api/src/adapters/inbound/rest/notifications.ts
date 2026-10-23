import { OpenAPIHono, z } from '@hono/zod-openapi';
import { PushDeviceSchema, PushDeviceRefSchema } from 'shared/api-codecs';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';
import {
    registerPushDevice,
    disablePushDevice,
    isPushDeviceRegistered,
} from '../../../lib/ports/bindings.js';

/**
 * Notification endpoints mounted at `/api/v1/notifications`.
 *
 *   POST /register-device — add a push device (an Expo token from the mobile
 *                           app, or a browser Web Push subscription).
 *   POST /disable-device  — remove a device.
 *   POST /device-status   — is this device registered?
 *
 * All auth-required and per-viewer (no cross-user writes). Idempotent at the
 * store level — re-registering or double-disabling the same device is a no-op.
 *
 * Body validation is declarative (`request.body`), so the OpenAPIHono
 * `defaultHook` emits the 400 envelope.
 */

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

const registerBody = {
    content: { 'application/json': { schema: PushDeviceSchema } },
    description: 'The device: an Expo push token, or a Web Push subscription',
} as const;

/** Disable and status identify a device by kind and token alone. */
const deviceRefBody = {
    content: { 'application/json': { schema: PushDeviceRefSchema } },
    description: 'The device kind and token',
} as const;

const registerTokenRoute = createAppRoute({
    method: 'post',
    path: '/register-device',
    tags: ['Notifications'],
    operationId: 'registerPushDevice',
    summary: 'Register a device for push',
    description:
        "Adds a push device to the viewer's list: an Expo push token (`kind: expo`) or a browser " +
        'Web Push subscription (`kind: web`, with its `p256dh` / `auth` keys). Idempotent — ' +
        're-registering a device already on the list is a no-op (a web subscription re-registered ' +
        'with new keys replaces them), so a client may call this on every app start.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: { body: registerBody },
    responses: {
        200: jsonResponse(z.null(), 'Device registered'),
        400: errorResponse('Malformed body'),
    },
});

app.openapi(registerTokenRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    await registerPushDevice(uid, c.req.valid('json'));
    return c.json({ success: true as const, data: null }, 200);
});

const disableTokenRoute = createAppRoute({
    method: 'post',
    path: '/disable-device',
    tags: ['Notifications'],
    operationId: 'disablePushDevice',
    summary: 'Deregister a device from push',
    description:
        "Removes a push device from the viewer's list. Idempotent — disabling a device that is " +
        'not on the list is a no-op.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: { body: deviceRefBody },
    responses: {
        200: jsonResponse(z.null(), 'Device disabled'),
        400: errorResponse('Malformed body'),
    },
});

app.openapi(disableTokenRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { kind, token } = c.req.valid('json');
    await disablePushDevice(uid, kind, token);
    return c.json({ success: true as const, data: null }, 200);
});

const tokenStatusRoute = createAppRoute({
    method: 'post',
    path: '/device-status',
    tags: ['Notifications'],
    operationId: 'pushDeviceStatus',
    summary: 'Is this device registered for push?',
    description:
        "Reports whether a push device is on the viewer's list. Lets a client show an accurate " +
        'notifications toggle without reading the stored tokens directly.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    request: { body: deviceRefBody },
    responses: {
        200: jsonResponse(z.object({ registered: z.boolean() }), 'Device registration status'),
        400: errorResponse('Malformed body'),
    },
});

/**
 * POST rather than GET despite being a read: a push token is a device
 * credential (a web subscription endpoint is a capability URL), and a GET would put it in the query string, where it lands
 * in access logs and `Referer` headers. Same reason the two routes above take
 * it in a body.
 */
app.openapi(tokenStatusRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { kind, token } = c.req.valid('json');
    const registered = await isPushDeviceRegistered(uid, kind, token);
    return c.json({ success: true as const, data: { registered } }, 200);
});

export { app as notificationsRoute };
