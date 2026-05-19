import { Hono } from 'hono';
import { requireUserBearer } from '../../../middleware/user-bearer.js';
import { lookupLineType } from '../../../lib/lookup.js';

/**
 * Phone-lookup route mounted at `/users/me/phone-lookup`.
 *
 *   GET /?phone=<E.164>  — Twilio Carrier Insights line-type lookup.
 *
 * User-bearer auth (presence check only — see middleware notes).
 * No core-api involvement; this is a pure Twilio Lookup v2 passthrough
 * used by the dashboard's call-forwarding setup flow to decide between
 * USSD-code automation and manual instructions.
 */

const app = new Hono();

app.get('/', requireUserBearer(), async (c) => {
    const phone = c.req.query('phone');
    if (!phone || phone.trim().length === 0) {
        return c.json(
            {
                status: 'error',
                message: 'Missing `phone` query parameter',
                requestId: c.get('requestId'),
            },
            400,
        );
    }

    const result = await lookupLineType(phone);
    return c.json({ success: true, data: result });
});

export { app as phoneLookupRoute };
