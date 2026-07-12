import { OpenAPIHono, createRoute } from '@hono/zod-openapi';
import { ProfileViewSchema } from 'shared/types/views';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { loadUserProfile } from '../../outbound/firebase/user-profile-read.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';

/**
 * Viewer profile read, mounted at `/api/v1/users`.
 *
 *   GET /me  — the authenticated viewer's own profile
 *
 * Stream 4 F5. This is the last core-api read on the authenticated critical
 * path: `requireProfile()` calls it on every dashboard render to decide whether
 * a user is fully provisioned, so apps/web cannot come off core-api until it
 * exists here.
 *
 * Profiles are **app-layer state** (Vox Pop Firestore `users/{uid}`), not
 * Antiphony records — Antiphony holds no user data and hydrates nothing. So
 * this reads straight through `loadUserProfile`, the same binding the reply and
 * prompt composers already use to hydrate authors, rather than reaching across
 * to the platform.
 *
 * A missing profile is **200 with a null body**, not 404: "signed in but not yet
 * onboarded" is a normal state that `requireProfile()` handles by redirecting to
 * /onboard, and modelling it as an error would make the caller treat a routine
 * flow as a fault.
 */

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

const getMeRoute = createRoute({
    method: 'get',
    path: '/me',
    tags: ['Users'],
    summary: "Get the authenticated viewer's profile",
    description:
        "Returns the viewer's own `users/{uid}` profile, or null when no profile exists yet (signed in but not onboarded — not an error).",
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    responses: {
        200: jsonResponse(ProfileViewSchema.nullable(), 'The viewer profile, or null if not onboarded'),
        401: errorResponse('Not authenticated'),
    },
});

app.openapi(getMeRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const profile = await loadUserProfile(uid);
    return c.json({ success: true as const, data: profile }, 200);
});

export { app as usersMeRoute };
