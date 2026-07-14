import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import { ConflictError } from 'shared/errors';
import { UpdateProfileRequestSchema } from 'shared/api-codecs';
import { ProfileViewSchema } from 'shared/types/views';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { loadUserProfile } from '../../outbound/firebase/user-profile-read.js';
import {
    updateUserProfile,
    claimHandle,
    resolveHandleOwner,
    deactivateUser,
} from '../../outbound/firebase/user-identity-write.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';

/**
 * The authenticated viewer's own account, mounted at `/api/v1/users`.
 *
 *   GET   /me                    — the viewer's own profile
 *   PATCH /me                    — update it (transactional handle swap)
 *   GET   /me/handle/available   — is this handle free?
 *   POST  /me/handle             — claim it (onboarding step 1)
 *   POST  /me/delete             — deactivate the account
 *
 * `GET /me` landed in Stream 4 F5; the four writes in **F7 H**, which is what
 * finally takes the *browser* off core-api. Until H, `authenticatedApi` resolved
 * to `NEXT_PUBLIC_CORE_API_BASE_URL`, so every one of these calls left the
 * user's browser bound for a service we are trying to switch off.
 *
 * Profiles are **app-layer state** (Vox Pop Firestore `users/{uid}`), not
 * Antiphony records — Antiphony holds no user data and hydrates nothing. So
 * these read and write straight through the BFF's own bindings, the same ones
 * the reply and prompt composers use to hydrate authors, rather than reaching
 * across to the platform.
 *
 * A missing profile is **200 with a null body**, not 404: "signed in but not yet
 * onboarded" is a normal state that `requireProfile()` handles by redirecting to
 * /onboard, and modelling it as an error would make the caller treat a routine
 * flow as a fault.
 */

// The canonical shared schema, plus `email` (accepted by the handler, not yet
// lifted into the shared schema — same carve-out core-api carried).
const UpdateUserSchema = UpdateProfileRequestSchema.extend({
    email: z.string().email().optional(),
}).partial();

/**
 * Handles that would shadow a literal route under `/api/v1/users/*`. A user who
 * claimed `me` would, depending on registration order, hide either their own
 * profile lookup or the public `/users/:handle` read behind it.
 */
const RESERVED_HANDLES = new Set(['me', 'handle', 'handles', 'switch-org', 'badges']);

const HandleSchema = z.object({
    handle: z
        .string()
        .min(3)
        .max(20)
        .toLowerCase()
        .regex(/^[a-z0-9_]+$/, 'Handle must be alphanumeric')
        .refine((h) => !RESERVED_HANDLES.has(h), { message: 'Handle is reserved' }),
});

const DeleteSchema = z.object({
    confirm: z.literal(true, { errorMap: () => ({ message: 'Confirmation required' }) }),
});

const HandleAvailabilityResponseSchema = z.object({
    available: z.boolean(),
    reason: z.enum(['invalid', 'taken']).optional(),
    owned: z.boolean().optional(),
});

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

// ---------------------------------------------------------------------------
// PATCH /me — update profile
// ---------------------------------------------------------------------------

const patchMeRoute = createRoute({
    method: 'patch',
    path: '/me',
    tags: ['Users'],
    summary: "Update the authenticated viewer's profile",
    description:
        'Partial update of profile fields (display name, bio, handle, email, …). A handle change is a ' +
        'transactional claim-and-release against the `handles` index. Returns `data: null`.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: {
        body: { content: { 'application/json': { schema: UpdateUserSchema } } },
    },
    responses: {
        200: jsonResponse(z.null(), 'Profile updated'),
        400: errorResponse('Invalid request'),
        401: errorResponse('Not authenticated'),
        409: errorResponse('Handle is already taken'),
    },
});

app.openapi(patchMeRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const updates = c.req.valid('json');

    // `.partial()` lets every key be explicitly `undefined`; strip those so we
    // don't hand Firestore a payload of nothing but undefined values.
    const cleanUpdates = Object.fromEntries(
        Object.entries(updates).filter(([, v]) => v !== undefined),
    );

    if (Object.keys(cleanUpdates).length === 0) {
        return c.json({ success: true as const, data: null }, 200);
    }

    try {
        await updateUserProfile(uid, cleanUpdates);
    } catch (err) {
        if (err instanceof ConflictError) {
            return c.json(errorEnvelope(c, 'Handle is already taken'), 409);
        }
        throw err;
    }

    return c.json({ success: true as const, data: null }, 200);
});

