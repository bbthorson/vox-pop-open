import { Hono } from 'hono';
import { z } from 'zod';
import { requireSystemAuth } from '../../../middleware/system-auth.js';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { logger } from '../../../lib/logger.js';
import {
    ensureUserForPhone,
    loadUserProfile,
    setUserTier,
} from '../../../lib/ports/bindings.js';

/**
 * System-auth user reads/mints for sibling services, mounted under
 * `/api/v1/system/users` (Stream 4 F7 C — apps/telephony off core-api).
 *
 *   GET  /:uid       — profile by **uid**.
 *   POST /by-phone   — find-or-create the identity behind a phone number.
 *   PUT  /:uid/tier  — set the account's paid tier (the manual-grant path).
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
 *
 * ## `PUT /:uid/tier` — the manual-grant path
 *
 * The **only** way an account becomes `creator_pro` today. Nothing wrote
 * `UserRecord.tier` before this landed, so every paid gate in
 * `docs/features.yaml` was closed for everyone and telephony was dark despite
 * being gated and shipped.
 *
 * It lives behind system-auth rather than in a user-facing route family for the
 * obvious reason: an endpoint a user can call to set their own tier is not a
 * gate. `apps/admin` (not yet built) is where an operator UI will eventually
 * live, and it calls **this** endpoint rather than reaching into the database
 * — which is why the write is a route and not just a script with database
 * access. Until then `scripts/grant-tier.mjs` is the operator surface.
 *
 * Idempotent (`PUT`), because re-granting a tier someone already has is a
 * no-op an operator should be able to run twice without thinking about it.
 */

const UidSchema = z.string().min(1).max(128).regex(/^[^/]+$/, 'uid must not contain slashes');

/**
 * E.164 — the shape Twilio hands us in `From`. Validated strictly rather
 * than normalized: a number we "fixed up" could resolve to a *different person's* uid, and silently
 * attributing a voicemail to the wrong human is far worse than a 400.
 */
const PhoneSchema = z.string().regex(/^\+[1-9]\d{6,14}$/, 'phoneNumber must be E.164 (e.g. +15551234567)');

const app = new Hono();

// Telephony's ingress path: an inbound call arrives, the number resolves to
// a uid. apps/web has no reason to look a user up by phone.
// No IP-keyed rateLimit here: every call arrives from apps/telephony's Worker
// egress IP, so an IP bucket caps the entire platform rather than a caller.
// Telephony enforces per-caller / per-viewer limits at its own edge.
app.post('/by-phone', requireSystemAuth({ callers: ['telephony'] }), async (c) => {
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

    // `isNewUser` is the first-sight signal telephony's SMS invite keys on. It
    // is answered here rather than guessed there because this is the only place
    // that knows: the row is created in the same statement that reports it.
    // Before it existed, every voicemail from an unregistered caller sent
    // another invite SMS — a repeat caller got spammed and a dialer looping the
    // IVR could burn SMS spend on a number of its choosing.
    const { uid, created } = await ensureUserForPhone(parsed.data.phoneNumber);
    return c.json({ success: true as const, data: { uid, isNewUser: created } }, 200);
});

/**
 * `grantedBy` is free text on purpose: there is no admin identity model yet
 * (`apps/admin` is unbuilt), so the honest thing to record is whatever the
 * operator names themselves. Bounded so it cannot be used as a data smuggling
 * field, and required for a manual grant — an unattributed entitlement is the
 * state `tierSource` exists to prevent.
 */
const SetTierSchema = z.object({
    tier: z.enum(['free', 'creator_pro']),
    grantedBy: z.string().min(1).max(128),
});

// `ops`, not `telephony` — a paid-tier grant is an operator action, and
// `scripts/grant-tier.mjs` is its only caller. Telephony answers
// unauthenticated Twilio webhooks and held the same flat secret until the
// caller split, which made "grant myself Creator Pro" reachable from a
// compromise of the channel adapter.
app.put('/:uid/tier', requireSystemAuth({ callers: ['ops'] }), rateLimit(RATE_LIMITS.write), async (c) => {
    const uidParsed = UidSchema.safeParse(c.req.param('uid'));
    if (!uidParsed.success) {
        return c.json(errorEnvelope(c, 'Invalid uid', { issues: uidParsed.error.issues }), 400);
    }

    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const parsed = SetTierSchema.safeParse(body);
    if (!parsed.success) {
        return c.json(errorEnvelope(c, 'Invalid request body', { issues: parsed.error.issues }), 400);
    }

    // Refuse to grant a tier to an account that doesn't exist. `setUserTier`
    // would happily merge-create the doc, which turns a mistyped uid into an
    // orphaned half-user carrying a paid entitlement — the kind of record that
    // is then very hard to explain when reconciling against billing.
    const profile = await loadUserProfile(uidParsed.data);
    if (!profile) {
        return c.json(errorEnvelope(c, 'User not found'), 404);
    }

    const { tier, grantedBy } = parsed.data;
    await setUserTier(uidParsed.data, tier, 'manual_grant', grantedBy);

    // Audit trail. `apps/admin` will keep a real one in the database; until then
    // the log is the record of who granted what, and it is the reason a grant
    // goes through a route rather than a direct database edit.
    logger.info(
        { uid: uidParsed.data, tier, grantedBy, requestId: c.get('requestId') },
        '[system/users] tier set by manual grant',
    );

    return c.json({ success: true as const, data: { uid: uidParsed.data, tier } }, 200);
});

app.get('/:uid', requireSystemAuth({ callers: ['telephony'] }), async (c) => {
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
