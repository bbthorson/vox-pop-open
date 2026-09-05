import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';
import {
    describePendingUploadStoreContract,
    stagedRow,
} from '../../../lib/ports/pending-uploads.contract.js';

/**
 * The Postgres `PendingUploadStore` binding: the shared port contract, plus the
 * mapping the contract cannot see.
 *
 * Only the **row** binding. `StagedAudioStore` — the parked bytes — stays on
 * Cloud Storage until the R2 move, which is a data migration rather than an
 * adapter swap (§ 8.3). That is why the port is two interfaces.
 *
 * The mapping cases are the load-bearing ones, for the same reason they were on
 * the Firestore side: `resolvePendingUpload` answers every kind of miss with
 * one friendly 404, so a mapping bug here is invisible from the route. A row
 * that read back with a far-future expiry would look exactly like normal
 * operation while binding audio it should have refused.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const { postgresPendingUploadStore: store, deleteExpiredPendingUploads } = await import(
    './pending-upload-store.js'
);

afterAll(() => harness.close());

describePendingUploadStoreContract('postgres', async () => {
    await harness.reset();
    return store;
});

describe('the Postgres row mapping, beyond the contract', () => {
    beforeEach(() => harness.reset());

    /**
     * `size_bytes` is `bigint`, and both `pg` and the Neon driver hand those
     * back as **strings** rather than numbers so a value past 2^53 is not
     * silently truncated.
     *
     * This is the one place the Firestore binding's check could not be copied
     * across: it asserted `typeof sizeBytes !== 'number'` and treated anything
     * else as unmappable, which here would have rejected every single row —
     * every staged recording reading back as "vanished", with a friendly 404
     * and nothing in the logs to say why.
     */
    it('reads size_bytes back as a number despite bigint arriving as a string', async () => {
        await store.put(stagedRow({ id: 'p-1', sizeBytes: 123456 }));

        const got = await store.get('p-1');
        expect(got?.sizeBytes).toBe(123456);
        expect(typeof got?.sizeBytes).toBe('number');
    });

    it('does not filter lapsed rows — the caller enforces expiry', async () => {
        // The port is explicit: `get` does not enforce expiry, because
        // `resolvePendingUpload` needs to tell "expired" from "never existed".
        // A store that hid lapsed rows would collapse the two.
        await store.put(stagedRow({ id: 'p-old', expiresAt: new Date(Date.now() - 60_000) }));

        expect(await store.get('p-old')).not.toBeNull();
    });

    it('reads a row with an unmappable column as absent rather than guessing', async () => {
        // Fail closed. Inventing an expiry is the one mistake the port's
        // contract names outright — it turns an expired recording into a
        // bindable one, which is unbounded rather than merely wrong.
        await harness.db.query(
            `INSERT INTO pending_uploads
                 (id, storage_path, mime_type, size_bytes, parent_post_id, ip_hash, expires_at)
             VALUES ('p-bad', '', 'audio/webm', 10, 'post-1', 'hash', now() + interval '10 minutes')`,
        );

        expect(await store.get('p-bad')).toBeNull();
    });

    it('replaces a row on re-put rather than raising', async () => {
        await store.put(stagedRow({ id: 'p-1', parentPostId: 'post-a' }));
        await store.put(stagedRow({ id: 'p-1', parentPostId: 'post-b' }));

        expect((await store.get('p-1'))?.parentPostId).toBe('post-b');
    });
});

describe('deleteExpiredPendingUploads', () => {
    beforeEach(() => harness.reset());

    it('collects only what is past expires_at, and hands back its storage path', async () => {
        await store.put(
            stagedRow({
                id: 'p-dead',
                storagePath: 'pending/p-dead.webm',
                expiresAt: new Date(Date.now() - 60_000),
            }),
        );
        await store.put(
            stagedRow({
                id: 'p-live',
                storagePath: 'pending/p-live.webm',
                expiresAt: new Date(Date.now() + 600_000),
            }),
        );

        // The path, not a count. This store cannot reach the blob store, so
        // returning the paths is how the sweep gets to delete the bytes — and
        // without that, a pending upload nobody bound lost its row and kept its
        // object forever.
        expect(await deleteExpiredPendingUploads()).toEqual(['pending/p-dead.webm']);

        expect(await store.get('p-dead')).toBeNull();
        expect(await store.get('p-live')).not.toBeNull();
    });
});
