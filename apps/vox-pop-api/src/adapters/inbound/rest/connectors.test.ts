import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NotFoundError } from 'shared/errors';
import { makeConnectorConfig } from '../../../testing/factories.js';
import { asUser, jsonRequest } from '../../../testing/requests.js';

/**
 * Tests for the connector control-plane endpoints at `/api/v1/connectors`
 * (Plan B). Uniform per-connector config CRUD + status + enable/disable.
 */

// Mocked at `lib/ports/bindings.js` — the seam the route imports — rather than
// at the Postgres binding, so the test needs no
// database. Spread rather than replaced: `app.ts` mounts every router,
// and they all read this module.
vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    connectorConfigService: {
        getConfig: vi.fn(),
        saveConfig: vi.fn(),
        updateConfig: vi.fn(),
        setEnabled: vi.fn(),
        getStatus: vi.fn(),
        deleteConfig: vi.fn(),
    },
}));

vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

const { app } = await import('../../../app.js');
const { connectorConfigService } = await import('../../../lib/ports/bindings.js');

// A full ConnectorConfigRecord for the telephony connector.
const mkRecord = (overrides: Parameters<typeof makeConnectorConfig>[0] = {}) =>
    makeConnectorConfig({
        settings: { phoneNumber: '+15551234567', tier: 'free', voxpopNumber: '+15559999999' },
        status: { state: 'unconfigured' },
        ...overrides,
    });

/** A signed-in (as u-1) PUT or PATCH with a JSON body. */
const jsonInit = (body: unknown, method: 'PUT' | 'PATCH' = 'PUT') => jsonRequest(method, body, asUser('u-1'));

beforeEach(() => {
    vi.resetAllMocks();
});

describe('GET /api/v1/connectors/{connectorType}/config', () => {
    it('returns 200 with the config when present', async () => {
        vi.mocked(connectorConfigService.getConfig).mockResolvedValue(mkRecord());

        const res = await app().request('/api/v1/connectors/telephony/config', { headers: asUser('u-1') });

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.success).toBe(true);
        expect(body.data.connectorType).toBe('telephony');
        expect(body.data.settings.phoneNumber).toBe('+15551234567');
        expect(connectorConfigService.getConfig).toHaveBeenCalledWith('u-1', 'telephony');
    });

    it('returns 404 when no config exists', async () => {
        vi.mocked(connectorConfigService.getConfig).mockResolvedValue(null);

        const res = await app().request('/api/v1/connectors/telephony/config', { headers: asUser('u-none') });
        expect(res.status).toBe(404);
    });

    it('401s without auth', async () => {
        const res = await app().request('/api/v1/connectors/telephony/config');
        expect(res.status).toBe(401);
    });

    it('400s on an unknown connectorType (allowlist enforced by param validation)', async () => {
        const res = await app().request('/api/v1/connectors/slack/config', {
            headers: asUser('u-1'),
        });
        expect(res.status).toBe(400);
        expect(connectorConfigService.getConfig).not.toHaveBeenCalled();
    });
});

describe('PUT /api/v1/connectors/{connectorType}/config', () => {
    it('creates/replaces and returns the stamped record', async () => {
        vi.mocked(connectorConfigService.saveConfig).mockResolvedValue(mkRecord());

        const res = await app().request(
            '/api/v1/connectors/telephony/config',
            jsonInit({ settings: { phoneNumber: '+15551234567' }, enabled: false }),
        );

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.success).toBe(true);
        expect(connectorConfigService.saveConfig).toHaveBeenCalledWith(
            'u-1',
            'telephony',
            expect.objectContaining({ enabled: false }),
            // The actor. Connector-owned settings (telephony's routing numbers)
            // are a 403 on this path — see `SYSTEM_OWNED_SETTINGS`.
            'user',
        );
    });

    it('401s without auth', async () => {
        const res = await app().request('/api/v1/connectors/telephony/config', jsonRequest('PUT', { settings: {} }));
        expect(res.status).toBe(401);
    });

    it('400s on an invalid envelope field (enabled not boolean)', async () => {
        const res = await app().request(
            '/api/v1/connectors/telephony/config',
            jsonInit({ settings: {}, enabled: 'yes' }),
        );
        expect(res.status).toBe(400);
        expect(connectorConfigService.saveConfig).not.toHaveBeenCalled();
    });

    it('400s on malformed JSON', async () => {
        const res = await app().request('/api/v1/connectors/telephony/config', {
            method: 'PUT',
            headers: { 'content-type': 'application/json', ...asUser('u-1') },
            body: '{not-json',
        });
        expect(res.status).toBe(400);
    });

    it('strips a client-supplied status (connector-reported, not user-writable)', async () => {
        vi.mocked(connectorConfigService.saveConfig).mockResolvedValue(mkRecord());

        const res = await app().request(
            '/api/v1/connectors/telephony/config',
            jsonInit({ settings: {}, enabled: true, status: { state: 'active' } }),
        );

        expect(res.status).toBe(200);
        // The schema omits `status`, so it never reaches the service.
        const passedInput = vi.mocked(connectorConfigService.saveConfig).mock.calls[0][2];
        expect(passedInput).not.toHaveProperty('status');
    });
});

