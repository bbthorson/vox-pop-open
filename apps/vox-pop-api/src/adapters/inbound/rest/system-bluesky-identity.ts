import { Hono } from 'hono';
import { z } from 'zod';
import { ConflictError, NotFoundError } from 'shared/errors';
import { requireSystemAuth } from '../../../middleware/system-auth.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import {
    setBlueskyIdentity,
} from '../../../lib/ports/bindings.js';

/**
 * System-auth bluesky-identity write endpoint mounted at
 * `/api/v1/system/users/:uid/bluesky-identity`.
 *
 *   PUT /:uid/bluesky-identity — store `{handle, did}` on the user.
 *
 * **Requires system-auth, NOT user-auth.** Called by apps/web's
 * `/api/v1/atproto/callback` route (connect flow) after the OAuth flow
 * completes server-side. The user-auth context isn't available at
 * callback time (the request comes from the PDS, not the user's
 * browser), so the caller authenticates as a sibling service and passes
 * the uid extracted from the OAuth state token.
 *
 * Ported off the retiring core-api (Stream 4 F7 A2). Same Firestore
 * shape and contract, so apps/web flips its base URL from
 * CORE_API_BASE_URL to VOXPOP_API_BASE_URL with no data migration.
 *
 * ## Body shape
 *
 *   { handle: string, did: string }
 *
 * `did` is the AT Proto DID (`did:plc:...` or `did:web:...`); `handle`
 * is the human-readable Bluesky handle (e.g. `brad.bsky.social`).
 * Both are kept short for storage hygiene; a misconfigured caller
 * sending megabytes gets a 400.
 *
 * ## Response
 *
 *   200 { success: true, data: null }
 *
 *   404 { success: false, error: { message }, requestId }
 *        — `setBlueskyIdentity` requires the user doc to exist. Surfacing
 *        as 404 so the caller can map to a redirect with an
 *        "account_missing" reason.
 */

const PutBodySchema = z.object({
    handle: z.string().min(1).max(256),
    did: z
        .string()
        .min(1)
        .max(512)
        // DID grammar — `did:<method>:<method-specific-id>`. The method
        // part is lowercase alphanumeric per the W3C DID spec; the
        // method-specific-id allows colons (for `did:web` hierarchical
        // paths like `did:web:example.com:user`) and percent-encoding
        // (for `did:web:localhost%3A8080`). Underscore + hyphen + dot
        // cover the remaining safe chars used by `did:plc`.
        .regex(/^did:[a-z0-9]+:[a-zA-Z0-9._:%-]+$/, 'did must be a valid DID'),
});

const UidSchema = z
    .string()
    .min(1)
    .max(128)
    .regex(/^[^/]+$/, 'uid must not contain slashes');

const app = new Hono();

app.put('/:uid/bluesky-identity', requireSystemAuth({ callers: ['web'] }), async (c) => {
    const uidResult = UidSchema.safeParse(c.req.param('uid'));
    if (!uidResult.success) {
        return c.json(errorEnvelope(c, 'Invalid uid', { issues: uidResult.error.issues }), 400);
    }
    const uid = uidResult.data;

    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const validation = PutBodySchema.safeParse(body);
    if (!validation.success) {
        return c.json(
            errorEnvelope(c, 'Invalid request body', { issues: validation.error.issues }),
            400,
        );
    }

    try {
        await setBlueskyIdentity(uid, validation.data);
    } catch (err) {
        // The DID already belongs to another account. `users_bluesky_did_key`
        // raises it, and it is an ordinary state — one person, two Vox Pop
        // accounts, the same Bluesky handle — so it is a 409 the settings page
        // can explain, not the 500 an unhandled SQLSTATE 23505 produced.
        if (err instanceof ConflictError) {
            return c.json(errorEnvelope(c, err.message, { code: 'DID_ALREADY_LINKED' }), 409);
        }
        // No `users` row for the uid. Surface as 404 so the apps/web callback
        // can redirect with a meaningful error reason instead of 500. (This
        // used to match Firestore's gRPC NOT_FOUND, `code: 5`, which the
        // Postgres writer never raised — so the real miss came out as a 500.)
        if (err instanceof NotFoundError) {
            return c.json(errorEnvelope(c, 'User not found'), 404);
        }
        throw err;
    }

    return c.json({ success: true, data: null });
});

export { app as systemBlueskyIdentityRoute };
