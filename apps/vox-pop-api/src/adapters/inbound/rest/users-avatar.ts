import { OpenAPIHono, z } from '@hono/zod-openapi';
import { httpsUrl } from 'shared/types/records';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { avatarStore } from '../../../lib/ports/bindings.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';

/**
 * `POST /api/v1/users/me/avatar` — authenticated avatar upload.
 *
 * Exists to take the **browser** off `firebase/storage`. Until this route,
 * `ProfileSettings.tsx` held the only remaining client-side `uploadBytes` call,
 * writing straight to `avatars/{uid}_{ts}` under the `storage.rules` clause that
 * gates on `request.auth.uid`. That rule is what made the upload depend on a
 * live Firebase auth *session* in the browser — not merely a token — and so it
 * was the blocker on removing the Firebase client SDK from apps/web
 * (identity phase 1).
 *
 * The BFF writes with its own credentials, so ownership is enforced here
 * instead: the object key is derived from `viewerUid`, never from client input.
 * A caller cannot name someone else's avatar path because they do not get to
 * name the path at all. That is the entire authorization story on this route,
 * which is why the key derivation below is load-bearing rather than cosmetic.
 *
 * Returns the object's public URL. Avatars are deliberately world-readable and
 * are rendered as a plain `<img src={avatarUrl}>`, so this needs no download
 * token and no signed URL.
 *
 * ## It no longer writes to Google
 *
 * This handler used to call `getAdminStorage().bucket()` directly — no port, no
 * adapter — which is precisely why the Phase C audit of "what still touches
 * Firebase" missed it: that audit enumerated `adapters/outbound/`, and this
 * write was in an inbound REST handler
 * (`specs/future/cloudflare-migration.md` § 8.3). It now goes through
 * `AvatarStore`, and the URL shape is the store's to decide, because the URL is
 * persisted into `users.avatar_url` and changing it is a data migration.
 *
 * The URL is only returned, not persisted: the client passes it back on the
 * existing `PATCH /users/me` alongside the rest of the profile edit, so a
 * cancelled form doesn't half-apply. That preserves the pre-existing contract.
 */

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

/** Mirrors the `storage.rules` avatar clause the browser used to satisfy. */
const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

/**
 * Extension is taken from the validated MIME type, never from the uploaded
 * filename — a filename is attacker-controlled and would let a caller write
 * `.html` into a world-readable bucket, which is a stored-XSS primitive on the
 * storage origin. Anything not on this list is rejected outright.
 */
const IMAGE_EXTENSIONS: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
};

const AvatarResponseSchema = z.object({
    avatarUrl: httpsUrl().openapi({
        description:
            'Public media URL for the stored avatar — pass back on `PATCH /users/me` as `avatarUrl`.',
    }),
});

// Body is multipart/form-data with a single `file` field, parsed manually for
// the same reason `audio-upload.ts` does it: binary form fields don't round-trip
// through a Zod body schema, and the handler keeps its specific error messages.
const uploadAvatarRoute = createAppRoute({
    method: 'post',
    path: '/',
    tags: ['Users'],
    operationId: 'uploadAvatar',
    summary: 'Upload the viewer\'s avatar',
    description:
        'Authenticated multipart/form-data upload with a single `file` field (max 5MB; types: jpeg, ' +
        'png, webp, gif). Stores the image under a uid-derived key and returns its public URL.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.hourly)] as const,
    responses: {
        200: jsonResponse(AvatarResponseSchema, 'Stored avatar URL'),
        400: errorResponse('Missing/oversized file or unsupported image type'),
        401: errorResponse('Not authenticated'),
    },
});

app.openapi(uploadAvatarRoute, async (c) => {
    const uid = c.get('viewerUid')!;

    let formData: FormData;
    try {
        formData = await c.req.formData();
    } catch {
        return c.json(errorEnvelope(c, 'Expected multipart/form-data'), 400);
    }

    const file = formData.get('file');
    if (!file || !(file instanceof File)) {
        return c.json(errorEnvelope(c, 'Missing "file" field'), 400);
    }

    if (file.size > MAX_AVATAR_BYTES) {
        return c.json(errorEnvelope(c, 'Image too large. Maximum size is 5MB.'), 400);
    }

    const extension = IMAGE_EXTENSIONS[file.type];
    if (!extension) {
        return c.json(
            errorEnvelope(c, 'Unsupported image type. Use JPEG, PNG, WebP, or GIF.'),
            400,
        );
    }

    // `{uid}_{ts}` matches the key shape the browser used, and the one the GCS
    // objects were copied to R2 under, so every avatar this app has ever written
    // lives in one namespace. The timestamp is what makes a re-upload
    // cache-bust rather than overwrite a URL already in a profile — and it is
    // also what lets the store mark these objects immutable.
    const key = `avatars/${uid}_${Date.now()}.${extension}`;

    await avatarStore.save(key, new Uint8Array(await file.arrayBuffer()), file.type);

    return c.json({ success: true as const, data: { avatarUrl: avatarStore.publicUrl(key) } }, 200);
});

export { app as usersAvatarRoute };
