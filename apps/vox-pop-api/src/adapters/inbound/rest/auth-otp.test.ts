import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { getUserByPhoneNumber, updateUser, emulator } = vi.hoisted(() => ({
    getUserByPhoneNumber: vi.fn(),
    updateUser: vi.fn(),
    // Mutable so the misconfigured-production block at the bottom can drop out
    // of emulator mode without a second copy of every mock in this file.
    emulator: { enabled: true },
}));

vi.mock('../../../middleware/rate-limit.js', async () => {
    return {
        checkRateLimit: vi.fn().mockResolvedValue({ allowed: true }),
        rateLimit: () => async (_: unknown, next: () => Promise<void>) => next(),
        RATE_LIMITS: {
            auth: { limit: 5, windowMs: 60_000 },
        },
    };
});

// The verify route provisions the caller through `ensureUserForPhone`, shared
// with telephony — so this mock has to cover `runTransaction` (that function
// seeds / back-fills the `users/` doc transactionally) as well as the plain
// doc reads. The transaction stub runs the callback against a doc that already
// exists, i.e. the returning-user path.
vi.mock('../../../lib/firebase-admin.js', () => ({
    getAdminDb: () => ({
        collection: () => ({
            doc: () => ({
                get: vi.fn().mockResolvedValue({
                    exists: true,
                    data: () => ({ status: 'active' }),
                }),
                set: vi.fn().mockResolvedValue({}),
            }),
        }),
        runTransaction: async (fn: (t: unknown) => Promise<void>) =>
            fn({
                get: async () => ({
                    exists: true,
                    data: () => ({ status: 'active', phoneNumber: '+15551234567' }),
                }),
                set: () => undefined,
            }),
    }),
    getAdminAuth: () => ({
        getUserByPhoneNumber: getUserByPhoneNumber,
        createUser: vi.fn().mockResolvedValue({ uid: 'mock-user-123' }),
        updateUser: updateUser,
    }),
    isUsingEmulator: () => emulator.enabled,
}));

// `/link` runs behind `requireAuth`, so the bearer has to resolve to a uid.
vi.mock('../../../lib/auth/session-verifier.js', () => ({
    sessionVerifier: { verifyToken: async () => ({ uid: 'signed-in-uid' }) },
}));

vi.mock('../../outbound/firebase/user-profile-read.js', () => ({
    loadUserProfile: vi.fn().mockResolvedValue({
        displayName: 'Test Replier',
        handle: 'testreplier',
    }),
}));

process.env.LOG_LEVEL = 'silent';

const { app } = await import('../../../app.js');

describe('POST /api/v1/auth/otp/send', () => {
    let instance: ReturnType<typeof app>;

    beforeEach(() => {
        instance = app();
    });

    it('rejects invalid E.164 phone numbers with 400 Bad Request', async () => {
        const res = await instance.request('/api/v1/auth/otp/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phoneNumber: '12345' }),
        });

        expect(res.status).toBe(400);
        const json = await res.json();
        expect(json.success).toBe(false);
    });

    it('dispatches OTP successfully for valid E.164 phone numbers in dev mode', async () => {
        const res = await instance.request('/api/v1/auth/otp/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phoneNumber: '+15551234567' }),
        });

        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.success).toBe(true);
        expect(json.data.status).toBe('pending');
        expect(json.data.phoneNumber).toBe('+15551234567');
    });
});

describe('POST /api/v1/auth/otp/verify', () => {
    let instance: ReturnType<typeof app>;

    beforeEach(() => {
        instance = app();
        // `/verify` resolves the number to whatever identity owns it, minting
        // one if needed — the returning-user path.
        getUserByPhoneNumber.mockResolvedValue({ uid: 'mock-user-123' });
    });

    it('rejects invalid 6-digit verification code shapes with 400', async () => {
        const res = await instance.request('/api/v1/auth/otp/verify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phoneNumber: '+15551234567', code: 'abc' }),
        });

        expect(res.status).toBe(400);
        const json = await res.json();
        expect(json.success).toBe(false);
    });

    it('verifies magic code 123456 in dev mode and returns the user', async () => {
        const res = await instance.request('/api/v1/auth/otp/verify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phoneNumber: '+15551234567', code: '123456' }),
        });

        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.success).toBe(true);
        expect(json.data.user.id).toBe('mock-user-123');
        expect(json.data.user.phoneNumber).toBe('+15551234567');
    });

    /**
     * Credential collapse phase 2. Phone OTP is a **door**, not a credential
     * type — the mistake § 1 of the collapse spec warns about — so it issues
     * the same pair every other door does, at the responder tier.
     */
    it('issues a responder-audience JWT and nothing else', async () => {
        const { verifySessionJwt } = await import('../../../lib/auth/session-jwt.js');

        const res = await app().request('/api/v1/auth/otp/verify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phoneNumber: '+15551234567', code: '123456' }),
        });

        const { data } = await res.json();

        // Phase 2 issued an opaque `vps_` bearer as `sessionToken` beside this;
        // phase 3a stopped anyone reading it; phase 4 deleted it. Asserted as
        // absent rather than simply dropped from the test, because a route that
        // quietly starts minting a second credential again is exactly the drift
        // this plan is named after.
        expect(data.sessionToken).toBeUndefined();
        // And no refresh token: a responder session is a sitting.
        expect(data.refreshToken).toBeUndefined();

        await expect(verifySessionJwt(data.accessToken)).resolves.toMatchObject({
            uid: 'mock-user-123',
            audience: 'responder',
        });
    });

    it('gives the responder token hours, not the creator 15 minutes', async () => {
        // apps/public has nowhere to run a refresh loop, so the access token has
        // to outlive a sitting on its own — there is no refresh behind it.
        const res = await app().request('/api/v1/auth/otp/verify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phoneNumber: '+15551234567', code: '123456' }),
        });

        const { data } = await res.json();

        const accessTtlHours = (Date.parse(data.accessExpiresAt) - Date.now()) / 3_600_000;
        expect(accessTtlHours).toBeGreaterThan(11);
        expect(accessTtlHours).toBeLessThanOrEqual(12);
    });
});

