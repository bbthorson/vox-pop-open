import { OpenAPIHono, z } from '@hono/zod-openapi';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { getAdminStorage } from '../../../lib/firebase-admin.js';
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
 * The BFF writes with Admin credentials, which bypass `storage.rules`
 * entirely, so ownership is enforced here instead: the object key is derived
 * from `viewerUid`, never from client input. A caller cannot name someone
 * else's avatar path because they do not get to name the path at all.
 *
 * Returns the object's public media URL. Avatars are deliberately
 * world-readable (`allow read: if true`) and are rendered as a plain
 * `<img src={avatarUrl}>`, so this needs no download token and no signed URL —
 * which also keeps it off the `iam.serviceAccounts.signBlob` permission that
 * signed URLs would drag in.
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
    avatarUrl: z.string().url().openapi({
        description:
            'Public media URL for the stored avatar — pass back on `PATCH /users/me` as `avatarUrl`.',
    }),
});

/**
 * Firebase Storage's media endpoint. Points at the storage emulator when one is
 * configured, so a local `dev:stack` avatar resolves to a URL that actually
 * loads instead of a production URL for an object that was never written there.
 */
function publicMediaUrl(bucket: string, objectPath: string): string {
    const encoded = encodeURIComponent(objectPath);
    const emulatorHost = process.env.FIREBASE_STORAGE_EMULATOR_HOST;
    const base = emulatorHost
        ? `http://${emulatorHost}`
        : 'https://firebasestorage.googleapis.com';
    return `${base}/v0/b/${bucket}/o/${encoded}?alt=media`;
}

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

    // `{uid}_{ts}` matches the key shape the browser used, so existing avatars
    // and newly written ones live in one namespace. The timestamp is what makes
    // a re-upload cache-bust rather than overwrite a URL already in a profile.
    const objectPath = `avatars/${uid}_${Date.now()}.${extension}`;
    const bucket = getAdminStorage().bucket();

    await bucket
        .file(objectPath)
        .save(Buffer.from(await file.arrayBuffer()), { contentType: file.type });

    return c.json(
        { success: true as const, data: { avatarUrl: publicMediaUrl(bucket.name, objectPath) } },
        200,
    );
});

export { app as usersAvatarRoute };
