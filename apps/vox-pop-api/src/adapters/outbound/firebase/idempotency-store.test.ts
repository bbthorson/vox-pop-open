import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
    CONTRACT_POLICY,
    describeIdempotencyStoreContract,
} from '../../../lib/ports/idempotency.contract.js';

/**
 * The Firestore `IdempotencyStore` binding: the shared port contract, plus the
 * Firestore-specific facts the contract can't see — which collection, which doc
 * id, and which fields land in the document.
 *
 * Those storage details are covered on purpose rather than dismissed as
 * implementation: the doc id is `{uid}_{sha256(key)}`, and records written
 * before this store was extracted out of `lib/idempotency.ts` are still live
 * under it. A "harmless" change to the composition would strand every one of
 * them — silently, since a stranded record just reads as a fresh key.
 *
 * ---------------------------------------------------------------------------
 * In-memory Firestore, standing in for the real one:
 *   - `runTransaction` is **serialized**, and writes are buffered until the
 *     callback resolves. Both matter — the contract's concurrency case is only
 *     meaningful against a fake that commits atomically like the real thing.
 *   - `serverTimestamp()` resolves at commit, as Firestore does, so a record's
 *     age is measured from when it was actually written.
 * ---------------------------------------------------------------------------
 */

type Doc = Record<string, unknown>;

const docs = new Map<string, Doc>();
/** Collection names the store touched — asserted below. */
const collectionsTouched: string[] = [];

const SERVER_TIMESTAMP = { __serverTimestamp: true } as const;

function timestamp(ms: number) {
    return { toMillis: () => ms, toDate: () => new Date(ms) };
}

/** Resolve `serverTimestamp()` sentinels the way a commit would. */
function materialize(data: Doc): Doc {
    const out: Doc = {};
    for (const [k, v] of Object.entries(data)) {
        out[k] = v === SERVER_TIMESTAMP ? timestamp(Date.now()) : v;
    }
    return out;
}

function docRef(id: string) {
    return {
        id,
        get: async () => ({ exists: docs.has(id), id, data: () => docs.get(id) }),
        set: async (data: Doc, opts?: { merge?: boolean }) => {
            docs.set(id, opts?.merge ? { ...docs.get(id), ...materialize(data) } : materialize(data));
        },
        delete: async () => {
            docs.delete(id);
        },
    };
}

type Ref = ReturnType<typeof docRef>;

/** Serializes transactions and defers their writes to "commit". */
let txChain: Promise<unknown> = Promise.resolve();

const fakeDb = {
    collection: (name: string) => {
        collectionsTouched.push(name);
        return { doc: (id: string) => docRef(id) };
    },
    runTransaction: <T>(fn: (t: unknown) => Promise<T>): Promise<T> => {
        const run = txChain.then(async () => {
            const writes: Array<() => Promise<void>> = [];
            const t = {
                get: (ref: Ref) => ref.get(),
                set: (ref: Ref, data: Doc, opts?: { merge?: boolean }) => {
                    writes.push(() => ref.set(data, opts));
                },
            };
            const result = await fn(t);
            for (const write of writes) await write();
            return result;
        });
        txChain = run.catch(() => undefined);
        return run;
    },
};

vi.mock('../../../lib/firebase-admin.js', () => ({
    getAdminDb: () => fakeDb,
    getAdmin: () => ({
        firestore: {
            FieldValue: { serverTimestamp: () => SERVER_TIMESTAMP },
            Timestamp: { fromMillis: (ms: number) => timestamp(ms) },
        },
    }),
}));

process.env.LOG_LEVEL = 'silent';

const { firebaseIdempotencyStore } = await import('./idempotency-store.js');

function freshStore() {
    docs.clear();
    collectionsTouched.length = 0;
    txChain = Promise.resolve();
    return firebaseIdempotencyStore;
}

describeIdempotencyStoreContract('firestore', freshStore);

