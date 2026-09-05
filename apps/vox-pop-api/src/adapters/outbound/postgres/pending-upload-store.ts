import { getSql } from '../../../lib/neon.js';
import { logger } from '../../../lib/logger.js';
import type { PendingUploadRecord, PendingUploadStore } from '../../../lib/ports/pending-uploads.js';

/**
 * Postgres-wired `PendingUploadStore` — the row half of
 * `adapters/outbound/firebase/pending-upload-store.ts`.
 *
 * **Only the row.** `StagedAudioStore` — the parked bytes — stays on Cloud
 * Storage for now and moves to R2 with the avatars, which is a data migration
 * rather than an adapter swap (`specs/future/cloudflare-migration.md` § 8.3).
 * The port splits them for exactly this reason: two backends today, two
 * decisions, two dates.
 *
 * ## The fail-closed read survives the move, and is not redundant
 *
 * `expires_at` is `NOT NULL` in `0006`, so this store cannot itself write a row
 * whose expiry is missing — which is most of what `toRecord` was defending
 * against in Firestore. The defence is kept anyway, and the port explains why:
 * *a record whose expiry cannot be recovered must read as absent*, because
 * inventing one turns an expired recording into a bindable one. A restored
 * backup, a hand-edited row, or a column that a future migration widens are all
 * ways for an unmappable row to arrive at a reader that has stopped checking.
 *
 * The legacy shape that motivated the original check cannot appear here: a
 * core-api row scoped on `promptId` instead of `parentPostId` has no counterpart
 * in this table, and was never copied into it. There is no backfill — see
 * `scripts/backfill-phase4.ts`'s absence, and the note in `0006`.
 */

interface PendingUploadRow {
    id: string;
    storage_path: string;
    mime_type: string;
    /** `bigint` arrives as a string from both drivers. See `toRecord`. */
    size_bytes: string | number;
    parent_post_id: string;
    ip_hash: string;
    expires_at: Date;
}

function isNonEmptyString(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0;
}

/**
 * Map a row to the port's record, or `null` if it isn't one.
 *
 * `size_bytes` is the one column needing care: it is `bigint`, and both `pg`
 * and the Neon driver hand those back as **strings** rather than numbers, to
 * avoid silently truncating past 2^53. An audio upload is nowhere near that, so
 * `Number()` is safe — but `typeof sizeBytes !== 'number'` (the Firestore
 * binding's check, copied straight across) would have rejected every single row.
 */
function toRecord(row: PendingUploadRow): PendingUploadRecord | null {
    const expiresAt = row.expires_at;
    if (!(expiresAt instanceof Date) || Number.isNaN(expiresAt.getTime())) return null;

    const sizeBytes = Number(row.size_bytes);
    if (
        !isNonEmptyString(row.storage_path) ||
        !isNonEmptyString(row.mime_type) ||
        !isNonEmptyString(row.parent_post_id) ||
        !isNonEmptyString(row.ip_hash) ||
        !Number.isFinite(sizeBytes)
    ) {
        // Logged rather than swallowed: a present-but-unmappable row 404s
        // identically to a missing one, which is hard to tell apart when
        // debugging a "my recording vanished" report.
        logger.warn(
            { pendingId: row.id },
            '[pg/pending-upload-store] row is not a bindable BFF row — treating as absent',
        );
        return null;
    }

    return {
        id: row.id,
        storagePath: row.storage_path,
        mimeType: row.mime_type,
        sizeBytes,
        parentPostId: row.parent_post_id,
        ipHash: row.ip_hash,
        expiresAt,
    };
}

export const postgresPendingUploadStore: PendingUploadStore = {
    async put(record: PendingUploadRecord): Promise<void> {
        // Upsert, because the port says `put` replaces any row with the same
        // id. Nothing re-stages an id today — there is no update path — but the
        // contract permits it and a plain INSERT would raise instead.
        await getSql()`
            INSERT INTO pending_uploads
                (id, storage_path, mime_type, size_bytes, parent_post_id, ip_hash, expires_at)
            VALUES (${record.id}, ${record.storagePath}, ${record.mimeType}, ${record.sizeBytes},
                    ${record.parentPostId}, ${record.ipHash}, ${record.expiresAt})
            ON CONFLICT (id) DO UPDATE SET
                storage_path   = EXCLUDED.storage_path,
                mime_type      = EXCLUDED.mime_type,
                size_bytes     = EXCLUDED.size_bytes,
                parent_post_id = EXCLUDED.parent_post_id,
                ip_hash        = EXCLUDED.ip_hash,
                expires_at     = EXCLUDED.expires_at
        `;
    },

    async get(id: string): Promise<PendingUploadRecord | null> {
        // Does NOT filter on `expires_at`. The port is explicit that the caller
        // enforces expiry — `resolvePendingUpload` compares the clock and gives
        // a friendly 404 — and a store that hid lapsed rows would make the two
        // failure modes indistinguishable to it.
        const rows = (await getSql()`
            SELECT id, storage_path, mime_type, size_bytes, parent_post_id, ip_hash, expires_at
            FROM pending_uploads WHERE id = ${id}
        `) as PendingUploadRow[];
        return rows[0] ? toRecord(rows[0]) : null;
    },

    async delete(id: string): Promise<void> {
        await getSql()`DELETE FROM pending_uploads WHERE id = ${id}`;
    },
};

/**
 * Garbage collection for `lib/ttl-sweep.ts`.
 *
 * **Returns the storage paths it deleted rows for**, which is the whole point
 * of the signature. This store cannot reach the blob store — the two have
 * separate lifecycles and wiring one into the other here would put an HTTP
 * call inside a Postgres adapter — so it hands the caller the paths and the
 * sweep deletes the objects. Before that, a pending upload that was never
 * bound lost its row and kept its bytes, forever: a leak that predates the
 * port (Firestore's TTL policy had the same blind spot) and grew with every
 * abandoned recording.
 *
 * The bucket's own lifecycle rule on `pending/` is the backstop — see
 * `docs/system-api.md` § R2 lifecycle. It covers the objects this misses:
 * anything staged whose row never existed, and everything already orphaned.
 */
export async function deleteExpiredPendingUploads(): Promise<string[]> {
    const rows = (await getSql()`
        DELETE FROM pending_uploads WHERE expires_at < now() RETURNING storage_path
    `) as { storage_path: string }[];
    return rows.map((r) => r.storage_path).filter((p): p is string => typeof p === 'string');
}
