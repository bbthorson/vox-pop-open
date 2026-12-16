import { Hono } from 'hono';
import { z } from 'zod';
import { requireUserBearer } from '../../../middleware/user-bearer.js';
import { requireVerifiedUser } from '../../../middleware/verified-user.js';
import { byViewerUid, rateLimit, TELEPHONY_RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { lookupLineType } from '../../../lib/lookup.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';

/**
 * Phone-lookup route mounted at `/users/me/phone-lookup`.
 *
 *   GET /?phone=<E.164>  — Twilio Carrier Insights line-type lookup.
 *
 * A pure Twilio Lookup v2 passthrough, used by the dashboard's call-forwarding
 * setup flow to decide between USSD-code automation and manual instructions.
 *
 * ## Why this route needs `requireVerifiedUser` and its neighbours don't
 *
 * `requireUserBearer` is a PRESENCE check — telephony cannot verify a session
 * token (see that middleware). Every other user-facing
 * route gets away with it because it forwards the bearer to the BFF, which does
 * verify, so a forged header dies there. This route never calls the BFF: nothing
 * downstream would ever have looked at the token, which made it an open,
 * per-call-billed Twilio Lookup proxy for arbitrary phone numbers — reachable by
 * anyone sending `Authorization: Bearer anything`. (CORS is no defence; it
 * constrains browsers, not curl.)
 *
 * The E.164 shape check is a second, cheaper gate: it rejects junk before it
 * becomes a billed Twilio call.
 */

const PhoneLookupQuerySchema = z.object({
    phone: z
        .string()
        .trim()
        .min(1, 'Missing `phone` query parameter')
        .max(20, 'Invalid phone number')
        .regex(/^\+?\d{10,15}$/, 'Invalid phone number'),
});

const app = new Hono();

// Every request here is a billed Twilio Lookup. `requireVerifiedUser` closed
// the "reachable with `Bearer anything`" hole; the limit closes the one after
// it, which is a *real* session running the lookup in a loop.
app.get('/', requireUserBearer(), requireVerifiedUser(), rateLimit(TELEPHONY_RATE_LIMITS.lookup, byViewerUid), async (c) => {
    const parsed = PhoneLookupQuerySchema.safeParse({ phone: c.req.query('phone') ?? '' });
    if (!parsed.success) {
        return c.json(
            errorEnvelope(c, parsed.error.issues[0]?.message ?? 'Invalid phone number', { code: 'validation_failed' }),
            400,
        );
    }

    const result = await lookupLineType(parsed.data.phone);
    return c.json({ success: true, data: result });
});

export { app as phoneLookupRoute };
