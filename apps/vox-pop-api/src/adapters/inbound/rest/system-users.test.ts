import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Tests for `/api/v1/system/users` (Stream 4 F7 C) — the uid-keyed profile read
 * and the phone→identity mint that turn an anonymous caller into a real reply
 * author.
 */

vi.mock('../../outbound/postgres/user-profile-read.js', () => ({
    loadUserProfile: vi.fn(),
    loadUserProfiles: vi.fn(),
}));

vi.mock('../../outbound/postgres/user-identity-write.js', () => ({
    ensureUserForPhone: vi.fn(),
    setUserTier: vi.fn(),
}));

vi.mock('../../../lib/auth/session-verifier.js', () => ({
    sessionVerifier: { verifyToken: vi.fn() },
}));


process.env.LOG_LEVEL = 'silent';

const { app } = await import('../../../app.js');
const { loadUserProfile } = await import('../../outbound/postgres/user-profile-read.js');
const { ensureUserForPhone, setUserTier } = await import(
    '../../outbound/postgres/user-identity-write.js'
);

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
            // modelling a shape the store never returns.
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
        vi.mocked(ensureUserForPhone).mockResolvedValue({ uid: 'uid_phone', created: false });

        const res = await byPhone({ phoneNumber: '+15551234567' });
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.data).toEqual({ uid: 'uid_phone', isNewUser: false });
        expect(ensureUserForPhone).toHaveBeenCalledWith('+15551234567');
    });

    it('reports the first sight of a number, which is what gates the SMS invite', async () => {
        // Telephony sends an invite SMS only when this says the caller is new.
        // Answered here because this is the only place that knows: the row is
        // created by the same statement that reports it. Guessing on the
        // telephony side is what produced an invite on *every* voicemail from
        // an unregistered caller.
        vi.mocked(ensureUserForPhone).mockResolvedValue({ uid: 'uid_new', created: true });

        const res = await byPhone({ phoneNumber: '+15551234567' });

        expect((await res.json()).data).toEqual({ uid: 'uid_new', isNewUser: true });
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

/**
 * The manual-grant path — the only writer of `UserRecord.tier`, and therefore
 * the thing standing between "every gate is closed for everyone" and a working
 * paid tier. Its access control matters more than most: an endpoint an end user
 * can reach is not a gate, it's a self-service upgrade button.
 */
describe('PUT /system/users/:uid/tier', () => {
    const setTier = (uid: string, body: unknown, headers: Record<string, string> = sysAuth) =>
        app().request(`/api/v1/system/users/${uid}/tier`, {
            method: 'PUT',
            headers: { 'content-type': 'application/json', ...headers },
            body: JSON.stringify(body),
        });

    const existingUser = {
        id: 'uid1',
        handle: 'alice',
        displayName: 'Alice',
        stats: { followers: 0, following: 0, prompts: 0 },
        unreadReplyCount: 0,
        newReplierCount: 0,
        tier: 'free' as const,
    };

    it('401s without system-auth — otherwise it is a self-service upgrade button', async () => {
        const res = await setTier('uid1', { tier: 'creator_pro', grantedBy: 'brad' }, {});
        expect(res.status).toBe(401);
        expect(setUserTier).not.toHaveBeenCalled();
    });

    it('grants creator_pro, recording the source and the grantor', async () => {
        vi.mocked(loadUserProfile).mockResolvedValue(existingUser);

        const res = await setTier('uid1', { tier: 'creator_pro', grantedBy: 'brad' });
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.data).toEqual({ uid: 'uid1', tier: 'creator_pro' });
        expect(setUserTier).toHaveBeenCalledWith('uid1', 'creator_pro', 'manual_grant', 'brad');
    });

    // Gate the spend, not the teardown — and a downgrade is neither. It must
    // stay as reachable as the grant, or a mistaken grant is unrevokable.
    it('downgrades back to free through the same path', async () => {
        vi.mocked(loadUserProfile).mockResolvedValue({ ...existingUser, tier: 'creator_pro' });

        const res = await setTier('uid1', { tier: 'free', grantedBy: 'brad' });

        expect(res.status).toBe(200);
        expect(setUserTier).toHaveBeenCalledWith('uid1', 'free', 'manual_grant', 'brad');
    });

    // A mistyped uid would otherwise merge-create an orphaned half-user
    // carrying a paid entitlement — very hard to explain later.
    it('404s rather than minting a user for an unknown uid', async () => {
        vi.mocked(loadUserProfile).mockResolvedValue(null);

        const res = await setTier('ghost', { tier: 'creator_pro', grantedBy: 'brad' });

        expect(res.status).toBe(404);
        expect(setUserTier).not.toHaveBeenCalled();
    });

    // An unattributed entitlement is the exact state tierSource exists to
    // prevent, so grantedBy is required rather than defaulted.
    it('rejects a grant with no grantor', async () => {
        vi.mocked(loadUserProfile).mockResolvedValue(existingUser);

        const res = await setTier('uid1', { tier: 'creator_pro' });

        expect(res.status).toBe(400);
        expect(setUserTier).not.toHaveBeenCalled();
    });

    it('rejects a tier outside the UserRecord vocabulary', async () => {
        vi.mocked(loadUserProfile).mockResolvedValue(existingUser);

        // 'paid' is CallForwardingConfig.tier's vocabulary, not UserRecord's —
        // the exact conflation that produced the bad August 2026 PR.
        const res = await setTier('uid1', { tier: 'paid', grantedBy: 'brad' });

        expect(res.status).toBe(400);
        expect(setUserTier).not.toHaveBeenCalled();
    });
});
