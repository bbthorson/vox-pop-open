import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Tests for the connector-config migration of forwarding.ts (Plan B B3').
 * Mocks the core-api HTTP client and asserts forwarding talks the new
 * connector-config control plane (user config CRUD) + ingestion plane
 * (system config read, system status report), and maps the connector-config
 * record back to the CallForwardingConfig shape its callers expect.
 */

vi.mock('./core-api-client.js', async (orig) => ({
    ...(await orig<typeof import('./core-api-client.js')>()),
    coreApiRequest: vi.fn(),
}));
vi.mock('./lookup.js', () => ({
    lookupLineType: vi.fn(async () => ({ lineType: 'mobile', carrier: 'verizon' })),
}));
vi.mock('./carrier-codes.js', () => ({
    getForwardingInstructions: vi.fn(() => ({ steps: ['dial *72'] })),
}));
vi.mock('./twilio-numbers.js', () => ({
    provisionDedicatedNumber: vi.fn(async () => ({ phoneNumber: '+15557770000', sid: 'PN-1' })),
    releaseDedicatedNumber: vi.fn(async () => undefined),
}));

const { coreApiRequest } = await import('./core-api-client.js');
const {
    getForwardingConfig,
    setupForwarding,
    removeForwarding,
    updateVerificationStatus,
} = await import('./forwarding.js');

function mkRecord(overrides: Record<string, unknown> = {}) {
    return {
        connectorType: 'telephony',
        ownerId: 'u-1',
        settings: {
            phoneNumber: '+15551234567',
            lineType: 'mobile',
            carrier: 'verizon',
            tier: 'free',
            voxpopNumber: '+15558881234',
            twilioNumberSid: null,
        },
        secretRef: null,
        enabled: false,
        status: { state: 'pending', data: { verificationStatus: 'pending', verificationAttempts: 0 } },
        createdAt: '2026-06-01T00:00:00Z',
        updatedAt: '2026-06-01T00:00:00Z',
        ...overrides,
    };
}

// clearAllMocks (not resetAllMocks) — keep the vi.mock factory implementations
// (lookupLineType, provisionDedicatedNumber, …) while clearing call history.
beforeEach(() => vi.clearAllMocks());

describe('getForwardingConfig', () => {
    it('user mode reads the control-plane config and maps it', async () => {
        vi.mocked(coreApiRequest).mockResolvedValue({ success: true, data: mkRecord() });

        const config = await getForwardingConfig({ mode: 'user', bearer: 'tok' });

        expect(coreApiRequest).toHaveBeenCalledWith('/api/v1/connectors/telephony/config', {
            auth: { mode: 'user', bearer: 'tok' },
            service: 'voxpop',
        });
        expect(config).toMatchObject({
            phoneNumber: '+15551234567',
            tier: 'free',
            voxpopNumber: '+15558881234',
            verificationStatus: 'pending',
            verificationAttempts: 0,
            enabled: false,
        });
    });

    it('system mode reads via the system ingestion endpoint with ownerId', async () => {
        vi.mocked(coreApiRequest).mockResolvedValue({ success: true, data: mkRecord() });

        await getForwardingConfig({ mode: 'system', uid: 'u-1' });

        expect(coreApiRequest).toHaveBeenCalledWith(
            '/api/v1/system/connectors/telephony/config?ownerId=u-1',
            { auth: { mode: 'system' }, service: 'voxpop' },
        );
    });

    it('returns null on 404', async () => {
        const { CoreApiClientError } = await import('./core-api-client.js');
        vi.mocked(coreApiRequest).mockRejectedValue(new CoreApiClientError(404, '/x', ''));
        expect(await getForwardingConfig({ mode: 'user', bearer: 'tok' })).toBeNull();
    });
});

describe('setupForwarding (free tier)', () => {
    it('PUTs the config envelope with settings + enabled:false', async () => {
        vi.mocked(coreApiRequest).mockResolvedValue({ success: true, data: mkRecord() });
        process.env.TWILIO_PHONE_NUMBER = '+15558881234';

        const { config, instructions } = await setupForwarding('tok', 'u-1', '+15551234567', 'free');

        expect(coreApiRequest).toHaveBeenCalledWith(
            '/api/v1/connectors/telephony/config',
            expect.objectContaining({
                method: 'PUT',
                auth: { mode: 'user', bearer: 'tok' },
                body: expect.objectContaining({
                    enabled: false,
                    settings: expect.objectContaining({ phoneNumber: '+15551234567', tier: 'free' }),
                }),
            }),
        );
        expect(config.phoneNumber).toBe('+15551234567');
        expect(instructions).toBeDefined();
    });
});

describe('updateVerificationStatus', () => {
    it('verified → system status report with state active, verified data, and enabled:true', async () => {
        vi.mocked(coreApiRequest).mockResolvedValue({ success: true, data: mkRecord() });

        await updateVerificationStatus('u-1', 'verified');

        const [path, opts] = vi.mocked(coreApiRequest).mock.calls[0];
        expect(path).toBe('/api/v1/system/connectors/telephony/status');
        expect(opts).toMatchObject({ method: 'POST', auth: { mode: 'system' } });
        const body = (opts as { body: Record<string, unknown> }).body;
        expect(body.ownerId).toBe('u-1');
        expect(body.enabled).toBe(true);
        expect(body.status).toMatchObject({ state: 'active', data: { verificationStatus: 'verified' } });
    });

    it('verifying with attempts → state pending, data carries the attempt count, no enable', async () => {
        vi.mocked(coreApiRequest).mockResolvedValue({ success: true, data: mkRecord() });

        await updateVerificationStatus('u-1', 'verifying', undefined, 2);

        const body = (vi.mocked(coreApiRequest).mock.calls[0][1] as { body: Record<string, unknown> }).body;
        expect(body.enabled).toBeUndefined();
        expect(body.status).toMatchObject({
            state: 'pending',
            data: { verificationStatus: 'verifying', verificationAttempts: 2 },
        });
    });
});

describe('removeForwarding', () => {
    it('DELETEs the config (free tier — no Twilio release)', async () => {
        vi.mocked(coreApiRequest)
            .mockResolvedValueOnce({ success: true, data: mkRecord() }) // getForwardingConfig
            .mockResolvedValueOnce(null); // DELETE

        await removeForwarding('tok');

        expect(coreApiRequest).toHaveBeenLastCalledWith('/api/v1/connectors/telephony/config', {
            method: 'DELETE',
            auth: { mode: 'user', bearer: 'tok' },
            service: 'voxpop',
        });
    });
});
