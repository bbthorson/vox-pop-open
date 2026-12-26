import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ConflictError } from 'shared/errors';
import { asUser, jsonRequest } from '../../../testing/requests.js';

const { ensureUserForPhone, linkPhoneToUser, localDev, createVerification } = vi.hoisted(() => ({
    // `verifications.create` on a stubbed Twilio client. Only the "Twilio
    // configured" block at the bottom reaches it; every other test stops at
    // the dev fallback or the missing-config 503 first.
    createVerification: vi.fn(),
    // The identity half of both routes. These used to be the Admin SDK's
    // `getUserByPhoneNumber` / `updateUser`; they are ports now, and the port
    // is a better place to assert from — `linkPhoneToUser` either binds the
    // number or raises `ConflictError`, which is the actual contract the route
    // turns into a 200 or a 409.
    ensureUserForPhone: vi.fn(),
    linkPhoneToUser: vi.fn(),
    // Mutable so the misconfigured-production block at the bottom can drop out
    // of local-dev mode without a second copy of every mock in this file.
    localDev: { enabled: true },
}));

// The account check `issueSession` makes before every mint. Stubbed to "live";
// the refusals themselves are covered below.
vi.mock('../../outbound/postgres/user-auth.js', async (orig) => ({
    ...(await orig<typeof import('../../outbound/postgres/user-auth.js')>()),
    getAccountBlock: vi.fn(async () => null),
}));

vi.mock('../../outbound/postgres/user-identity-write.js', async (orig) => ({
    ...(await orig<typeof import('../../outbound/postgres/user-identity-write.js')>()),
    ensureUserForPhone,
    linkPhoneToUser,
}));

vi.mock('../../../lib/twilio-verify.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/twilio-verify.js')>()),
    createVerification,
}));

// The dev magic-code branch keys off this. It moved out of the Firebase
// bootstrap in Phase D — being pointed at the local stack was never a fact
// about Firebase.
vi.mock('../../../lib/runtime-env.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/runtime-env.js')>()),
    isLocalDevStack: () => localDev.enabled,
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

// `/link` runs behind `requireAuth`, so the bearer has to resolve to a uid.
vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

