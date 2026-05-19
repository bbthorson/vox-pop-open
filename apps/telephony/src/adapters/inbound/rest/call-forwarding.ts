import { Hono } from 'hono';
import { z } from 'zod';
import { requireUserBearer } from '../../../middleware/user-bearer.js';
import {
    getForwardingConfig,
    setupForwarding,
    removeForwarding,
    updateVerificationStatus,
} from '../../../lib/forwarding.js';
import { placeVerificationCall } from '../../../lib/twilio-numbers.js';
import { getWebBaseUrl } from '../../../lib/config.js';
import { logger } from '../../../lib/logger.js';

/**
 * User-facing call-forwarding routes mounted at
 * `/users/me/call-forwarding`. All require user-bearer auth (forwarded
 * from apps/web's protected-route proxy).
 *
 *   GET     /                — read viewer's config (404 if not set)
 *   POST    /                — set up forwarding (provisions Twilio
 *                              number for paid tier, persists config)
 *   DELETE  /                — remove forwarding (releases Twilio
 *                              number, deletes config)
 *   POST    /verify          — initiate verification test call
 *
 * Telephony does NOT verify the user bearer — that's core-api's
 * responsibility. The middleware here only ensures the header is
 * present (so requests without auth fail fast). The bearer is
 * forwarded to core-api for the canonical persist.
 *
 * uid is needed only as Twilio number metadata during paid-tier
 * provisioning; resolving it from the bearer would require
 * firebase-admin (banned in telephony). Instead the caller passes
 * `uid` in the POST body — apps/web's proxy already has the
 * verified uid in its protectedRoute context, so this is the
 * natural way to surface it.
 */

const MAX_VERIFICATION_ATTEMPTS = 5;

const SetupSchema = z.object({
    uid: z.string().min(1),
    phoneNumber: z.string().regex(/^\+?\d{10,15}$/, 'Invalid phone number'),
    tier: z.enum(['free', 'paid']),
});

const VerifySchema = z.object({
    uid: z.string().min(1),
});

const app = new Hono();

app.get('/', requireUserBearer(), async (c) => {
    const bearer = c.get('userBearer') as string;
    const config = await getForwardingConfig({ mode: 'user', bearer });
    if (!config) {
        return c.json(
            {
                status: 'error',
                message: 'No forwarding configured',
                requestId: c.get('requestId'),
            },
            404,
        );
    }
    return c.json({ success: true, data: config });
});

app.post('/', requireUserBearer(), async (c) => {
    const bearer = c.get('userBearer') as string;

    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.json(
            { status: 'error', message: 'Invalid JSON body', requestId: c.get('requestId') },
            400,
        );
    }

    const parsed = SetupSchema.safeParse(body);
    if (!parsed.success) {
        return c.json(
            {
                status: 'error',
                message: parsed.error.issues[0]?.message || 'Invalid input',
                requestId: c.get('requestId'),
            },
            400,
        );
    }

    const existing = await getForwardingConfig({ mode: 'user', bearer });
    if (existing) {
        return c.json(
            {
                status: 'error',
                message: 'Forwarding already configured. Delete existing config first.',
                requestId: c.get('requestId'),
            },
            409,
        );
    }

    const result = await setupForwarding(
        bearer,
        parsed.data.uid,
        parsed.data.phoneNumber,
        parsed.data.tier,
    );

    return c.json({ success: true, data: result });
});

app.delete('/', requireUserBearer(), async (c) => {
    const bearer = c.get('userBearer') as string;
    await removeForwarding(bearer);
    return c.body(null, 204);
});

app.post('/verify', requireUserBearer(), async (c) => {
    const bearer = c.get('userBearer') as string;

    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.json(
            { status: 'error', message: 'Invalid JSON body', requestId: c.get('requestId') },
            400,
        );
    }

    const parsed = VerifySchema.safeParse(body);
    if (!parsed.success) {
        return c.json(
            {
                status: 'error',
                message: 'Invalid request body',
                requestId: c.get('requestId'),
            },
            400,
        );
    }

    const config = await getForwardingConfig({ mode: 'user', bearer });
    if (!config) {
        return c.json(
            { status: 'error', message: 'No forwarding configured', requestId: c.get('requestId') },
            404,
        );
    }

    if (config.verificationStatus === 'verified') {
        return c.json(
            { status: 'error', message: 'Already verified', requestId: c.get('requestId') },
            409,
        );
    }

    if (config.verificationAttempts >= MAX_VERIFICATION_ATTEMPTS) {
        return c.json(
            {
                status: 'error',
                message: 'Maximum verification attempts reached. Please delete and re-setup.',
                requestId: c.get('requestId'),
            },
            429,
        );
    }

    const nextAttempts = (config.verificationAttempts ?? 0) + 1;
    await updateVerificationStatus({ mode: 'user', bearer }, 'verifying', undefined, nextAttempts);

    const callbackUrl = `${getWebBaseUrl()}/api/v1/webhooks/sip/verify-callback?uid=${encodeURIComponent(parsed.data.uid)}`;

    try {
        await placeVerificationCall(config.phoneNumber, config.voxpopNumber, callbackUrl);
    } catch (err) {
        logger.error({ err }, '[call-forwarding] placeVerificationCall failed');
        await updateVerificationStatus({ mode: 'user', bearer }, 'failed', 'Failed to place test call');
        return c.json(
            {
                status: 'error',
                message: 'Failed to place test call. Check Twilio configuration.',
                requestId: c.get('requestId'),
            },
            502,
        );
    }

    return c.json({
        success: true,
        data: { status: 'verifying', message: 'Calling your phone now. Let it ring and forward to VoxPop.' },
    });
});

export { app as callForwardingRoute };
