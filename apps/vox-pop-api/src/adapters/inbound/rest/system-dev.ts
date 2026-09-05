import { Hono } from 'hono';
import { z } from 'zod';
import { requireSystemAuth } from '../../../middleware/system-auth.js';
import { isUsingEmulator } from '../../../lib/runtime-env.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { logger } from '../../../lib/logger.js';
import {
    ensureDevUser,
} from '../../../lib/ports/bindings.js';

/**
 * Emulator-only dev fixture provisioning, mounted at `/api/v1/system/dev`
 * (Drift #8, closed 2026-08-15).
 *
 *   POST /users  — create the Auth record and `users/{uid}` document for a
 *                  caller-named uid, if absent. With a `handle` that is a
 *                  complete profile; without one it is the unonboarded state
 *                  (`handle: ''`), which is what the `/onboard` redirect keys
 *                  on. See `dev-fixtures.ts`.
 *
 * ## What this replaced
 *
 * `apps/web` is specified as a pure HTTP client of the BFF, and three dev/test
 * routes were not: `auth/dev-login`, `auth/e2e-login`, and `api/seed` reached
 * Firestore and Firebase Auth directly through `apps/web/src/lib/firebase/admin.ts`.
 * That module is now deleted and `firebase-admin` is unreachable from the whole
 * of `apps/web/src` — an ESLint rule with no route exemptions holds the line.
 *
 * The prize was never a production risk: all three 404'd outside dev, and
 * `firebase-admin` was already a devDependency behind a dynamic import. It was
 * that `firebase-admin` does not run on workerd, so every one of these was a
 * blocker for Phase C of `specs/future/cloudflare-migration.md`.
 *
 * ## Two gates, and the second is the real one
 *
 * `requireSystemAuth()` proves the caller is inside the trust circle. It does
 * **not** prove this is a development environment — apps/web holds the same
 * secret in production, so system-auth alone would leave a "create an account
 * with the uid of my choosing" capability one misrouted request away from a
 * real Firestore.
 *
 * So the emulator check comes first and answers 404, not 403: in a deployed
 * environment this endpoint should be indistinguishable from one that was never
 * written. It reads `VOXPOP_USE_EMULATOR`, which is set by `npm run dev:stack`
 * and by nothing that deploys.
 *
 * ## Why there is no seed endpoint here
 *
 * `apps/web`'s `GET /api/seed` was deleted rather than ported. It had no callers,
 * and it wrote a `users/{uid}/crm/` subcollection nothing reads plus a
 * `transcription` field on the reply *record*, where the read path (which
 * sources it from `enrichments/replies/items/{id}`) silently drops it. The
 * seeder that works is `apps/vox-pop-api/scripts/seed-dev.ts`, which
 * `npm run dev:stack` runs at boot. It writes Postgres through these same
 * bindings, so a seeded fixture and a signed-in one are the same row.
 */

const app = new Hono();

/**
 * Firestore document ids: no slashes, and not the `.`/`..` path segments.
 * Same constraint `system-users.ts` applies to a uid, restated rather than
 * shared because these two routes have no reason to move together.
 */
const UidSchema = z
    .string()
    .min(1)
    .max(128)
    .regex(/^[^/]+$/, 'uid must not contain slashes')
    .refine((v) => v !== '.' && v !== '..', 'uid must not be a path segment');

/**
 * Handles are the public URL segment (`/@devtester`) and a Firestore document
 * id in `handles/`, so they get the narrower alphabet rather than the uid one.
 */
const HandleSchema = z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9_.-]+$/, 'handle must be alphanumeric with . _ -');

const DevUserSchema = z.object({
    uid: UidSchema,
    handle: HandleSchema.optional(),
    displayName: z.string().min(1).max(128).optional(),
    phoneNumber: z
        .string()
        .regex(/^\+[1-9]\d{6,14}$/, 'phoneNumber must be E.164 (e.g. +15551234567)')
        .optional(),
    /**
     * A synthetic AT Protocol DID to link to the fixture, so a dev session can
     * reach `/admin` without running an OAuth ceremony.
     *
     * This is a *write* of the value `POST /system/auth/session` reads when it
     * decides the `did` claim — which is the whole reason it is here rather
     * than on the mint call. It is emulator-gated twice over (this route 404s
     * outside emulator mode, and apps/web's dev-login 404s outside dev), and
     * `ADMIN_DIDS` still decides whether the DID means anything.
     */
    blueskyDid: z
        .string()
        .min(1)
        .max(512)
        .regex(/^did:[a-z0-9]+:[a-zA-Z0-9._:%-]+$/, 'blueskyDid must be a valid DID')
        .optional(),
});

/**
 * **No rate limit, deliberately** — and this was tried the other way round
 * first, which is why it is worth a note.
 *
 * `RATE_LIMITS.write` is 10 per 15 minutes. Every other write endpoint wears it
 * because the caller is a person doing a thing occasionally. This one is spent
 * on *every* sign-in of a dev shortcut: a Playwright suite provisions per test,
 * and a developer toggling between the free and pro fixtures to check a gate
 * exhausts the budget in a couple of minutes. It then fails as an opaque 500 at
 * the apps/web route, several layers from the cause.
 *
 * There is nothing to protect. The endpoint 404s unless the BFF is pointed at
 * an emulator, so the only reachable Firestore is one that gets wiped, and the
 * only callers are already inside the system-auth trust circle. A limit here
 * buys no safety and costs local development.
 */
app.post('/users', requireSystemAuth({ callers: ['web'] }), async (c) => {
    // Before auth would also be defensible; after it means an unauthenticated
    // prober cannot distinguish "no such route" from "wrong environment", which
    // is the same answer either way.
    if (!isUsingEmulator()) {
        return c.json(errorEnvelope(c, 'Not found'), 404);
    }

    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const parsed = DevUserSchema.safeParse(body);
    if (!parsed.success) {
        return c.json(errorEnvelope(c, 'Invalid request body', { issues: parsed.error.issues }), 400);
    }

    const { created } = await ensureDevUser(parsed.data);

    logger.info(
        { uid: parsed.data.uid, created, requestId: c.get('requestId') },
        '[system/dev] dev fixture user ensured',
    );

    return c.json({ success: true as const, data: { uid: parsed.data.uid, created } }, 200);
});

export { app as systemDevRoute };
