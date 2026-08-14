import { OpenAPIHono, z } from '@hono/zod-openapi';
import { toProfileViewBasic } from 'shared/types/views';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';
import { getUserProfileByHandle, listAllHandles } from '../../outbound/firebase/user-profile-read.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { ProfileViewBasic } from '../../../lib/openapi-components.js';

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

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

// GET /handles — sitemap enumeration (doc-id list only; no body reads).
const listHandlesRoute = createAppRoute({
    method: 'get',
    path: '/handles',
    tags: ['Users'],
    operationId: 'listHandles',
    summary: 'List every public handle',
    description:
        'Flat list of every claimed handle, for sitemap enumeration. Reads the `handles` collection ' +
        'doc ids only — no profile bodies — so it stays cheap as the handle space grows.',
    security: [],
    middleware: [rateLimit(RATE_LIMITS.read)] as const,
    responses: {
        200: jsonResponse(z.array(z.string()).openapi({ example: ['voxpop'] }), 'Every claimed handle'),
    },
});

app.openapi(listHandlesRoute, async (c) => {
    const handles = await listAllHandles();
    return c.json({ success: true as const, data: handles }, 200);
});

// GET /:handle — public identity projection. 404 (not the same as `data: null`)
// on miss so apps/web's `getCachedUserData` maps it to null via `allowNull`.
const getPublicProfileRoute = createAppRoute({
    method: 'get',
    path: '/{handle}',
    tags: ['Users'],
    operationId: 'getPublicProfile',
    summary: "Get an actor's public profile",
    description:
        "One actor's profile in the PII-free basic projection — email, phone, settings, and blocked " +
        'users never cross this anonymous boundary. Misses return 404 rather than a null payload, ' +
        "which is what apps/web's `allowNull` read maps to null.",
    security: [],
    middleware: [rateLimit(RATE_LIMITS.read)] as const,
    request: {
        params: z.object({
            handle: z.string().openapi({
                description: 'The handle to look up, without a leading `@`',
                example: 'voxpop',
            }),
        }),
    },
    responses: {
        200: jsonResponse(ProfileViewBasic, 'The public profile projection'),
        404: errorResponse('No user with that handle'),
    },
});

app.openapi(getPublicProfileRoute, async (c) => {
    const { handle } = c.req.valid('param');
    const user = await getUserProfileByHandle(handle);
    if (!user) return c.json(errorEnvelope(c, 'User not found'), 404);
    return c.json({ success: true as const, data: toProfileViewBasic(user) }, 200);
});

export { app as usersPublicRoute };
