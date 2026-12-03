import { describe, it, expect, vi, beforeEach } from 'vitest';
import { asUser } from '../../../testing/requests.js';
import {
    antiphonyError,
    antiphonyPage,
    makeAntiphonyPost,
    makeOrganizationMemberView,
    makeOrganizationView,
    makeOrgInviteRecord,
    makeOrgInviteView,
    makeOrganizationRecord,
    makeOrganizationMemberRecord,
} from '../../../testing/factories.js';

/**
 * Tests for the organization endpoints mounted at `/api/v1/organizations` on the
 * Vox Pop BFF. Every route is served natively by the relocated
 * `OrganizationService` (mocked here via its wiring module).
 *
 * `/{orgId}/prompts` is native too as of the org-proxy repair: a membership gate
 * plus the same Antiphony-composed prompt read `GET /api/v1/prompts` uses,
 * asserted against a mocked `callAntiphonyJson`. Its predecessor proxied to
 * core-api and was tested against a mocked `proxyGetToAntiphony` — which is
 * precisely why its breakage went unnoticed: mocking the proxy asserts the path
 * we *send*, never that anything serves it. `/slug/{slug}/profile` is gone.
 */

vi.mock('../../../lib/antiphony-client.js', () => ({
    proxyGetToAntiphony: vi.fn(),
    callAntiphonyJson: vi.fn(),
}));

// Mocked at `lib/ports/bindings.js` — the seam the route imports — rather than
// at the Postgres binding, so the test needs no
// database. Spread rather than replaced: `app.ts` mounts every router,
// and they all read this module. Wave 4 moved `organizationService` here too
// (`outbound/postgres/organization-service.ts` is deleted), so it joins this
// mock rather than getting a second `vi.mock` of the same specifier — vitest
// keeps only the last one, and the loser's stubs come back as the real thing.
vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    getPromptAppState: vi.fn(),
    getPromptAppStates: vi.fn(async () => new Map()),
    setPromptStatus: vi.fn(),
    // Prompt reads hydrate their author through here (`lib/prompt-author.ts`).
    // Unmocked it reaches for Postgres and the composed page 500s.
    loadUserProfile: vi.fn(async (uid: string) => ({
        id: uid,
        handle: 'owner',
        tier: 'creator_pro' as const,
        unreadReplyCount: 0,
        newReplierCount: 0,
    })),
    loadUserProfiles: vi.fn(async () =>
        (await import('../../../testing/factories.js')).profileMap({
            id: 'u-member',
            handle: 'member',
            phoneNumber: '+15550100',
        }),
    ),
    incrementPromptReplyCount: vi.fn(),
    organizationService: {
        getOrganization: vi.fn(),
        getOrganizationBySlug: vi.fn(),
        getUserOrganizations: vi.fn(),
        getMemberRole: vi.fn(),
        isMember: vi.fn(),
        getMembers: vi.fn(),
        createOrganization: vi.fn(),
        updateOrganization: vi.fn(),
        addMember: vi.fn(),
        updateMemberRole: vi.fn(),
        removeMember: vi.fn(),
        createInvite: vi.fn(),
        acceptInvite: vi.fn(),
        // View hydration folded into the service on relocation.
        hydrateOrganization: vi.fn(),
        hydrateInvite: vi.fn(),
    },
}));

vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);


const { app } = await import('../../../app.js');
const { organizationService } = await import('../../../lib/ports/bindings.js');
const { proxyGetToAntiphony, callAntiphonyJson } = await import('../../../lib/antiphony-client.js');
const { getPromptAppStates } = await import('../../../lib/ports/bindings.js');
const { ConflictError } = await import('shared/errors');

const jsonInit = (uid: string, body: unknown) => ({
    method: 'POST' as const,
    headers: { 'content-type': 'application/json', ...asUser(uid) },
    body: JSON.stringify(body),
});
const patchInit = (uid: string, body: unknown) => ({ ...jsonInit(uid, body), method: 'PATCH' as const });
const deleteInit = (uid: string) => ({ method: 'DELETE' as const, headers: asUser(uid) });

// Minimal: every optional record field left unset.
function mkOrgView(id: string, slug = 'acme') {
    return makeOrganizationView({ record: { id, slug, ownerId: 'u-owner', name: 'Acme' } });
}

/**
 * An org record carrying EVERY sensitive column, for the public-projection
 * tests below.
 *
 * `mkOrgView` is deliberately minimal, and that is precisely why the leak
 * survived review: a fixture with no `billingEmail` on it cannot demonstrate
 * that `billingEmail` is returned. The assertions that matter are negative, so
 * the fixture has to be maximal.
 */
