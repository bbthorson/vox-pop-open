import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Tests for `/api/v1/system/atproto-handoff/:code` PUT + POST /consume — the
 * one-time-code store behind the mobile AT Proto login handoff.
 *
 * **The Firestore mock is a real in-memory store, not a set of `vi.fn()`
 * stubs.** Single-use is this endpoint's entire security property, and the way
 * to get a vacuous pass on "the second consume 404s" is a mock whose `get`
 * returns whatever the test queued regardless of the delete that ran before it.
 * Here `tx.delete` genuinely removes the row, so a route that forgot to delete
 * would fail the test.
 *
 * `runTransaction` models Firestore's semantics closely enough for this route:
 * reads see committed state, writes buffer until the callback resolves. It does
 * NOT model contention/retry — the concurrent-redemption case is what the
 * transaction exists for, but it isn't reachable through a single-threaded
 * mock. What is covered is the observable consequence: a code redeems once.
 */

/** `${collection}/${id}` → stored document data. */
const store = new Map<string, Record<string, unknown>>();

function snapshot(key: string) {
    const data = store.get(key);
    return { exists: data !== undefined, data: () => data };
}

function docRef(collection: string, id: string) {
    const key = `${collection}/${id}`;
    return {
        __key: key,
        get: async () => snapshot(key),
        set: async (data: Record<string, unknown>) => {
            // Model Firestore resolving the serverTimestamp sentinel at write
            // time. The route stores `FieldValue.serverTimestamp()`, and
            // without this the doc would read back with an unresolvable
            // `createdAt` — which the route fails closed on, making every
            // round-trip test 404 for the wrong reason.
            const createdAt =
                data.createdAt !== undefined && typeof data.createdAt !== 'number'
                    ? { toMillis: () => Date.now() }
                    : data.createdAt;
            store.set(key, { ...data, createdAt });
        },
        delete: async () => {
            store.delete(key);
        },
    };
}

type TxRef = ReturnType<typeof docRef>;

vi.mock('../../../lib/auth/session-verifier.js', () => ({
    sessionVerifier: { verifyToken: vi.fn() },
}));

vi.mock('../../../lib/firebase-admin.js', () => ({
    getAdminDb: () => ({
        collection: (name: string) => ({ doc: (id: string) => docRef(name, id) }),
        runTransaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
            const deletes: string[] = [];
            const tx = {
                get: async (ref: TxRef) => snapshot(ref.__key),
                delete: (ref: TxRef) => {
                    deletes.push(ref.__key);
                },
            };
            const result = await fn(tx);
            for (const key of deletes) store.delete(key);
            return result;
        },
    }),
    getAdmin: () => ({}),
    getAdminAuth: () => ({}),
    isUsingEmulator: () => false,
}));

process.env.LOG_LEVEL = 'silent';
process.env.SYSTEM_AUTH_TOKEN = 'test-system-token-abcdef-1234567'; // 32 chars

const { app } = await import('../../../app.js');

const COLLECTION = 'atproto_handoff_codes';
const CODE = 'kZ8mQ2vX9pL4nR7tW1yB3cD5fG6hJ0aS8dF2gH4jK6l';
/**
 * A complete parked entry. The JWT pair is the whole credential set since
 * collapse phase 3c (the opaque `credential` beside it is gone), and all four
 * fields are required — a login that produced half a credential set is one the
 * device cannot complete, so it fails at the write.
 */
const JWT_PAIR = {
    accessToken: 'jwt-access-abc',
    accessExpiresAt: '2026-08-12T00:15:00.000Z',
    refreshToken: 'vpr_refresh-abc',
    refreshExpiresAt: '2026-08-17T00:00:00.000Z',
};

const VERIFIER = 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9f';

function withSystemAuth(headers: Record<string, string> = {}): Record<string, string> {
    return { authorization: 'Bearer test-system-token-abcdef-1234567', ...headers };
}

function put(code: string, body: unknown) {
    return app().request(`/api/v1/system/atproto-handoff/${code}`, {
        method: 'PUT',
        headers: withSystemAuth({ 'content-type': 'application/json' }),
        body: JSON.stringify(body),
    });
}

function consume(code: string, body: unknown, headers = withSystemAuth()) {
    return app().request(`/api/v1/system/atproto-handoff/${code}/consume`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(body),
    });
}

