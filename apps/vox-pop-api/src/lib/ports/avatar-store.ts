/**
 * Port for stored profile avatars.
 *
 * This port exists because its absence was a bug. `users-avatar.ts` reached
 * straight past the adapter layer into `getAdminStorage().bucket()`, which is
 * why the Phase C audit of "what still touches Firebase" missed it entirely:
 * the audit enumerated `adapters/outbound/`, and this write was in an inbound
 * REST handler. `specs/future/cloudflare-migration.md` § 8.3 documents the
 * blind spot; this interface closes it.
 *
 * ## Why `publicUrl` belongs here and not at the caller
 *
 * Because the URL is **persisted**, and only the store knows where its objects
 * are reachable from. The handler returns the URL, the client passes it back on
 * `PATCH /users/me`, and it lands in `users.avatar_url` — so the shape of this
 * string is a schema decision with a migration attached, not a formatting
 * detail. Keeping it beside `save` means one implementation owns both halves
 * and they cannot drift.
 *
 * That coupling is also the reason this is the expensive store to move. The
 * blobs in § 8.1–8.2 are addressed by key, so a copy under the same name is
 * invisible to everything above them. An avatar is addressed by a stored
 * absolute URL, so changing where the bytes live rewrites rows.
 *
 * ## Avatars are public, and that is deliberate
 *
 * They are rendered as a plain `<img src>` with no credentials, so there is no
 * signed URL, no download token, and no expiry to manage. An implementation
 * must serve them world-readable — which is a *different* backend configuration
 * from the presigned path the audio blobs use, and is the piece that decides
 * the URL shape.
 */
export interface AvatarStore {
    /**
     * Write an avatar at `key` and make it world-readable.
     *
     * `key` is derived from the viewer's uid by the caller and is never client
     * input — see `users-avatar.ts` for why that is the whole of the
     * authorization story on this path.
     */
    save(key: string, bytes: Uint8Array<ArrayBuffer>, mimeType: string): Promise<void>;

    /**
     * The public URL for a key that `save` has stored.
     *
     * Pure — no I/O, no existence check. Callers persist the result, so it must
     * be stable for a given key across restarts and deploys.
     */
    publicUrl(key: string): string;

    /**
     * Delete every avatar stored under `prefix` and return how many went.
     * Account erasure (`lib/account-erasure.ts`) passes `avatars/{uid}_`, the
     * prefix every avatar a user has uploaded is stored under, so the old ones
     * a later upload replaced go too. Idempotent: an empty prefix deletes
     * nothing and returns 0.
     */
    deleteByPrefix(prefix: string): Promise<number>;
}
