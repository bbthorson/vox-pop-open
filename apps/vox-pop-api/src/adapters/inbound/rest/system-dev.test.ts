import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Tests for `/api/v1/system/dev/users` — the local-dev-only fixture provisioning
 * that replaced `apps/web`'s direct Firebase Admin access (Drift #8).
 *
 * The environment gate carries most of the weight here. System-auth alone would
 * not be enough: apps/web holds the same shared secret in production, so a route
 * that creates an account under a caller-chosen uid has to prove it is pointed
 * at the local dev stack before it does anything.
 */

const localDevMode = vi.hoisted(() => ({ value: true }));

vi.mock('../../outbound/postgres/dev-fixtures.js', () => ({
    ensureDevUser: vi.fn(),
}));

// The gate itself. It used to be mocked as part of the Firebase bootstrap,
// which is the accident this move corrects: whether the process is pointed at
// the local stack was never a fact about Firebase, and routes with no interest
// in it were pulling in the Admin SDK to ask.
vi.mock('../../../lib/runtime-env.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/runtime-env.js')>()),
    isLocalDevStack: () => localDevMode.value,
}));


process.env.LOG_LEVEL = 'silent';

const { app } = await import('../../../app.js');
const { ensureDevUser } = await import('../../outbound/postgres/dev-fixtures.js');

const SYSTEM_TOKEN = 'test-system-token-1234567890abcd'; // 32 chars
const sysAuth = { authorization: `Bearer ${SYSTEM_TOKEN}` };

const postUser = (body: unknown, headers: Record<string, string> = sysAuth) =>
    app().request('/api/v1/system/dev/users', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
    });

const originalToken = process.env.SYSTEM_AUTH_TOKEN;
beforeEach(() => {
    vi.resetAllMocks();
    localDevMode.value = true;
    process.env.SYSTEM_AUTH_TOKEN = SYSTEM_TOKEN;
    vi.mocked(ensureDevUser).mockResolvedValue({ created: true });
});
afterEach(() => {
    process.env.SYSTEM_AUTH_TOKEN = originalToken;
});

describe('POST /api/v1/system/dev/users', () => {
    it('401s without system-auth', async () => {
        const res = await postUser({ uid: 'dev-test-user-001' }, {});
        expect(res.status).toBe(401);
        expect(ensureDevUser).not.toHaveBeenCalled();
    });

    it('404s outside local-dev mode, even with a valid system token', async () => {
        localDevMode.value = false;

        const res = await postUser({ uid: 'dev-test-user-001' });

        expect(res.status).toBe(404);
        // The point of the gate: no write is attempted, so a deployed BFF that
        // somehow received this request cannot be made to create an account.
        expect(ensureDevUser).not.toHaveBeenCalled();
    });

    it('provisions the fixture and reports whether it created the document', async () => {
        vi.mocked(ensureDevUser).mockResolvedValue({ created: false });

        const res = await postUser({
            uid: 'dev-test-user-001',
            handle: 'devtester',
            displayName: 'Dev Test User',
            phoneNumber: '+15555555555',
        });

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
            success: true,
            data: { uid: 'dev-test-user-001', created: false },
        });
        expect(ensureDevUser).toHaveBeenCalledWith({
            uid: 'dev-test-user-001',
            handle: 'devtester',
            displayName: 'Dev Test User',
            phoneNumber: '+15555555555',
        });
    });

    it('accepts a bare uid — the unonboarded fixture is the e2e case', async () => {
        const res = await postUser({ uid: 'new-unonboarded-user-123' });

        expect(res.status).toBe(200);
        // No handle reaches the binding, which is what makes the resulting
        // profile's `handle` an empty string rather than a claimed one.
        expect(ensureDevUser).toHaveBeenCalledWith({ uid: 'new-unonboarded-user-123' });
    });

    it.each([
        ['a slashed uid', { uid: 'a/b' }],
        ['a path-segment uid', { uid: '..' }],
        ['an empty uid', { uid: '' }],
        ['a missing uid', {}],
        ['a handle with a slash', { uid: 'u1', handle: 'a/b' }],
        ['a non-E.164 phone number', { uid: 'u1', phoneNumber: '5555555555' }],
    ])('400s on %s', async (_label, body) => {
        const res = await postUser(body);
        expect(res.status).toBe(400);
        expect(ensureDevUser).not.toHaveBeenCalled();
    });

    it('400s on a malformed JSON body', async () => {
        const res = await app().request('/api/v1/system/dev/users', {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...sysAuth },
            body: 'not json',
        });
        expect(res.status).toBe(400);
    });
});
