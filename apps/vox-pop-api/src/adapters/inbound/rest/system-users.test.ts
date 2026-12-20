import { describe, it, expect, vi, beforeEach } from 'vitest';
import { jsonRequest, systemAuth } from '../../../testing/requests.js';
import { makeProfile } from '../../../testing/factories.js';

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
    ensureUnverifiedCallerForPhone: vi.fn(),
    setUserTier: vi.fn(),
}));

vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);


const { app } = await import('../../../app.js');
const { loadUserProfile } = await import('../../outbound/postgres/user-profile-read.js');
const { ensureUserForPhone, ensureUnverifiedCallerForPhone, setUserTier } = await import(
    '../../outbound/postgres/user-identity-write.js'
);

let sysAuth: Record<string, string>;

const byPhone = (body: unknown, headers: Record<string, string> = sysAuth) =>
    app().request('/api/v1/system/users/by-phone', jsonRequest('POST', body, headers));

beforeEach(() => {
    vi.resetAllMocks();
    sysAuth = systemAuth();
});

describe('GET /system/users/:uid', () => {
    it('401s without system-auth — a uid→profile lookup is not a public capability', async () => {
        const res = await app().request('/api/v1/system/users/uid1');
        expect(res.status).toBe(401);
        expect(loadUserProfile).not.toHaveBeenCalled();
    });

    it('returns the profile for a uid', async () => {
        vi.mocked(loadUserProfile).mockResolvedValue(makeProfile({ id: 'uid1', handle: 'alice', displayName: 'Alice' }));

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
        expect(body.data).toEqual({ uid: 'uid_phone', isNewUser: false, phoneVerified: true });
        expect(ensureUserForPhone).toHaveBeenCalledWith('+15551234567');
    });

    it('routes unverified callers to ensureUnverifiedCallerForPhone', async () => {
        vi.mocked(ensureUnverifiedCallerForPhone).mockResolvedValue({ uid: 'uid_unverified', created: true });

        const res = await byPhone({ phoneNumber: '+15551234567', trustLevel: 'unverified' });
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.data).toEqual({ uid: 'uid_unverified', isNewUser: true, phoneVerified: false });
        expect(ensureUnverifiedCallerForPhone).toHaveBeenCalledWith('+15551234567');
        expect(ensureUserForPhone).not.toHaveBeenCalled();
    });

    it('reports the first sight of a number, which is what gates the SMS invite', async () => {
        // Telephony sends an invite SMS only when this says the caller is new.
        // Answered here because this is the only place that knows: the row is
        // created by the same statement that reports it. Guessing on the
        // telephony side is what produced an invite on *every* voicemail from
        // an unregistered caller.
        vi.mocked(ensureUserForPhone).mockResolvedValue({ uid: 'uid_new', created: true });

        const res = await byPhone({ phoneNumber: '+15551234567' });

        expect((await res.json()).data).toEqual({ uid: 'uid_new', isNewUser: true, phoneVerified: true });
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
        app().request(`/api/v1/system/users/${uid}/tier`, jsonRequest('PUT', body, headers));

    const existingUser = makeProfile({ id: 'uid1', handle: 'alice', displayName: 'Alice' });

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
});
