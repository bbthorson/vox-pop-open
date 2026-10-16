import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Tests for the connector-config migration of forwarding.ts (Plan B B3').
 * Mocks the BFF HTTP client and asserts forwarding talks the new
 * connector-config control plane (user config CRUD) + ingestion plane
 * (system config read, system status report), and maps the connector-config
 * record back to the CallForwardingConfig shape its callers expect.
 */

vi.mock('./api-client.js', async (orig) => ({
    ...(await orig<typeof import('./api-client.js')>()),
    apiRequest: vi.fn(),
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

const { apiRequest } = await import('./api-client.js');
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
        vi.mocked(apiRequest).mockResolvedValue({ success: true, data: mkRecord() });

        const config = await getForwardingConfig({ mode: 'user', bearer: 'tok' });

        expect(apiRequest).toHaveBeenCalledWith('/api/v1/connectors/telephony/config', {
            auth: { mode: 'user', bearer: 'tok' },
        });
        expect(config).toMatchObject({
            phoneNumber: '+15551234567',
            // The fixture row predates the rename and carries only `tier`.
            numberKind: 'shared',
            tier: 'free',
            voxpopNumber: '+15558881234',
            verificationStatus: 'pending',
            verificationAttempts: 0,
            enabled: false,
        });
    });

    it('reads numberKind from a row written after the rename', async () => {
        const rec = mkRecord();
        rec.settings = { ...rec.settings, numberKind: 'dedicated', tier: undefined } as never;
        vi.mocked(apiRequest).mockResolvedValue({ success: true, data: rec });

        const config = await getForwardingConfig({ mode: 'user', bearer: 'tok' });

        expect(config).toMatchObject({ numberKind: 'dedicated', tier: 'paid' });
    });

    it('system mode reads via the system ingestion endpoint with ownerId', async () => {
        vi.mocked(apiRequest).mockResolvedValue({ success: true, data: mkRecord() });

        await getForwardingConfig({ mode: 'system', uid: 'u-1' });

        expect(apiRequest).toHaveBeenCalledWith(
            '/api/v1/system/connectors/telephony/config?ownerId=u-1',
            { auth: { mode: 'system' } },
        );
    });

    it('returns null on 404', async () => {
        const { ApiClientError } = await import('./api-client.js');
        vi.mocked(apiRequest).mockRejectedValue(new ApiClientError(404, '/x', ''));
        expect(await getForwardingConfig({ mode: 'user', bearer: 'tok' })).toBeNull();
    });
});

describe('setupForwarding (shared number)', () => {
    it('PUTs the config envelope with settings + enabled:false', async () => {
        vi.mocked(apiRequest).mockResolvedValue({ success: true, data: mkRecord() });
        vi.stubEnv('TWILIO_PHONE_NUMBER', '+15558881234');

        const { config, instructions } = await setupForwarding('tok', 'u-1', '+15551234567', 'shared');

        // System-auth with an explicit ownerId, NOT the user's bearer.
        //
        // These settings decide where a phone call goes: `phoneNumber` is what
        // `GET /call-forwarding/by-phone` resolves an inbound SIP call against.
        // Writing them through the user-facing config route made them writable
        // by anyone with a session and curl — put another user's forwarded
        // number in your own config and their calls arrive in your inbox. The
        // BFF now 403s those keys on the user path, so this call MUST be the
        // system one or setup does not persist at all.
        expect(apiRequest).toHaveBeenCalledWith(
            '/api/v1/system/connectors/telephony/routing',
            expect.objectContaining({
                method: 'PUT',
                auth: { mode: 'system' },
                body: expect.objectContaining({
                    ownerId: 'u-1',
                    // Both names, until the follow-up migration: the BFF's unique index on
                    // dedicated numbers is still scoped on `tier`.
                    settings: expect.objectContaining({
                        phoneNumber: '+15551234567',
                        numberKind: 'shared',
                        tier: 'free',
                    }),
                }),
            }),
        );
        // The user's bearer is not used for this write at all.
        for (const [, opts] of vi.mocked(apiRequest).mock.calls) {
            expect((opts as { auth: { mode: string } }).auth.mode).not.toBe('user');
        }
        expect(config.phoneNumber).toBe('+15551234567');
        expect(instructions).toBeDefined();
    });
});

describe('updateVerificationStatus', () => {
    it('verified → system status report with state active, verified data, and enabled:true', async () => {
        vi.mocked(apiRequest).mockResolvedValue({ success: true, data: mkRecord() });

        await updateVerificationStatus('u-1', 'verified');

        const [path, opts] = vi.mocked(apiRequest).mock.calls[0];
        expect(path).toBe('/api/v1/system/connectors/telephony/status');
        expect(opts).toMatchObject({ method: 'POST', auth: { mode: 'system' } });
        const body = (opts as { body: Record<string, unknown> }).body;
        expect(body.ownerId).toBe('u-1');
        expect(body.enabled).toBe(true);
        expect(body.status).toMatchObject({ state: 'active', data: { verificationStatus: 'verified' } });
    });

    it('verifying with attempts → state pending, data carries the attempt count, no enable', async () => {
        vi.mocked(apiRequest).mockResolvedValue({ success: true, data: mkRecord() });

        await updateVerificationStatus('u-1', 'verifying', undefined, 2);

        const body = (vi.mocked(apiRequest).mock.calls[0][1] as { body: Record<string, unknown> }).body;
        expect(body.enabled).toBeUndefined();
        expect(body.status).toMatchObject({
            state: 'pending',
            data: { verificationStatus: 'verifying', verificationAttempts: 2 },
        });
    });
});

describe('removeForwarding', () => {
    it('DELETEs the config (free tier — no Twilio release)', async () => {
        vi.mocked(apiRequest)
            .mockResolvedValueOnce({ success: true, data: mkRecord() }) // getForwardingConfig
            .mockResolvedValueOnce(null); // DELETE

        await removeForwarding('tok', 'u-1');

        expect(apiRequest).toHaveBeenLastCalledWith('/api/v1/connectors/telephony/config', {
            method: 'DELETE',
            auth: { mode: 'user', bearer: 'tok' },
        });
    });
});
