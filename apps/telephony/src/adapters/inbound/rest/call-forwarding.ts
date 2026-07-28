import { Hono } from 'hono';
import { z } from 'zod';
import { requireUserBearer } from '../../../middleware/user-bearer.js';
import { requireVerifiedUser } from '../../../middleware/verified-user.js';
import {
    getForwardingConfig,
    setupForwarding,
    removeForwarding,
    updateVerificationStatus,
} from '../../../lib/forwarding.js';
import { placeVerificationCall } from '../../../lib/twilio-numbers.js';
import { getTelephonyBaseUrl } from '../../../lib/config.js';
import { logger } from '../../../lib/logger.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';

/**
 * User-facing call-forwarding routes mounted at
 * `/users/me/call-forwarding`. All require user-bearer auth, sent
 * cross-origin by the dashboard's `CallForwardingSetup` (PR-E4 retired
 * the apps/web proxy that used to front these).
 *
 *   GET     /                — read viewer's config (404 if not set)
 *   POST    /                — set up forwarding (provisions Twilio
 *                              number for paid tier, persists config)
 *   DELETE  /                — remove forwarding (releases Twilio
 *                              number, deletes config)
 *   POST    /verify          — initiate verification test call
 *
 * Telephony does NOT verify the user bearer — that's the BFF's
 * responsibility. The middleware here only ensures the header is
 * present (so requests without auth fail fast). The bearer is
 * forwarded to the BFF for the canonical persist.
 *
 * uid used to arrive in the POST body. That was safe only while
 * apps/web's server-side `protectedRoute` proxy was the sole caller,
 * because it held an already-verified uid. PR-E4 pointed the BROWSER
 * straight at telephony and quietly invalidated that: a body field is
 * attacker-controlled, and `/verify` feeds the uid to
 * `updateVerificationStatus`, a SYSTEM-auth write with an explicit
 * ownerId — so a forged uid would let any signed-in user mark another
 * user's forwarding `verified` + `enabled`. The field is gone; we ask
 * the BFF to resolve the uid from the bearer instead (`resolveViewerUid`).
 */

const MAX_VERIFICATION_ATTEMPTS = 5;

const SetupSchema = z.object({
    phoneNumber: z.string().regex(/^\+?\d{10,15}$/, 'Invalid phone number'),
    tier: z.enum(['free', 'paid']),
});

/**
 * Kill-switch for paid-tier provisioning, default OFF.
 *
 * Every dedicated number is a real recurring Twilio purchase (~$1.15/mo) that
 * has to be released by hand if it was bought by mistake — and `setupForwarding`
 * buys one the moment a `paid` setup lands. That is not something a stray click
 * or a repeated request should be able to do while the flow is still being
 * tested.
 *
 * apps/web greys the option out to match (`DEDICATED_NUMBERS_ENABLED` in
 * `CallForwardingSetup.tsx`), but that button is client-side and a POST can
 * always be sent by hand — this is the half that actually enforces it.
 *
 * To re-enable, set the env var on the service AND flip the web constant:
 *   gcloud run services update vox-pop-telephony --region=us-east4 \
 *     --update-env-vars TELEPHONY_DEDICATED_NUMBERS_ENABLED=true
 */
function dedicatedNumbersEnabled(): boolean {
    return process.env.TELEPHONY_DEDICATED_NUMBERS_ENABLED === 'true';
}

const app = new Hono();

app.get('/', requireUserBearer(), async (c) => {
    const bearer = c.get('userBearer') as string;
    const config = await getForwardingConfig({ mode: 'user', bearer });
    if (!config) {
        return c.json(errorEnvelope(c, 'No forwarding configured'), 404);
    }
    return c.json({ success: true, data: config });
});

app.post('/', requireUserBearer(), requireVerifiedUser(), async (c) => {
    const bearer = c.get('userBearer') as string;
    const uid = c.get('viewerUid') as string;

    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const parsed = SetupSchema.safeParse(body);
    if (!parsed.success) {
        return c.json(
            errorEnvelope(c, parsed.error.issues[0]?.message || 'Invalid input'),
            400,
        );
    }

    // Checked before the existing-config read so a paid request is refused
    // without buying anything, whatever else is true of the account.
    if (parsed.data.tier === 'paid' && !dedicatedNumbersEnabled()) {
        return c.json(
            errorEnvelope(
                c,
                'Dedicated numbers are temporarily unavailable. Use the free shared number for now.',
            ),
            503,
        );
    }

    const existing = await getForwardingConfig({ mode: 'user', bearer });
    if (existing) {
        return c.json(
            errorEnvelope(c, 'Forwarding already configured. Delete existing config first.'),
            409,
        );
    }

    const result = await setupForwarding(
        bearer,
        uid,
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

// Takes NO request body. It used to require `{ uid }`, which meant the
// bodyless call the dashboard actually makes died on `c.req.json()` with a
// 400 before any of the checks below ran.
app.post('/verify', requireUserBearer(), requireVerifiedUser(), async (c) => {
    const bearer = c.get('userBearer') as string;
    const uid = c.get('viewerUid') as string;

    const config = await getForwardingConfig({ mode: 'user', bearer });
    if (!config) {
        return c.json(errorEnvelope(c, 'No forwarding configured'), 404);
    }

    if (config.verificationStatus === 'verified') {
        return c.json(errorEnvelope(c, 'Already verified'), 409);
    }

    if (config.verificationAttempts >= MAX_VERIFICATION_ATTEMPTS) {
        return c.json(
            errorEnvelope(c, 'Maximum verification attempts reached. Please delete and re-setup.'),
            429,
        );
    }

    // Build the callback URL BEFORE writing any status. `getTelephonyBaseUrl()`
    // throws when TELEPHONY_PUBLIC_BASE_URL is unset, and doing this second used
    // to strand the config in `verifying` forever — the dashboard then polled a
    // status nothing would ever advance and reported a misleading timeout.
    const callbackUrl = `${getTelephonyBaseUrl()}/webhooks/sip/verify-callback?uid=${encodeURIComponent(uid)}`;

    const nextAttempts = (config.verificationAttempts ?? 0) + 1;
    // Status writes are connector-owned (system-auth, explicit uid) — see
    // forwarding.ts. The uid comes from the BFF's view of the bearer, never
    // from the request, because this write can flip `enabled` on any account.
    await updateVerificationStatus(uid, 'verifying', undefined, nextAttempts);

    try {
        await placeVerificationCall(config.phoneNumber, config.voxpopNumber, callbackUrl);
    } catch (err) {
        logger.error({ err }, '[call-forwarding] placeVerificationCall failed');
        await updateVerificationStatus(uid, 'failed', 'Failed to place test call');
        return c.json(
            errorEnvelope(c, 'Failed to place test call. Check Twilio configuration.'),
            502,
        );
    }

    return c.json({
        success: true,
        data: { status: 'verifying', message: 'Calling your phone now. Let it ring and forward to VoxPop.' },
    });
});

export { app as callForwardingRoute };
