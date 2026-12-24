import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createHmac } from 'node:crypto';
import type { CallForwardingConfig, NumberKind } from 'shared/types/records';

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

const { app } = await import('../../../app.js');
const ivrServiceMod = await import('../../../lib/ivr-service.js');
const forwardingMod = await import('../../../lib/forwarding.js');

const forwardingConfig = (numberKind: NumberKind): CallForwardingConfig => ({
    phoneNumber: '+15551234567',
    lineType: 'mobile',
    carrier: 'verizon',
    numberKind,
    voxpopNumber: '+15558881234',
    verificationStatus: 'pending',
    verificationAttempts: 0,
    enabled: false,
    createdAt: new Date('2026-06-01T00:00:00Z'),
    updatedAt: new Date('2026-06-01T00:00:00Z'),
});

const AUTH_TOKEN = 'test-twilio-auth-token-abcdef123456';
const BASE = 'https://telephony.test';
const formContent = 'application/x-www-form-urlencoded';

/**
 * Recompute the X-Twilio-Signature the same way Twilio (and our middleware)
 * does: HMAC-SHA1 over the full request URL plus each POST param appended
 * sorted by key, base64. Keeping this in the test rather than importing
 * twilio's internals asserts we honor the documented public algorithm.
 */
function twilioSignature(url: string, params: Record<string, string>): string {
    const data = Object.keys(params)
        .sort()
        .reduce((acc, k) => acc + k + params[k], url);
    return createHmac('sha1', AUTH_TOKEN).update(Buffer.from(data, 'utf-8')).digest('base64');
}

/** POST to a webhook path with a valid Twilio signature over BASE + path. */
function signedPost(path: string, params: Record<string, string> = {}) {
    const body = new URLSearchParams(params).toString();
    const signature = twilioSignature(`${BASE}${path}`, params);
    return app().request(path, {
        method: 'POST',
        headers: { 'content-type': formContent, 'x-twilio-signature': signature },
        body,
    });
}

beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('TWILIO_AUTH_TOKEN', AUTH_TOKEN);
    vi.stubEnv('TELEPHONY_PUBLIC_BASE_URL', BASE);
});

describe('POST /webhooks/sip — Twilio signature auth', () => {
    it('returns 403 without a signature header', async () => {
        const res = await app().request('/webhooks/sip', {
            method: 'POST',
            headers: { 'content-type': formContent },
            body: 'To=sip%3Aalice%40voxpop',
        });
        expect(res.status).toBe(403);
        expect(ivrServiceMod.ivrService.handleIncomingCall).not.toHaveBeenCalled();
    });

    it('returns 403 on an invalid signature', async () => {
        const res = await app().request('/webhooks/sip', {
            method: 'POST',
            headers: { 'content-type': formContent, 'x-twilio-signature': 'not-a-valid-signature' },
            body: 'To=sip%3Aalice%40voxpop',
        });
        expect(res.status).toBe(403);
        expect(ivrServiceMod.ivrService.handleIncomingCall).not.toHaveBeenCalled();
    });

    it('returns 503 when TWILIO_AUTH_TOKEN is unset', async () => {
        vi.stubEnv('TWILIO_AUTH_TOKEN', undefined);
        const res = await signedPost('/webhooks/sip', { To: 'sip:alice@voxpop' });
        expect(res.status).toBe(503);
    });

    it('routes a validly-signed call through ivrService.handleIncomingCall', async () => {
        vi.mocked(ivrServiceMod.ivrService.handleIncomingCall).mockResolvedValue([
            { type: 'say', text: 'hi' },
            { type: 'hangup' },
        ]);

        const res = await signedPost('/webhooks/sip', {
            To: 'sip:alice@voxpop',
            From: '+15551234567',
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
        const res = await signedPost('/webhooks/sip', { To: 'sip:alice@voxpop' });
        expect(res.status).toBe(200);
        const text = await res.text();
        expect(text).toContain('error occurred');
    });
});

describe('POST /webhooks/sip/handle-input', () => {
    it('routes validly-signed digits with defer and serializes Play + Record TwiML', async () => {
        vi.mocked(ivrServiceMod.ivrService.handleDigitInput).mockResolvedValue([
            { type: 'play', url: 'https://api.antiphony.dev/api/v1/audio?url=blobs%2Fapp%2Fcid&format=mp3' },
            { type: 'record', actionUrl: '/webhooks/sip/record?promptPostId=p1&ownerUid=u-1', maxLengthSeconds: 180 },
        ]);

        const res = await signedPost('/webhooks/sip/handle-input?userId=u-1', {
            Digits: '123',
        });

        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toContain('text/xml');
        const text = await res.text();
        expect(text).toContain('<Play>https://api.antiphony.dev/api/v1/audio?url=blobs%2Fapp%2Fcid&amp;format=mp3</Play>');
        expect(text).toContain('<Record ');
        expect(ivrServiceMod.ivrService.handleDigitInput).toHaveBeenCalledWith(
            expect.objectContaining({
                userId: 'u-1',
                digits: '123',
                defer: expect.any(Function),
            }),
        );
    });
});

describe('POST /webhooks/sip/verify-callback', () => {
    it('returns 403 without a signature', async () => {
        const res = await app().request('/webhooks/sip/verify-callback?uid=u-1', {
            method: 'POST',
            headers: { 'content-type': formContent },
            body: '',
        });
        expect(res.status).toBe(403);
    });

    it('says "missing user reference" without uid query param', async () => {
        const res = await signedPost('/webhooks/sip/verify-callback', {});
        expect(res.status).toBe(200);
        const text = await res.text();
        expect(text).toContain('Missing user reference');
    });

    it('marks verified on free-tier ForwardedFrom match', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(forwardingConfig('shared'));

        const res = await signedPost('/webhooks/sip/verify-callback?uid=u-1', {
            ForwardedFrom: '+15551234567',
        });

        expect(res.status).toBe(200);
        expect(forwardingMod.updateVerificationStatus).toHaveBeenCalledWith('u-1', 'verified');
    });

    it('marks verified on a dedicated number when Called matches it', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(forwardingConfig('dedicated'));

        const res = await signedPost('/webhooks/sip/verify-callback?uid=u-1', {
            Called: '+15558881234',
        });

        expect(res.status).toBe(200);
        expect(forwardingMod.updateVerificationStatus).toHaveBeenCalledWith('u-1', 'verified');
    });

    it('marks failed when ForwardedFrom does not match', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(forwardingConfig('shared'));

        const res = await signedPost('/webhooks/sip/verify-callback?uid=u-1', {
            ForwardedFrom: '+19999999999',
        });

        expect(res.status).toBe(200);
        expect(forwardingMod.updateVerificationStatus).toHaveBeenCalledWith(
            'u-1',
            'failed',
            expect.any(String),
        );
    });

    it('says "no forwarding" when getForwardingConfig returns null', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(null);
        const res = await signedPost('/webhooks/sip/verify-callback?uid=u-1', {});
        expect(res.status).toBe(200);
        const text = await res.text();
        expect(text).toContain('No forwarding');
    });
});
