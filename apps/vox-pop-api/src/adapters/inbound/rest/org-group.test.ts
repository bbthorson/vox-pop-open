import { beforeEach, describe, expect, it, vi } from 'vitest';
import { asUser, jsonRequest } from '../../../testing/requests.js';

vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    getOrgGroup: vi.fn(async () => null),
    loadUserProfile: vi.fn(async () => null),
    createGroupOAuthStore: vi.fn(() => ({ set: vi.fn(async () => undefined) })),
    organizationService: {
        getMemberRole: vi.fn(async () => 'owner'),
        getOrganization: vi.fn(async () => ({ record: { id: 'org-1', slug: 'acme' } })),
    },
}));
vi.mock('../../../lib/org-group-teardown.js', () => ({ disconnectOrgGroupByOwner: vi.fn() }));
vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

const { app } = await import('../../../app.js');
const { disconnectOrgGroupByOwner } = await import('../../../lib/org-group-teardown.js');

const start = (body: unknown) =>
    app().request('/api/v1/organizations/org-1/group/oauth/start', jsonRequest('POST', body, asUser('u-owner')));
const status = async () => {
    const res = await app().request('/api/v1/organizations/org-1/group', { headers: asUser('u-owner') });
    return (await res.json()).data;
};

beforeEach(() => {
    vi.stubEnv('ATPROTO_GROUP_OAUTH_SECRET', 'a'.repeat(48));
    vi.stubEnv('ATPROTO_GROUP_HOST_URL', 'https://groups.voxpop.audio');
});

describe('linking an Atmosphere Group', () => {
    it.each([{ mode: 'create' }, { mode: 'link', groupIdentifier: 'acme.example' }])(
        'is off unless ATPROTO_GROUP_LINKING says otherwise ($mode)',
        async (body) => {
            expect((await start(body)).status).toBe(503);
            expect(await status()).toMatchObject({ oauthConfigured: true, linkingEnabled: false });
        },
    );

    it('starts once it is enabled', async () => {
        vi.stubEnv('ATPROTO_GROUP_LINKING', 'enabled');

        const res = await start({ mode: 'create' });

        expect(res.status).toBe(200);
        expect((await res.json()).data.authorizeUrl).toContain('/api/v1/group-oauth/start?t=');
        expect(await status()).toMatchObject({ linkingEnabled: true });
    });
});

describe('disconnecting an Atmosphere Group', () => {
    const disconnect = (query = '') =>
        app().request(`/api/v1/organizations/org-1/group${query}`, { method: 'DELETE', headers: asUser('u-owner') });

    it('answers 409 writes_pending when it would strand something', async () => {
        vi.mocked(disconnectOrgGroupByOwner).mockResolvedValue({
            ok: false,
            reason: 'writes_pending',
            replies: 0,
            removals: 2,
        });

        const res = await disconnect();

        expect(res.status).toBe(409);
        expect((await res.json()).error.code).toBe('writes_pending');
    });

    it.each([
        ['', false],
        ['?force=true', true],
    ])('passes on whether the owner insists (%s)', async (query, force) => {
        vi.mocked(disconnectOrgGroupByOwner).mockResolvedValue({ ok: true });

        expect((await disconnect(query)).status).toBe(200);
        expect(disconnectOrgGroupByOwner).toHaveBeenCalledWith('org-1', expect.objectContaining({ force }));
    });
});
