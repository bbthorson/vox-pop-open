import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Tests for `/api/v1/system/users` (Stream 4 F7 C) — the uid-keyed profile read
 * and the phone→identity mint that turn an anonymous caller into a real reply
 * author.
 */

vi.mock('../../outbound/firebase/user-profile-read.js', () => ({
    loadUserProfile: vi.fn(),
    loadUserProfiles: vi.fn(),
}));

vi.mock('../../outbound/firebase/user-identity-write.js', () => ({
    ensureUserForPhone: vi.fn(),
}));

vi.mock('../../../lib/auth/session-verifier.js', () => ({
    sessionVerifier: { verifyToken: vi.fn() },
}));

vi.mock('../../../lib/firebase-admin.js', () => ({
    getAdminDb: () => ({ collection: () => ({ doc: () => ({}) }) }),
    getAdmin: () => ({}),
    getAdminAuth: () => ({}),
    isUsingEmulator: () => false,
}));

process.env.LOG_LEVEL = 'silent';

const { app } = await import('../../../app.js');
const { loadUserProfile } = await import('../../outbound/firebase/user-profile-read.js');
const { ensureUserForPhone } = await import('../../outbound/firebase/user-identity-write.js');

const SYSTEM_TOKEN = 'test-system-token-1234567890abcd'; // 32 chars
const sysAuth = { authorization: `Bearer ${SYSTEM_TOKEN}` };

const byPhone = (body: unknown, headers: Record<string, string> = sysAuth) =>
    app().request('/api/v1/system/users/by-phone', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
    });

const originalToken = process.env.SYSTEM_AUTH_TOKEN;
beforeEach(() => {
    vi.resetAllMocks();
    process.env.SYSTEM_AUTH_TOKEN = SYSTEM_TOKEN;
});
afterEach(() => {
    process.env.SYSTEM_AUTH_TOKEN = originalToken;
});

describe('GET /system/users/:uid', () => {
    it('401s without system-auth — a uid→profile lookup is not a public capability', async () => {
        const res = await app().request('/api/v1/system/users/uid1');
        expect(res.status).toBe(401);
        expect(loadUserProfile).not.toHaveBeenCalled();
    });

    it('returns the profile for a uid', async () => {
        vi.mocked(loadUserProfile).mockResolvedValue({
            id: 'uid1',
            handle: 'alice',
            displayName: 'Alice',
            stats: { followers: 0, following: 0, prompts: 0 },
            unreadReplyCount: 0,
            newReplierCount: 0,
            // Required since `tier` gained a `.default('free')` — a parsed
            // profile always carries one, so a fixture that omits it was
            // modelling a shape Firestore never returns.
            tier: 'free',
        });

        const res = await app().request('/api/v1/system/users/uid1', { headers: sysAuth });
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.data).toMatchObject({ id: 'uid1', handle: 'alice' });
    });

    it('404s on an unknown uid', async () => {
        vi.mocked(loadUserProfile).mockResolvedValue(null);
        const res = await app().request('/api/v1/system/users/ghost', { headers: sysAuth });
        expect(res.status).toBe(404);
    });
});

describe('POST /system/users/by-phone', () => {
    it('401s without system-auth — this MINTS an identity', async () => {
        const res = await byPhone({ phoneNumber: '+15551234567' }, {});
        expect(res.status).toBe(401);
        expect(ensureUserForPhone).not.toHaveBeenCalled();
    });

    it('returns the uid behind a phone number', async () => {
        vi.mocked(ensureUserForPhone).mockResolvedValue('uid_phone');

        const res = await byPhone({ phoneNumber: '+15551234567' });
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.data).toEqual({ uid: 'uid_phone' });
        expect(ensureUserForPhone).toHaveBeenCalledWith('+15551234567');
    });

    // Normalizing a malformed number could resolve it to a DIFFERENT person's
    // uid, silently attributing a voicemail to the wrong human. Reject instead.
    it.each(['5551234567', '+1 555 123 4567', 'not-a-phone', '+', ''])(
        'rejects the non-E.164 number %j rather than guessing',
        async (phoneNumber) => {
            const res = await byPhone({ phoneNumber });
            expect(res.status).toBe(400);
            expect(ensureUserForPhone).not.toHaveBeenCalled();
        },
    );
});
