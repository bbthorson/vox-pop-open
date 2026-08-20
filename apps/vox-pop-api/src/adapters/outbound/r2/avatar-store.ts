import { getR2Client, r2ObjectUrl } from '../../../lib/r2.js';
import type { AvatarStore } from '../../../lib/ports/avatar-store.js';

/**
 * R2-wired `AvatarStore`.
 *
 * Replaces the direct `getAdminStorage().bucket()` write in
 * `adapters/inbound/rest/users-avatar.ts` — the BFF's second blob store, and
 * the one `specs/future/cloudflare-migration.md` § 8.3 calls "the one that is
 * not a copy", because its URLs are persisted into `users.avatar_url`.
 *
 * ## Two different origins, and they are not interchangeable
 *
 * Writes go to the **S3 API** endpoint (`<account>.r2.cloudflarestorage.com`),
 * which is authenticated and not publicly readable. Reads go to the bucket's
 * **public custom domain**, which is what a browser can actually fetch with no
 * credentials. `publicUrl` therefore does not derive from the write URL; it is
 * built from `AVATAR_PUBLIC_BASE_URL`, and getting that wrong produces rows
 * that validate, persist, and render nothing.
 *
 * That variable is required rather than defaulted. A default would be a
 * plausible-looking origin baked into every row written before anyone noticed
 * it was wrong — and unlike a bad key, a bad host is only visible by looking at
 * the images (§ 8.3's first trap: `avatarUrl` is a nullable URL, so a row
 * pointing at a dead host still passes Zod and nothing errors).
 */

function bucket(): string {
    return process.env.R2_AVATARS_BUCKET || 'vox-pop-avatars';
}

/**
 * The public origin the bucket is served from — an R2 custom domain.
 *
 * Required, and validated for shape. See the note above on why there is no
 * default: this string is written into persisted rows, so a wrong value is a
 * data migration rather than a config fix.
 */
function publicBase(): string {
    const raw = process.env.AVATAR_PUBLIC_BASE_URL;
    if (!raw) {
        throw new Error(
            'AVATAR_PUBLIC_BASE_URL is not set. It is the public R2 custom domain avatars are ' +
                'served from, and it is persisted into users.avatar_url — see lib/ports/avatar-store.ts.',
        );
    }
    if (!raw.startsWith('https://')) {
        throw new Error(`AVATAR_PUBLIC_BASE_URL must be an https:// origin, got: ${raw}`);
    }
    return raw.replace(/\/+$/, '');
}

export const r2AvatarStore: AvatarStore = {
    async save(key: string, bytes: Uint8Array<ArrayBuffer>, mimeType: string): Promise<void> {
        // Read the public base BEFORE writing. The caller needs a URL for the
        // object it is about to store, and a write that succeeds while the URL
        // cannot be built leaves an orphan in the bucket and a 500 for the user.
        publicBase();

        const client = getR2Client();
        const response = await client.fetch(r2ObjectUrl(bucket(), key), {
            method: 'PUT',
            body: bytes,
            headers: {
                'content-type': mimeType,
                // Keys carry a timestamp and are never rewritten, so the object
                // at a given key is immutable. Say so — otherwise every avatar
                // render is a revalidation against R2 for a byte sequence that
                // cannot have changed.
                'cache-control': 'public, max-age=31536000, immutable',
            },
        });

        if (!response.ok) {
            const body = await response.text().catch(() => '');
            throw new Error(
                `[r2] avatar write failed for ${key} — ${response.status} ${response.statusText}` +
                    (body ? `: ${body.slice(0, 512)}` : ''),
            );
        }
    },

    publicUrl(key: string): string {
        // Segment-wise encoding, same rule as `r2ObjectUrl`: encoding the whole
        // key would escape the separators and name a different object.
        const encoded = key.split('/').map(encodeURIComponent).join('/');
        return `${publicBase()}/${encoded}`;
    },
};
