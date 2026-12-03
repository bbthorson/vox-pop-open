import { Hono } from 'hono';
import { z } from 'zod';
import { requireUserBearer } from '../../../middleware/user-bearer.js';
import { requireVerifiedUser, requireCreatorPro } from '../../../middleware/verified-user.js';
import { byViewerUid, rateLimit, TELEPHONY_RATE_LIMITS } from '../../../middleware/rate-limit.js';
import {
    getForwardingConfig,
    setupForwarding,
    removeForwarding,
    updateVerificationStatus,
} from '../../../lib/forwarding.js';
import { getForwardingInstructions } from '../../../lib/carrier-codes.js';
import { placeVerificationCall } from '../../../lib/twilio-numbers.js';
import { destinationForLog, isAllowedDestination } from '../../../lib/geo-permissions.js';
import { getTelephonyBaseUrl } from '../../../lib/config.js';
import { logger } from '../../../lib/logger.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { NumberKindSchema, numberKindOf } from 'shared/types/records';

/**
 * User-facing call-forwarding routes mounted at
 * `/users/me/call-forwarding`. All require user-bearer auth, sent
 * cross-origin by the dashboard's `CallForwardingSetup` (PR-E4 retired
 * the apps/web proxy that used to front these).
 *
 *   GET     /                — read viewer's config (404 if not set)
 *   GET     /instructions    — re-derive the carrier steps for that config
 *   POST    /                — set up forwarding (provisions Twilio
 *                              number for paid tier, persists config)
 *                              — Creator Pro only
 *   DELETE  /                — remove forwarding (releases Twilio
 *                              number, deletes config)
 *   POST    /verify          — initiate verification test call — Creator Pro only
 *
 * ## Which routes carry the tier gate, and why only those
 *
 * `requireCreatorPro()` guards the two routes that SPEND: `POST /` buys or
 * binds a number and opens a PSTN path, and `POST /verify` places a billed
 * outbound call. Both `tier: 'free'` (shared number) and `tier: 'paid'`
 * (dedicated) setups are gated — the body field below is the *record* tier,
 * shared vs dedicated, and says nothing about what the account pays. Per-minute
 * PSTN billing applies to the shared number too, which is why the free
 * forwarding path is gated rather than merely capped.
 *
 * `GET /`, `GET /instructions` and `DELETE /` stay open on purpose. A user
 * whose plan lapses must still be able to see the forwarding they configured
 * and turn it off; locking someone out of the delete path would strand a live
 * carrier redirect that only Vox Pop can release. Reads and teardown cost
 * nothing.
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
 * the BFF to resolve the uid from the bearer instead (`resolveViewer`).
 */

const MAX_VERIFICATION_ATTEMPTS = 5;

// `numberKind` is the field; `tier` is its old name, still accepted from clients
// deployed before the rename. One of the two is required, and `numberKind` wins
// when both arrive. The legacy branch goes with the follow-up migration.
const SetupSchema = z
    .object({
        phoneNumber: z.string().regex(/^\+[1-9]\d{6,14}$/, 'Must be a valid E.164 phone number'),
        numberKind: NumberKindSchema.optional(),
        tier: z.enum(['free', 'paid']).optional(),
    })
    .refine((body) => body.numberKind !== undefined || body.tier !== undefined, {
        message: 'numberKind is required',
        path: ['numberKind'],
    })
    .transform(({ phoneNumber, ...kind }) => ({ phoneNumber, numberKind: numberKindOf(kind) }));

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
 * To re-enable, set the var on the Worker AND flip the shared constant: add
 * `"TELEPHONY_DEDICATED_NUMBERS_ENABLED": "true"` to the `vars` in
 * `apps/telephony/wrangler.jsonc` and deploy.
 */
function dedicatedNumbersEnabled(): boolean {
    return process.env.TELEPHONY_DEDICATED_NUMBERS_ENABLED === 'true';
}

const app = new Hono();

// `requireVerifiedUser()` is mounted on the reads for the uid alone — the rate
// limit has to key on something, and a shared fallback bucket would let one
// caller exhaust everyone's allowance. It adds no tier check (that is
// `requireCreatorPro`), so a lapsed plan can still read and tear down.
app.get('/', requireUserBearer(), requireVerifiedUser(), rateLimit(TELEPHONY_RATE_LIMITS.read, byViewerUid), async (c) => {
    const bearer = c.get('userBearer') as string;
    const config = await getForwardingConfig({ mode: 'user', bearer });
    if (!config) {
        return c.json(errorEnvelope(c, 'No forwarding configured'), 404);
    }
    return c.json({ success: true, data: config });
});

