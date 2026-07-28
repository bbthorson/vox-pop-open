import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Unit tests for the per-viewer people-enrichment binding at
 * `enrichments/people/items/{viewerUid}_{targetUid}`.
 *
 * This binding had no tests, and the route suite mocks the service above it —
 * so the two things holding the privacy model up were unexercised:
 *
 *  1. **The composite doc id is the only viewer scoping there is.** The schema
 *     carries no `viewerUid` field by design, so `listViewerEnrichments` is a
 *     `documentId()` prefix range and nothing else. If that range is ever
 *     wrong, one creator's private notes about a person land in another
 *     creator's read.
 *  2. **Merge semantics.** Three independent editors (notes autosave, tag
 *     editor, name field) write the same doc; a payload that restates omitted
 *     fields silently erases the other two.
 *
 * Mirrors `reply-app-enrichment-firebase.test.ts`'s mocking style: an
 * in-memory fake, no emulator.
 */

const SERVER_TIMESTAMP = { __op: 'serverTimestamp' };
const DOCUMENT_ID = { __field: '__name__' };

vi.mock('firebase-admin', () => ({
    default: {
        firestore: {
            FieldValue: {
                serverTimestamp: () => SERVER_TIMESTAMP,
                arrayUnion: (...values: unknown[]) => ({ __op: 'arrayUnion', values }),
            },
            FieldPath: {
                documentId: () => DOCUMENT_ID,
            },
        },
    },
}));

const store = new Map<string, Record<string, unknown>>();
const setSpy = vi.fn();
/** Every `where()` the read path builds, so the range itself can be asserted. */
let whereLog: { field: unknown; op: string; value: string }[] = [];

function makeQuery(filters: { field: unknown; op: string; value: string }[] = []) {
    return {
        where(field: unknown, op: string, value: string) {
            const next = [...filters, { field, op, value }];
            whereLog = next;
            return makeQuery(next);
        },
        async get() {
            const docs = [...store.entries()]
                .filter(([id]) =>
                    filters.every(({ op, value }) => {
                        // Only the two operators the binding uses; anything else
                        // is a signal the query changed shape.
                        if (op === '>=') return id >= value;
                        if (op === '<') return id < value;
                        throw new Error(`unexpected operator ${op}`);
                    }),
                )
                .sort(([a], [b]) => a.localeCompare(b));
            return { docs: docs.map(([id, data]) => ({ id, exists: true, data: () => data })) };
        },
    };
}

const itemsCollection = {
    ...makeQuery(),
    doc: (id: string) => ({
        async get() {
            return { id, exists: store.has(id), data: () => store.get(id) };
        },
        async set(payload: Record<string, unknown>, opts?: { merge?: boolean }) {
            setSpy(id, payload, opts);
            const prev = opts?.merge ? (store.get(id) ?? {}) : {};
            const next: Record<string, unknown> = { ...prev };
            for (const [k, v] of Object.entries(payload)) {
                if (v && typeof v === 'object' && (v as { __op?: string }).__op === 'arrayUnion') {
                    const existing = Array.isArray(prev[k]) ? (prev[k] as unknown[]) : [];
                    // arrayUnion dedups.
                    next[k] = [...new Set([...existing, ...(v as { values: unknown[] }).values])];
                } else if (v === SERVER_TIMESTAMP) {
                    next[k] = '2026-07-28T00:00:00.000Z';
                } else {
                    next[k] = v;
                }
            }
            store.set(id, next);
        },
    }),
};

vi.mock('../../../lib/firebase-admin.js', () => ({
    getAdminDb: () => ({
        collection: (name: string) => {
            if (name !== 'enrichments') throw new Error(`unexpected collection ${name}`);
            return {
                doc: (docId: string) => {
                    if (docId !== 'people') throw new Error(`unexpected doc ${docId}`);
                    return {
                        collection: (sub: string) => {
                            if (sub !== 'items') throw new Error(`unexpected subcollection ${sub}`);
                            return itemsCollection;
                        },
                    };
                },
            };
        },
    }),
}));

process.env.LOG_LEVEL = 'silent';

const { firebasePersonEnrichmentsDependencies: deps } = await import(
    './person-enrichments-dependencies.js'
);

beforeEach(() => {
    vi.clearAllMocks();
    store.clear();
    whereLog = [];
});

describe('getEnrichment', () => {
    it('reads the composite (viewer, target) doc', async () => {
        store.set('viewer-1_target-1', { notes: 'mine', displayName: 'Jane' });

        expect(await deps.getEnrichment('viewer-1', 'target-1')).toEqual({
            id: 'viewer-1_target-1',
            notes: 'mine',
            displayName: 'Jane',
        });
    });

    it('returns null rather than throwing when the viewer has no entry', async () => {
        // The service turns this into empty defaults; a throw here would surface
        // as a 500 on a person who simply has no notes yet.
        expect(await deps.getEnrichment('viewer-1', 'never-annotated')).toBeNull();
    });

    it('does not read another viewer’s notes about the same person', async () => {
        store.set('viewer-2_target-1', { notes: 'theirs' });

        expect(await deps.getEnrichment('viewer-1', 'target-1')).toBeNull();
    });

    it('treats a schema-drifted doc as absent rather than throwing', async () => {
        store.set('viewer-1_target-1', { tags: 'not-an-array' });

        expect(await deps.getEnrichment('viewer-1', 'target-1')).toBeNull();
    });
});

