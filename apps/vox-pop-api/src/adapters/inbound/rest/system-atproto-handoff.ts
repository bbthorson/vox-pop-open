import { Hono } from 'hono';
import { z } from 'zod';
import { requireSystemAuth } from '../../../middleware/system-auth.js';
import {
    writeHandoffCode,
    consumeHandoffCode,
} from '../../outbound/firebase/atproto-oauth-store.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';

/**
 * System-auth one-time-code store for the **mobile** AT Proto login handoff,
 * mounted at `/api/v1/system/atproto-handoff/:code`.
 *
 *   PUT  /:code          — store `{ credential, uid, verifier }` for a new code.
 *   POST /:code/consume  — redeem `{ verifier }` → `{ credential, uid }`, once.
 *
 * **Requires system-auth, NOT user-auth.** The only caller is apps/web: its
 * `/api/v1/atproto/callback/mobile` writes the code, and its public
 * `/api/v1/atproto/exchange-code` route redeems it on the mobile app's behalf.
 * There is deliberately no public route here — this store hands out live
 * sessions, and an unauthenticated endpoint on the BFF that hands out sessions
 * is exactly the surface we don't want.
 *
 * ## What `credential` is
 *
 * The opaque `vps_` session token apps/mobile carries as its bearer, minted by
 * `POST /system/auth/browser-session`. Until identity phase 4 it was a Firebase
 * custom token, which the app exchanged via `signInWithCustomToken`; the field
 * was renamed with the flavor because the store never cared which kind it was
 * holding, and the old name made it look like it did.
 *
 * ## Why this exists
 *
 * The web login flow completes server-side and answers with `Set-Cookie`. A
 * native app can't use that: the in-app browser's cookie jar is not reachable
 * from the app's own `fetch`. So the callback stashes the session here and sends
 * the app a short-lived code over the `voxpop://auth/callback` deep link, which
 * the app then exchanges.
 *
 * ## The verifier
 *
 * On Android any app can register the `voxpop://` scheme and intercept that
 * redirect. The `verifier` is generated on-device and reaches the server only
 * over TLS (in the `authorize-login` request, carried through the OAuth flow as
 * `appState`), so it never appears in the redirect URL. A hijacker holding the
 * code therefore cannot redeem it. Same structure as PKCE, applied to the
 * handoff leg rather than the OAuth leg.
 *
 * It is stored in the clear on purpose. Hashing would protect nothing: the very
 * document an attacker would have to read to learn the verifier already holds
 * the session token itself.
 *
 * ## Storage
 *
 * Firestore lives in `adapters/outbound/firebase/atproto-oauth-store.ts`,
 * which owns the collection, the document shape, the 2-minute TTL, the
 * constant-time verifier check and the single-use transaction. This route owns
 * validation and status codes only.
 */

// Firestore doc-id legality — same guard as the state store. apps/web mints
// these from `randomBytes(32).toString('base64url')`, so this is
// belt-and-suspenders against a path-shaped or reserved value reaching
// `.doc()` and traversing into a sub-collection.
const CodeSchema = z
    .string()
    .min(1)
    .max(256)
    .regex(/^[^/]+$/, 'Code must not contain slashes')
    .refine((s) => s !== '.' && s !== '..', { message: 'Code must not be `.` or `..`' })
    // Firestore reserves doc IDs matching `__.*__` for system metadata and
    // throws InvalidArgumentError, which would surface as a 500.
    .refine((s) => !/^__.*__$/.test(s), {
        message: 'Code must not begin and end with double underscores',
    });

// 32 random bytes base64url-encode to 43 chars. The floor is set below that so
// a future encoding change doesn't silently start rejecting valid verifiers,
// while still refusing anything short enough to be guessable.
const VERIFIER_MIN_LENGTH = 32;

const PutBodySchema = z.object({
    credential: z.string().min(1).max(4096),
    /**
     * The account the credential belongs to. Handed back on consume because the
     * app needs it locally at sign-in and no read it makes returns it — see the
     * note in `atproto-oauth-store.ts`.
     */
    uid: z.string().min(1).max(128),
    verifier: z.string().min(VERIFIER_MIN_LENGTH).max(512),
});

const ConsumeBodySchema = z.object({
    verifier: z.string().min(VERIFIER_MIN_LENGTH).max(512),
});

const app = new Hono();

app.put('/:code', requireSystemAuth(), async (c) => {
    const codeResult = CodeSchema.safeParse(c.req.param('code'));
    if (!codeResult.success) {
        return c.json(errorEnvelope(c, 'Invalid code', { issues: codeResult.error.issues }), 400);
    }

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

    await writeHandoffCode(codeResult.data, {
        credential: validation.data.credential,
        uid: validation.data.uid,
        verifier: validation.data.verifier,
    });

    return c.json({ success: true, data: null });
});

app.post('/:code/consume', requireSystemAuth(), async (c) => {
    const codeResult = CodeSchema.safeParse(c.req.param('code'));
    if (!codeResult.success) {
        return c.json(errorEnvelope(c, 'Invalid code', { issues: codeResult.error.issues }), 400);
    }
    const code = codeResult.data;

    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const validation = ConsumeBodySchema.safeParse(body);
    if (!validation.success) {
        return c.json(
            errorEnvelope(c, 'Invalid request body', { issues: validation.error.issues }),
            400,
        );
    }

    const entry = await consumeHandoffCode(code, validation.data.verifier);

    if (!entry) {
        // One response for missing / expired / already-consumed / wrong
        // verifier alike. Distinguishing them would turn this into an oracle
        // that tells an attacker holding a stolen code whether it is still
        // live and whether their guessed verifier is getting warmer.
        return c.json(errorEnvelope(c, 'Invalid or expired code'), 404);
    }

    return c.json({ success: true, data: { credential: entry.credential, uid: entry.uid } });
});

export { app as systemAtprotoHandoffRoute };