/**
 * `/link` is the sibling of `/verify` and the difference is the whole reason it
 * exists: `/verify` signs you in AS a number, resolving it to whatever identity
 * owns it. `/link` binds a number to the account you are already in. It is what
 * apps/web Settings and apps/mobile's LinkPhoneCard call now that AT Protocol
 * OAuth is the only sign-in on those surfaces and Firebase's
 * `linkWithPhoneNumber` is gone.
 */
describe('POST /api/v1/auth/otp/link', () => {
    let instance: ReturnType<typeof app>;

    const link = (body: unknown, auth = true) =>
        instance.request('/api/v1/auth/otp/link', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(auth ? { Authorization: 'Bearer session-token' } : {}),
            },
            body: JSON.stringify(body),
        });

    beforeEach(() => {
        instance = app();
        vi.clearAllMocks();
        // Default: nobody owns the number yet.
        getUserByPhoneNumber.mockRejectedValue({ code: 'auth/user-not-found' });
        updateUser.mockResolvedValue({});
    });

    it('requires a session — this links, it does not sign in', async () => {
        const res = await link({ phoneNumber: '+15551234567', code: '123456' }, false);
        expect(res.status).toBe(401);
    });

    it('binds an unclaimed number to the caller', async () => {
        const res = await link({ phoneNumber: '+15551234567', code: '123456' });

        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({
            success: true,
            data: { phoneNumber: '+15551234567' },
        });
        // Bound to the SESSION's uid, not to whatever the number resolves to.
        expect(updateUser).toHaveBeenCalledWith('signed-in-uid', { phoneNumber: '+15551234567' });
    });

    it('409s when the number belongs to a different account', async () => {
        // Merging two identities is a real operation with real consequences;
        // it must not happen as a side effect of a settings form.
        getUserByPhoneNumber.mockResolvedValue({ uid: 'somebody-else' });

        const res = await link({ phoneNumber: '+15551234567', code: '123456' });

        expect(res.status).toBe(409);
        expect(updateUser).not.toHaveBeenCalled();
    });

    it('is idempotent when the caller already holds the number', async () => {
        getUserByPhoneNumber.mockResolvedValue({ uid: 'signed-in-uid' });

        const res = await link({ phoneNumber: '+15551234567', code: '123456' });

        expect(res.status).toBe(200);
        // Already on the auth record — no redundant write.
        expect(updateUser).not.toHaveBeenCalled();
    });

    it('409s when another request claims the number mid-flight', async () => {
        updateUser.mockRejectedValue({ code: 'auth/phone-number-already-exists' });

        const res = await link({ phoneNumber: '+15551234567', code: '123456' });

        expect(res.status).toBe(409);
    });

    it('rejects a malformed code before touching the auth record', async () => {
        const res = await link({ phoneNumber: '+15551234567', code: 'abc' });

        expect(res.status).toBe(400);
        expect(updateUser).not.toHaveBeenCalled();
    });
});

/**
 * Production with no `TWILIO_*` env vars bound — which is not a hypothetical:
 * the deployed BFF ran this way from the day these routes shipped. Nothing was
 * texted, and `123456` signed anyone in as any number they typed, because both
 * branches keyed off "no Twilio client" rather than "we are in dev".
 *
 * Missing config in production is an outage, so it has to look like one.
 */
describe('OTP routes with Twilio unconfigured in production', () => {
    let instance: ReturnType<typeof app>;
    const originalNodeEnv = process.env.NODE_ENV;

    beforeEach(() => {
        instance = app();
        vi.clearAllMocks();
        emulator.enabled = false;
        // Cast: `NODE_ENV` is typed as the literal union, and 'production' is
        // exactly the value under test.
        process.env.NODE_ENV = 'production' as typeof process.env.NODE_ENV;
        getUserByPhoneNumber.mockResolvedValue({ uid: 'mock-user-123' });
    });

    afterEach(() => {
        emulator.enabled = true;
        process.env.NODE_ENV = originalNodeEnv;
    });

    it('503s on /send instead of reporting a `pending` SMS it never dispatched', async () => {
        const res = await instance.request('/api/v1/auth/otp/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phoneNumber: '+15551234567' }),
        });

        expect(res.status).toBe(503);
        const json = await res.json();
        expect(json.success).toBe(false);
        expect(json.error.code).toBe('SMS_NOT_CONFIGURED');
    });

    it('rejects the dev magic code on /verify — no session, no user provisioned', async () => {
        const res = await instance.request('/api/v1/auth/otp/verify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phoneNumber: '+15551234567', code: '123456' }),
        });

        expect(res.status).toBe(400);
        const json = await res.json();
        expect(json.error.code).toBe('INVALID_OTP');
    });

    it('rejects the dev magic code on /link — no number bound to the caller', async () => {
        const res = await instance.request('/api/v1/auth/otp/link', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer session-token',
            },
            body: JSON.stringify({ phoneNumber: '+15551234567', code: '123456' }),
        });

        expect(res.status).toBe(400);
        expect(updateUser).not.toHaveBeenCalled();
    });
});
