import { describe, it, expect, vi, beforeEach } from 'vitest';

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
        getUserByPhoneNumber: vi.fn().mockResolvedValue({ uid: 'mock-user-123' }),
        createUser: vi.fn().mockResolvedValue({ uid: 'mock-user-123' }),
        createCustomToken: vi.fn().mockResolvedValue('mock-custom-session-token'),
    }),
    isUsingEmulator: () => true,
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

    it('verifies magic code 123456 in dev mode and returns session token', async () => {
        const res = await instance.request('/api/v1/auth/otp/verify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phoneNumber: '+15551234567', code: '123456' }),
        });

        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.success).toBe(true);
        expect(json.data.sessionToken).toBe('mock-custom-session-token');
        expect(json.data.user.id).toBe('mock-user-123');
        expect(json.data.user.phoneNumber).toBe('+15551234567');
    });
});
