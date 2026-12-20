import { OpenAPIHono, z } from '@hono/zod-openapi';
import { ConflictError } from 'shared/errors';
import { UpdateProfileRequestSchema } from 'shared/api-codecs';
import { ProfileView } from '../../../lib/openapi-components.js';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { HandleValueSchema } from '../../../lib/handle-validation.js';
import type { ErrorCode } from '../../../lib/error-codes.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { deactivateAccount } from '../../../lib/account-deactivation.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';
import {
    authUserHasBlueskyIdentity,
    claimHandle,
    loadUserProfile,
    resolveHandleOwner,
    unbindPhoneFromAuthUser,
    updateUserProfile,
} from '../../../lib/ports/bindings.js';

/**
 * The authenticated viewer's own account, mounted at `/api/v1/users`.
 *
 *   GET   /me                    — the viewer's own profile
 *   PATCH /me                    — update it (transactional handle swap)
 *   GET   /me/handle/available   — is this handle free?
 *   POST  /me/handle             — claim it (onboarding step 1)
 *   DELETE /me/phone             — unlink the second-factor phone number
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

// No `email`: sign-in is AT Protocol only, so there is nothing an address
// would be for (decided 2026-10-28; migration 0016 cleared the stored ones).
// An `email` key in a request body is stripped by the schema like any other
// unknown key.
//
// `handle` is overridden with the one handle rule. The shared schema's own
// pattern allows mixed case and knows nothing of RESERVED_HANDLES, so this
// route used to accept `Me` or `handles` — names `POST /me/handle` refuses.
//
// Checked in the handler rather than here, because the rule depends on the
// account: a user with a linked atproto account goes by that handle
// (specs/future/replier-atproto-identity.md § 7) and has no Vox Pop handle to
// edit, so their `handle` is dropped. Clients built before that still send
// the handle field back on every save, holding the atproto handle the profile
// now reports, and the save has to go through rather than 400 on its dots.
const UpdateUserSchema = UpdateProfileRequestSchema.partial().extend({
    handle: z.string().max(253).optional(),
});

// Shared with the atproto sign-in derive path — see `lib/handle-validation.ts`
// for why the rule can only live in one place.
const HandleSchema = z.object({ handle: HandleValueSchema });

const DeleteSchema = z.object({
    confirm: z.literal(true, { error: 'Confirmation required' }),
});

const HandleAvailabilityResponseSchema = z.object({
    available: z.boolean(),
    reason: z.enum(['invalid', 'taken']).optional(),
    owned: z.boolean().optional(),
});

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

const getMeRoute = createAppRoute({
    method: 'get',
    path: '/me',
    tags: ['Users'],
    operationId: 'getCurrentUser',
    summary: "Get the authenticated viewer's profile",
    description:
        "Returns the viewer's own `users/{uid}` profile, or null when no profile exists yet (signed in but not onboarded — not an error).",
    // Responders reach this. `auth-tokens.ts` says the tier "can read its own
    // profile", and this returns only the viewer's own row — never anyone
    // else's. Note the WRITE routes below stay creator-only.
    middleware: [
        requireAuth({ audiences: ['creator', 'responder'] }),
        rateLimit(RATE_LIMITS.read),
    ] as const,
    responses: {
        200: jsonResponse(ProfileView.nullable(), 'The viewer profile, or null if not onboarded'),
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

const patchMeRoute = createAppRoute({
    method: 'patch',
    path: '/me',
    tags: ['Users'],
    operationId: 'updateCurrentUser',
    summary: "Update the authenticated viewer's profile",
    description:
        'Partial update of profile fields (display name, bio, handle, links, …). A handle change is a ' +
        'transactional claim-and-release against the `handles` index. An account with a linked atproto ' +
        'account goes by that handle, so a `handle` sent for it is ignored. Returns `data: null`.',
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

    if (cleanUpdates.handle !== undefined) {
        const current = await loadUserProfile(uid);
        // A DID-only account (its handle never verified) goes by its DID.
        if (current?.bluesky || current?.handle?.startsWith('did:')) {
            delete cleanUpdates.handle;
        } else {
            const handle = HandleValueSchema.safeParse(cleanUpdates.handle);
            if (!handle.success) {
                return c.json(
                    errorEnvelope(c, handle.error.issues[0]?.message ?? 'Invalid handle', {
                        code: 'validation_failed' satisfies ErrorCode,
                    }),
                    400,
                );
            }
            cleanUpdates.handle = handle.data;
        }
    }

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

const handleAvailableRoute = createAppRoute({
    method: 'get',
    path: '/me/handle/available',
    tags: ['Users'],
    operationId: 'checkHandleAvailability',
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

const claimHandleRoute = createAppRoute({
    method: 'post',
    path: '/me/handle',
    tags: ['Users'],
    operationId: 'claimHandle',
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
// DELETE /me/phone — unlink the second-factor phone number
// ---------------------------------------------------------------------------

/**
 * The missing half of `POST /auth/link-phone`. Linking a number was possible
 * from day one; unlinking it was not, so a mistyped-but-verified number was
 * permanent and could only be cleared by support.
 *
 * Guarded on the viewer still having a Bluesky DID. The inbox signs in with
 * Bluesky (PR #642) and the phone is a *second* factor, so in practice the DID
 * is always there — but `findOrCreateAuthUserByPhone` can mint an account from a
 * number alone, and clearing the only credential on one of those would strand it
 * with no way back in. Cheaper to check than to recover from.
 */
