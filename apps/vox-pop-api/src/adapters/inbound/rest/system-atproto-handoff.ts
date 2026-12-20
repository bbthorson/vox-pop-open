import { Hono } from 'hono';
import { z } from 'zod';
import { requireSystemAuth } from '../../../middleware/system-auth.js';
import {
    writeHandoffCode,
    consumeHandoffCode,
    writeResponderHandoff,
    consumeOAuthState,
} from '../../../lib/ports/bindings.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';

/**
 * System-auth one-time-code store for the **mobile** AT Proto login handoff,
 * mounted at `/api/v1/system/atproto-handoff/:code`.
 *
 *   PUT  /:code          — store `{ uid, <JWT pair>, verifier }` for a new code.
 *   POST /:code/consume  — redeem `{ verifier }` → `{ uid, <JWT pair> }`, once.
 *
 * **Requires system-auth, NOT user-auth.** The only caller is apps/web: its
 * `/api/v1/atproto/callback/mobile` writes the code, and its public
 * `/api/v1/atproto/exchange-code` route redeems it on the mobile app's behalf.
 * There is deliberately no public route here — this store hands out live
 * sessions, and an unauthenticated endpoint on the BFF that hands out sessions
 * is exactly the surface we don't want.
 *
 * ## What gets parked
 *
 * The session JWT pair apps/mobile signs in with — access token plus the
 * rotating refresh token that renews it. It has been three different things:
 * a sign-in token for the old identity provider, then the opaque `vps_`
 * bearer, and now the pair. The store never cared which flavor it
 * was holding, which is why each change was a rename rather than a redesign.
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
 * `adapters/outbound/postgres/atproto-oauth-store.ts` owns the table, the row
 * shape, the 2-minute TTL, the constant-time verifier check and the single-use
 * redemption. This route owns
 * validation and status codes only.
 */

// Key hygiene — same guard as the state store. apps/web mints these from
// `randomBytes(32).toString('base64url')`, so this is belt-and-suspenders
// against a path-shaped or reserved value.
const CodeSchema = z
    .string()
    .min(1)
    .max(256)
    .regex(/^[^/]+$/, 'Code must not contain slashes')
    .refine((s) => s !== '.' && s !== '..', { message: 'Code must not be `.` or `..`' })
    // Double-underscore-wrapped keys (`__.*__`) were reserved ids in the
    // original Firestore store. The rule is kept as a contract with the
    // OAuth client rather than as a backend detail.
    .refine((s) => !/^__.*__$/.test(s), {
        message: 'Code must not begin and end with double underscores',
    });

// 32 random bytes base64url-encode to 43 chars. The floor is set below that so
// a future encoding change doesn't silently start rejecting valid verifiers,
// while still refusing anything short enough to be guessable.
const VERIFIER_MIN_LENGTH = 32;

const PutBodySchema = z.object({
    /**
     * The account the credential belongs to. Handed back on consume because the
     * app needs it locally at sign-in and no read it makes returns it — see the
     * note in `atproto-oauth-store.ts`.
     */
    uid: z.string().min(1).max(128),
    verifier: z.string().min(VERIFIER_MIN_LENGTH).max(512),
    /**
     * The session JWT pair — the whole credential set since collapse phase 3c.
     *
     * Required: a login that produced only half a credential set is a login the
     * device cannot complete, and failing at the write is more legible than
     * failing at redemption. A signed JWT is comfortably longer than an opaque
     * token, hence the roomier bound.
     */
    accessToken: z.string().min(1).max(8192),
    accessExpiresAt: z.string().min(1).max(64),
    refreshToken: z.string().min(1).max(4096),
    refreshExpiresAt: z.string().min(1).max(64),
});

const ConsumeBodySchema = z.object({
    verifier: z.string().min(VERIFIER_MIN_LENGTH).max(512),
});

const app = new Hono();

app.put('/:code', requireSystemAuth({ callers: ['web'] }), async (c) => {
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

    await writeHandoffCode(codeResult.data, validation.data);

    return c.json({ success: true, data: null });
});

const RESPONDER_LINK_KEY_PREFIX = 'responder-link:';
const ResponderLinkConsumeSchema = z.object({
    ticket: z.string().min(16).max(256),
});

// Registered before `/:code/consume` so Hono matches the static path first.
app.post('/responder-link/consume', requireSystemAuth({ callers: ['web'] }), async (c) => {
    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const parsed = ResponderLinkConsumeSchema.safeParse(body);
    if (!parsed.success) {
        return c.json(
            errorEnvelope(c, 'Invalid request body', { issues: parsed.error.issues }),
            400,
        );
    }

    const lookup = await consumeOAuthState(`${RESPONDER_LINK_KEY_PREFIX}${parsed.data.ticket}`);
    if (lookup.status !== 'found') {
        return c.json(errorEnvelope(c, 'Invalid or expired link ticket'), 404);
    }

    const stateParsed = z.object({ uid: z.string().min(1).max(128) }).safeParse(lookup.state);
    if (!stateParsed.success) {
        return c.json(errorEnvelope(c, 'Invalid link ticket payload'), 404);
    }

    return c.json({ success: true as const, data: { uid: stateParsed.data.uid } }, 200);
});

app.post('/:code/consume', requireSystemAuth({ callers: ['web'] }), async (c) => {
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

    // The whole entry, so whatever the door parked comes back out. Only
    // `verifier` is withheld, and `consumeHandoffCode` never returns it.
    return c.json({ success: true, data: entry });
});

/**
 * `PUT /responder/:code` — park a **replier's** uid for the capture surface's
 * AT Protocol sign-in.
 *
 * Written by apps/web's callback in `login-responder` mode. There is no system
 * consume for it: apps/public redeems the code at the public
 * `POST /api/v1/auth/atproto/responder`, which mints the responder session
 * itself. So this stores a uid and a verifier, never a credential (migration
 * 0017), and lives in its own table so a mobile code cannot redeem here.
 */
const ResponderPutBodySchema = z.object({
    uid: z.string().min(1).max(128),
    verifier: z.string().min(VERIFIER_MIN_LENGTH).max(512),
});

app.put('/responder/:code', requireSystemAuth({ callers: ['web'] }), async (c) => {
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

    const validation = ResponderPutBodySchema.safeParse(body);
    if (!validation.success) {
        return c.json(
            errorEnvelope(c, 'Invalid request body', { issues: validation.error.issues }),
            400,
        );
    }

    await writeResponderHandoff(codeResult.data, validation.data);

    return c.json({ success: true, data: null });
});

export { app as systemAtprotoHandoffRoute };
