import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../lib/lookup.js', () => ({
    lookupLineType: vi.fn(),
}));

// The route authenticates by asking the BFF who the bearer belongs to.
vi.mock('../../../lib/forwarding.js', () => ({
    resolveViewer: vi.fn(),
    getForwardingConfig: vi.fn(),
    setupForwarding: vi.fn(),
    removeForwarding: vi.fn(),
    updateVerificationStatus: vi.fn(),
    findUserByForwardedPhone: vi.fn(),
    findUserByDedicatedNumber: vi.fn(),
}));

process.env.LOG_LEVEL = 'silent';

const { app } = await import('../../../app.js');
const lookupMod = await import('../../../lib/lookup.js');
const forwardingMod = await import('../../../lib/forwarding.js');
const { ApiClientError } = await import('../../../lib/api-client.js');

const bearer = { authorization: 'Bearer user-token' };

beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(forwardingMod.resolveViewer).mockResolvedValue({ uid: 'u-1', tier: 'creator_pro' });
});

describe('GET /users/me/phone-lookup', () => {
    it('returns 401 without bearer', async () => {
        const res = await app().request('/users/me/phone-lookup?phone=%2B15551234567');
        expect(res.status).toBe(401);
    });

    // Regression: a presence-only check made this an open, per-call-billed
    // Twilio Lookup proxy — any bearer string at all returned 200.
    it('returns 401 when the bearer does not verify, without calling Twilio', async () => {
        vi.mocked(forwardingMod.resolveViewer).mockRejectedValue(
            new ApiClientError(401, '/api/v1/users/me', 'unauthorized'),
        );

        const res = await app().request('/users/me/phone-lookup?phone=%2B15551234567', {
            headers: { authorization: 'Bearer totally-not-a-real-token' },
        });

        expect(res.status).toBe(401);
        expect(lookupMod.lookupLineType).not.toHaveBeenCalled();
    });

    it('returns 403 when the viewer has no profile yet', async () => {
        vi.mocked(forwardingMod.resolveViewer).mockResolvedValue(null);

        const res = await app().request('/users/me/phone-lookup?phone=%2B15551234567', {
            headers: bearer,
        });

        expect(res.status).toBe(403);
        expect(lookupMod.lookupLineType).not.toHaveBeenCalled();
    });

    it('returns 400 without phone param', async () => {
        const res = await app().request('/users/me/phone-lookup', { headers: bearer });
        expect(res.status).toBe(400);
        expect(lookupMod.lookupLineType).not.toHaveBeenCalled();
    });

    // Junk must not reach Twilio — a lookup is a billed call.
    it('returns 400 on a malformed number without calling Twilio', async () => {
        const res = await app().request('/users/me/phone-lookup?phone=not-a-number', {
            headers: bearer,
        });
        expect(res.status).toBe(400);
        expect(lookupMod.lookupLineType).not.toHaveBeenCalled();
    });

    it('returns the line-type result', async () => {
        vi.mocked(lookupMod.lookupLineType).mockResolvedValue({
            lineType: 'mobile',
            carrier: 'verizon',
            mobileCountryCode: '310',
            mobileNetworkCode: '012',
        });

        const res = await app().request('/users/me/phone-lookup?phone=%2B15551234567', {
            headers: bearer,
        });

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.lineType).toBe('mobile');
        expect(body.data.carrier).toBe('verizon');
        expect(lookupMod.lookupLineType).toHaveBeenCalledWith('+15551234567');
    });
});
