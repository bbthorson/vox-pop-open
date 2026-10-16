import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ChannelView } from 'shared/types/channels';
import { asUser } from '../../../testing/requests.js';
import { makeConnectorConfig, makeProfile } from '../../../testing/factories.js';

/**
 * Tests for the channels read-model at `GET /api/v1/users/me/channels`
 * (Phase 1 of specs/channels.md). Projects scattered per-user channel state
 * (telephony connector, SIP enrichment, linked Bluesky identity, always-on
 * surfaces) into a uniform inbound/outbound list.
 */

// Whether the viewer has a provisioned SIP address — mutated per test. The
// port (`hasSipEnrichment`) answers a yes/no question; the route never reads
// the enrichment's fields.
let hasSip = false;

// Mocked at `lib/ports/bindings.js` — the seam the route imports — rather than
// at the Postgres binding, so the test needs no
// database. Spread rather than replaced: `app.ts` mounts every router,
// and they all read this module.
vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    connectorConfigService: { getConfig: vi.fn() },
    hasSipEnrichment: async () => hasSip,
}));

vi.mock('../../outbound/postgres/user-profile-read.js', () => ({
    loadUserProfile: vi.fn(),
}));

vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);


const { app } = await import('../../../app.js');
const { connectorConfigService } = await import('../../../lib/ports/bindings.js');
const { loadUserProfile } = await import('../../outbound/postgres/user-profile-read.js');


function byType(list: ChannelView[]): Record<string, ChannelView> {
    return Object.fromEntries(list.map((c) => [c.type, c]));
}

beforeEach(() => {
    vi.resetAllMocks();
    hasSip = false;
});

describe('GET /api/v1/users/me/channels', () => {
    it('401s without auth', async () => {
        const res = await app().request('/api/v1/users/me/channels');
        expect(res.status).toBe(401);
    });

    it('404s when the profile is missing', async () => {
        vi.mocked(loadUserProfile).mockResolvedValue(null);
        vi.mocked(connectorConfigService.getConfig).mockResolvedValue(null);

        const res = await app().request('/api/v1/users/me/channels', { headers: asUser('u-1') });
        expect(res.status).toBe(404);
    });

    it('projects a bare user: always-on active, others unconfigured/coming-soon', async () => {
        vi.mocked(loadUserProfile).mockResolvedValue(makeProfile({ id: 'u-1' }));
        vi.mocked(connectorConfigService.getConfig).mockResolvedValue(null);

        const res = await app().request('/api/v1/users/me/channels', { headers: asUser('u-1') });
        expect(res.status).toBe(200);
        const { data } = await res.json();

        const inbound = byType(data.inbound);
        const outbound = byType(data.outbound);

        // Grouping by direction. SIP is folded into `phone` (an ingress
        // address, not its own channel); `phone-voicemail` is the outbound face.
        expect(Object.keys(inbound).sort()).toEqual(['phone', 'web-capture']);
        expect(Object.keys(outbound).sort()).toEqual(['bluesky-publishing', 'embed', 'phone-voicemail', 'sms-invites']);

        // Always-on
        expect(inbound['web-capture']).toMatchObject({ state: 'active', enabled: true, alwaysOn: true });
        expect(outbound['embed']).toMatchObject({ state: 'active', enabled: true, alwaysOn: true });

        // Unconfigured — no telephony, no SIP → both phone faces unconfigured
        expect(inbound['phone']).toMatchObject({ state: 'unconfigured', enabled: false });
        expect(outbound['phone-voicemail']).toMatchObject({ state: 'unconfigured', enabled: false });
        expect(outbound['bluesky-publishing']).toMatchObject({
            state: 'unconfigured',
            enabled: false,
            dependsOn: 'bluesky-identity',
        });

        // Coming soon
        expect(outbound['sms-invites']).toMatchObject({ state: 'coming-soon', gated: true });
    });

    it('reflects a configured user: telephony active, SIP present, Bluesky linked', async () => {
        vi.mocked(loadUserProfile).mockResolvedValue(
            makeProfile({ id: 'u-1', bluesky: { handle: 'me.bsky.social', did: 'did:plc:abc' } }),
        );
        vi.mocked(connectorConfigService.getConfig).mockResolvedValue(
            makeConnectorConfig({ enabled: true, status: { state: 'active', detail: 'Verified' } }),
        );
        hasSip = true;

        const res = await app().request('/api/v1/users/me/channels', { headers: asUser('u-1') });
        expect(res.status).toBe(200);
        const { data } = await res.json();
        const inbound = byType(data.inbound);
        const outbound = byType(data.outbound);

        expect(inbound['phone']).toMatchObject({ state: 'active', enabled: true, statusDetail: 'Verified' });
        // SIP folded into phone (no own row); the outbound voicemail face is active.
        expect(inbound['sip']).toBeUndefined();
        expect(outbound['phone-voicemail']).toMatchObject({ state: 'active', enabled: true });
        expect(outbound['bluesky-publishing']).toMatchObject({ state: 'active', enabled: true });

        expect(connectorConfigService.getConfig).toHaveBeenCalledWith('u-1', 'telephony');
    });

    it('keeps phone enabled via SIP even when call forwarding is verified-but-disabled', async () => {
        // Edge flagged in review: forwarding connector is verified (state active)
        // but toggled OFF (enabled false), while a SIP address is provisioned.
        // SIP makes the channel reachable on its own, so it stays active+enabled.
        vi.mocked(loadUserProfile).mockResolvedValue(makeProfile({ id: 'u-1' }));
        vi.mocked(connectorConfigService.getConfig).mockResolvedValue(
            makeConnectorConfig({ enabled: false, status: { state: 'active', detail: 'Verified' } }),
        );
        hasSip = true;

        const res = await app().request('/api/v1/users/me/channels', { headers: asUser('u-1') });
        expect(res.status).toBe(200);
        const { data } = await res.json();
        const inbound = byType(data.inbound);

        expect(inbound['phone']).toMatchObject({
            state: 'active',
            enabled: true,
            statusDetail: 'SIP address active',
        });
        // The outbound voicemail face is reachable too (telephony state active).
        expect(byType(data.outbound)['phone-voicemail']).toMatchObject({ state: 'active', enabled: true });
    });
});
