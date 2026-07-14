import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Unit tests for the identity writes that back account deactivation
 * (Stream 4 F7 H). Firestore is faked in-memory — the point here is the
 * transaction's *semantics*, not the driver.
 *
 * The case that matters is the one Gemini caught on #732: a user who signed in
 * but never finished onboarding has an auth record and **no `users/` doc**. An
 * `update()` throws NOT_FOUND on that, which would 500 the one request whose
 * whole purpose is to let someone leave — and leave their refresh tokens live,
 * because the revoke never runs.
 */

const docs: Record<string, Record<string, unknown> | undefined> = {};
const setSpy = vi.fn();
const deleteSpy = vi.fn();
const revokeRefreshTokens = vi.fn(async () => undefined);

function docRef(collection: string, id: string) {
    return { __collection: collection, id };
}

vi.mock('../../../lib/firebase-admin.js', () => ({
    getAdminDb: () => ({
        collection: (name: string) => ({ doc: (id: string) => docRef(name, id) }),
        runTransaction: async (fn: (t: unknown) => Promise<void>) =>
            fn({
                get: async (ref: { __collection: string; id: string }) => ({
                    exists: `${ref.__collection}/${ref.id}` in docs,
                    data: () => docs[`${ref.__collection}/${ref.id}`],
                }),
                set: setSpy,
                delete: deleteSpy,
                update: () => {
                    throw new Error('update() must not be used — it NOT_FOUNDs a missing doc');
                },
            }),
    }),
    getAdminAuth: () => ({ revokeRefreshTokens }),
    getAdmin: () => ({}),
    isUsingEmulator: () => false,
}));

process.env.LOG_LEVEL = 'silent';

const { deactivateUser } = await import('./user-identity-write.js');

beforeEach(() => {
    vi.clearAllMocks();
    for (const k of Object.keys(docs)) delete docs[k];
});

describe('deactivateUser', () => {
    it('marks the account deactivated and releases the handle, then revokes every session', async () => {
        docs['users/u-1'] = { id: 'u-1', handle: 'brad', createdAt: 'original' };

        await deactivateUser('u-1');

        const [ref, data, opts] = setSpy.mock.calls[0];
        expect(ref).toEqual(docRef('users', 'u-1'));
        expect(data).toMatchObject({ status: 'deactivated' });
        expect(opts).toEqual({ merge: true });
        // An existing account's identity fields are never restamped on the way out.
        expect(data).not.toHaveProperty('createdAt');
        expect(data).not.toHaveProperty('id');

        // The handle goes back into circulation.
        expect(deleteSpy).toHaveBeenCalledWith(docRef('handles', 'brad'));

        expect(revokeRefreshTokens).toHaveBeenCalledWith('u-1');
    });

    // The Gemini fix on #732. The faked transaction throws if `update()` is used
    // at all, so a regression here fails loudly rather than only in prod, on the
    // one user who never onboarded.
    it('deactivates a user who never onboarded (no users/ doc), seeding the doc it writes', async () => {
        await deactivateUser('u-ghost');

        const [, data] = setSpy.mock.calls[0];
        expect(data).toMatchObject({ status: 'deactivated', id: 'u-ghost' });
        expect(data).toHaveProperty('createdAt');

        // No handle to release — and crucially, the revoke still runs.
        expect(deleteSpy).not.toHaveBeenCalled();
        expect(revokeRefreshTokens).toHaveBeenCalledWith('u-ghost');
    });

    it('leaves nothing to release when the user holds no handle', async () => {
        docs['users/u-2'] = { id: 'u-2', handle: '' };

        await deactivateUser('u-2');

        expect(deleteSpy).not.toHaveBeenCalled();
        expect(revokeRefreshTokens).toHaveBeenCalledWith('u-2');
    });
});
