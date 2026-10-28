import type { AvatarStore } from '../../../lib/ports/avatar-store.js';

/**
 * In-process `AvatarStore` for local development, paired with the dev-only
 * serving route in `adapters/inbound/rest/dev-avatars.ts`.
 *
 * Unlike the staged-audio equivalent, this one has to hand back a URL that a
 * browser can actually load — an avatar is *rendered*, not just round-tripped —
 * so an object store alone is not enough. The pair is: this map holds the
 * bytes, and that route serves them from it.
 *
 * Its whole reason for existing is that `dev:stack` should not require a
 * Cloudflare R2 API token to exercise a profile-photo upload. Before the R2
 * move, this path was served by the Firebase Storage emulator; after it, with
 * no fallback, the only options for a dev are real credentials or a broken
 * screen.
 *
 * ## Why the URL it returns is safe to persist locally, and only locally
 *
 * The URL is absolute and points at the local BFF, so it survives the
 * round-trip through `PATCH /users/me` into a dev database exactly as a real
 * one would. It stops resolving when the process restarts — which is correct
 * for a dev fixture and catastrophic in production, and is why
 * `selectAvatarStore` in `lib/ports/bindings.ts` refuses to choose this outside
 * development.
 */

/** Shared with the serving route. Module-scoped, so both halves see one map. */
const objects = new Map<string, { bytes: Uint8Array<ArrayBuffer>; mimeType: string }>();

/** Read side, for `dev-avatars.ts`. Returns undefined for an unknown key. */
export function readMemoryAvatar(key: string): { bytes: Uint8Array<ArrayBuffer>; mimeType: string } | undefined {
    return objects.get(key);
}

/**
 * Where the dev route is mounted. Kept next to the store rather than at either
 * caller, because the URL this store mints and the path that route claims are
 * the same fact and must not drift.
 */
export const DEV_AVATAR_PATH = '/api/v1/dev-avatars';

export function createMemoryAvatarStore(): AvatarStore {
    return {
        async save(key, bytes, mimeType) {
            // Copy: the caller's view is built from a request body that is free
            // to be reused once the handler returns.
            objects.set(key, { bytes: new Uint8Array(bytes), mimeType });
        },

        async deleteByPrefix(prefix) {
            let deleted = 0;
            // Deleting the entry being visited is safe during Map iteration.
            for (const key of objects.keys()) {
                if (key.startsWith(prefix) && objects.delete(key)) deleted++;
            }
            return deleted;
        },

        publicUrl(key) {
            // Absolute, because the value is persisted and later rendered from
            // a different origin (apps/web on :3000, the BFF on :8091). A
            // relative URL would resolve against the page and 404.
            const base = (process.env.VOXPOP_PUBLIC_BASE_URL || 'http://localhost:8091').replace(/\/+$/, '');
            const encoded = key.split('/').map(encodeURIComponent).join('/');
            return `${base}${DEV_AVATAR_PATH}/${encoded}`;
        },
    };
}
