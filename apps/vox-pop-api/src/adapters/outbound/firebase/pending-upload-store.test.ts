import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
    describePendingUploadStoreContract,
    describeStagedAudioStoreContract,
    stagedRow,
} from '../../../lib/ports/pending-uploads.contract.js';

/**
 * The Firebase `PendingUploadStore` + `StagedAudioStore` bindings: the shared
 * port contracts, plus the Firestore-specific mapping the contracts can't see.
 *
 * The mapping cases are the load-bearing ones. `resolvePendingUpload` answers
 * every kind of miss with the same friendly 404, which is good for users and
 * means a mapping bug here is invisible from the route — a legacy row that
 * started resolving, or a row with a bad `expiresAt` that read as far-future,
 * would look exactly like normal operation while binding audio it shouldn't.
 *
 * ---------------------------------------------------------------------------
 * In-memory Firestore + Cloud Storage. `Timestamp` round-trips through
 * `toDate`/`fromDate` as the real SDK does, since that conversion is the
 * expiry's only path in and out of storage.
 * ---------------------------------------------------------------------------
 */

type Doc = Record<string, unknown>;

const docs = new Map<string, Doc>();
const objects = new Map<string, { bytes: Uint8Array; contentType?: string }>();
const collectionsTouched: string[] = [];

function timestamp(ms: number) {
    return { toMillis: () => ms, toDate: () => new Date(ms) };
}

const fakeDb = {
    collection: (name: string) => {
        collectionsTouched.push(name);
        return {
            doc: (id: string) => ({
                id,
                get: async () => ({ id, exists: docs.has(id), data: () => docs.get(id) }),
                set: async (data: Doc) => {
                    docs.set(id, data);
                },
                delete: async () => {
                    docs.delete(id);
                },
            }),
        };
    },
};

const fakeStorage = {
    bucket: () => ({
        file: (path: string) => ({
            save: async (buffer: Buffer, opts?: { metadata?: { contentType?: string } }) => {
                objects.set(path, {
                    bytes: new Uint8Array(buffer),
                    contentType: opts?.metadata?.contentType,
                });
            },
            download: async (): Promise<[Buffer]> => {
                const object = objects.get(path);
                if (!object) throw new Error(`No such object: ${path}`);
                return [Buffer.from(object.bytes)];
            },
            delete: async (opts?: { ignoreNotFound?: boolean }) => {
                if (!objects.has(path) && !opts?.ignoreNotFound) {
                    throw new Error(`No such object: ${path}`);
                }
                objects.delete(path);
            },
        }),
    }),
};

vi.mock('../../../lib/firebase-admin.js', () => ({
    getAdminDb: () => fakeDb,
    getAdminStorage: () => fakeStorage,
    getAdmin: () => ({
        firestore: {
            Timestamp: {
                now: () => timestamp(Date.now()),
                fromDate: (d: Date) => timestamp(d.getTime()),
            },
        },
    }),
}));

process.env.LOG_LEVEL = 'silent';

const { firebasePendingUploadStore, firebaseStagedAudioStore } = await import(
    './pending-upload-store.js'
);

function reset() {
    docs.clear();
    objects.clear();
    collectionsTouched.length = 0;
}

describePendingUploadStoreContract('firestore', () => {
    reset();
    return firebasePendingUploadStore;
});

describeStagedAudioStoreContract('cloud storage', () => {
    reset();
    return firebaseStagedAudioStore;
});

describe('firebasePendingUploadStore — Firestore mapping', () => {
    beforeEach(reset);

    it('writes to pending_uploads with expiresAt as a Timestamp for the TTL policy', async () => {
        const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

        await firebasePendingUploadStore.put(stagedRow({ id: 'pend_1', expiresAt }));

        expect(new Set(collectionsTouched)).toEqual(new Set(['pending_uploads']));
        const doc = docs.get('pend_1')!;
        // The field the project's TTL policy is configured on — as a Timestamp,
        // not a Date or an epoch number, or the policy silently collects nothing.
        expect((doc.expiresAt as { toDate: () => Date }).toDate().getTime()).toBe(
            expiresAt.getTime(),
        );
        expect(doc.createdAt).toBeDefined();
    });

    it('reads a LEGACY core-api row as absent (it has no parentPostId)', async () => {
        // Legacy rows scope on `promptId`, a legacy prompt id, and the two id
        // spaces are unrelated — a cross-bind would attach audio to the wrong
        // post. The collection is shared, so this is a live shape, not a
        // hypothetical one.
        docs.set('pend_legacy', {
            id: 'pend_legacy',
            storagePath: 'pending/pend_legacy.webm',
            promptId: 'legacy-prompt-1',
            audioUrl: 'https://storage.googleapis.com/b/pending/pend_legacy.webm',
            expiresAt: timestamp(Date.now() + 60_000),
        });

        expect(await firebasePendingUploadStore.get('pend_legacy')).toBeNull();
    });

    it.each([
        ['missing entirely', undefined],
        ['a plain string', '2026-08-15T12:00:00.000Z'],
        ['an epoch number', 1786800000000],
        ['a Date (not a Timestamp)', new Date()],
        ['an Invalid Date Timestamp', { toDate: () => new Date('nonsense') }],
    ])('reads a row whose expiresAt is %s as absent, never as far-future', async (_label, expiresAt) => {
        // The fail-closed half of the port's expiry contract. Substituting a
        // default here would turn an unbounded bind window into normal-looking
        // behaviour; refusing costs one re-record.
        docs.set('pend_bad', { ...stagedRow({ id: 'pend_bad' }), expiresAt });

        expect(await firebasePendingUploadStore.get('pend_bad')).toBeNull();
    });

    it.each(['storagePath', 'mimeType', 'parentPostId', 'ipHash', 'sizeBytes'])(
        'reads a row missing %s as absent',
        async (field) => {
            const row: Doc = { ...stagedRow({ id: 'pend_partial' }) };
            row.expiresAt = timestamp(Date.now() + 60_000);
            delete row[field];
            docs.set('pend_partial', row);

            expect(await firebasePendingUploadStore.get('pend_partial')).toBeNull();
        },
    );
});

describe('firebaseStagedAudioStore — Cloud Storage mapping', () => {
    beforeEach(reset);

    it('records the content type alongside the bytes', async () => {
        await firebaseStagedAudioStore.save('pending/x.m4a', new Uint8Array([1, 2]), 'audio/mp4');

        expect(objects.get('pending/x.m4a')?.contentType).toBe('audio/mp4');
    });

    it('reads back bytes a Blob can be built from without a cast', async () => {
        await firebaseStagedAudioStore.save('pending/x.webm', new Uint8Array([7, 8, 9]), 'audio/webm');

        const bytes = await firebaseStagedAudioStore.read('pending/x.webm');

        // `resolvePendingEmbed` does exactly this before handing the blob to
        // Antiphony; a Node `Buffer` here would not be a valid `BlobPart`.
        expect(new Blob([bytes], { type: 'audio/webm' }).size).toBe(3);
    });

    it('ignores a missing object on delete rather than throwing', async () => {
        await expect(firebaseStagedAudioStore.delete('pending/gone.webm')).resolves.toBeUndefined();
    });
});
