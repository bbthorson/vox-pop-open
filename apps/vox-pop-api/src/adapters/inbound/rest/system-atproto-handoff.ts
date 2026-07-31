import { Hono } from 'hono';
import { z } from 'zod';
import admin from 'firebase-admin';
import { timingSafeEqual } from 'node:crypto';
import { requireSystemAuth } from '../../../middleware/system-auth.js';
import { getAdminDb } from '../../../lib/firebase-admin.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { logger } from '../../../lib/logger.js';

/**
 * System-auth one-time-code store for the **mobile** AT Proto login handoff,
 * mounted at `/api/v1/system/atproto-handoff/:code`.
 *
 *   PUT  /:code          — store `{ customToken, verifier }` for a new code.
 *   POST /:code/consume  — redeem `{ verifier }` → `{ customToken }`, once.
 *
 * **Requires system-auth, NOT user-auth.** The only caller is apps/web: its
 * `/api/v1/atproto/callback` writes the code, and its public
 * `/api/v1/atproto/exchange-code` route redeems it on the mobile app's behalf.
 * There is deliberately no public route here — this store hands out Firebase
 * custom tokens, and an unauthenticated endpoint on the BFF that mints sessions
 * is exactly the surface we don't want.
 *
 * ## Why this exists
 *
 * The web login flow parks its custom token in an HttpOnly cookie that the
 * `/complete-atproto-login` page reads back. A native app can't do that: the
 * in-app browser's cookie jar is not reachable from the app's own `fetch`. So
 * the callback stashes the token here and sends the app a short-lived code over
 * the `voxpop://auth/callback` deep link, which the app then exchanges.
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
 * the custom token itself.
 *
 * ## Storage
 *
 * Firestore collection `atproto_handoff_codes`, doc id = the code (32 random
 * bytes, base64url, minted by apps/web). Stored shape:
 *
 *   { customToken: <string>, verifier: <string>, createdAt: <Timestamp> }
 *
 * TTL is enforced on read, as in `system-atproto-state.ts` — no background
 * sweep. 2 minutes, matching the `maxAge: 120` on the web flow's equivalent
 * cookie: the window only has to cover a redirect and one app round trip.
 */

const HANDOFF_COLLECTION = 'atproto_handoff_codes';
const HANDOFF_TTL_MS = 120_000;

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
    customToken: z.string().min(1).max(4096),
    verifier: z.string().min(VERIFIER_MIN_LENGTH).max(512),
});

const ConsumeBodySchema = z.object({
    verifier: z.string().min(VERIFIER_MIN_LENGTH).max(512),
});

/**
 * Constant-time string comparison. The window is short and the entropy high
 * enough that a timing oracle is not a realistic attack here, but the correct
 * primitive costs one function and removes the question.
 *
 * `timingSafeEqual` throws on length mismatch, so compare lengths first — that
 * check is itself non-constant-time, which is fine: the verifier's length is
 * not the secret.
 */
function verifierMatches(stored: unknown, presented: string): boolean {
    if (typeof stored !== 'string') return false;
    const a = Buffer.from(stored, 'utf8');
    const b = Buffer.from(presented, 'utf8');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
}

/**
 * Read `createdAt` as epoch millis, accepting both a Firestore Timestamp and a
 * raw number. Returns null when absent or malformed — callers treat that as
 * expired (fail closed), since this store holds a credential.
 */
function createdAtMillis(data: FirebaseFirestore.DocumentData): number | null {
    const raw = data.createdAt;
    if (typeof raw?.toMillis === 'function') return raw.toMillis();
    if (typeof raw === 'number') return raw;
    return null;
}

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

    await getAdminDb().collection(HANDOFF_COLLECTION).doc(codeResult.data).set({
        customToken: validation.data.customToken,
        verifier: validation.data.verifier,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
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

    const db = getAdminDb();
    const ref = db.collection(HANDOFF_COLLECTION).doc(code);

    // A transaction, not a read-then-delete: single-use is the whole security
    // property of this endpoint, and two concurrent redemptions of the same
    // code would otherwise both observe the doc and both return the token.
    const customToken = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return null;

        const data = snap.data();
        if (!data) return null;

        const createdAt = createdAtMillis(data);
        if (createdAt === null || Date.now() - createdAt > HANDOFF_TTL_MS) {
            tx.delete(ref);
            return null;
        }

        if (!verifierMatches(data.verifier, validation.data.verifier)) {
            // Deliberately NOT deleted. A mismatched verifier is the scheme-
            // hijack case — some other app intercepted the deep link and is
            // presenting the code without the secret. Burning the doc here
            // would let it deny the legitimate app its sign-in; leaving it
            // lets the real exchange still land inside the TTL.
            logger.warn({ code }, '[atproto-handoff] verifier mismatch on consume');
            return null;
        }

        tx.delete(ref);
        return typeof data.customToken === 'string' ? data.customToken : null;
    });

    if (!customToken) {
        // One response for missing / expired / already-consumed / wrong
        // verifier alike. Distinguishing them would turn this into an oracle
        // that tells an attacker holding a stolen code whether it is still
        // live and whether their guessed verifier is getting warmer.
        return c.json(errorEnvelope(c, 'Invalid or expired code'), 404);
    }

    return c.json({ success: true, data: { customToken } });
});

export { app as systemAtprotoHandoffRoute };
