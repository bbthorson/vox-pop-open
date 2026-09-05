import { Hono } from 'hono';
import { z } from 'zod';
import { requireSystemAuth } from '../../../middleware/system-auth.js';
import {
    readOAuthSession,
    writeOAuthSession,
    deleteOAuthSession,
} from '../../../lib/ports/bindings.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';

/**
 * System-auth AT Proto session store mounted at
 * `/api/v1/system/atproto-session/:key`.
 *
 *   GET    /:key — fetch session ciphertext; 404 if missing.
 *   PUT    /:key — store session ciphertext.
 *   DELETE /:key — remove the session doc (idempotent).
 *
 * **Requires system-auth, NOT user-auth.** The caller is apps/web's
 * `@atproto/oauth-client-node` sessionStore adapter; end users must
 * never hit this directly. Mirrors the design of
 * `/api/v1/system/atproto-state/:key`.
 *
 * Ported verbatim from the retiring core-api (Stream 4 F7). Same
 * Firestore collection (`atproto_oauth_sessions`) + body shape, so
 * apps/web flips its base URL from CORE_API_BASE_URL to
 * VOXPOP_API_BASE_URL with no data migration.
 *
 * ## Storage
 *
 * Firestore lives in `adapters/outbound/firebase/atproto-oauth-store.ts`,
 * which owns the collection, the document shape and the corrupt-doc
 * eviction. This route owns validation and status codes only.
 *
 * **No TTL.** Unlike the state store (10-minute crypto material), DPoP
 * sessions are long-lived — the OAuth client refreshes them on demand
 * via the saved refresh token. A user disconnecting their AT Proto
 * identity DELETEs the doc; otherwise it persists.
 *
 * ## Encryption boundary
 *
 * The session payload contains DPoP keypairs + refresh tokens — high
 * sensitivity. apps/web encrypts client-side with `SESSION_ENCRYPTION_KEY`
 * (AES-256-GCM) before PUTting. The store never sees plaintext, never
 * holds the key. If the BFF is compromised, an attacker gets opaque
 * ciphertext only; without `SESSION_ENCRYPTION_KEY` (held only by
 * apps/web's runtime) they can't decrypt.
 *
 * ## Body shape
 *
 * PUT body is `{ ciphertext: string }`. The store validates only that
 * the field is present and a string — the format is opaque (the
 * apps/web encryption helper owns the encoding).
 */

// Firestore doc-id legality — same constraints as the state store.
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

// Generous cap — a typical AES-GCM-encoded session blob is a few KB.
// Reject pathological payloads at the validation boundary so a runaway
// caller can't write a 1MB document.
const MAX_CIPHERTEXT_LEN = 64 * 1024;

const PutBodySchema = z.object({
    ciphertext: z.string().min(1).max(MAX_CIPHERTEXT_LEN),
});

const app = new Hono();

app.get('/:key', requireSystemAuth({ callers: ['web'] }), async (c) => {
    const keyResult = KeySchema.safeParse(c.req.param('key'));
    if (!keyResult.success) {
        return c.json(errorEnvelope(c, 'Invalid key', { issues: keyResult.error.issues }), 400);
    }
    const key = keyResult.data;

    // Null covers both a missing doc and a corrupt one; the store evicts
    // the latter. Either way the client sees "not found".
    const ciphertext = await readOAuthSession(key);
    if (ciphertext === null) {
        return c.json(errorEnvelope(c, 'Session not found'), 404);
    }

    return c.json({ success: true, data: { ciphertext } });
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

    await writeOAuthSession(key, validation.data.ciphertext);

    return c.json({ success: true, data: null });
});

app.delete('/:key', requireSystemAuth({ callers: ['web'] }), async (c) => {
    const keyResult = KeySchema.safeParse(c.req.param('key'));
    if (!keyResult.success) {
        return c.json(errorEnvelope(c, 'Invalid key', { issues: keyResult.error.issues }), 400);
    }
    const key = keyResult.data;

    await deleteOAuthSession(key);
    return c.json({ success: true, data: null });
});

export { app as systemAtprotoSessionRoute };