/**
 * The carrier steps for an EXISTING config.
 *
 * `POST /` returns these once, at setup, and nothing persisted them — so a user
 * who set forwarding up, closed the app, and came back got a config with no
 * steps and no way to see the dial codes again. Both clients papered over that
 * with a generic "use your carrier's forwarding code" line, which is unhelpful
 * precisely when the user has returned *because* they need the code.
 *
 * Re-deriving is cheap and safe: `getForwardingInstructions` is a pure lookup
 * over the static table in `carrier-codes.ts`, with no Twilio call behind it.
 * The carrier was resolved once at setup and stored on the config, so this
 * yields the same steps the POST did.
 *
 * It is a separate route rather than a field on `GET /` because instructions
 * are DERIVED, not stored: folding them into that response would put a
 * presentational string list inside the payload typed as
 * `CallForwardingConfig`, which is the record shape. This route is the worked
 * example behind that rule — see `specs/data-separation.md` § 6 *Route shape*.
 *
 * Bearer-only, no `requireVerifiedUser()`: nothing here needs to name a uid, so
 * there is nothing to resolve (same § 6, rule 2).
 */
app.get('/instructions', requireUserBearer(), requireVerifiedUser(), rateLimit(TELEPHONY_RATE_LIMITS.read, byViewerUid), async (c) => {
    const bearer = c.get('userBearer') as string;
    const config = await getForwardingConfig({ mode: 'user', bearer });
    if (!config) {
        return c.json(errorEnvelope(c, 'No forwarding configured'), 404);
    }
    return c.json({
        success: true,
        data: getForwardingInstructions(config.carrier, config.voxpopNumber),
    });
});

// The feature id is the umbrella `telephony.call-forwarding`, not
// `telephony.dedicated-numbers`, even though this route sets up both. The gate
// runs before the body is parsed, so it cannot yet know which number kind was
// asked for — and the thing being refused is call-forwarding setup either way.
// Dedicated numbers have their own separate refusal (a 503 from the
// kill-switch), which is not a tier rejection and carries no feature id.
// `spend`, not `write`: this route buys a recurring Twilio number on the paid
// tier and opens a PSTN path on the free one. The tier gate decides *whether*
// an account may; the rate limit decides how fast.
app.post('/', requireUserBearer(), requireVerifiedUser(), requireCreatorPro('telephony.call-forwarding'), rateLimit(TELEPHONY_RATE_LIMITS.spend, byViewerUid), async (c) => {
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

    if (!isAllowedDestination(parsed.data.phoneNumber)) {
        return c.json(
            errorEnvelope(c, 'That phone number is in a country Vox Pop does not currently support'),
            400,
        );
    }

    // Checked before the existing-config read so a paid request is refused
    // without buying anything, whatever else is true of the account.
    //
    // The message no longer offers the shared number as a fallback: that path
    // is Creator Pro too now, so a caller who reaches this line already holds
    // the plan and the only thing standing in their way is the kill-switch.
    if (parsed.data.numberKind === 'dedicated' && !dedicatedNumbersEnabled()) {
        return c.json(
            errorEnvelope(
                c,
                'Dedicated numbers are temporarily unavailable while the flow is in testing. Use the shared number for now.',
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
        parsed.data.numberKind,
    );

    return c.json({ success: true, data: result });
});

// `requireVerifiedUser()` is here for the uid, not as a gate: releasing a
// Twilio number needs to know whose number it is meant to be, and the uid has
// to come from the BFF's view of the bearer rather than the request. Teardown
// stays open to a lapsed plan — see the module note — and this adds no tier
// check, only an identity.
app.delete('/', requireUserBearer(), requireVerifiedUser(), rateLimit(TELEPHONY_RATE_LIMITS.write, byViewerUid), async (c) => {
    const bearer = c.get('userBearer') as string;
    const uid = c.get('viewerUid') as string;
    await removeForwarding(bearer, uid);
    return c.body(null, 204);
});

// Takes NO request body. It used to require `{ uid }`, which meant the
// bodyless call the dashboard actually makes died on `c.req.json()` with a
// 400 before any of the checks below ran.
//
// The tier gate here is defence in depth rather than the primary door: a config
// can only exist if `POST /` already passed the gate. It matters for configs
// that predate the gate, where the account is free but a forwarding record is
// already on file — this stops those from placing further billed test calls.
// `spend`: every call here places a billed outbound PSTN call to a number the
// caller chose. MAX_VERIFICATION_ATTEMPTS caps the total per config; this caps
// the rate, which is what stops a config being deleted and re-created in a loop
// to reset that counter.
app.post('/verify', requireUserBearer(), requireVerifiedUser(), requireCreatorPro('telephony.call-forwarding'), rateLimit(TELEPHONY_RATE_LIMITS.spend, byViewerUid), async (c) => {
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

    // Before any status write and before Twilio is touched: an outbound call to
    // a caller-chosen number in a premium-rate range is international
    // revenue-share fraud, and the feature working as designed is the exploit.
    // Twilio Geo Permissions is the backstop at the carrier; this is the layer
    // that costs nothing and says why. See `lib/geo-permissions.ts`.
    if (!isAllowedDestination(config.phoneNumber)) {
        logger.warn(
            { uid, ...destinationForLog(config.phoneNumber) },
            '[call-forwarding] refusing a verification call outside the allowed calling codes',
        );
        return c.json(
            errorEnvelope(
                c,
                'That phone number is in a country Vox Pop does not currently support.',
            ),
            400,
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
