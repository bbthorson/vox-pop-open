import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../../lib/ivr-service.js', () => ({
    ivrService: {
        handleIncomingCall: vi.fn(),
        handleDigitInput: vi.fn(),
        handleRecordingComplete: vi.fn(),
    },
}));

vi.mock('../../../lib/forwarding.js', () => ({
    getForwardingConfig: vi.fn(),
    updateVerificationStatus: vi.fn(),
}));

process.env.LOG_LEVEL = 'silent';

const { app } = await import('../../../app.js');
const ivrServiceMod = await import('../../../lib/ivr-service.js');
const forwardingMod = await import('../../../lib/forwarding.js');

const SYSTEM_TOKEN = 'test-system-token-xyz-abcdef-1234'; // 32 chars
const systemAuth = { authorization: `Bearer ${SYSTEM_TOKEN}` };
const formContent = 'application/x-www-form-urlencoded';

const originalToken = process.env.SYSTEM_AUTH_TOKEN;

beforeEach(() => {
    vi.resetAllMocks();
    process.env.SYSTEM_AUTH_TOKEN = SYSTEM_TOKEN;
});

afterEach(() => {
    if (originalToken === undefined) {
        delete process.env.SYSTEM_AUTH_TOKEN;
    } else {
        process.env.SYSTEM_AUTH_TOKEN = originalToken;
    }
});

describe('POST /webhooks/sip', () => {
    it('returns 401 without system-auth', async () => {
        const res = await app().request('/webhooks/sip', {
            method: 'POST',
            headers: { 'content-type': formContent },
            body: 'To=sip%3Aalice%40voxpop',
        });
        expect(res.status).toBe(401);
        expect(ivrServiceMod.ivrService.handleIncomingCall).not.toHaveBeenCalled();
    });

    it('returns 503 when SYSTEM_AUTH_TOKEN unset', async () => {
        delete process.env.SYSTEM_AUTH_TOKEN;
        const res = await app().request('/webhooks/sip', {
            method: 'POST',
            headers: { ...systemAuth, 'content-type': formContent },
            body: 'To=sip%3Aalice%40voxpop',
        });
        expect(res.status).toBe(503);
    });

    it('routes through ivrService.handleIncomingCall', async () => {
        vi.mocked(ivrServiceMod.ivrService.handleIncomingCall).mockResolvedValue([
            { type: 'say', text: 'hi' },
            { type: 'hangup' },
        ]);

        const res = await app().request('/webhooks/sip', {
            method: 'POST',
            headers: { ...systemAuth, 'content-type': formContent },
            body: 'To=sip%3Aalice%40voxpop&From=%2B15551234567',
        });

        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toContain('text/xml');
        const text = await res.text();
        expect(text).toContain('<Say>hi</Say>');
        expect(ivrServiceMod.ivrService.handleIncomingCall).toHaveBeenCalledWith(
            expect.objectContaining({ toAddress: 'sip:alice@voxpop', callerPhoneNumber: '+15551234567' }),
        );
    });

    it('serves a friendly error TwiML when the service throws', async () => {
        vi.mocked(ivrServiceMod.ivrService.handleIncomingCall).mockRejectedValue(new Error('boom'));
        const res = await app().request('/webhooks/sip', {
            method: 'POST',
            headers: { ...systemAuth, 'content-type': formContent },
            body: 'To=sip%3Aalice%40voxpop',
        });
        expect(res.status).toBe(200);
        const text = await res.text();
        expect(text).toContain('error occurred');
    });
});

describe('POST /webhooks/sip/verify-callback', () => {
    it('returns 401 without system-auth', async () => {
        const res = await app().request('/webhooks/sip/verify-callback?uid=u-1', {
            method: 'POST',
            headers: { 'content-type': formContent },
            body: '',
        });
        expect(res.status).toBe(401);
    });

    it('says "missing user reference" without uid query param', async () => {
        const res = await app().request('/webhooks/sip/verify-callback', {
            method: 'POST',
            headers: { ...systemAuth, 'content-type': formContent },
            body: '',
        });
        expect(res.status).toBe(200);
        const text = await res.text();
        expect(text).toContain('Missing user reference');
    });

    it('marks verified on free-tier ForwardedFrom match', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue({
            phoneNumber: '+15551234567',
            tier: 'free',
            voxpopNumber: '+15558881234',
        } as never);

        const res = await app().request('/webhooks/sip/verify-callback?uid=u-1', {
            method: 'POST',
            headers: { ...systemAuth, 'content-type': formContent },
            body: 'ForwardedFrom=%2B15551234567',
        });

        expect(res.status).toBe(200);
        expect(forwardingMod.updateVerificationStatus).toHaveBeenCalledWith(
            { mode: 'system', uid: 'u-1' },
            'verified',
        );
    });

    it('marks failed when ForwardedFrom does not match', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue({
            phoneNumber: '+15551234567',
            tier: 'free',
            voxpopNumber: '+15558881234',
        } as never);

        const res = await app().request('/webhooks/sip/verify-callback?uid=u-1', {
            method: 'POST',
            headers: { ...systemAuth, 'content-type': formContent },
            body: 'ForwardedFrom=%2B19999999999',
        });

        expect(res.status).toBe(200);
        expect(forwardingMod.updateVerificationStatus).toHaveBeenCalledWith(
            { mode: 'system', uid: 'u-1' },
            'failed',
            expect.any(String),
        );
    });

    it('says "no forwarding" when getForwardingConfig returns null', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(null);
        const res = await app().request('/webhooks/sip/verify-callback?uid=u-1', {
            method: 'POST',
            headers: { ...systemAuth, 'content-type': formContent },
            body: '',
        });
        expect(res.status).toBe(200);
        const text = await res.text();
        expect(text).toContain('No forwarding');
    });
});
