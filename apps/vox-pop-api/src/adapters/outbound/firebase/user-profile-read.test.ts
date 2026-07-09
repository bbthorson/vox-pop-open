import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Unit tests for the batched `loadUserProfiles` (Stream 4 F4 identity
 * hydration). Mocks `firebase-admin` with an in-memory `users` collection +
 * `db.getAll`, mirroring `prompt-app-state.test.ts`'s style.
 */

const docs: Record<string, Record<string, unknown> | undefined> = {};

function snapshot(id: string) {
    return { id, exists: id in docs, data: () => docs[id] };
}

const getAllSpy = vi.fn(async (...refs: { id: string }[]) => refs.map((ref) => snapshot(ref.id)));

vi.mock('../../../lib/firebase-admin.js', () => ({
    getAdminDb: () => ({
        collection: (name: string) => {
            if (name !== 'users') throw new Error(`unexpected collection ${name}`);
            return { doc: (id: string) => ({ id }) };
        },
        getAll: getAllSpy,
    }),
}));

process.env.LOG_LEVEL = 'silent';

const { loadUserProfiles } = await import('./user-profile-read.js');

beforeEach(() => {
    vi.clearAllMocks();
    for (const k of Object.keys(docs)) delete docs[k];
    getAllSpy.mockImplementation(async (...refs: { id: string }[]) => refs.map((ref) => snapshot(ref.id)));
});

describe('loadUserProfiles', () => {
    it('returns an empty map without hitting Firestore for empty input', async () => {
        const result = await loadUserProfiles([]);
        expect(result.size).toBe(0);
        expect(getAllSpy).not.toHaveBeenCalled();
    });

    it('batches across uids in one getAll, injecting id and skipping missing docs', async () => {
        docs['u1'] = { handle: 'alice', phoneNumber: '+15550001111' };
        docs['u2'] = { displayName: 'Bob' };

        const result = await loadUserProfiles(['u1', 'u2', 'u3-missing']);

        expect(getAllSpy).toHaveBeenCalledTimes(1);
        expect(result.get('u1')?.id).toBe('u1');
        expect(result.get('u1')?.handle).toBe('alice');
        expect(result.get('u2')?.displayName).toBe('Bob');
        expect(result.has('u3-missing')).toBe(false);
    });

    it('drops deactivated and blank/duplicate ids before the fetch', async () => {
        docs['u1'] = { handle: 'alice' };
        docs['gone'] = { status: 'deactivated', handle: 'ghost' };

        const result = await loadUserProfiles(['u1', '  ', 'u1', 'gone']);

        const refsPassed = getAllSpy.mock.calls[0] as unknown as { id: string }[];
        expect(refsPassed.map((r) => r.id)).toEqual(['u1', 'gone']);
        expect(result.has('u1')).toBe(true);
        expect(result.has('gone')).toBe(false);
    });
});
