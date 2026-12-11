import { describe, it, expect, vi, afterEach } from 'vitest';
import {
    TwilioVerifyError,
    checkVerification,
    createVerification,
    getTwilioVerifyConfig,
    twilioVerifyHealth,
} from './twilio-verify.js';
import { classifyOtpSendFailure } from './twilio-verify-errors.js';

const CONFIG = {
    accountSid: 'AC00000000000000000000000000000000',
    authToken: 'test-auth-token',
    serviceSid: 'VA00000000000000000000000000000000',
};

describe('twilio-verify', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });

    it('reports unconfigured when any required env var is missing', () => {
        vi.stubEnv('TWILIO_ACCOUNT_SID', 'AC123');
        vi.stubEnv('TWILIO_AUTH_TOKEN', 'tok');
        vi.stubEnv('TWILIO_VERIFY_SERVICE_SID', '');

        expect(getTwilioVerifyConfig()).toBeNull();
        expect(twilioVerifyHealth()).toEqual({ configured: false });
    });

    it('reports configured when all three env vars are set', () => {
        vi.stubEnv('TWILIO_ACCOUNT_SID', CONFIG.accountSid);
        vi.stubEnv('TWILIO_AUTH_TOKEN', CONFIG.authToken);
        vi.stubEnv('TWILIO_VERIFY_SERVICE_SID', CONFIG.serviceSid);

        expect(getTwilioVerifyConfig()).toEqual(CONFIG);
        expect(twilioVerifyHealth()).toEqual({ configured: true });
    });

    it('POSTs form-encoded Basic-Auth request to Verifications without setting cache mode', async () => {
        const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
            new Response(JSON.stringify({ status: 'pending' }), {
                status: 201,
                headers: { 'Content-Type': 'application/json' },
            }),
        );

        const res = await createVerification(CONFIG, { to: '+15551234567', channel: 'sms' });
        expect(res).toEqual({ status: 'pending' });

        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe(`https://verify.twilio.com/v2/Services/${CONFIG.serviceSid}/Verifications`);
        expect(init?.method).toBe('POST');
        // workerd rejects cache: 'default'; never set a cache mode.
        expect(init).not.toHaveProperty('cache');
        const headers = init?.headers as Record<string, string>;
        expect(headers.Authorization).toBe(`Basic ${btoa(`${CONFIG.accountSid}:${CONFIG.authToken}`)}`);
        expect(headers['Content-Type']).toBe('application/x-www-form-urlencoded');
        expect(init?.body).toBe('To=%2B15551234567&Channel=sms');
    });

    it('POSTs form-encoded Basic-Auth request to VerificationCheck', async () => {
        const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
            new Response(JSON.stringify({ status: 'approved' }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            }),
        );

        const res = await checkVerification(CONFIG, { to: '+15551234567', code: '654321' });
        expect(res).toEqual({ status: 'approved' });

        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe(`https://verify.twilio.com/v2/Services/${CONFIG.serviceSid}/VerificationCheck`);
        expect(init?.body).toBe('To=%2B15551234567&Code=654321');
    });

    it('throws TwilioVerifyError with numeric Twilio code that classifyOtpSendFailure recognises', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    code: 60200,
                    message: 'Invalid parameter: To',
                    more_info: 'https://www.twilio.com/docs/errors/60200',
                    status: 400,
                }),
                { status: 400, headers: { 'Content-Type': 'application/json' } },
            ),
        );

        let caught: unknown;
        try {
            await createVerification(CONFIG, { to: '+15550000000', channel: 'sms' });
        } catch (err) {
            caught = err;
        }

        expect(caught).toBeInstanceOf(TwilioVerifyError);
        expect(caught).toMatchObject({
            status: 400,
            code: 60200,
            message: 'Invalid parameter: To',
        });
        expect(classifyOtpSendFailure(caught)).toMatchObject({
            status: 400,
            code: 'SMS_INVALID_NUMBER',
            twilioCode: 60200,
        });
    });

    it('throws TwilioVerifyError without code on non-JSON error responses', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
            new Response('Bad Gateway', { status: 502 }),
        );

        await expect(
            createVerification(CONFIG, { to: '+15551234567', channel: 'sms' }),
        ).rejects.toMatchObject({
            name: 'TwilioVerifyError',
            status: 502,
            code: undefined,
        });
    });
});