vi.mock('../../outbound/postgres/user-profile-read.js', () => ({
    loadUserProfile: vi.fn().mockResolvedValue({
        displayName: 'Test Replier',
        handle: 'testreplier',
    }),
}));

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
        ensureUserForPhone.mockResolvedValue({ uid: 'mock-user-123', created: false });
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

    // A deactivated account keeps its phone number, so without the refusal the
    // number found the old uid and signed it straight back in.
    it.each([
        ['disabled', 'account_disabled'],
        ['deactivated', 'account_deactivated'],
    ] as const)('403s a %s account instead of issuing it a session', async (block, code) => {
        const { getAccountBlock } = await import('../../outbound/postgres/user-auth.js');
        vi.mocked(getAccountBlock).mockResolvedValueOnce(block);

        const res = await instance.request('/api/v1/auth/otp/verify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phoneNumber: '+15551234567', code: '123456' }),
        });

        expect(res.status).toBe(403);
        expect((await res.json()).error.code).toBe(code);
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
        instance.request('/api/v1/auth/otp/link', jsonRequest('POST', body, auth ? asUser('signed-in-uid') : {}));

    beforeEach(() => {
        instance = app();
        // Default: nobody owns the number yet, so the link succeeds.
        linkPhoneToUser.mockResolvedValue(undefined);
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
        expect(linkPhoneToUser).toHaveBeenCalledWith('signed-in-uid', '+15551234567');
    });

    it('409s when the number belongs to a different account', async () => {
        // Merging two identities is a real operation with real consequences;
        // it must not happen as a side effect of a settings form.
        linkPhoneToUser.mockRejectedValue(new ConflictError('That phone number is already in use'));

        const res = await link({ phoneNumber: '+15551234567', code: '123456' });

        expect(res.status).toBe(409);
        expect((await res.json()).error.code).toBe('PHONE_IN_USE');
    });

    it('is idempotent when the caller already holds the number', async () => {
        // The port absorbs this: re-binding a number the caller already holds
        // is a no-op success, not a conflict, so a double-submit must not error.
        linkPhoneToUser.mockResolvedValue(undefined);

        const res = await link({ phoneNumber: '+15551234567', code: '123456' });

        expect(res.status).toBe(200);
    });

    it('409s when another request claims the number mid-flight', async () => {
        // The race, as distinct from the case above: the lookup found nothing
        // and the write still lost. Both reach the caller as one reason.
        linkPhoneToUser.mockRejectedValue(new ConflictError('That phone number is already in use'));

        const res = await link({ phoneNumber: '+15551234567', code: '123456' });

        expect(res.status).toBe(409);
    });

    it('rejects a malformed code before touching the identity store', async () => {
        const res = await link({ phoneNumber: '+15551234567', code: 'abc' });

        expect(res.status).toBe(400);
        expect(linkPhoneToUser).not.toHaveBeenCalled();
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

    beforeEach(() => {
        instance = app();
        localDev.enabled = false;
        // Cast: `NODE_ENV` is typed as the literal union, and 'production' is
        // exactly the value under test.
        vi.stubEnv('NODE_ENV', 'production' as typeof process.env.NODE_ENV);
        ensureUserForPhone.mockResolvedValue({ uid: 'mock-user-123', created: false });
    });

    afterEach(() => {
        localDev.enabled = true;
    });

    // The regression this replaces: `verifyTurnstileToken` used to fail closed
    // on `!secret` in production, and the deployed Worker has never bound
    // `TURNSTILE_SECRET_KEY` while no client has ever sent a `captchaToken`.
    // Every production `/send` therefore 400'd `INVALID_CAPTCHA` before
    // reaching Twilio, and apps/public rendered that as "That phone number
    // doesn't look right" — an accusation aimed at a number that was fine.
    it('does not reject on captcha when Turnstile is unconfigured in production', async () => {
        vi.stubEnv('TURNSTILE_SECRET_KEY', undefined);
        const res = await instance.request('/api/v1/auth/otp/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phoneNumber: '+15551234567' }),
        });

        // 503 = it got PAST the captcha gate and stopped at the (also absent)
        // Twilio config, which is the next real check. The assertion that
        // matters is the negative one below: no captcha rejection.
        expect(res.status).toBe(503);
        const json = await res.json();
        expect(json.error.code).toBe('SMS_NOT_CONFIGURED');
    });

    it('still fails closed on /send when Turnstile IS configured and no token is sent', async () => {
        vi.stubEnv('TURNSTILE_SECRET_KEY', 'test-secret');
        try {
            const res = await instance.request('/api/v1/auth/otp/send', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ phoneNumber: '+15551234567' }),
            });

            expect(res.status).toBe(400);
            const json = await res.json();
            expect(json.error.code).toBe('INVALID_CAPTCHA');
        } finally {
            vi.stubEnv('TURNSTILE_SECRET_KEY', undefined);
        }
    });

    it('lets a signed-in creator linking a number through without a token, but not a responder', async () => {
        vi.stubEnv('TURNSTILE_SECRET_KEY', 'test-secret');
        const send = (init: RequestInit) => instance.request('/api/v1/auth/otp/send', init);
        const body = { phoneNumber: '+15551234567' };

        // 503 is the next check after the captcha: Twilio is not configured here.
        expect((await send(jsonRequest('POST', body, asUser('creator-1')))).status).toBe(503);

        const responder = await send(jsonRequest('POST', body, asUser('caller-1', 'responder')));
        expect((await responder.json()).error.code).toBe('INVALID_CAPTCHA');
        const garbage = await send(jsonRequest('POST', body, { authorization: 'Bearer nonsense' }));
        expect((await garbage.json()).error.code).toBe('INVALID_CAPTCHA');
    });

    it.each([
        ['+15550001234', 'SMS_NOT_CONFIGURED'], // past the captcha, stopped at the next check
        ['+15550011234', 'INVALID_CAPTCHA'],
        ['+12125550123', 'INVALID_CAPTCHA'],
    ])('exempts only the deploy probe numbers from the bot check: %s', async (phoneNumber, code) => {
        vi.stubEnv('TURNSTILE_SECRET_KEY', 'test-secret');
        const res = await instance.request('/api/v1/auth/otp/send', jsonRequest('POST', { phoneNumber }));
        expect((await res.json()).error.code).toBe(code);
    });

    it.each([
        ['our page and action', { success: true, action: 'phone-code', hostname: 'voxpop.audio' }, 'SMS_NOT_CONFIGURED'],
        ['a refused or replayed token', { success: false, 'error-codes': ['timeout-or-duplicate'] }, 'INVALID_CAPTCHA'],
        ['another action', { success: true, action: 'login', hostname: 'voxpop.audio' }, 'INVALID_CAPTCHA'],
        ['another hostname', { success: true, action: 'phone-code', hostname: 'localhost' }, 'INVALID_CAPTCHA'],
        ['no action or hostname', { success: true }, 'INVALID_CAPTCHA'],
    ])('checks where a Turnstile token came from: %s', async (_name, verdict, code) => {
        vi.stubEnv('TURNSTILE_SECRET_KEY', 'test-secret');
        vi.stubEnv('TURNSTILE_HOSTNAMES', 'voxpop.audio');
        vi.stubGlobal('fetch', vi.fn(async () => Response.json(verdict)));
        const res = await instance.request(
            '/api/v1/auth/otp/send',
            jsonRequest('POST', { phoneNumber: '+15551234567', captchaToken: 'token' }),
        );
        expect((await res.json()).error.code).toBe(code);
    });

    it('503s on /send instead of reporting a `pending` SMS it never dispatched', async () => {
        vi.stubEnv('TURNSTILE_SECRET_KEY', 'test-secret');
        vi.stubEnv('TURNSTILE_HOSTNAMES', 'voxpop.audio');
        const origFetch = global.fetch;
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, action: 'phone-code', hostname: 'voxpop.audio' }),
        } as unknown as Response)); // a minimal fetch Response; only ok/json are read

        try {
            const res = await instance.request('/api/v1/auth/otp/send', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ phoneNumber: '+15551234567', captchaToken: 'valid-token' }),
            });

            expect(res.status).toBe(503);
            const json = await res.json();
            expect(json.success).toBe(false);
            expect(json.error.code).toBe('SMS_NOT_CONFIGURED');
        } finally {
            vi.stubGlobal('fetch', origFetch);
            vi.stubEnv('TURNSTILE_SECRET_KEY', undefined);
        }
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
        const res = await instance.request(
            '/api/v1/auth/otp/link',
            jsonRequest('POST', { phoneNumber: '+15551234567', code: '123456' }, asUser('signed-in-uid')),
        );

        expect(res.status).toBe(400);
        expect(linkPhoneToUser).not.toHaveBeenCalled();
    });
});