describe('/api/v1/system/atproto-handoff/:code', () => {
    beforeEach(() => {
        store.clear();
    });

    describe('system-auth', () => {
        it('401s PUT without a bearer', async () => {
            const res = await app().request(`/api/v1/system/atproto-handoff/${CODE}`, {
                method: 'PUT',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ uid: 'u1', verifier: VERIFIER, ...JWT_PAIR }),
            });
            expect(res.status).toBe(401);
        });

        it('401s consume with the wrong bearer', async () => {
            const res = await consume(CODE, { verifier: VERIFIER }, { authorization: 'Bearer wrong' });
            expect(res.status).toBe(401);
        });
    });

    describe('validation', () => {
        it('400s on a code containing a slash', async () => {
            const res = await put('has%2Fslash', { uid: 'u1', verifier: VERIFIER, ...JWT_PAIR });
            expect(res.status).toBe(400);
        });

        it('400s on a Firestore-reserved double-underscore-wrapped code', async () => {
            const res = await put('__reserved__', { uid: 'u1', verifier: VERIFIER, ...JWT_PAIR });
            expect(res.status).toBe(400);
        });

        it('400s when the verifier is too short to be unguessable', async () => {
            const res = await put(CODE, { uid: 'u1', verifier: 'short', ...JWT_PAIR });
            expect(res.status).toBe(400);
        });

        it('400s consume without a verifier', async () => {
            const res = await consume(CODE, {});
            expect(res.status).toBe(400);
        });
    });

    describe('PUT', () => {
        it('stores the token, the verifier and a resolvable createdAt', async () => {
            const res = await put(CODE, { uid: 'u1', verifier: VERIFIER, ...JWT_PAIR });
            expect(res.status).toBe(200);

            const stored = store.get(`${COLLECTION}/${CODE}`);
            expect(stored).toMatchObject({ uid: 'u1', verifier: VERIFIER, ...JWT_PAIR });
            expect(stored?.createdAt).toBeDefined();
        });
    });

    describe('consume', () => {
        it('round-trips the session credentials for the matching verifier', async () => {
            await put(CODE, { uid: 'u1', verifier: VERIFIER, ...JWT_PAIR });

            const res = await consume(CODE, { verifier: VERIFIER });
            expect(res.status).toBe(200);
            // `uid` rides along because the app keys local state on it before
            // any authenticated read returns one — see the store's module note.
            expect(await res.json()).toEqual({
                success: true,
                data: { uid: 'u1', ...JWT_PAIR },
            });
        });

        it('404s a document missing its uid rather than handing back a partial session', async () => {
            // Both or neither: a session the app cannot key its onboarding flag
            // or push registration to fails later, and less legibly, than
            // failing here.
            store.set(`${COLLECTION}/${CODE}`, {
                ...JWT_PAIR,
                verifier: VERIFIER,
                createdAt: { toMillis: () => Date.now() },
            });

            const res = await consume(CODE, { verifier: VERIFIER });
            expect(res.status).toBe(404);
        });

        it('404s the second time — the code is single-use', async () => {
            await put(CODE, { uid: 'u1', verifier: VERIFIER, ...JWT_PAIR });

            expect((await consume(CODE, { verifier: VERIFIER })).status).toBe(200);

            const second = await consume(CODE, { verifier: VERIFIER });
            expect(second.status).toBe(404);
            expect(store.has(`${COLLECTION}/${CODE}`)).toBe(false);
        });

        it('404s an unknown code', async () => {
            const res = await consume(CODE, { verifier: VERIFIER });
            expect(res.status).toBe(404);
        });

        it('404s a wrong verifier but LEAVES the doc redeemable', async () => {
            // The scheme-hijack case: another app intercepted the deep link and
            // presents the code without the secret. It must not be able to burn
            // the code and lock the real app out.
            await put(CODE, { uid: 'u1', verifier: VERIFIER, ...JWT_PAIR });

            const attacker = await consume(CODE, { verifier: 'wrong-but-long-enough-verifier-value-here' });
            expect(attacker.status).toBe(404);

            const legitimate = await consume(CODE, { verifier: VERIFIER });
            expect(legitimate.status).toBe(200);
        });

        it('404s and deletes an expired code', async () => {
            store.set(`${COLLECTION}/${CODE}`, {
                ...JWT_PAIR,
                uid: 'u1',
                verifier: VERIFIER,
                createdAt: { toMillis: () => Date.now() - 121_000 },
            });

            const res = await consume(CODE, { verifier: VERIFIER });
            expect(res.status).toBe(404);
            expect(store.has(`${COLLECTION}/${CODE}`)).toBe(false);
        });

        it('fails closed when createdAt is missing — indeterminate age is expired', async () => {
            store.set(`${COLLECTION}/${CODE}`, {
                ...JWT_PAIR,
                uid: 'u1',
                verifier: VERIFIER,
            });

            const res = await consume(CODE, { verifier: VERIFIER });
            expect(res.status).toBe(404);
        });
    });
});
