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
vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

const { app } = await import('../../../app.js');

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
