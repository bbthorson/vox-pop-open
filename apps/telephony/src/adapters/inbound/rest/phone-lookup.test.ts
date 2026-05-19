import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../lib/lookup.js', () => ({
    lookupLineType: vi.fn(),
}));

process.env.LOG_LEVEL = 'silent';

const { app } = await import('../../../app.js');
const lookupMod = await import('../../../lib/lookup.js');

const bearer = { authorization: 'Bearer user-token' };

beforeEach(() => {
    vi.resetAllMocks();
});

describe('GET /users/me/phone-lookup', () => {
    it('returns 401 without bearer', async () => {
        const res = await app().request('/users/me/phone-lookup?phone=%2B15551234567');
        expect(res.status).toBe(401);
    });

    it('returns 400 without phone param', async () => {
        const res = await app().request('/users/me/phone-lookup', { headers: bearer });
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