function mkFullOrgView(id = 'org-1', slug = 'acme') {
    return makeOrganizationView({
        record: {
            id,
            slug,
            name: 'Acme',
            description: 'We make things',
            avatarUrl: 'https://cdn.example.com/acme.png',
            websiteUrl: 'https://acme.example.com',
            ownerId: 'u-owner',
            domain: 'acme.example.com',
            domainVerified: true,
            domainVerificationToken: 'voxpop-verify-SECRET-TOKEN',
            billingEmail: 'ap@acme.example.com',
            tier: 'business',
            stripeCustomerId: 'cus_SECRET123',
            subscriptionStatus: 'active',
        },
        memberCount: 7,
        currentUserRole: 'owner',
    });
}

/** Every field an anonymous caller must never receive from a slug route. */
const PRIVATE_ORG_FIELDS = [
    'ownerId',
    'domain',
    'domainVerificationToken',
    'billingEmail',
    'tier',
    'stripeCustomerId',
    'subscriptionStatus',
] as const;

const mkMemberView = (userId: string, role: 'owner' | 'admin' | 'member' = 'member') =>
    makeOrganizationMemberView({ userId, role });

// The `proxyResponse` helper that lived here is gone with the last proxied org
// route; nothing in this file relays a canned upstream Response any more.

describe('GET /api/v1/organizations (F5 — the viewer\'s own orgs)', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it("lists the viewer's organizations, scoped to the verified uid", async () => {
        vi.mocked(organizationService.getUserOrganizations).mockResolvedValue([
            mkOrgView('org-1'),
        ]);

        const res = await app().request('/api/v1/organizations', {
            headers: asUser('u-member'),
        });

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data).toHaveLength(1);
        expect(body.data[0].record.id).toBe('org-1');
        // The uid comes from the token, never the request — this is what makes
        // the endpoint non-enumerable.
        expect(organizationService.getUserOrganizations).toHaveBeenCalledWith('u-member');
    });

    it('returns an empty array for a viewer in no orgs', async () => {
        vi.mocked(organizationService.getUserOrganizations).mockResolvedValue([]);

        const res = await app().request('/api/v1/organizations', {
            headers: asUser('u-loner'),
        });

        expect(res.status).toBe(200);
        expect((await res.json()).data).toEqual([]);
    });

    it('401s when no auth is provided', async () => {
        const res = await app().request('/api/v1/organizations');
        expect(res.status).toBe(401);
    });
});

describe('GET /api/v1/organizations/:orgId', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('returns the org when the viewer is a member', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');
        vi.mocked(organizationService.getOrganization).mockResolvedValue(mkOrgView('org-1'));

        const res = await app().request('/api/v1/organizations/org-1', {
            headers: asUser('u-member'),
        });

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.success).toBe(true);
        expect(body.data.record.id).toBe('org-1');
    });

    it('401s when no auth is provided', async () => {
        const res = await app().request('/api/v1/organizations/org-1');
        expect(res.status).toBe(401);
    });

    it('403s when the viewer is not a member', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue(null);

        const res = await app().request('/api/v1/organizations/org-1', {
            headers: asUser('u-stranger'),
        });

        expect(res.status).toBe(403);
    });

    it('404s when the org does not exist (but viewer is somehow a member)', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');
        vi.mocked(organizationService.getOrganization).mockResolvedValue(null);

        const res = await app().request('/api/v1/organizations/org-gone', {
            headers: asUser('u-member'),
        });

        expect(res.status).toBe(404);
    });
});

