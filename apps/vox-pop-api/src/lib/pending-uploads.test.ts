import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Unit tests for the pending-upload holding area (F7 D pt.2), focused on
 * `resolvePendingUpload`'s fail-closed guards — the ones that decide whether
 * staged audio may be bound to a reply at all. In-memory fakes for Firestore
 * and Storage, in the style of `prompt-app-state.test.ts`.
 */

const docs: Record<string, Record<string, unknown> | undefined> = {};
const deleteDocSpy = vi.fn(async () => undefined);
const deleteFileSpy = vi.fn(async () => undefined);

vi.mock('./firebase-admin.js', () => ({
    getAdminDb: () => ({
        collection: (name: string) => {
            if (name !== 'pending_uploads') throw new Error(`unexpected collection ${name}`);
            return {
                doc: (id: string) => ({
                    id,
                    get: async () => ({ id, exists: id in docs, data: () => docs[id] }),
                    delete: deleteDocSpy,
                }),
            };
        },
    }),
    getAdmin: () => ({}),
    getAdminStorage: () => ({
        bucket: () => ({ file: () => ({ delete: deleteFileSpy }) }),
    }),
}));

vi.mock('./antiphony-client.js', () => ({ uploadBlobToAntiphony: vi.fn() }));

process.env.LOG_LEVEL = 'silent';

const { resolvePendingUpload, consumePendingUpload } = await import('./pending-uploads.js');

const ts = (d: Date) => ({ toDate: () => d });
const inTenMinutes = () => new Date(Date.now() + 10 * 60 * 1000);

/** A well-formed BFF-shaped row, scoped to `post-1`. */
const stagedRow = (overrides: Record<string, unknown> = {}) => ({
    id: 'pend_abc',
    storagePath: 'pending/pend_abc.webm',
    mimeType: 'audio/webm',
    sizeBytes: 4096,
    parentPostId: 'post-1',
    ipHash: 'iphash',
    expiresAt: ts(inTenMinutes()),
    ...overrides,
});

beforeEach(() => {
    for (const k of Object.keys(docs)) delete docs[k];
    vi.clearAllMocks();
});

describe('resolvePendingUpload', () => {
    it('resolves a live, correctly-scoped row', async () => {
        docs['pend_abc'] = stagedRow();

        const got = await resolvePendingUpload('pend_abc', 'post-1');

        expect(got).toMatchObject({ id: 'pend_abc', storagePath: 'pending/pend_abc.webm' });
    });

    it('returns null for a row scoped to a different post (rebinding attempt)', async () => {
        docs['pend_abc'] = stagedRow({ parentPostId: 'someone-elses-post' });

        await expect(resolvePendingUpload('pend_abc', 'post-1')).resolves.toBeNull();
    });

    it('returns null for a LEGACY core-api row (no parentPostId)', async () => {
        // Legacy rows scope on `promptId` (a legacy prompt id) and carry no
        // `parentPostId`. The id spaces are different, so a cross-bind would
        // attach audio to the wrong thing — `undefined !== 'post-1'` makes that
        // fail closed rather than needing a separate collection.
        docs['pend_abc'] = {
            id: 'pend_abc',
            storagePath: 'pending/pend_abc.webm',
            promptId: 'legacy-prompt-1',
            audioUrl: 'https://storage.googleapis.com/b/pending/pend_abc.webm',
            expiresAt: ts(inTenMinutes()),
        };

        await expect(resolvePendingUpload('pend_abc', 'post-1')).resolves.toBeNull();
    });

    it('returns null once the TTL has lapsed', async () => {
        docs['pend_abc'] = stagedRow({ expiresAt: ts(new Date(Date.now() - 1000)) });

        await expect(resolvePendingUpload('pend_abc', 'post-1')).resolves.toBeNull();
    });

    it('returns null for an unknown id', async () => {
        await expect(resolvePendingUpload('nope', 'post-1')).resolves.toBeNull();
    });
});

describe('consumePendingUpload', () => {
    it('drops BOTH the row and the staged object (Antiphony now holds the bytes)', async () => {
        await consumePendingUpload('pend_abc', 'pending/pend_abc.webm');

        expect(deleteDocSpy).toHaveBeenCalledOnce();
        expect(deleteFileSpy).toHaveBeenCalledOnce();
    });

    it('swallows cleanup failures — the reply already succeeded', async () => {
        deleteFileSpy.mockRejectedValueOnce(new Error('bucket down'));

        await expect(
            consumePendingUpload('pend_abc', 'pending/pend_abc.webm'),
        ).resolves.toBeUndefined();
    });
});