describe('setEnrichment', () => {
    it('writes only the fields supplied, always merging', async () => {
        await deps.setEnrichment('viewer-1', 'target-1', { tags: ['vip'] });

        const [id, payload, opts] = setSpy.mock.calls[0];
        expect(id).toBe('viewer-1_target-1');
        expect(opts).toEqual({ merge: true });
        // Restating notes/displayName here is how a tag edit would wipe them.
        expect(payload).not.toHaveProperty('notes');
        expect(payload).not.toHaveProperty('displayName');
        expect(payload.lastUpdated).toBe(SERVER_TIMESTAMP);
    });

    it('leaves the other editors’ fields intact across independent writes', async () => {
        await deps.setEnrichment('viewer-1', 'target-1', { notes: 'met at the meetup' });
        await deps.setEnrichment('viewer-1', 'target-1', { tags: ['vip'] });
        await deps.setEnrichment('viewer-1', 'target-1', { displayName: 'Jane' });

        expect(store.get('viewer-1_target-1')).toMatchObject({
            notes: 'met at the meetup',
            tags: ['vip'],
            displayName: 'Jane',
        });
    });

    it('persists an empty label as a clear, not as an omission', async () => {
        await deps.setEnrichment('viewer-1', 'target-1', { displayName: 'Jane' });
        await deps.setEnrichment('viewer-1', 'target-1', { displayName: '' });

        // The guard in the binding is on `undefined`, not falsiness — '' is how
        // the UI removes a label it previously set.
        expect(store.get('viewer-1_target-1')).toMatchObject({ displayName: '' });
    });

    it('upserts when the viewer has never annotated this person', async () => {
        await deps.setEnrichment('viewer-new', 'target-new', { notes: 'first note' });

        expect(store.get('viewer-new_target-new')).toMatchObject({ notes: 'first note' });
    });
});

describe('appendAlias', () => {
    it('adds to the alias set and upserts the doc', async () => {
        await deps.appendAlias('viewer-1', 'primary-1', 'uid:alt-2');

        expect(store.get('viewer-1_primary-1')).toMatchObject({ aliases: ['uid:alt-2'] });
        expect(setSpy.mock.calls[0][2]).toEqual({ merge: true });
    });

    it('dedups a repeated alias', async () => {
        await deps.appendAlias('viewer-1', 'primary-1', 'uid:alt-2');
        await deps.appendAlias('viewer-1', 'primary-1', 'uid:alt-2');
        await deps.appendAlias('viewer-1', 'primary-1', 'tel:+15551234567');

        expect(store.get('viewer-1_primary-1')?.aliases).toEqual(['uid:alt-2', 'tel:+15551234567']);
    });

    it('preserves notes already written about the primary', async () => {
        await deps.setEnrichment('viewer-1', 'primary-1', { notes: 'keep me' });
        await deps.appendAlias('viewer-1', 'primary-1', 'uid:alt-2');

        expect(store.get('viewer-1_primary-1')).toMatchObject({
            notes: 'keep me',
            aliases: ['uid:alt-2'],
        });
    });
});

describe('listViewerEnrichments', () => {
    it('range-scans documentId() over the viewer prefix', async () => {
        await deps.listViewerEnrichments('viewer-1');

        // The prefix-match idiom: [prefix, prefix + high-sentinel). If this ever
        // becomes a field filter, the schema has no viewerUid to filter on.
        expect(whereLog).toHaveLength(2);
        expect(whereLog[0]).toMatchObject({ field: DOCUMENT_ID, op: '>=', value: 'viewer-1_' });
        expect(whereLog[1]).toMatchObject({ field: DOCUMENT_ID, op: '<' });
        expect(whereLog[1].value.startsWith('viewer-1_')).toBe(true);
        expect(whereLog[1].value.length).toBe('viewer-1_'.length + 1);
    });

    it('returns every entry for the viewer and nothing else', async () => {
        store.set('viewer-1_target-1', { notes: 'a' });
        store.set('viewer-1_target-2', { displayName: 'Jane' });
        store.set('viewer-2_target-1', { notes: 'not mine' });

        const records = await deps.listViewerEnrichments('viewer-1');

        expect(records.map((r) => r.id)).toEqual(['viewer-1_target-1', 'viewer-1_target-2']);
    });

    it('does not leak into a viewer whose uid extends this one', async () => {
        // `viewer-1` vs `viewer-10`: the trailing underscore in the prefix is
        // the only thing separating them, so it's pinned rather than assumed.
        store.set('viewer-1_target-1', { notes: 'mine' });
        store.set('viewer-10_target-1', { notes: 'someone else entirely' });

        const records = await deps.listViewerEnrichments('viewer-1');

        expect(records.map((r) => r.id)).toEqual(['viewer-1_target-1']);
    });

    it('includes targets containing underscores and colons', async () => {
        // `guest_sip` (the withheld-caller-ID sentinel) and the `local:{uuid}`
        // ids manual contacts will use must both fall inside the range.
        store.set('viewer-1_guest_sip', { displayName: 'Withheld callers' });
        store.set('viewer-1_local:8a7c-42', { displayName: 'Podcast guest' });

        const records = await deps.listViewerEnrichments('viewer-1');

        expect(records).toHaveLength(2);
    });

    it('drops a drifted doc instead of failing the whole list', async () => {
        store.set('viewer-1_ok', { notes: 'fine' });
        store.set('viewer-1_bad', { aliases: 'not-an-array' });

        const records = await deps.listViewerEnrichments('viewer-1');

        // One bad doc must not take down the merge map or the label join.
        expect(records.map((r) => r.id)).toEqual(['viewer-1_ok']);
    });

    it('returns an empty list for a viewer who has annotated nobody', async () => {
        expect(await deps.listViewerEnrichments('viewer-empty')).toEqual([]);
    });
});