describe('GET /api/v1/organizations/slug/:slug', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('returns the org for an anonymous caller (auth optional)', async () => {
        vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue(mkOrgView('org-1', 'acme'));

        const res = await app().request('/api/v1/organizations/slug/acme');

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.record.slug).toBe('acme');
    });

    it('forwards currentUserId from the auth context when present', async () => {
        vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue(mkOrgView('org-1', 'acme'));

        await app().request('/api/v1/organizations/slug/acme', {
            headers: asUser('u-viewer'),
        });

        expect(organizationService.getOrganizationBySlug).toHaveBeenCalledWith('acme', 'u-viewer');
    });

    it('404s when the slug does not resolve', async () => {
        vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue(null);
        const res = await app().request('/api/v1/organizations/slug/ghost');
        expect(res.status).toBe(404);
    });

    it('projects away billing, owner and domain-verification fields', async () => {
        vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue(mkFullOrgView());

        const res = await app().request('/api/v1/organizations/slug/acme');
        const body = (await res.json()) as {
            data: { record: Record<string, unknown>; memberCount: number };
        };

        for (const field of PRIVATE_ORG_FIELDS) {
            expect(body.data.record).not.toHaveProperty(field);
        }
        // Belt and braces: the token is the one value whose leak is immediately
        // exploitable, so assert on the serialized body too — a nested copy
        // under some future key would slip past the property checks above.
        expect(JSON.stringify(body)).not.toContain('SECRET');
        // Still useful as a public page: the safe half survives.
        expect(body.data.record).toMatchObject({
            id: 'org-1',
            slug: 'acme',
            name: 'Acme',
            description: 'We make things',
            domainVerified: true,
        });
        expect(body.data.memberCount).toBe(7);
    });

    it('projects for a signed-in member too, not just anonymous callers', async () => {
        // The route is reachable anonymously, so a per-viewer branch would put
        // the sensitive shape one `if` away from the public path. Members read
        // the full record through the membership-gated `GET /{orgId}`.
        vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue(mkFullOrgView());

        const res = await app().request('/api/v1/organizations/slug/acme', {
            headers: asUser('u-owner'),
        });
        const body = (await res.json()) as { data: Record<string, unknown> };

        expect(JSON.stringify(body)).not.toContain('SECRET');
        expect(body.data).not.toHaveProperty('currentUserRole');
    });
});

describe('GET /api/v1/organizations/slug/:slug/profile (native)', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('returns the org with an empty prompt list, public and un-proxied', async () => {
        vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue(mkOrgView('org-1'));

        // No authorization header — this is the anonymous public page.
        const res = await app().request('/api/v1/organizations/slug/acme/profile');

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.org.record.id).toBe('org-1');
        expect(body.data.prompts).toEqual([]);
        // The whole point of the repair: no hop to a platform without orgs.
        expect(proxyGetToAntiphony).not.toHaveBeenCalled();
    });

    it('404s an unknown slug', async () => {
        vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue(null);
        const res = await app().request('/api/v1/organizations/slug/ghost/profile');
        expect(res.status).toBe(404);
    });

    it('projects away billing, owner and domain-verification fields', async () => {
        vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue(mkFullOrgView());

        const res = await app().request('/api/v1/organizations/slug/acme/profile');
        const body = (await res.json()) as { data: { org: { record: Record<string, unknown> } } };

        for (const field of PRIVATE_ORG_FIELDS) {
            expect(body.data.org.record).not.toHaveProperty(field);
        }
        expect(JSON.stringify(body)).not.toContain('SECRET');
        expect(body.data.org.record).toMatchObject({ slug: 'acme', name: 'Acme' });
    });

    // Route ordering: `/slug/{slug}/profile` must be matched before
    // `/slug/{slug}`, or the literal `profile` tail gets eaten as a slug.
    it('does not shadow the sibling /slug/:slug resolve route', async () => {
        vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue(mkOrgView('org-2'));
        const res = await app().request('/api/v1/organizations/slug/acme');
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.record.id).toBe('org-2');
        expect(body.data.prompts).toBeUndefined();
    });
});

describe('GET /api/v1/organizations/:orgId/members', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('returns members when the viewer is a member', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');
        vi.mocked(organizationService.getMembers).mockResolvedValue([mkMemberView('u-1', 'owner'), mkMemberView('u-2')]);

        const res = await app().request('/api/v1/organizations/org-1/members', {
            headers: asUser('u-member'),
        });

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data).toHaveLength(2);
    });

    it('401s when no auth is provided', async () => {
        const res = await app().request('/api/v1/organizations/org-1/members');
        expect(res.status).toBe(401);
    });

    it('403s when the viewer is not a member', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue(null);

        const res = await app().request('/api/v1/organizations/org-1/members', {
            headers: asUser('u-stranger'),
        });

        expect(res.status).toBe(403);
    });
});

