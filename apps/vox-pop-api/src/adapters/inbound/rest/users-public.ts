import { Hono } from 'hono';
import { toProfileViewBasic } from 'shared/types/views';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { getUserProfileByHandle, listAllHandles } from '../../outbound/firebase/user-profile-read.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';

/**
 * Public actor-identity reads mounted at `/api/v1/users` (Stream 4 F7 G3):
 *
 *   GET /handles     — every public handle (sitemap enumeration).
 *   GET /:handle     — one actor's public profile (PII-stripped basic shape).
 *
 * Ported off the retiring core-api's `users.ts` (`/handles`, `/:handle`). Per
 * Stance A the BFF owns the client-facing `/users` surface; this is the public,
 * anonymous half (the owner's fat profile is `/users/me`, already on the BFF).
 * Both are read natively over the BFF's `handles`/`users` collections — no
 * core-api hop. `/:handle` returns the BASIC projection so a non-self,
 * anonymous caller never receives PII (matches core-api's non-owner tier +
 * `getCachedUserData`'s public callers, e.g. the OG-image route).
 *
 * **Mount ORDER matters:** this router carries the `/:handle` param, so it must
 * be mounted AFTER the literal `/users/*` routers (`/me`, `/switch-org`,
 * `/badges/read`, `/me/screening`, `/me/channels`) so those win. `/handles` is
 * registered before `/:handle` here so the literal wins within this router.
 *
 * Public (no auth), rate-limited per `RATE_LIMITS.read`.
 */

const app = new Hono();

// GET /handles — sitemap enumeration (doc-id list only; no body reads).
app.get('/handles', rateLimit(RATE_LIMITS.read), async (c) => {
    const handles = await listAllHandles();
    return c.json({ success: true, data: handles });
});

// GET /:handle — public identity projection. 404 (not the same as `data: null`)
// on miss so apps/web's `getCachedUserData` maps it to null via `allowNull`.
app.get('/:handle', rateLimit(RATE_LIMITS.read), async (c) => {
    const user = await getUserProfileByHandle(c.req.param('handle'));
    if (!user) return c.json(errorEnvelope(c, 'User not found'), 404);
    return c.json({ success: true, data: toProfileViewBasic(user) });
});

export { app as usersPublicRoute };
