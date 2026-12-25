import { OpenAPIHono, z } from '@hono/zod-openapi';
import { httpsUrl } from 'shared/types/records';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { avatarStore, loadUserProfile } from '../../../lib/ports/bindings.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { readUploadForm } from '../../../lib/upload-form.js';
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
const AVATAR_TOO_LARGE_MESSAGE = 'Image too large. Maximum size is 5MB.';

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

    const received = await readUploadForm(c, MAX_AVATAR_BYTES);
    if (!received.ok) {
        if (received.reason === 'too-large') return c.json(errorEnvelope(c, AVATAR_TOO_LARGE_MESSAGE), 400);
        return c.json(errorEnvelope(c, 'Expected multipart/form-data'), 400);
    }
    const formData = received.form;

    const file = formData.get('file');
    if (!file || !(file instanceof File)) {
        return c.json(errorEnvelope(c, 'Missing "file" field'), 400);
    }

    if (file.size > MAX_AVATAR_BYTES) {
        return c.json(errorEnvelope(c, AVATAR_TOO_LARGE_MESSAGE), 400);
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

// ---------------------------------------------------------------------------
// GET / — the viewer's own avatar, as bytes
// ---------------------------------------------------------------------------
//
// Exists for the dashboard's share-video render (`apps/web/src/lib/share-video/`),
// which draws the creator's avatar into a canvas and then encodes that canvas.
// A canvas that has drawn a cross-origin image without CORS approval is
// tainted, and a tainted canvas cannot be turned into video frames. The avatar
// hosts do not reliably send CORS headers (the R2 custom domain has no CORS
// policy), so the browser's own CORS load failed and every video fell back to
// the no-avatar glyph. The bytes come through here instead, from the BFF's
// origin, which the web app already reads with CORS.
//
// ## Not an open proxy
//
// The request names nothing: the URL is the viewer's own `users.avatar_url`,
// read server-side. `avatarUrl` is a user-editable field (`PATCH /users/me`),
// so it is still checked against `avatarHosts()` — the bucket this service
// writes to and the Bluesky CDN that atproto sign-in copies a profile picture
// from — before anything is fetched. Redirects are not followed, the response
// must be an image type, and it is capped at the upload ceiling.
//
// Success is the bytes (`c.body`), as on `GET /prompts/{postId}/audio`; every
// failure is still an `errorEnvelope`.

/** The Bluesky CDN, where an atproto sign-in's avatar is served from. */
const BLUESKY_AVATAR_HOST = 'cdn.bsky.app';

/** The hosts an avatar may be fetched from: our bucket's public domain, and Bluesky's CDN. */
function avatarHosts(): Set<string> {
    const hosts = new Set([BLUESKY_AVATAR_HOST]);
    const base = process.env.AVATAR_PUBLIC_BASE_URL;
    if (base) {
        try {
            hosts.add(new URL(base).hostname);
        } catch {
            // A malformed base serves nothing from the bucket; the store's
            // own check reports it on the write path.
        }
    }
    return hosts;
}

/** The avatar URL if it is https on an allowed host, else null. */
export function fetchableAvatarUrl(raw: string | null | undefined): URL | null {
    if (!raw) return null;
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return null;
    }
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    return avatarHosts().has(url.hostname) ? url : null;
}

const getAvatarRoute = createAppRoute({
    method: 'get',
    path: '/',
    tags: ['Users'],
    operationId: 'getMyAvatar',
    summary: "Stream the viewer's own avatar",
    description:
        "Serves the image at the viewer's own profile `avatarUrl`, fetched by this service. For clients that " +
        'must read the pixels (the dashboard draws the avatar into a share video); display should keep using ' +
        '`avatarUrl` directly. Takes no URL: only avatars on the app\'s avatar bucket or the Bluesky CDN are ' +
        'served. Responds with the upstream `image/*` type and `Cache-Control: private, no-store`; capped at ' +
        '5 MB. `error.code` is one of `NO_AVATAR`, `AVATAR_UNAVAILABLE`.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.standard)] as const,
    responses: {
        200: {
            description: "The viewer's avatar image.",
            content: { 'image/*': { schema: { type: 'string', format: 'binary' } } },
        },
        401: errorResponse('Not authenticated'),
        404: errorResponse('No avatar, or it is not on a host this route serves from'),
        502: errorResponse('The avatar host failed, sent a non-image, or the image exceeds 5 MB'),
    },
});

app.openapi(getAvatarRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const profile = await loadUserProfile(uid);
    const url = fetchableAvatarUrl(profile?.avatarUrl);
    if (!url) {
        return c.json(errorEnvelope(c, 'No avatar to load', { code: 'NO_AVATAR' }), 404);
    }

    const unavailable = () =>
        c.json(errorEnvelope(c, "Couldn't load the avatar", { code: 'AVATAR_UNAVAILABLE' }), 502);

    let upstream: Response;
    try {
        // `manual`: an allowed host must not be able to bounce this fetch
        // somewhere else (and workerd rejects `error`; see no-fetch-redirect-error).
        upstream = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    } catch {
        return unavailable();
    }
    const contentType = upstream.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
    if (!upstream.ok || !contentType.startsWith('image/') || contentType === 'image/svg+xml') {
        await upstream.body?.cancel();
        return unavailable();
    }
    const declared = Number(upstream.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_AVATAR_BYTES) {
        await upstream.body?.cancel();
        return unavailable();
    }
    const bytes = new Uint8Array(await upstream.arrayBuffer());
    if (bytes.byteLength > MAX_AVATAR_BYTES) return unavailable();

    c.header('Content-Type', contentType);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Cache-Control', 'private, no-store');
    return c.body(bytes, 200);
});

export { app as usersAvatarRoute };
