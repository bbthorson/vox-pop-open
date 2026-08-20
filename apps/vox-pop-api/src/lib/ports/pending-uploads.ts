/**
 * Ports for the anonymous pending-upload holding area.
 *
 * `lib/pending-uploads.ts` owns the *policy* — what may bind to what, and for
 * how long. These two interfaces are the *storage* it needs to enact it, named
 * so the storage can change without the policy moving:
 *
 *   - `PendingUploadStore` — the TTL'd row (`pending_uploads` in Firestore).
 *   - `StagedAudioStore` — the parked bytes (the BFF's only use of Firebase
 *     Storage).
 *
 * They are two ports because they are two backends today and two decisions
 * tomorrow: `specs/future/cloudflare-migration.md` § 5 names Workers KV as the
 * likely home for the row (native per-key expiry, which deletes the TTL sweep
 * rather than reimplementing it) and R2 for the bytes. Nothing about that swap
 * should reach the caller.
 *
 * ## The expiry contract — read this before writing an implementation
 *
 * The TTL is the part most likely to break quietly (§ 5 calls TTL'd collections
 * this migration's quietest failure mode), so the division of labour is
 * explicit:
 *
 *   - **The caller enforces expiry.** `resolvePendingUpload` compares
 *     `expiresAt` against the clock on every read and refuses a lapsed row.
 *     That check is policy, it is storage-independent, and it stays there. An
 *     implementation on a backend with no TTL of its own is therefore still
 *     *correct*, merely untidy — it accumulates rows a sweep must collect.
 *   - **The store may expire early, never late.** Dropping a row at or after
 *     `expiresAt` (a KV TTL, a Firestore TTL policy, a cron `DELETE`) is
 *     always allowed: the caller would have refused it anyway.
 *   - **A record whose expiry cannot be recovered must read as absent.** Never
 *     substitute a default, and never return `expiresAt` the store had to
 *     invent — a far-future guess turns an expired recording into a bindable
 *     one. `get` returning `null` costs a user one re-record; a fabricated
 *     expiry is an unbounded bind window. Fail closed.
 */

/**
 * A parked recording. Written once at stage time, read once at bind time,
 * deleted immediately after — there is no update path.
 */
export interface PendingUploadRecord {
    id: string;
    /** Key of the parked bytes in the `StagedAudioStore`. */
    storagePath: string;
    mimeType: string;
    sizeBytes: number;
    /** The Antiphony post the reply will hang off. Rebinding elsewhere is refused. */
    parentPostId: string;
    /** Truncated SHA-256 of the client IP — abuse forensics, no raw addresses. */
    ipHash: string;
    /** Absolute expiry. See the expiry contract above. */
    expiresAt: Date;
}

export interface PendingUploadStore {
    /**
     * Persist a row, replacing any row with the same id. `expiresAt` must
     * survive the round-trip through `get` closely enough to compare against
     * the clock — sub-second precision is not required, silently rounding a
     * ten-minute window to zero or to an hour is not acceptable.
     */
    put(record: PendingUploadRecord): Promise<void>;

    /**
     * One row by id, or `null` if it is absent, already expired by the backend,
     * or stored in a shape this implementation cannot map (see fail-closed
     * above). Does not enforce expiry — the caller does.
     */
    get(id: string): Promise<PendingUploadRecord | null>;

    /** Drop a row. Idempotent: deleting an absent id is a no-op, not an error. */
    delete(id: string): Promise<void>;
}

/**
 * The staging area for the bytes themselves. Deliberately narrow: the BFF
 * writes an object, reads it back once, and deletes it. Nothing is ever served
 * from here — canonical audio lives in Antiphony's content-addressed bucket, so
 * this port has no notion of a URL, a signed URL, or public access.
 */
export interface StagedAudioStore {
    /**
     * Write bytes at `path`, recording `mimeType` if the backend can.
     *
     * `ArrayBuffer` is spelled out for the same reason it is on `read` below,
     * one layer further out: a bare `Uint8Array` defaults to `ArrayBufferLike`,
     * i.e. possibly *shared*, and a shared buffer is not a valid `BodyInit`. An
     * HTTP-backed implementation cannot hand one to `fetch`. The only producer
     * is `new Uint8Array(await file.arrayBuffer())`, which is already this type,
     * so requiring it costs nothing and keeps the cast out of the adapter.
     */
    save(path: string, bytes: Uint8Array<ArrayBuffer>, mimeType: string): Promise<void>;

    /**
     * Read the bytes back. Rejects if the object is missing or unreadable.
     *
     * The `ArrayBuffer` type argument is spelled out because the caller hands
     * the result straight to `new Blob([…])`, and a bare `Uint8Array` (which
     * defaults to `ArrayBufferLike`, i.e. possibly *shared*) is not a
     * `BlobPart`. Requiring the narrower type here keeps the cast out of the
     * caller — a backing `SharedArrayBuffer` is not something any
     * implementation of this port has reason to hand back.
     */
    read(path: string): Promise<Uint8Array<ArrayBuffer>>;

    /** Delete the object. Idempotent — a missing object is not an error. */
    delete(path: string): Promise<void>;
}
