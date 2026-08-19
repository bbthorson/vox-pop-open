import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHmac } from 'node:crypto';

/**
 * Multi-origin Twilio signature validation.
 *
 * Twilio stores the webhook URL on each NUMBER and signs the URL it actually
 * called. During an origin migration those disagree number-by-number: some
 * still name the old host, some the new one. A signature check that rebuilds
 * exactly one URL 403s every number on the other side — dropping real inbound
 * calls, with the only symptom being callers hearing a Twilio error.
 *
 * The concrete case these tests were written from: +1 (262) 810-3616 still had
 * `https://vox-pop-telephony.bbthorson.workers.dev/webhooks/sip` stored while
 * the service was being moved to `telephony.voxpop.audio`.
 */

// Mock shapes must match the real modules' exports — `ivrService` is a class
// INSTANCE, not loose functions. A wrong shape here still lets the signature
// assertions "pass": the middleware admits the request and the handler then
// 500s, so `not.toBe(403)` is satisfied by a broken route. The tests below
// assert 200 for exactly that reason.
vi.mock('../lib/ivr-service.js', () => ({
    ivrService: {
        handleIncomingCall: vi.fn(async () => '<Response></Response>'),
        handleDigitInput: vi.fn(),
        handleRecordingComplete: vi.fn(),
    },
}));
vi.mock('../lib/forwarding.js', () => ({
    getForwardingConfig: vi.fn(),
    updateVerificationStatus: vi.fn(),
    findUserByForwardedPhone: vi.fn(async () => null),
    findUserByDedicatedNumber: vi.fn(async () => null),
}));

process.env.LOG_LEVEL = 'silent';

const { app } = await import('../app.js');

const AUTH_TOKEN = 'test-twilio-auth-token-abcdef123456';
const CANONICAL = 'https://telephony.voxpop.audio';
const LEGACY = 'https://vox-pop-telephony.bbthorson.workers.dev';
const formContent = 'application/x-www-form-urlencoded';

const originalToken = process.env.TWILIO_AUTH_TOKEN;
const originalBase = process.env.TELEPHONY_PUBLIC_BASE_URL;

function twilioSignature(url: string, params: Record<string, string>): string {
    const data = Object.keys(params)
        .sort()
        .reduce((acc, k) => acc + k + params[k], url);
    return createHmac('sha1', AUTH_TOKEN).update(Buffer.from(data, 'utf-8')).digest('base64');
}

/** POST signed as though Twilio had called `origin + path`. */
function signedPostFrom(origin: string, path: string, params: Record<string, string> = {}) {
    const body = new URLSearchParams(params).toString();
    const signature = twilioSignature(`${origin}${path}`, params);
    return app().request(path, {
        method: 'POST',
        headers: { 'content-type': formContent, 'x-twilio-signature': signature },
        body,
    });
}

beforeEach(() => {
    vi.resetAllMocks();
    process.env.TWILIO_AUTH_TOKEN = AUTH_TOKEN;
    process.env.TELEPHONY_PUBLIC_BASE_URL = `${CANONICAL},${LEGACY}`;
});

afterEach(() => {
    if (originalToken === undefined) delete process.env.TWILIO_AUTH_TOKEN;
    else process.env.TWILIO_AUTH_TOKEN = originalToken;
    if (originalBase === undefined) delete process.env.TELEPHONY_PUBLIC_BASE_URL;
    else process.env.TELEPHONY_PUBLIC_BASE_URL = originalBase;
});

describe('Twilio signature validation across multiple origins', () => {
    it('accepts a webhook signed against the canonical origin', async () => {
        const res = await signedPostFrom(CANONICAL, '/webhooks/sip', { From: '+15551234567' });
        expect(res.status).toBe(200);
    });

    // The regression that motivated the list: an unmigrated number.
    it('accepts a webhook signed against the legacy workers.dev origin', async () => {
        const res = await signedPostFrom(LEGACY, '/webhooks/sip', { From: '+15551234567' });
        expect(res.status).toBe(200);
    });

    it('still rejects an origin that is neither configured nor the request host', async () => {
        const res = await signedPostFrom('https://attacker.example', '/webhooks/sip', {
            From: '+15551234567',
        });
        expect(res.status).toBe(403);
    });

    // Widening the accepted URLs must not widen the accepted KEYS. Only Twilio
    // can produce a valid HMAC, and that is what the check actually rests on.
    it('rejects a correctly-shaped signature computed with the wrong auth token', async () => {
        const body = new URLSearchParams({ From: '+15551234567' }).toString();
        const wrong = createHmac('sha1', 'not-the-real-token')
            .update(Buffer.from(`${CANONICAL}/webhooks/sipFrom+15551234567`, 'utf-8'))
            .digest('base64');
        const res = await app().request('/webhooks/sip', {
            method: 'POST',
            headers: { 'content-type': formContent, 'x-twilio-signature': wrong },
            body,
        });
        expect(res.status).toBe(403);
    });

    // A single un-listed origin must keep working — this is the pre-existing
    // behaviour and the config's most common shape.
    it('accepts a single (non-list) configured origin', async () => {
        process.env.TELEPHONY_PUBLIC_BASE_URL = CANONICAL;
        const res = await signedPostFrom(CANONICAL, '/webhooks/sip', { From: '+15551234567' });
        expect(res.status).toBe(200);
    });
});
