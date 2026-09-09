import { describe, it, expect, vi, beforeEach } from 'vitest';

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
// at either binding, so the test says nothing about whether Firebase or
// Postgres is live. Spread rather than replaced: `app.ts` mounts every router,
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
    loadUserProfiles: vi.fn(
        async () =>
            new Map([['u-member', { id: 'u-member', handle: 'member', phoneNumber: '+15550100' }]]),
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

vi.mock('../../../lib/auth/session-verifier.js', () => ({
    sessionVerifier: { verifyToken: vi.fn() },
}));


process.env.LOG_LEVEL = 'silent';

const { app } = await import('../../../app.js');
const { organizationService } = await import('../../../lib/ports/bindings.js');
const { proxyGetToAntiphony, callAntiphonyJson } = await import('../../../lib/antiphony-client.js');
const { getPromptAppStates } = await import('../../../lib/ports/bindings.js');
const { sessionVerifier } = await import('../../../lib/auth/session-verifier.js');
const { ConflictError } = await import('shared/errors');

const jsonInit = (body: unknown, extra: Record<string, string> = {}) => ({
    method: 'POST' as const,
    headers: {
        'content-type': 'application/json',
        authorization: 'Bearer t',
        ...extra,
    },
    body: JSON.stringify(body),
});
const patchInit = (body: unknown) => ({ ...jsonInit(body), method: 'PATCH' as const });
const deleteInit = () => ({ method: 'DELETE' as const, headers: { authorization: 'Bearer t' } });

// Loose-typed view fixtures — minimal shape, cast at the seam.
function mkOrgView(id: string, slug = 'acme') {
    return {
        record: {
            id,
            slug,
            ownerId: 'u-owner',
            name: 'Acme',
            createdAt: new Date().toISOString(),
        },
    } as unknown as Awaited<ReturnType<typeof organizationService.getOrganization>>;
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
    return {
        record: {
            id,
            slug,
            name: 'Acme',
            description: 'We make things',
            avatarUrl: 'https://cdn.example.com/acme.png',
            websiteUrl: 'https://acme.example.com',
            createdAt: new Date().toISOString(),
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
    } as unknown as Awaited<ReturnType<typeof organizationService.getOrganization>>;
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

function mkMemberView(userId: string, role: 'owner' | 'admin' | 'member' = 'member') {
    return {
        userId,
        role,
        joinedAt: new Date().toISOString(),
        user: { id: userId, handle: `${userId}-handle` },
    } as unknown as Awaited<ReturnType<typeof organizationService.getMembers>>[number];
}

// The `proxyResponse` helper that lived here is gone with the last proxied org
// route; nothing in this file relays a canned upstream Response any more.

describe('GET /api/v1/organizations (F5 — the viewer\'s own orgs)', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    // `getUserOrganizations` resolves a differently-sourced `OrganizationView`
    // than `getOrganization` (same name, unrelated declarations), so it needs
    // its own fixture rather than reusing `mkOrgView`.
    const mkOrgListItem = (id: string) =>
        ({
            record: {
                id,
                slug: 'acme',
                ownerId: 'u-owner',
                name: 'Acme',
                createdAt: new Date().toISOString(),
            },
        }) as unknown as Awaited<
            ReturnType<typeof organizationService.getUserOrganizations>
        >[number];

    it("lists the viewer's organizations, scoped to the verified uid", async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-member', audience: 'creator' });
        vi.mocked(organizationService.getUserOrganizations).mockResolvedValue([
            mkOrgListItem('org-1'),
        ]);

        const res = await app().request('/api/v1/organizations', {
            headers: { authorization: 'Bearer t' },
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
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-loner', audience: 'creator' });
        vi.mocked(organizationService.getUserOrganizations).mockResolvedValue([]);

        const res = await app().request('/api/v1/organizations', {
            headers: { authorization: 'Bearer t' },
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
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-member', audience: 'creator' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');
        vi.mocked(organizationService.getOrganization).mockResolvedValue(mkOrgView('org-1'));

        const res = await app().request('/api/v1/organizations/org-1', {
            headers: { authorization: 'Bearer t' },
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
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-stranger', audience: 'creator' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue(null);

        const res = await app().request('/api/v1/organizations/org-1', {
            headers: { authorization: 'Bearer t' },
        });

        expect(res.status).toBe(403);
    });

    it('404s when the org does not exist (but viewer is somehow a member)', async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-member', audience: 'creator' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');
        vi.mocked(organizationService.getOrganization).mockResolvedValue(null);

        const res = await app().request('/api/v1/organizations/org-gone', {
            headers: { authorization: 'Bearer t' },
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
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-viewer', audience: 'creator' });
        vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue(mkOrgView('org-1', 'acme'));

        await app().request('/api/v1/organizations/slug/acme', {
            headers: { authorization: 'Bearer t' },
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
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-owner', audience: 'creator' });
        vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue(mkFullOrgView());

        const res = await app().request('/api/v1/organizations/slug/acme', {
            headers: { authorization: 'Bearer t' },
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
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-member', audience: 'creator' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');
        vi.mocked(organizationService.getMembers).mockResolvedValue([mkMemberView('u-1', 'owner'), mkMemberView('u-2')]);

        const res = await app().request('/api/v1/organizations/org-1/members', {
            headers: { authorization: 'Bearer t' },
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
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-stranger', audience: 'creator' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue(null);

        const res = await app().request('/api/v1/organizations/org-1/members', {
            headers: { authorization: 'Bearer t' },
        });

        expect(res.status).toBe(403);
    });
});

describe('GET /api/v1/organizations/:orgId/prompts (native)', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        vi.mocked(getPromptAppStates).mockResolvedValue(new Map());
    });

    const antiphonyPage = (items: unknown[]) => ({
        ok: true,
        status: 200,
        data: { items, nextCursor: null },
    });

    const promptPost = (id: string) => ({
        uri: `at://did:plc:x/dev.antiphony.audio.post/${id}`,
        cid: 'bafy',
        kind: 'prompt',
        authorId: 'u-member',
        record: { id, text: 'hi', createdAt: new Date().toISOString() },
        viewer: { isAuthor: true, canReply: true },
    });

    it('gates on org membership, then returns the composed prompt page', async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-member', audience: 'creator' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');
        vi.mocked(callAntiphonyJson).mockResolvedValue(
            antiphonyPage([promptPost('p1')]) as never,
        );

        const res = await app().request('/api/v1/organizations/org-1/prompts?limit=3', {
            headers: { authorization: 'Bearer t' },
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
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-stranger', audience: 'creator' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue(null);

        const res = await app().request('/api/v1/organizations/org-1/prompts', {
            headers: { authorization: 'Bearer t' },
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
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-member', audience: 'creator' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');
        vi.mocked(callAntiphonyJson).mockResolvedValue({
            ok: false,
            status: 500,
            errorBody: { success: false, error: { message: 'boom' }, requestId: 'r' },
        } as never);

        const res = await app().request('/api/v1/organizations/org-1/prompts', {
            headers: { authorization: 'Bearer t' },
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
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-creator', audience: 'creator' });
        vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue(null);
        vi.mocked(organizationService.createOrganization).mockResolvedValue({
            id: 'org-new',
            slug: 'acme-org',
            name: 'Acme Org',
            ownerId: 'u-creator',
            createdAt: new Date(),
            domainVerified: false,
            tier: 'business',
        } as unknown as Awaited<ReturnType<typeof organizationService.createOrganization>>);
        vi.mocked(organizationService.hydrateOrganization).mockResolvedValue(
            mkOrgView('org-new', 'acme-org') as NonNullable<ReturnType<typeof mkOrgView>>,
        );

        const res = await app().request('/api/v1/organizations', jsonInit(validBody));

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
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-creator', audience: 'creator' });
        vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue(mkOrgView('existing', 'acme-org'));

        const res = await app().request('/api/v1/organizations', jsonInit(validBody));

        expect(res.status).toBe(409);
        expect(organizationService.createOrganization).not.toHaveBeenCalled();
    });

    it('400 on invalid body (missing name)', async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-creator', audience: 'creator' });
        const res = await app().request('/api/v1/organizations', jsonInit({ slug: 'acme-org' }));
        expect(res.status).toBe(400);
    });

    // The slug pre-check queries ORGS only, but `handles` is shared with user
    // handles — so a slug held by a USER passes the pre-check and is caught by
    // the binding's transactional reservation. That used to be a bare Error and
    // surfaced as a 500; it is a collision like any other.
    it('409 (not 500) when the slug is held by a user handle', async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-creator', audience: 'creator' });
        vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue(null);
        vi.mocked(organizationService.createOrganization).mockRejectedValue(
            new ConflictError('Handle already taken'),
        );

        const res = await app().request('/api/v1/organizations', jsonInit(validBody));

        expect(res.status).toBe(409);
        expect(organizationService.hydrateOrganization).not.toHaveBeenCalled();
    });

    it('still surfaces a non-conflict failure rather than masking it as 409', async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-creator', audience: 'creator' });
        vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue(null);
        vi.mocked(organizationService.createOrganization).mockRejectedValue(new Error('firestore down'));

        const res = await app().request('/api/v1/organizations', jsonInit(validBody));

        expect(res.status).toBe(500);
    });
});

describe('PATCH /api/v1/organizations/:orgId', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('updates the org when caller is admin+', async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-admin', audience: 'creator' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('admin');
        vi.mocked(organizationService.updateOrganization).mockResolvedValue({
            id: 'org-1',
            slug: 'acme-org',
            name: 'Acme Renamed',
            ownerId: 'u-owner',
            createdAt: new Date(),
            domainVerified: false,
            tier: 'business',
        } as unknown as Awaited<ReturnType<typeof organizationService.updateOrganization>>);
        vi.mocked(organizationService.hydrateOrganization).mockResolvedValue(
            mkOrgView('org-1') as NonNullable<ReturnType<typeof mkOrgView>>,
        );

        const res = await app().request('/api/v1/organizations/org-1', patchInit({ name: 'Acme Renamed' }));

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
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-member', audience: 'creator' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');

        const res = await app().request('/api/v1/organizations/org-1', patchInit({ name: 'New Name' }));
        expect(res.status).toBe(403);
    });

    it('409 on slug rename collision', async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-admin', audience: 'creator' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('admin');
        vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue(
            mkOrgView('other-org', 'taken-slug'),
        );

        const res = await app().request('/api/v1/organizations/org-1', patchInit({ slug: 'taken-slug' }));
        expect(res.status).toBe(409);
        expect(organizationService.updateOrganization).not.toHaveBeenCalled();
    });

    // Same shared-namespace case as on create: the pre-check sees only orgs, so
    // a rename onto a USER's handle is caught by the binding's claim-and-release.
    it('409 when the rename target is held by a user handle', async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-admin', audience: 'creator' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('admin');
        vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue(null);
        vi.mocked(organizationService.updateOrganization).mockRejectedValue(
            new ConflictError('Handle already taken'),
        );

        const res = await app().request('/api/v1/organizations/org-1', patchInit({ slug: 'brad' }));

        expect(res.status).toBe(409);
        expect(organizationService.hydrateOrganization).not.toHaveBeenCalled();
    });
});

describe('POST /api/v1/organizations/:orgId/members', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('adds a member when caller is admin+', async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-admin', audience: 'creator' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('admin');
        vi.mocked(organizationService.addMember).mockResolvedValue({
            orgId: 'org-1',
            userId: 'u-new',
            role: 'member',
            joinedAt: new Date(),
        } as unknown as Awaited<ReturnType<typeof organizationService.addMember>>);

        const res = await app().request(
            '/api/v1/organizations/org-1/members',
            jsonInit({ userId: 'u-new', role: 'member' }),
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
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-member', audience: 'creator' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');
        const res = await app().request(
            '/api/v1/organizations/org-1/members',
            jsonInit({ userId: 'u-new', role: 'member' }),
        );
        expect(res.status).toBe(403);
    });

    it('400 on invalid role', async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-admin', audience: 'creator' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('admin');
        const res = await app().request(
            '/api/v1/organizations/org-1/members',
            jsonInit({ userId: 'u-new', role: 'superuser' }),
        );
        expect(res.status).toBe(400);
    });
});