describe('GET /api/v1/organizations/:orgId/prompts (native)', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        vi.mocked(getPromptAppStates).mockResolvedValue(new Map());
    });

    const promptPost = (id: string) =>
        makeAntiphonyPost({
            id,
            uri: `at://did:plc:x/dev.antiphony.audio.post/${id}`,
            authorId: 'u-member',
            record: { text: 'hi', createdAt: new Date().toISOString() },
        });

    it('gates on org membership, then returns the composed prompt page', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');
        vi.mocked(callAntiphonyJson).mockResolvedValue(
            antiphonyPage([promptPost('p1')]),
        );

        const res = await app().request('/api/v1/organizations/org-1/prompts?limit=3', {
            headers: asUser('u-member'),
        });

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.items).toHaveLength(1);
        expect(body.data.nextCursor).toBeNull();
        // Reads Antiphony's real posts endpoint — NOT an /organizations/* path,
        // which the platform does not serve.
        const [, method, path] = vi.mocked(callAntiphonyJson).mock.calls[0];
        expect(method).toBe('GET');
        expect(path).toContain('/api/v1/posts?');
        expect(path).toContain('kind=prompt');
        expect(path).toContain('limit=3');
    });

    // The gate is the security-relevant half and is the one that carries
    // forward unchanged when this widens to org-wide listing.
    it('403s a non-member without touching Antiphony', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue(null);

        const res = await app().request('/api/v1/organizations/org-1/prompts', {
            headers: asUser('u-stranger'),
        });

        expect(res.status).toBe(403);
        expect(callAntiphonyJson).not.toHaveBeenCalled();
    });

    it('401s at the edge when no auth is provided', async () => {
        const res = await app().request('/api/v1/organizations/org-1/prompts');
        expect(res.status).toBe(401);
        expect(organizationService.getMemberRole).not.toHaveBeenCalled();
        expect(callAntiphonyJson).not.toHaveBeenCalled();
    });

    it('relays an upstream failure as 502 rather than throwing', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');
        vi.mocked(callAntiphonyJson).mockResolvedValue(antiphonyError(500, 'boom'));

        const res = await app().request('/api/v1/organizations/org-1/prompts', {
            headers: asUser('u-member'),
        });

        // 500 is not in the narrow list, so it collapses to 502 — the honest
        // "our upstream failed" code, and a status apps/web can reason about.
        expect(res.status).toBe(502);
    });
});

// ===========================================================================
// Writes
// ===========================================================================

describe('POST /api/v1/organizations', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    const validBody = {
        name: 'Acme Org',
        slug: 'acme-org',
        description: 'A test organization',
    };

    it('creates an org and returns the hydrated view (status owner)', async () => {
        vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue(null);
        vi.mocked(organizationService.createOrganization).mockResolvedValue(
            makeOrganizationRecord({
                id: 'org-new',
                slug: 'acme-org',
                name: 'Acme Org',
                ownerId: 'u-creator',
                createdAt: new Date(),
                domainVerified: false,
                tier: 'business',
            }),
        );
        vi.mocked(organizationService.hydrateOrganization).mockResolvedValue(
            mkOrgView('org-new', 'acme-org'),
        );

        const res = await app().request('/api/v1/organizations', jsonInit('u-creator', validBody));

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.success).toBe(true);
        expect(body.data.record.id).toBe('org-new');
        expect(organizationService.createOrganization).toHaveBeenCalledWith('u-creator', validBody);
        expect(organizationService.hydrateOrganization).toHaveBeenCalledWith(expect.objectContaining({ id: 'org-new' }), 'owner');
    });

    it('401s without auth', async () => {
        const res = await app().request('/api/v1/organizations', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(validBody),
        });
        expect(res.status).toBe(401);
    });

    it('409 when slug is already taken', async () => {
        vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue(mkOrgView('existing', 'acme-org'));

        const res = await app().request('/api/v1/organizations', jsonInit('u-creator', validBody));

        expect(res.status).toBe(409);
        expect(organizationService.createOrganization).not.toHaveBeenCalled();
    });

    it('400 on invalid body (missing name)', async () => {
        const res = await app().request('/api/v1/organizations', jsonInit('u-creator', { slug: 'acme-org' }));
        expect(res.status).toBe(400);
    });

    // The slug pre-check queries ORGS only, but `handles` is shared with user
    // handles — so a slug held by a USER passes the pre-check and is caught by
    // the binding's transactional reservation. That used to be a bare Error and
    // surfaced as a 500; it is a collision like any other.
    it('409 (not 500) when the slug is held by a user handle', async () => {
        vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue(null);
        vi.mocked(organizationService.createOrganization).mockRejectedValue(
            new ConflictError('Handle already taken'),
        );

        const res = await app().request('/api/v1/organizations', jsonInit('u-creator', validBody));

        expect(res.status).toBe(409);
        expect(organizationService.hydrateOrganization).not.toHaveBeenCalled();
    });

    it('still surfaces a non-conflict failure rather than masking it as 409', async () => {
        vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue(null);
        vi.mocked(organizationService.createOrganization).mockRejectedValue(new Error('database down'));

        const res = await app().request('/api/v1/organizations', jsonInit('u-creator', validBody));

        expect(res.status).toBe(500);
    });
});