describe('POST /api/v1/auth/otp/send with Twilio configured', () => {
    let instance: ReturnType<typeof app>;

    beforeEach(() => {
        instance = app();
        localDev.enabled = false;
        vi.stubEnv('NODE_ENV', 'production' as typeof process.env.NODE_ENV);
        vi.stubEnv('TURNSTILE_SECRET_KEY', undefined);
        vi.stubEnv('TWILIO_ACCOUNT_SID', 'AC00000000000000000000000000000000');
        vi.stubEnv('TWILIO_AUTH_TOKEN', 'test-token');
        vi.stubEnv('TWILIO_VERIFY_SERVICE_SID', 'VA00000000000000000000000000000000');
    });

    afterEach(() => {
        localDev.enabled = true;
    });

    const send = () =>
        instance.request('/api/v1/auth/otp/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phoneNumber: '+15551234567' }),
        });

    it('dispatches through Twilio Verify', async () => {
        createVerification.mockResolvedValueOnce({ status: 'pending' });
        const res = await send();
        expect(res.status).toBe(200);
        expect(createVerification).toHaveBeenCalledWith(
            {
                accountSid: 'AC00000000000000000000000000000000',
                authToken: 'test-token',
                serviceSid: 'VA00000000000000000000000000000000',
            },
            { to: '+15551234567', channel: 'sms' },
        );
    });

    // Every Twilio refusal used to come back as one `SMS_SEND_FAILED`, which
    // the clients render as "Something went wrong. Please try again." The
    // mapping itself is covered in lib/twilio-verify-errors.test.ts. This
    // checks the route passes it through: Twilio's code in, status + code out.
    it.each([
        [60205, 400, 'SMS_LANDLINE'],
        [60410, 400, 'SMS_BLOCKED'],
        [60203, 429, 'TOO_MANY_REQUESTS'],
        [20003, 503, 'SMS_NOT_CONFIGURED'],
    ])('answers Twilio %i with %i %s', async (twilioCode, status, code) => {
        createVerification.mockRejectedValueOnce(Object.assign(new Error('twilio'), { code: twilioCode, status: 400 }));
        const res = await send();
        expect(res.status).toBe(status);
        const json = await res.json();
        expect(json.error.code).toBe(code);
        expect(typeof json.requestId).toBe('string');
    });

    it('keeps SMS_SEND_FAILED when the call fails without a Twilio code', async () => {
        createVerification.mockRejectedValueOnce(new Error('Network connection failed'));
        const res = await send();
        expect(res.status).toBe(400);
        expect((await res.json()).error.code).toBe('SMS_SEND_FAILED');
    });
});