describe('firebaseIdempotencyStore — Firestore layout', () => {
    beforeEach(() => {
        freshStore();
    });

    const key = { uid: 'user-alpha', keyHash: 'f'.repeat(64) };
    const docId = `user-alpha_${'f'.repeat(64)}`;

    it('writes to idempotency_keys under a {uid}_{keyHash} doc id', async () => {
        await firebaseIdempotencyStore.claim(key, CONTRACT_POLICY);

        expect([...docs.keys()]).toEqual([docId]);
        expect(new Set(collectionsTouched)).toEqual(new Set(['idempotency_keys']));
    });

    it('resolves an existing record written under that id — records predating the extraction still work', async () => {
        // Hand-written in the shape `lib/idempotency.ts` used before the store
        // moved behind the port: same id, same fields.
        docs.set(docId, {
            status: 'completed',
            response: { success: true, data: { promptId: 'p-legacy' } },
            createdAt: timestamp(Date.now() - 60_000),
        });

        expect(await firebaseIdempotencyStore.claim(key, CONTRACT_POLICY)).toEqual({
            outcome: 'replay',
            response: { success: true, data: { promptId: 'p-legacy' } },
        });
    });

    it('stamps createdAt and the TTL policy field on a claim', async () => {
        // FROZEN CLOCK, and the assertion below is why.
        //
        // `expiresAt` is computed inside `claim()`; the expected value is
        // recomputed here afterwards. Against a live clock those two agree only
        // when both `Date.now()` calls land in the same millisecond — a coin
        // flip, measured at 5 failures in 15 local runs, always off by exactly
        // 1ms. It is the assertion that is wrong, not the store.
        //
        // Freezing keeps the assertion EXACT rather than widening it to a
        // tolerance window: the point of the test is that expiry is precisely
        // `now + ttlMs`, and a `toBeCloseTo` would stop checking that.
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-08-15T12:00:00.000Z'));

        try {
            await firebaseIdempotencyStore.claim(key, CONTRACT_POLICY);

            const doc = docs.get(docId)!;
            expect(doc.status).toBe('processing');
            // `expiresAt` is what Firestore's TTL policy collects on. It is not
            // what the claim reads — that's `createdAt` — but dropping it would
            // leave the collection to grow without bound.
            expect((doc.expiresAt as { toMillis: () => number }).toMillis()).toBe(
                Date.now() + CONTRACT_POLICY.ttlMs,
            );
            expect(doc.createdAt).toBeDefined();
        } finally {
            // Restore even if the assertions throw — a leaked fake clock would
            // silently change every test that runs after this one in the file.
            vi.useRealTimers();
        }
    });

    it('merges on complete, keeping the claim timestamp the TTL is measured from', async () => {
        await firebaseIdempotencyStore.claim(key, CONTRACT_POLICY);
        const claimedAt = (docs.get(docId)!.createdAt as { toMillis: () => number }).toMillis();

        await firebaseIdempotencyStore.complete(key, { success: true }, CONTRACT_POLICY);

        const doc = docs.get(docId)!;
        expect(doc.status).toBe('completed');
        expect((doc.createdAt as { toMillis: () => number }).toMillis()).toBe(claimedAt);
        expect(doc.completedAt).toBeDefined();
    });

    it('refuses rather than reclaims when a record has no readable createdAt', async () => {
        // A `serverTimestamp()` sentinel reads back unresolved inside the very
        // transaction that wrote it. Undatable must mean "just written", not
        // "ancient" — the opposite reading would hand the key to a second
        // caller while the first is still working.
        docs.set(docId, { status: 'processing' });

        expect(await firebaseIdempotencyStore.claim(key, CONTRACT_POLICY)).toEqual({
            outcome: 'in-progress',
        });
    });

    it('deletes the document on release', async () => {
        await firebaseIdempotencyStore.claim(key, CONTRACT_POLICY);

        await firebaseIdempotencyStore.release(key);

        expect(docs.has(docId)).toBe(false);
    });
});