describe('PATCH /api/v1/organizations/:orgId/members/:userId', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it("updates a member's role when caller is admin+", async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-admin', audience: 'creator' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('admin');
        vi.mocked(organizationService.updateMemberRole).mockResolvedValue(undefined);

        const res = await app().request(
            '/api/v1/organizations/org-1/members/u-target',
            patchInit({ role: 'admin' }),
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
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-member', audience: 'creator' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');
        const res = await app().request(
            '/api/v1/organizations/org-1/members/u-target',
            patchInit({ role: 'admin' }),
        );
        expect(res.status).toBe(403);
    });
});

describe('DELETE /api/v1/organizations/:orgId/members/:userId', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('admin can remove another member', async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-admin', audience: 'creator' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('admin');
        vi.mocked(organizationService.removeMember).mockResolvedValue(undefined);

        const res = await app().request('/api/v1/organizations/org-1/members/u-target', deleteInit());

        expect(res.status).toBe(200);
        expect(organizationService.removeMember).toHaveBeenCalledWith('org-1', 'u-target');
    });

    it('plain member can remove themselves (self-leave)', async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-self', audience: 'creator' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');
        vi.mocked(organizationService.removeMember).mockResolvedValue(undefined);

        const res = await app().request('/api/v1/organizations/org-1/members/u-self', deleteInit());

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
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-member', audience: 'creator' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');

        const res = await app().request('/api/v1/organizations/org-1/members/u-other', deleteInit());
        expect(res.status).toBe(403);
    });

    it('403 when caller is not a member at all', async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-stranger', audience: 'creator' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue(null);

        const res = await app().request('/api/v1/organizations/org-1/members/u-target', deleteInit());
        expect(res.status).toBe(403);
    });
});

