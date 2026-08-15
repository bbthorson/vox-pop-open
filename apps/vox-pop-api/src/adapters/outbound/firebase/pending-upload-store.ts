import { getAdmin, getAdminDb, getAdminStorage } from '../../../lib/firebase-admin.js';
import { logger } from '../../../lib/logger.js';
import type {
    PendingUploadRecord,
    PendingUploadStore,
    StagedAudioStore,
} from '../../../lib/ports/pending-uploads.js';

/**
 * Firebase-wired `PendingUploadStore` + `StagedAudioStore` bindings.
 *
 * Storage paths: the row is `pending_uploads/{pendingId}`; the bytes are a
 * Cloud Storage object at whatever key the caller mints (`pending/{id}.{ext}`
 * today). This is the BFF's **only** use of Firebase Storage.
 *
 * Extracted from `lib/pending-uploads.ts` unchanged — same collection, same
 * field names, same fail-closed reads — so the rows this writes are the rows
 * that module has always written. See `lib/ports/pending-uploads.ts` for the
 * contract, and `specs/future/cloudflare-migration.md` § 5 for where this is
 * expected to go (KV for the row, R2 for the bytes).
 */

const COLLECTION = 'pending_uploads';

function rowRef(id: string) {
    return getAdminDb().collection(COLLECTION).doc(id);
}

function stagedObject(path: string) {
    return getAdminStorage().bucket().file(path);
}

/** Firestore hands back `Timestamp`s; the port speaks `Date`. */
function toDate(value: unknown): Date | null {
    if (typeof (value as { toDate?: unknown } | undefined)?.toDate !== 'function') return null;
    const date = (value as { toDate: () => Date }).toDate();
    return Number.isNaN(date.getTime()) ? null : date;
}

function isNonEmptyString(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0;
}

/**
 * Map a stored document to the port's record, or `null` if it isn't one.
 *
 * Fail-closed by design, and the reason `resolvePendingUpload` can return a
 * friendly 404 for every kind of miss. Two shapes reach this legitimately:
 *
 *   - **A legacy core-api row.** It scopes on `promptId` (a legacy prompt id)
 *     rather than `parentPostId` (an Antiphony post id), so it has no
 *     `parentPostId` at all and reads as absent here. The id spaces differ; a
 *     cross-bind would attach audio to the wrong thing.
 *   - **A row with no usable `expiresAt`.** Unexpired cannot be *shown*, so it
 *     is not assumed — inventing an expiry is the one mistake the port's
 *     contract names outright.
 */
function toRecord(id: string, data: FirebaseFirestore.DocumentData | undefined): PendingUploadRecord | null {
    if (!data) return null;

    const expiresAt = toDate(data.expiresAt);
    if (!expiresAt) return null;

    const { storagePath, mimeType, parentPostId, ipHash, sizeBytes } = data;
    if (
        !isNonEmptyString(storagePath) ||
        !isNonEmptyString(mimeType) ||
        !isNonEmptyString(parentPostId) ||
        !isNonEmptyString(ipHash) ||
        typeof sizeBytes !== 'number'
    ) {
        // Reached only by a legacy or hand-edited row — this module writes all
        // five together. Logged rather than swallowed: a present-but-unmappable
        // row 404s identically to a missing one, which is hard to tell apart
        // when debugging a "my recording vanished" report.
        logger.warn({ pendingId: id }, '[pending-upload-store] row is not a bindable BFF row — treating as absent');
        return null;
    }

    return { id, storagePath, mimeType, sizeBytes, parentPostId, ipHash, expiresAt };
}

export const firebasePendingUploadStore: PendingUploadStore = {
    async put(record: PendingUploadRecord): Promise<void> {
        await rowRef(record.id).set({
            id: record.id,
            storagePath: record.storagePath,
            mimeType: record.mimeType,
            sizeBytes: record.sizeBytes,
            parentPostId: record.parentPostId,
            ipHash: record.ipHash,
            createdAt: getAdmin().firestore.Timestamp.now(),
            // The field the project's TTL policy is configured on. Firestore
            // deletes lazily (hours, not seconds), which is exactly why the
            // caller re-checks the expiry on read.
            expiresAt: getAdmin().firestore.Timestamp.fromDate(record.expiresAt),
        });
    },

    async get(id: string): Promise<PendingUploadRecord | null> {
        const snap = await rowRef(id).get();
        if (!snap.exists) return null;
        return toRecord(snap.id, snap.data());
    },

    async delete(id: string): Promise<void> {
        await rowRef(id).delete();
    },
};

export const firebaseStagedAudioStore: StagedAudioStore = {
    async save(path: string, bytes: Uint8Array, mimeType: string): Promise<void> {
        await stagedObject(path).save(Buffer.from(bytes), { metadata: { contentType: mimeType } });
    },

    async read(path: string): Promise<Uint8Array<ArrayBuffer>> {
        const [buffer] = await stagedObject(path).download();
        // Node's `Buffer` types as `Buffer<ArrayBufferLike>`, which is not
        // assignable to `BlobPart` downstream — hand back a plain view so the
        // caller never needs a cast to build its `Blob`.
        return new Uint8Array(buffer);
    },

    async delete(path: string): Promise<void> {
        await stagedObject(path).delete({ ignoreNotFound: true });
    },
};
