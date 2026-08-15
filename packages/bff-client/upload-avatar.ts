/**
 * Avatar upload for the browser — through the BFF's `POST /users/me/avatar`.
 *
 * Replaces a direct `firebase/storage` `uploadBytes` + `getDownloadURL` pair in
 * `ProfileSettings.tsx`. That write satisfied a `storage.rules` clause keyed on
 * `request.auth.uid`, which meant it needed a live Firebase auth *session* in
 * the browser — the last thing (besides FCM) holding the Firebase client SDK in
 * apps/web's profile path. The BFF writes with Admin credentials and scopes the
 * object key to the verified viewer instead.
 *
 * Shaped after `uploadAudioViaBff`: same `raw` escape hatch, because FormData
 * must not be JSON-stringified by the client's normal verbs.
 */

/** Mirrors the route's gate, so the user gets a message before spending the upload. */
const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

export async function uploadAvatarViaBff(
    file: File,
    raw: (path: string, init?: RequestInit) => Promise<Response>,
): Promise<string> {
    if (file.size > MAX_AVATAR_BYTES) {
        throw new Error('Image too large. Maximum size is 5MB.');
    }

    const formData = new FormData();
    formData.append('file', file, file.name);

    const res = await raw('/users/me/avatar', { method: 'POST', body: formData });

    const body = (await res.json().catch(() => null)) as
        | { success?: boolean; data?: { avatarUrl?: string }; error?: { message?: string } }
        | null;

    if (!res.ok || !body?.data?.avatarUrl) {
        throw new Error(body?.error?.message || `Avatar upload failed (${res.status})`);
    }

    return body.data.avatarUrl;
}