describe('PATCH /api/v1/connectors/{connectorType}/config', () => {
    it('applies a partial update and returns the merged config', async () => {
        vi.mocked(connectorConfigService.updateConfig).mockResolvedValue(mkRecord({ enabled: true }));

        const res = await app().request(
            '/api/v1/connectors/telephony/config',
            jsonInit({ enabled: true }, 'PATCH'),
        );

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.enabled).toBe(true);
        expect(connectorConfigService.updateConfig).toHaveBeenCalledWith('u-1', 'telephony', {
            enabled: true,
        },
            'user',
        );
    });

    it('404s when no config exists (NotFoundError → 404)', async () => {
        vi.mocked(connectorConfigService.updateConfig).mockRejectedValue(
            new NotFoundError('No telephony connector config for this owner'),
        );

        const res = await app().request(
            '/api/v1/connectors/telephony/config',
            jsonInit({ enabled: true }, 'PATCH'),
        );
        expect(res.status).toBe(404);
    });

    it('401s without auth', async () => {
        const res = await app().request('/api/v1/connectors/telephony/config', jsonRequest('PATCH', { enabled: true }));
        expect(res.status).toBe(401);
    });
});

describe('DELETE /api/v1/connectors/{connectorType}/config', () => {
    it('deletes and returns 200 (idempotent)', async () => {
        vi.mocked(connectorConfigService.deleteConfig).mockResolvedValue(undefined);

        const res = await app().request('/api/v1/connectors/telephony/config', jsonRequest('DELETE', undefined, asUser('u-1')));
        expect(res.status).toBe(200);
        expect(connectorConfigService.deleteConfig).toHaveBeenCalledWith('u-1', 'telephony');
    });

    it('401s without auth', async () => {
        const res = await app().request('/api/v1/connectors/telephony/config', { method: 'DELETE' });
        expect(res.status).toBe(401);
    });
});

describe('GET /api/v1/connectors/{connectorType}/status', () => {
    it('returns 200 with the status', async () => {
        vi.mocked(connectorConfigService.getStatus).mockResolvedValue({ state: 'active' });

        const res = await app().request('/api/v1/connectors/telephony/status', { headers: asUser('u-1') });
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.state).toBe('active');
    });

    it('404s when no config exists', async () => {
        vi.mocked(connectorConfigService.getStatus).mockResolvedValue(null);

        const res = await app().request('/api/v1/connectors/telephony/status', { headers: asUser('u-none') });
        expect(res.status).toBe(404);
    });
});

describe('POST /api/v1/connectors/{connectorType}/enable|disable', () => {
    it('enable flips enabled to true', async () => {
        vi.mocked(connectorConfigService.setEnabled).mockResolvedValue(mkRecord({ enabled: true }));

        const res = await app().request('/api/v1/connectors/telephony/enable', jsonRequest('POST', undefined, asUser('u-1')));
        expect(res.status).toBe(200);
        expect(connectorConfigService.setEnabled).toHaveBeenCalledWith('u-1', 'telephony', true);
    });

    it('disable flips enabled to false', async () => {
        vi.mocked(connectorConfigService.setEnabled).mockResolvedValue(mkRecord({ enabled: false }));

        const res = await app().request('/api/v1/connectors/telephony/disable', jsonRequest('POST', undefined, asUser('u-1')));
        expect(res.status).toBe(200);
        expect(connectorConfigService.setEnabled).toHaveBeenCalledWith('u-1', 'telephony', false);
    });

    it('404s when no config exists', async () => {
        vi.mocked(connectorConfigService.setEnabled).mockRejectedValue(
            new NotFoundError('No telephony connector config for this owner'),
        );

        const res = await app().request('/api/v1/connectors/telephony/enable', jsonRequest('POST', undefined, asUser('u-none')));
        expect(res.status).toBe(404);
    });

    it('401s without auth', async () => {
        const res = await app().request('/api/v1/connectors/telephony/enable', { method: 'POST' });
        expect(res.status).toBe(401);
    });
});