describe('POST /api/v1/organizations/:orgId/invites', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('admin creates an invite; response is hydrated view', async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-admin', audience: 'creator' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('admin');
        const fakeRecord = {
            id: 'inv-1',
            orgId: 'org-1',
            email: 'newbie@example.com',
            role: 'member',
            invitedBy: 'u-admin',
            status: 'pending',
            createdAt: new Date(),
            expiresAt: new Date(),
        };
        const fakeView = { record: fakeRecord, inviterName: 'Admin Person', orgName: 'Acme' };
        vi.mocked(organizationService.createInvite).mockResolvedValue(
            fakeRecord as unknown as Awaited<ReturnType<typeof organizationService.createInvite>>,
        );
        vi.mocked(organizationService.hydrateInvite).mockResolvedValue(
            fakeView as unknown as Awaited<ReturnType<typeof organizationService.hydrateInvite>>,
        );

        const res = await app().request(
            '/api/v1/organizations/org-1/invites',
            jsonInit({ email: 'newbie@example.com', role: 'member' }),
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
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-member', audience: 'creator' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');

        const res = await app().request(
            '/api/v1/organizations/org-1/invites',
            jsonInit({ email: 'x@y.com', role: 'member' }),
        );
        expect(res.status).toBe(403);
    });

    it('400 on invalid email', async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-admin', audience: 'creator' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('admin');

        const res = await app().request(
            '/api/v1/organizations/org-1/invites',
            jsonInit({ email: 'not-an-email', role: 'member' }),
        );
        expect(res.status).toBe(400);
    });
});

describe('POST /api/v1/organizations/:orgId/invites/:inviteId', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('accepts an invite and returns the member record', async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-accepter', audience: 'creator' });
        vi.mocked(organizationService.acceptInvite).mockResolvedValue({
            orgId: 'org-1',
            userId: 'u-accepter',
            role: 'member',
            joinedAt: new Date(),
            invitedBy: 'u-admin',
        } as unknown as Awaited<ReturnType<typeof organizationService.acceptInvite>>);

        const res = await app().request('/api/v1/organizations/org-1/invites/inv-1', {
            method: 'POST',
            headers: { authorization: 'Bearer t' },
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
