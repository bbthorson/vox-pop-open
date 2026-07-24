import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../../lib/forwarding.js', () => ({
    getForwardingConfig: vi.fn(),
    setupForwarding: vi.fn(),
    removeForwarding: vi.fn(),
    updateVerificationStatus: vi.fn(),
}));

vi.mock('../../../lib/twilio-numbers.js', () => ({
    placeVerificationCall: vi.fn(),
}));

vi.mock('../../../lib/config.js', () => ({
    getWebBaseUrl: () => 'https://web.test',
    getTelephonyBaseUrl: () => 'https://telephony.test',
}));

process.env.LOG_LEVEL = 'silent';

const { app } = await import('../../../app.js');
const forwardingMod = await import('../../../lib/forwarding.js');
const twilioNumbersMod = await import('../../../lib/twilio-numbers.js');

const bearer = { authorization: 'Bearer user-token' };
const json = { 'content-type': 'application/json' };

const sampleConfig = {
    phoneNumber: '+15551234567',
    lineType: 'mobile',
    carrier: 'verizon',
    tier: 'free',
    voxpopNumber: '+15558881234',
    twilioNumberSid: null,
    verificationStatus: 'pending',
    verificationAttempts: 0,
    failureReason: null,
    enabled: false,
};

beforeEach(() => {
    vi.resetAllMocks();
});

afterEach(() => {
    vi.resetAllMocks();
});

describe('GET /users/me/call-forwarding', () => {
    it('returns 401 without bearer', async () => {
        const res = await app().request('/users/me/call-forwarding');
        expect(res.status).toBe(401);
    });

    it('returns the config for the bearer-resolved user', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(sampleConfig as never);
        const res = await app().request('/users/me/call-forwarding', { headers: bearer });
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.phoneNumber).toBe('+15551234567');
        expect(forwardingMod.getForwardingConfig).toHaveBeenCalledWith({
            mode: 'user',
            bearer: 'user-token',
        });
    });

    it('returns 404 when no config exists', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(null);
        const res = await app().request('/users/me/call-forwarding', { headers: bearer });
        expect(res.status).toBe(404);
    });
});

describe('POST /users/me/call-forwarding', () => {
    const body = { uid: 'u-1', phoneNumber: '+15551234567', tier: 'free' };

    it('returns 401 without bearer', async () => {
        const res = await app().request('/users/me/call-forwarding', {
            method: 'POST',
            headers: json,
            body: JSON.stringify(body),
        });
        expect(res.status).toBe(401);
    });

    it('returns 409 when a config already exists', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(sampleConfig as never);

        const res = await app().request('/users/me/call-forwarding', {
            method: 'POST',
            headers: { ...bearer, ...json },
            body: JSON.stringify(body),
        });
        expect(res.status).toBe(409);
        expect(forwardingMod.setupForwarding).not.toHaveBeenCalled();
    });

    it('calls setupForwarding and returns the config', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(null);
        vi.mocked(forwardingMod.setupForwarding).mockResolvedValue({
            config: sampleConfig,
            instructions: { lines: [], deactivateCode: null },
        } as never);

        const res = await app().request('/users/me/call-forwarding', {
            method: 'POST',
            headers: { ...bearer, ...json },
            body: JSON.stringify(body),
        });

        expect(res.status).toBe(200);
        expect(forwardingMod.setupForwarding).toHaveBeenCalledWith(
            'user-token',
            'u-1',
            '+15551234567',
            'free',
        );
    });

    it('returns 400 on invalid input', async () => {
        const res = await app().request('/users/me/call-forwarding', {
            method: 'POST',
            headers: { ...bearer, ...json },
            body: JSON.stringify({ uid: 'u-1', phoneNumber: 'invalid', tier: 'free' }),
        });
        expect(res.status).toBe(400);
    });
});

describe('DELETE /users/me/call-forwarding', () => {
    it('returns 401 without bearer', async () => {
        const res = await app().request('/users/me/call-forwarding', { method: 'DELETE' });
        expect(res.status).toBe(401);
    });

    it('calls removeForwarding and returns 204', async () => {
        vi.mocked(forwardingMod.removeForwarding).mockResolvedValue(undefined);
        const res = await app().request('/users/me/call-forwarding', {
            method: 'DELETE',
            headers: bearer,
        });
        expect(res.status).toBe(204);
        expect(forwardingMod.removeForwarding).toHaveBeenCalledWith('user-token');
    });
});

describe('POST /users/me/call-forwarding/verify', () => {
    it('returns 401 without bearer', async () => {
        const res = await app().request('/users/me/call-forwarding/verify', {
            method: 'POST',
            headers: json,
            body: JSON.stringify({ uid: 'u-1' }),
        });
        expect(res.status).toBe(401);
    });

    it('returns 404 if no config exists', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(null);
        const res = await app().request('/users/me/call-forwarding/verify', {
            method: 'POST',
            headers: { ...bearer, ...json },
            body: JSON.stringify({ uid: 'u-1' }),
        });
        expect(res.status).toBe(404);
    });

    it('returns 409 if already verified', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue({
            ...sampleConfig,
            verificationStatus: 'verified',
        } as never);
        const res = await app().request('/users/me/call-forwarding/verify', {
            method: 'POST',
            headers: { ...bearer, ...json },
            body: JSON.stringify({ uid: 'u-1' }),
        });
        expect(res.status).toBe(409);
    });

    it('places a verification call and updates status to verifying', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(sampleConfig as never);
        vi.mocked(twilioNumbersMod.placeVerificationCall).mockResolvedValue('CA-test-sid');

        const res = await app().request('/users/me/call-forwarding/verify', {
            method: 'POST',
            headers: { ...bearer, ...json },
            body: JSON.stringify({ uid: 'u-1' }),
        });

        expect(res.status).toBe(200);
        expect(forwardingMod.updateVerificationStatus).toHaveBeenCalledWith(
            'u-1', // status writes are connector-owned: explicit uid, system-auth
            'verifying',
            undefined,
            1, // sampleConfig has verificationAttempts: 0 → next attempt is 1
        );
        expect(twilioNumbersMod.placeVerificationCall).toHaveBeenCalled();
    });
});
