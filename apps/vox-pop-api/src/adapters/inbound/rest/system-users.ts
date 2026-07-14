import { Hono } from 'hono';
import { z } from 'zod';
import { requireSystemAuth } from '../../../middleware/system-auth.js';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { loadUserProfile } from '../../outbound/firebase/user-profile-read.js';
import { ensureUserForPhone } from '../../outbound/firebase/user-identity-write.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';

/**
 * System-auth user reads/mints for sibling services, mounted under
 * `/api/v1/system/users` (Stream 4 F7 C — apps/telephony off core-api).
 *
 *   GET  /:uid       — profile by **uid**.
 *   POST /by-phone   — find-or-create the identity behind a phone number.
 *
 * ## Why `GET /:uid` exists when `GET /api/v1/users/:handle` already does
 *
 * The public route resolves a **handle**. Telephony resolves callers the other
 * way round — SIP ingress and the call-forwarding reverse-index both hand it a
 * **uid** — so it had no route to hydrate one, and was still reading core-api's
 * handle-or-uid `GET /users/:handleOrUid` to do it. Rather than widen the
 * public route to accept uids (which would let anyone enumerate profiles by
 * uid, a capability a handle lookup deliberately doesn't grant), the uid lookup
 * lives here, behind system-auth.
 *
 * ## `POST /by-phone`
 *
 * The identity seam for voicemail. See `ensureUserForPhone` — the uid it
 * returns is the same one the web OTP gate mints for that number, which is what
 * lets a voicemail and an on-domain reply from the same person be one person.
 * A mint, so: system-auth + the write rate-limit.
 */

const UidSchema = z.string().min(1).max(128).regex(/^[^/]+$/, 'uid must not contain slashes');

/**
 * E.164 — the shape Twilio hands us in `From`, and the only shape Firebase
 * phone-auth accepts. Validated strictly rather than normalized: a number we
 * "fixed up" could resolve to a *different person's* uid, and silently
 * attributing a voicemail to the wrong human is far worse than a 400.
 */
const PhoneSchema = z.string().regex(/^\+[1-9]\d{6,14}$/, 'phoneNumber must be E.164 (e.g. +15551234567)');

const app = new Hono();

app.post('/by-phone', requireSystemAuth(), rateLimit(RATE_LIMITS.write), async (c) => {
    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const parsed = z.object({ phoneNumber: PhoneSchema }).safeParse(body);
    if (!parsed.success) {
        return c.json(errorEnvelope(c, 'Invalid request body', { issues: parsed.error.issues }), 400);
    }

    const uid = await ensureUserForPhone(parsed.data.phoneNumber);
    return c.json({ success: true as const, data: { uid } }, 200);
});

app.get('/:uid', requireSystemAuth(), rateLimit(RATE_LIMITS.read), async (c) => {
    const parsed = UidSchema.safeParse(c.req.param('uid'));
    if (!parsed.success) {
        return c.json(errorEnvelope(c, 'Invalid uid', { issues: parsed.error.issues }), 400);
    }

    const profile = await loadUserProfile(parsed.data);
    if (!profile) {
        return c.json(errorEnvelope(c, 'User not found'), 404);
    }

    return c.json({ success: true as const, data: profile }, 200);
});

export { app as systemUsersRoute };