describe('PATCH /api/v1/organizations/:orgId', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('updates the org when caller is admin+', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('admin');
        vi.mocked(organizationService.updateOrganization).mockResolvedValue(
            makeOrganizationRecord({
                id: 'org-1',
                slug: 'acme-org',
                name: 'Acme Renamed',
                ownerId: 'u-owner',
                createdAt: new Date(),
                domainVerified: false,
                tier: 'business',
            }),
        );
        vi.mocked(organizationService.hydrateOrganization).mockResolvedValue(
            mkOrgView('org-1'),
        );

        const res = await app().request('/api/v1/organizations/org-1', patchInit('u-admin', { name: 'Acme Renamed' }));

        expect(res.status).toBe(200);
        expect(organizationService.updateOrganization).toHaveBeenCalledWith('org-1', { name: 'Acme Renamed' });
    });

    it('401s without auth', async () => {
        const res = await app().request('/api/v1/organizations/org-1', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name: 'X' }),
        });
        expect(res.status).toBe(401);
    });

    it('403 when caller is not admin+', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');

        const res = await app().request('/api/v1/organizations/org-1', patchInit('u-member', { name: 'New Name' }));
        expect(res.status).toBe(403);
    });

    it('409 on slug rename collision', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('admin');
        vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue(
            mkOrgView('other-org', 'taken-slug'),
        );

        const res = await app().request('/api/v1/organizations/org-1', patchInit('u-admin', { slug: 'taken-slug' }));
        expect(res.status).toBe(409);
        expect(organizationService.updateOrganization).not.toHaveBeenCalled();
    });

    // Same shared-namespace case as on create: the pre-check sees only orgs, so
    // a rename onto a USER's handle is caught by the binding's claim-and-release.
    it('409 when the rename target is held by a user handle', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('admin');
        vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue(null);
        vi.mocked(organizationService.updateOrganization).mockRejectedValue(
            new ConflictError('Handle already taken'),
        );

        const res = await app().request('/api/v1/organizations/org-1', patchInit('u-admin', { slug: 'brad' }));

        expect(res.status).toBe(409);
        expect(organizationService.hydrateOrganization).not.toHaveBeenCalled();
    });
});

describe('POST /api/v1/organizations/:orgId/members', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('adds a member when caller is admin+', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('admin');
        vi.mocked(organizationService.addMember).mockResolvedValue(
            makeOrganizationMemberRecord({
                orgId: 'org-1',
                userId: 'u-new',
                role: 'member',
                joinedAt: new Date(),
            }),
        );

        const res = await app().request(
            '/api/v1/organizations/org-1/members',
            jsonInit('u-admin', { userId: 'u-new', role: 'member' }),
        );

        expect(res.status).toBe(200);
        expect(organizationService.addMember).toHaveBeenCalledWith('org-1', 'u-new', 'member', 'u-admin');
    });

    it('401s without auth', async () => {
        const res = await app().request('/api/v1/organizations/org-1/members', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ userId: 'u-new', role: 'member' }),
        });
        expect(res.status).toBe(401);
    });

    it('403 when caller is not admin+', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');
        const res = await app().request(
            '/api/v1/organizations/org-1/members',
            jsonInit('u-member', { userId: 'u-new', role: 'member' }),
        );
        expect(res.status).toBe(403);
    });

    it('400 on invalid role', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('admin');
        const res = await app().request(
            '/api/v1/organizations/org-1/members',
            jsonInit('u-admin', { userId: 'u-new', role: 'superuser' }),
        );
        expect(res.status).toBe(400);
    });
});

describe('PATCH /api/v1/organizations/:orgId/members/:userId', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it("updates a member's role when caller is admin+", async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('admin');
        vi.mocked(organizationService.updateMemberRole).mockResolvedValue(undefined);

        const res = await app().request(
            '/api/v1/organizations/org-1/members/u-target',
            patchInit('u-admin', { role: 'admin' }),
        );

        expect(res.status).toBe(200);
        expect(organizationService.updateMemberRole).toHaveBeenCalledWith('org-1', 'u-target', 'admin');
    });

    it('401s without auth', async () => {
        const res = await app().request('/api/v1/organizations/org-1/members/u-target', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ role: 'admin' }),
        });
        expect(res.status).toBe(401);
    });

    it('403 when caller is not admin+', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');
        const res = await app().request(
            '/api/v1/organizations/org-1/members/u-target',
            patchInit('u-member', { role: 'admin' }),
        );
        expect(res.status).toBe(403);
    });
});