const unlinkPhoneRoute = createAppRoute({
    method: 'delete',
    path: '/me/phone',
    tags: ['Users'],
    operationId: 'unlinkCurrentUserPhone',
    summary: "Unlink the viewer's phone number",
    description:
        'Clears the second-factor phone number on the viewer. Idempotent: unlinking when no number is ' +
        'on file is a 200. Refused with 409 when the viewer has no Bluesky identity, since the number ' +
        'would then be their only way to sign in.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.sensitive)] as const,
    responses: {
        200: jsonResponse(z.object({ phoneNumber: z.null() }), 'Phone number unlinked'),
        401: errorResponse('Not authenticated'),
        409: errorResponse('Phone number is the only sign-in credential'),
    },
});

app.openapi(unlinkPhoneRoute, async (c) => {
    const uid = c.get('viewerUid')!;

    if (!(await authUserHasBlueskyIdentity(uid))) {
        return c.json(
            errorEnvelope(
                c,
                'Your phone number is the only way to sign in to this account. Connect a Bluesky identity first.',
                { code: 'PHONE_IS_ONLY_CREDENTIAL' },
            ),
            409,
        );
    }

    // The `cleared` flag is deliberately not surfaced: "there was nothing to
    // unlink" and "there was, and now there isn't" leave the caller in the same
    // state, which is the whole point of an idempotent delete.
    await unbindPhoneFromAuthUser(uid);

    return c.json({ success: true as const, data: { phoneNumber: null } }, 200);
});

// ---------------------------------------------------------------------------
// POST /me/delete — deactivate
// ---------------------------------------------------------------------------

const deleteAccountRoute = createAppRoute({
    method: 'post',
    path: '/me/delete',
    tags: ['Users'],
    operationId: 'deleteCurrentUser',
    summary: "Deactivate the viewer's account",
    description:
        'Deactivate, not erase: nothing is deleted, and an operator can restore the account. Archives every ' +
        'prompt the viewer owns (archived prompts are gone from every public surface and take no replies), ' +
        'drops their push tokens, releases the handle, marks the account deactivated and revokes every refresh ' +
        'token and API key. Calls to their forwarded or dedicated number stop routing to them, and signing in ' +
        'again is refused with `account_deactivated`. Replies they sent and org memberships are left as they are. ' +
        'If the prompts cannot be listed, answers 502 and changes nothing, so the request can be retried.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: {
        body: { content: { 'application/json': { schema: DeleteSchema } } },
    },
    responses: {
        200: jsonResponse(z.null(), 'Account deactivated'),
        400: errorResponse('Missing confirmation'),
        401: errorResponse('Not authenticated'),
        502: errorResponse('The prompts to archive could not be listed; nothing was changed'),
    },
});

app.openapi(deleteAccountRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const result = await deactivateAccount(c, uid);
    if (!result.ok) {
        return c.json(
            errorEnvelope(c, 'Could not deactivate your account right now. Nothing was changed; please try again.', {
                code: 'service_unavailable',
            }),
            502,
        );
    }
    return c.json({ success: true as const, data: null }, 200);
});

export { app as usersMeRoute };
