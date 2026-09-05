import { Hono } from 'hono';
import { z } from 'zod';
import { requireSystemAuth } from '../../../middleware/system-auth.js';
import {
    readOAuthState,
    writeOAuthState,
    deleteOAuthState,
} from '../../../lib/ports/bindings.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';

/**
 * System-auth AT Proto OAuth state store mounted at
 * `/api/v1/system/atproto-state/:key`.
 *
 *   GET    /:key — fetch state value; 404 if missing or expired (and
 *                   delete the expired doc as a side effect, matching
 *                   the previous in-process behavior).
 *   PUT    /:key — store a state value, stamping `createdAt` for TTL.
 *   DELETE /:key — remove the state doc (idempotent — DELETE of a
 *                   missing key still returns 200).
 *
 * **Requires system-auth, NOT user-auth.** The caller is apps/web's
 * `@atproto/oauth-client-node` stateStore adapter; end users must never
 * hit this directly.
 *
 * Ported verbatim from the retiring core-api's
 * `system-atproto-state.ts` (Stream 4 F7 — moving the atproto OAuth
 * store off core-api so it can be decommissioned). Same Firestore
 * collection (`atproto_oauth_states`) + TTL + body shape, so apps/web
 * flips its base URL from CORE_API_BASE_URL to VOXPOP_API_BASE_URL with
 * no data migration.
 *
 * ## Storage
 *
 * Firestore lives in `adapters/outbound/firebase/atproto-oauth-store.ts`,
 * which owns the collection, the document shape, the 10-minute TTL and
 * every eviction. This route owns validation and status codes only.
 *
 * ## Body shape
 *
 * PUT body is `{ state: <unknown JSON> }`. The state shape is owned by
 * `@atproto/oauth-client-node` and may evolve; we treat it as an opaque
 * record server-side so a library upgrade doesn't require schema changes.
 */

// Firestore doc-id legality: no slashes, no `.` / `..`, length cap. The
// OAuth library generates URL-safe random keys, so this is belt-and-
// suspenders against a future caller passing a path-shaped or reserved
// value that would traverse into a sub-collection.
const KeySchema = z
    .string()
    .min(1)
    .max(256)
    .regex(/^[^/]+$/, 'Key must not contain slashes')
    .refine((s) => s !== '.' && s !== '..', { message: 'Key must not be `.` or `..`' })
    // Firestore reserves doc IDs matching `__.*__` (double-underscore
    // wrapped) for system metadata and throws InvalidArgumentError —
    // which would surface as a 500. Reject at the boundary as a 400.
    .refine((s) => !/^__.*__$/.test(s), {
        message: 'Key must not begin and end with double underscores',
    });

const PutBodySchema = z
    .object({
        // Treat the state value as an opaque JSON object — the shape
        // comes from `@atproto/oauth-client-node` and may evolve with
        // library upgrades. We store it as-is and round-trip it through
        // JSON.
        state: z.unknown(),
    })
    // `z.unknown()` accepts missing keys by default — `{}` and
    // `{ state: undefined }` both parse. We need the key present (any
    // value the library hands us is fine, including null), so refine.
    .refine((v) => 'state' in v, {
        message: 'state is required',
        path: ['state'],
    });

const app = new Hono();

app.get('/:key', requireSystemAuth({ callers: ['web'] }), async (c) => {
    const keyResult = KeySchema.safeParse(c.req.param('key'));
    if (!keyResult.success) {
        return c.json(errorEnvelope(c, 'Invalid key', { issues: keyResult.error.issues }), 400);
    }
    const key = keyResult.data;

    // Expired and unusable states are evicted by the store and reported
    // distinctly here; all three misses are a 404 to the OAuth library.
    const lookup = await readOAuthState(key);
    switch (lookup.status) {
        case 'missing':
            return c.json(errorEnvelope(c, 'State not found'), 404);
        case 'expired':
            return c.json(errorEnvelope(c, 'State expired'), 404);
        case 'invalid':
            return c.json(errorEnvelope(c, 'State invalid'), 404);
    }

    return c.json({ success: true, data: { state: lookup.state } });
});

app.put('/:key', requireSystemAuth({ callers: ['web'] }), async (c) => {
    const keyResult = KeySchema.safeParse(c.req.param('key'));
    if (!keyResult.success) {
        return c.json(errorEnvelope(c, 'Invalid key', { issues: keyResult.error.issues }), 400);
    }
    const key = keyResult.data;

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

    await writeOAuthState(key, validation.data.state);

    return c.json({ success: true, data: null });
});

app.delete('/:key', requireSystemAuth({ callers: ['web'] }), async (c) => {
    const keyResult = KeySchema.safeParse(c.req.param('key'));
    if (!keyResult.success) {
        return c.json(errorEnvelope(c, 'Invalid key', { issues: keyResult.error.issues }), 400);
    }
    const key = keyResult.data;

    await deleteOAuthState(key);
    return c.json({ success: true, data: null });
});

export { app as systemAtprotoStateRoute };
