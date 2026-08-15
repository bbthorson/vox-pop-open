import { describe, it, expect } from 'vitest';
import type { PendingUploadRecord, PendingUploadStore, StagedAudioStore } from './pending-uploads.js';

/**
 * Executable form of the contracts in `pending-uploads.ts`.
 *
 * Not a test file (no `.test.ts`, so vitest won't collect it) — a suite any
 * implementation runs against itself. The Firebase binding does, in
 * `adapters/outbound/firebase/pending-upload-store.test.ts`; a KV or R2 binding
 * in Phase C (`specs/future/cloudflare-migration.md` § 5) adds one line and
 * inherits every expectation below, which is the point of writing them here
 * rather than against Firestore.
 *
 * The expiry cases are the ones that earn this file. A TTL that silently
 * rounds, clamps, or refreshes on read is invisible in production until parked
 * audio outlives its ten minutes — § 5 calls TTL'd collections this migration's
 * quietest failure mode, and "quiet" is exactly what a shared suite fixes.
 */

/** A well-formed row, expiring ten minutes out unless told otherwise. */
export function stagedRow(overrides: Partial<PendingUploadRecord> = {}): PendingUploadRecord {
    return {
        id: 'pend_contract',
        storagePath: 'pending/pend_contract.webm',
        mimeType: 'audio/webm',
        sizeBytes: 4096,
        parentPostId: 'post-1',
        ipHash: 'iphash01',
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        ...overrides,
    };
}

/**
 * @param makeStore Must hand back an **empty** store on every call.
 */
export function describePendingUploadStoreContract(
    name: string,
    makeStore: () => PendingUploadStore | Promise<PendingUploadStore>,
): void {
    describe(`PendingUploadStore contract — ${name}`, () => {
        it('round-trips every field of a row', async () => {
            const store = await makeStore();
            const row = stagedRow();

            await store.put(row);

            expect(await store.get(row.id)).toEqual(row);
        });

        it('returns null for an id it has never seen', async () => {
            const store = await makeStore();

            expect(await store.get('pend_nope')).toBeNull();
        });

        it('preserves the expiry instant to the second — no rounding the window away', async () => {
            const store = await makeStore();
            // 10 minutes, with a stray 123ms to catch a backend that truncates
            // to a coarser unit and a naive equality that would hide it.
            const expiresAt = new Date(Date.now() + 10 * 60 * 1000 + 123);

            await store.put(stagedRow({ expiresAt }));
            const got = await store.get('pend_contract');

            expect(got).not.toBeNull();
            expect(Math.abs(got!.expiresAt.getTime() - expiresAt.getTime())).toBeLessThan(1000);
        });

        it('never resurrects a lapsed row: an already-expired expiry reads back expired, or not at all', async () => {
            const store = await makeStore();
            const expiresAt = new Date(Date.now() - 60 * 1000);

            await store.put(stagedRow({ expiresAt }));
            const got = await store.get('pend_contract');

            // Dropping it early is allowed (a native TTL may have collected it);
            // handing back a *later* expiry than was written is the failure this
            // guards — it would make an expired recording bindable again.
            if (got !== null) {
                expect(got.expiresAt.getTime()).toBeLessThanOrEqual(expiresAt.getTime());
            }
        });

        it('replaces a row on re-put rather than merging with it', async () => {
            const store = await makeStore();
            await store.put(stagedRow({ parentPostId: 'post-1' }));

            await store.put(stagedRow({ parentPostId: 'post-2', sizeBytes: 99 }));

            expect(await store.get('pend_contract')).toMatchObject({
                parentPostId: 'post-2',
                sizeBytes: 99,
            });
        });

        it('deletes a row', async () => {
            const store = await makeStore();
            await store.put(stagedRow());

            await store.delete('pend_contract');

            expect(await store.get('pend_contract')).toBeNull();
        });

        it('treats deleting an absent row as a no-op, not an error', async () => {
            const store = await makeStore();

            await expect(store.delete('pend_never_existed')).resolves.toBeUndefined();
        });

        it('keeps rows independent — deleting one leaves the other', async () => {
            const store = await makeStore();
            await store.put(stagedRow({ id: 'pend_a' }));
            await store.put(stagedRow({ id: 'pend_b' }));

            await store.delete('pend_a');

            expect(await store.get('pend_a')).toBeNull();
            expect(await store.get('pend_b')).not.toBeNull();
        });
    });
}

/**
 * @param makeStore Must hand back an **empty** staging area on every call.
 */
export function describeStagedAudioStoreContract(
    name: string,
    makeStore: () => StagedAudioStore | Promise<StagedAudioStore>,
): void {
    describe(`StagedAudioStore contract — ${name}`, () => {
        const bytes = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x00, 0xff]);

        it('round-trips the bytes exactly', async () => {
            const store = await makeStore();

            await store.save('pending/x.webm', bytes, 'audio/webm');

            expect(await store.read('pending/x.webm')).toEqual(bytes);
        });

        it('keeps objects at different paths apart', async () => {
            const store = await makeStore();
            await store.save('pending/a.webm', new Uint8Array([1]), 'audio/webm');
            await store.save('pending/b.webm', new Uint8Array([2]), 'audio/webm');

            expect(await store.read('pending/a.webm')).toEqual(new Uint8Array([1]));
            expect(await store.read('pending/b.webm')).toEqual(new Uint8Array([2]));
        });

        it('rejects a read of an object that is not there', async () => {
            const store = await makeStore();

            await expect(store.read('pending/missing.webm')).rejects.toThrow();
        });

        it('deletes an object', async () => {
            const store = await makeStore();
            await store.save('pending/x.webm', bytes, 'audio/webm');

            await store.delete('pending/x.webm');

            await expect(store.read('pending/x.webm')).rejects.toThrow();
        });

        it('treats deleting an absent object as a no-op, not an error', async () => {
            const store = await makeStore();

            // `consumePendingUpload` deletes row and object together after a
            // reply binds; a re-run (or a sweep that got there first) must not
            // turn cleanup into an error path.
            await expect(store.delete('pending/never-written.webm')).resolves.toBeUndefined();
        });
    });
}
