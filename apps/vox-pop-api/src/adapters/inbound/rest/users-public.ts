import { OpenAPIHono, z } from '@hono/zod-openapi';
import { toProfileViewBasic } from 'shared/types/views';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, errorExample, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import type { ErrorCode } from '../../../lib/error-codes.js';
import { ProfileViewBasic } from '../../../lib/openapi-components.js';
import { ProfileViewPublic } from '../../../lib/public-views.js';
import {
    getUserProfileByHandle,
    listAllHandles,
} from '../../../lib/ports/bindings.js';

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
    // In the public spec: the embed widget (apps/embed) reads the creator's
    // name and handle from here, and its source is published.
    'x-voxpop-public': true,
    'x-voxpop-public-description':
        "One person's public profile, looked up by handle. Takes no credential. The embed widget calls it to " +
        "show who is asking, and to check that the prompt it was given belongs to the handle it was given.\n\n" +
        'Only the public profile is returned: the id, handle, display name, avatar, bio and links the person ' +
        'chose to show. Email, phone number and account settings never are. An unknown handle is a `404`. ' +
        'Limited to 60 requests a minute per IP address.',
    'x-voxpop-error-codes': ['not_found'],
    // The public document promises the fields a person chose to show and no
    // more: not `stats`, `isVerified` or `createdAt`, which are on the wire but
    // are not worth promising (lib/public-views.ts says why for each).
    'x-voxpop-public-response': {
        schema: 'ProfileViewPublic',
        example: {
            success: true,
            data: {
                id: 'u_8f3k2m9q',
                handle: 'myshow',
                displayName: 'My Show',
                avatarUrl: null,
                bio: 'A weekly show about the questions our listeners send in.',
            },
        },
    },
    middleware: [rateLimit(RATE_LIMITS.read)] as const,
    request: {
        params: z.object({
            handle: z.string().openapi({
                description: 'The handle to look up, without a leading `@`: an atproto handle or a DID',
                example: 'myshow.bsky.social',
            }),
        }),
    },
    responses: {
        200: jsonResponse(ProfileViewBasic, 'The public profile projection', {
            example: {
                success: true,
                data: {
                    id: 'u_8f3k2m9q',
                    handle: 'myshow.bsky.social',
                    displayName: 'My Show',
                    avatarUrl: null,
                    bio: 'A weekly show about the questions our listeners send in.',
                },
            },
        }),
        404: errorResponse('No user with that handle', {
            example: errorExample('not_found', 'User not found'),
        }),
    },
});

app.openapi(getPublicProfileRoute, async (c) => {
    const { handle } = c.req.valid('param');
    const user = await getUserProfileByHandle(handle);
    if (!user) return c.json(errorEnvelope(c, 'User not found', { code: 'not_found' satisfies ErrorCode }), 404);
    return c.json({ success: true as const, data: toProfileViewBasic(user) }, 200);
});

// Referenced only from an `x-voxpop-public-response`, which the generator
// cannot follow, so it is registered by hand.
app.openAPIRegistry.register('ProfileViewPublic', ProfileViewPublic);

export { app as usersPublicRoute };