describe('DELETE /api/v1/organizations/:orgId/members/:userId', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('admin can remove another member', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('admin');
        vi.mocked(organizationService.removeMember).mockResolvedValue(undefined);

        const res = await app().request('/api/v1/organizations/org-1/members/u-target', deleteInit('u-admin'));

        expect(res.status).toBe(200);
        expect(organizationService.removeMember).toHaveBeenCalledWith('org-1', 'u-target');
    });

    it('plain member can remove themselves (self-leave)', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');
        vi.mocked(organizationService.removeMember).mockResolvedValue(undefined);

        const res = await app().request('/api/v1/organizations/org-1/members/u-self', deleteInit('u-self'));

        expect(res.status).toBe(200);
        expect(organizationService.removeMember).toHaveBeenCalledWith('org-1', 'u-self');
    });

    it('401s without auth', async () => {
        const res = await app().request('/api/v1/organizations/org-1/members/u-target', {
            method: 'DELETE',
        });
        expect(res.status).toBe(401);
    });

    it('403 when plain member tries to remove someone else', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');

        const res = await app().request('/api/v1/organizations/org-1/members/u-other', deleteInit('u-member'));
        expect(res.status).toBe(403);
    });

    it('403 when caller is not a member at all', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue(null);

        const res = await app().request('/api/v1/organizations/org-1/members/u-target', deleteInit('u-stranger'));
        expect(res.status).toBe(403);
    });
});

describe('POST /api/v1/organizations/:orgId/invites', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('admin creates an invite; response is hydrated view', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('admin');
        const fakeRecord = makeOrgInviteRecord({ email: 'newbie@example.com', invitedBy: 'u-admin' });
        const fakeView = makeOrgInviteView({ record: fakeRecord, inviterName: 'Admin Person', orgName: 'Acme' });
        vi.mocked(organizationService.createInvite).mockResolvedValue(
            fakeRecord,
        );
        vi.mocked(organizationService.hydrateInvite).mockResolvedValue(
            fakeView,
        );

        const res = await app().request(
            '/api/v1/organizations/org-1/invites',
            jsonInit('u-admin', { email: 'newbie@example.com', role: 'member' }),
        );

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.record.id).toBe('inv-1');
        expect(organizationService.createInvite).toHaveBeenCalledWith('org-1', {
            email: 'newbie@example.com',
            role: 'member',
            invitedBy: 'u-admin',
        });
    });

    it('401s without auth', async () => {
        const res = await app().request('/api/v1/organizations/org-1/invites', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ email: 'x@y.com', role: 'member' }),
        });
        expect(res.status).toBe(401);
    });

    it('403 when caller is not admin+', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');

        const res = await app().request(
            '/api/v1/organizations/org-1/invites',
            jsonInit('u-member', { email: 'x@y.com', role: 'member' }),
        );
        expect(res.status).toBe(403);
    });

    it('400 on invalid email', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('admin');

        const res = await app().request(
            '/api/v1/organizations/org-1/invites',
            jsonInit('u-admin', { email: 'not-an-email', role: 'member' }),
        );
        expect(res.status).toBe(400);
    });
});

describe('POST /api/v1/organizations/:orgId/invites/:inviteId', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('accepts an invite and returns the member record', async () => {
        vi.mocked(organizationService.acceptInvite).mockResolvedValue(
            makeOrganizationMemberRecord({
                orgId: 'org-1',
                userId: 'u-accepter',
                role: 'member',
                joinedAt: new Date(),
                invitedBy: 'u-admin',
            }),
        );

        const res = await app().request('/api/v1/organizations/org-1/invites/inv-1', {
            method: 'POST',
            headers: asUser('u-accepter'),
        });

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.userId).toBe('u-accepter');
        expect(organizationService.acceptInvite).toHaveBeenCalledWith('org-1', 'inv-1', 'u-accepter');
    });

    it('401s without auth', async () => {
        const res = await app().request('/api/v1/organizations/org-1/invites/inv-1', {
            method: 'POST',
        });
        expect(res.status).toBe(401);
    });
});