// ---------------------------------------------------------------------------
// GET /me/handle/available — onboarding's live availability check
// ---------------------------------------------------------------------------

const handleAvailableRoute = createRoute({
    method: 'get',
    path: '/me/handle/available',
    tags: ['Users'],
    summary: 'Check handle availability',
    description:
        'Whether `candidate` is free, taken by someone else, already owned by the viewer, or malformed. ' +
        'Authenticated so "already yours" is distinguishable from "someone else has it".',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    request: {
        // Deliberately optional: a missing or malformed candidate is a
        // 200 `{available: false, reason: 'invalid'}`, NOT a 400 — the caller
        // types into a text box, and a validation error per keystroke is not an
        // API fault. Declaring it required would make the validator answer with
        // a 400 before the handler ever ran.
        query: z.object({
            candidate: z.string().optional().openapi({ description: 'The handle to check' }),
        }),
    },
    responses: {
        200: jsonResponse(HandleAvailabilityResponseSchema, 'Availability verdict'),
        401: errorResponse('Not authenticated'),
    },
});

app.openapi(handleAvailableRoute, async (c) => {
    const uid = c.get('viewerUid')!;

    // Validate with the SAME schema the claim uses, or the two drift and a
    // candidate that reads as available fails at the claim.
    const parsed = HandleSchema.safeParse({ handle: c.req.query('candidate') });
    if (!parsed.success) {
        return c.json(
            { success: true as const, data: { available: false, reason: 'invalid' as const } },
            200,
        );
    }

    const ownerUid = await resolveHandleOwner(parsed.data.handle);
    if (!ownerUid) {
        return c.json({ success: true as const, data: { available: true } }, 200);
    }
    if (ownerUid === uid) {
        return c.json({ success: true as const, data: { available: true, owned: true } }, 200);
    }
    return c.json(
        { success: true as const, data: { available: false, reason: 'taken' as const } },
        200,
    );
});

// ---------------------------------------------------------------------------
// POST /me/handle — claim it (onboarding step 1)
// ---------------------------------------------------------------------------

const claimHandleRoute = createRoute({
    method: 'post',
    path: '/me/handle',
    tags: ['Users'],
    summary: "Claim (or re-affirm) the viewer's handle",
    description:
        'Reserves the handle for the viewer in one transaction, releasing their previous one. Re-claiming a ' +
        'handle the viewer already holds succeeds as a no-op; a handle held by anyone else is a 409.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: {
        body: { content: { 'application/json': { schema: HandleSchema } } },
    },
    responses: {
        200: jsonResponse(z.object({ handle: z.string() }), 'Handle claimed'),
        400: errorResponse('Invalid handle format'),
        401: errorResponse('Not authenticated'),
        409: errorResponse('Handle is already taken'),
    },
});

app.openapi(claimHandleRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { handle } = c.req.valid('json');

    try {
        await claimHandle(uid, handle);
    } catch (err) {
        if (err instanceof ConflictError) {
            return c.json(errorEnvelope(c, 'This handle is taken.'), 409);
        }
        throw err;
    }

    return c.json({ success: true as const, data: { handle } }, 200);
});

// ---------------------------------------------------------------------------
// POST /me/delete — deactivate
// ---------------------------------------------------------------------------

const deleteAccountRoute = createRoute({
    method: 'post',
    path: '/me/delete',
    tags: ['Users'],
    summary: "Deactivate the viewer's account",
    description:
        'Soft-delete: marks the user doc deactivated, releases the handle, and revokes every refresh token. ' +
        'Prompts, replies and org memberships are left intact — this is deactivate, not erase.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: {
        body: { content: { 'application/json': { schema: DeleteSchema } } },
    },
    responses: {
        200: jsonResponse(z.null(), 'Account deactivated'),
        400: errorResponse('Missing confirmation'),
        401: errorResponse('Not authenticated'),
    },
});

app.openapi(deleteAccountRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    await deactivateUser(uid);
    return c.json({ success: true as const, data: null }, 200);
});

export { app as usersMeRoute };
