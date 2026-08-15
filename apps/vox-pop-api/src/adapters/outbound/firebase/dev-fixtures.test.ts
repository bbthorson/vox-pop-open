import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Unit tests for the dev fixture writes (Drift #8). Firestore is faked
 * in-memory — what matters here is the *shape* each mode produces, not the
 * driver.
 *
 * The handle-vs-no-handle split is the whole test surface, and it earned a test
 * by being got wrong first: the endpoint originally wrote **no document** when
 * given no handle, on the theory that "no profile" was what the `/onboard`
 * redirect spec wanted. It is not. `requireProfile` bounces a session with no
 * document to `/login`; `(dashboard)/layout` sends it to `/onboard` only when
 * the document exists and its `handle` is empty. One state redirects to each
 * place, and only a live run distinguished them.
 */

const docs: Record<string, Record<string, unknown> | undefined> = {};
const setSpy = vi.fn();
const getUser = vi.fn();
const createUser = vi.fn(async () => ({ uid: 'created' }));

function docRef(collection: string, id: string) {
    return { __collection: collection, id };
}

vi.mock('../../../lib/firebase-admin.js', () => ({
    getAdminDb: () => ({
        collection: (name: string) => ({ doc: (id: string) => docRef(name, id) }),
        runTransaction: async (fn: (t: unknown) => Promise<boolean>) =>
            fn({
                get: async (ref: { __collection: string; id: string }) => ({
                    exists: `${ref.__collection}/${ref.id}` in docs,
                    data: () => docs[`${ref.__collection}/${ref.id}`],
                }),
                set: setSpy,
            }),
    }),
    getAdminAuth: () => ({ getUser, createUser }),
    getAdmin: () => ({}),
    isUsingEmulator: () => true,
}));

process.env.LOG_LEVEL = 'silent';

const { ensureDevUser } = await import('./dev-fixtures.js');

/** The `users/{uid}` payload from the transaction's `set` calls. */
function userWrite() {
    const call = setSpy.mock.calls.find(
        ([ref]) => (ref as { __collection: string }).__collection === 'users',
    );
    return call?.[1] as Record<string, unknown> | undefined;
}

function handleWrite() {
    return setSpy.mock.calls.find(
        ([ref]) => (ref as { __collection: string }).__collection === 'handles',
    );
}

beforeEach(() => {
    vi.clearAllMocks();
    for (const k of Object.keys(docs)) delete docs[k];
    // Default: the Auth record is missing, so it gets created.
    getUser.mockRejectedValue({ code: 'auth/user-not-found' });
});

describe('ensureDevUser', () => {
    it('writes a complete profile and the handle reverse index when given a handle', async () => {
        const { created } = await ensureDevUser({
            uid: 'dev-test-user-001',
            handle: 'devtester',
            displayName: 'Dev Test User',
            phoneNumber: '+15555555555',
        });

        expect(created).toBe(true);
        expect(userWrite()).toMatchObject({
            id: 'dev-test-user-001',
            handle: 'devtester',
            displayName: 'Dev Test User',
            phoneNumber: '+15555555555',
            stats: { followers: 0, following: 0, prompts: 0 },
        });
        // Without this, `/@devtester` resolves to nothing.
        expect(handleWrite()?.[1]).toEqual({ uid: 'dev-test-user-001' });
    });

    it('writes an UNONBOARDED profile — empty handle, no index — when given none', async () => {
        const { created } = await ensureDevUser({ uid: 'fresh-uid' });

        expect(created).toBe(true);
        // The empty string, not a missing field: `!profile.handle` has to mean
        // "not onboarded yet" rather than "written by something forgetful".
        expect(userWrite()).toMatchObject({ id: 'fresh-uid', handle: '' });
        expect(handleWrite()).toBeUndefined();
    });

    it('never rewrites an existing document — a seeded tier must survive a login', async () => {
        docs['users/dev-pro-user-001'] = { id: 'dev-pro-user-001', tier: 'creator_pro' };

        const { created } = await ensureDevUser({
            uid: 'dev-pro-user-001',
            handle: 'devpro',
        });

        expect(created).toBe(false);
        // No write at all, so `tier` / `tierSource` cannot be clobbered back to
        // a bare stub — which would silently break the "pro" half of every
        // feature-gate test.
        expect(setSpy).not.toHaveBeenCalled();
    });

    it('leaves an existing Auth record alone', async () => {
        getUser.mockResolvedValue({ uid: 'dev-test-user-001' });

        await ensureDevUser({ uid: 'dev-test-user-001', handle: 'devtester' });

        expect(createUser).not.toHaveBeenCalled();
    });

    it('propagates a non-not-found Auth error instead of blindly creating', async () => {
        getUser.mockRejectedValue({ code: 'auth/internal-error' });

        await expect(ensureDevUser({ uid: 'u1' })).rejects.toMatchObject({
            code: 'auth/internal-error',
        });
        expect(createUser).not.toHaveBeenCalled();
    });
});
