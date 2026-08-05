import { describe, it, expect, vi, beforeEach } from 'vitest';
import { FieldValue } from 'firebase-admin/firestore';

/**
 * Unit tests for the `enrichments/replies/items/{postId}` binding (Stream 4 F4).
 * Mocks `firebase-admin` with a small in-memory fake covering the batched
 * `db.getAll(...refs)` read, a single `.get()`, and the merge `.set()` writer —
 * mirrors `prompt-app-state.test.ts`'s firebase-admin mocking style, plus the
 * nested `enrichments/replies/items` collection path.
 */

const docs: Record<string, Record<string, unknown> | undefined> = {};
const setSpy = vi.fn();

function snapshot(id: string) {
    return { id, exists: id in docs, data: () => docs[id] };
}

const getAllSpy = vi.fn(async (...refs: { id: string }[]) => refs.map((ref) => snapshot(ref.id)));

const itemsCollection = {
    doc: (id: string) => ({ id, set: setSpy, get: async () => snapshot(id) }),
};

vi.mock('../../../lib/firebase-admin.js', () => ({
    getAdminDb: () => ({
        collection: (name: string) => {
            if (name !== 'enrichments') throw new Error(`unexpected collection ${name}`);
            return {
                doc: (docId: string) => {
                    if (docId !== 'replies') throw new Error(`unexpected doc ${docId}`);
                    return {
                        collection: (sub: string) => {
                            if (sub !== 'items') throw new Error(`unexpected subcollection ${sub}`);
                            return itemsCollection;
                        },
                    };
                },
            };
        },
        getAll: getAllSpy,
    }),
}));

process.env.LOG_LEVEL = 'silent';

const { firebaseReplyAppEnrichmentDependencies: deps } = await import('./reply-app-enrichment-firebase.js');

beforeEach(() => {
    vi.clearAllMocks();
    for (const k of Object.keys(docs)) delete docs[k];
    getAllSpy.mockImplementation(async (...refs: { id: string }[]) => refs.map((ref) => snapshot(ref.id)));
});

describe('getEnrichments (batched)', () => {
    it('returns an empty map without hitting Firestore for empty input', async () => {
        const result = await deps.getEnrichments([]);
        expect(result.size).toBe(0);
        expect(getAllSpy).not.toHaveBeenCalled();
    });

    it('batches across ids in one getAll, injecting id from the doc id, and skips missing docs', async () => {
        docs['r1'] = { sentiment: 'Positive', notes: 'great' };
        docs['r2'] = { status: 'archived' };

        const result = await deps.getEnrichments(['r1', 'r2', 'r3-missing']);

        expect(getAllSpy).toHaveBeenCalledTimes(1);
        expect(result.get('r1')).toEqual({ id: 'r1', sentiment: 'Positive', notes: 'great' });
        expect(result.get('r2')).toEqual({ id: 'r2', status: 'archived' });
        expect(result.has('r3-missing')).toBe(false);
    });

    it('dedupes repeated ids before calling getAll', async () => {
        docs['r1'] = { sentiment: 'Neutral' };

        await deps.getEnrichments(['r1', 'r2', 'r1', 'r2']);

        expect(getAllSpy).toHaveBeenCalledTimes(1);
        const refsPassed = getAllSpy.mock.calls[0] as unknown as { id: string }[];
        expect(refsPassed.map((r) => r.id)).toEqual(['r1', 'r2']);
    });

    it('treats a schema-drifted doc as absent rather than throwing', async () => {
        docs['bad'] = { sentiment: 'Ecstatic' }; // not in the enum
        const result = await deps.getEnrichments(['bad']);
        expect(result.has('bad')).toBe(false);
    });
});

describe('getEnrichment (single)', () => {
    it('returns null for a blank id without hitting Firestore', async () => {
        expect(await deps.getEnrichment('  ')).toBeNull();
    });

    it('returns the parsed record for an existing doc', async () => {
        docs['r1'] = { engagementScore: 7 };
        expect(await deps.getEnrichment('r1')).toEqual({ id: 'r1', engagementScore: 7 });
    });

    it('returns null when the doc is absent', async () => {
        expect(await deps.getEnrichment('nope')).toBeNull();
    });
});

describe('setEnrichment (merge write)', () => {
    it('merge-writes the partial update and never includes id in the body', async () => {
        await deps.setEnrichment('r1', { notes: 'hello' });
        expect(setSpy).toHaveBeenCalledWith({ notes: 'hello' }, { merge: true });
    });

    it('no-ops an empty update', async () => {
        await deps.setEnrichment('r1', {});
        expect(setSpy).not.toHaveBeenCalled();
    });

    it('no-ops a blank id without hitting Firestore (doc("") would throw)', async () => {
        await deps.setEnrichment('  ', { notes: 'hello' });
        expect(setSpy).not.toHaveBeenCalled();
    });

    it('turns a null into a field delete rather than storing null', async () => {
        // The port's clear-this-field signal. Storing a literal null would read
        // back fine (the schema declares readAt nullable) but leaves the doc
        // carrying a dead key, and makes "never read" and "marked unread"
        // two different stored states.
        await deps.setEnrichment('r1', { readAt: null });

        const [body, opts] = setSpy.mock.calls[0];
        expect(opts).toEqual({ merge: true });
        expect(body.readAt).toEqual(FieldValue.delete());
        expect(body.readAt).not.toBeNull();
    });

    it('leaves non-null fields alone in the same write', async () => {
        await deps.setEnrichment('r1', { readAt: null, notes: 'kept' });

        const [body] = setSpy.mock.calls[0];
        expect(body.notes).toBe('kept');
        expect(body.readAt).toEqual(FieldValue.delete());
    });

    it('does not mistake an empty string or 0 for a clear', async () => {
        // `=== null` and not a falsy check: clearing notes is a different
        // intent from setting them to "".
        await deps.setEnrichment('r1', { notes: '', engagementScore: 0 });

        const [body] = setSpy.mock.calls[0];
        expect(body).toEqual({ notes: '', engagementScore: 0 });
    });
});
