import { describe, it, expect, vi, beforeEach } from 'vitest';
import { asUser } from '../../../testing/requests.js';
import {
    antiphonyError,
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
 * `/{orgId}/prompts` and `/slug/{slug}/profile` read the `org_prompts` index
 * (mocked at the bindings seam) and hydrate each post from Antiphony through a
 * mocked `getAntiphonyPosts`.
 */

vi.mock('../../../lib/antiphony-client.js', () => ({
    getAntiphonyPosts: vi.fn(),
}));

vi.mock('../../../lib/org-group-teardown.js', () => ({ deleteOrgGroupPrompt: vi.fn(), removeOrgGroupContent: vi.fn() }));

vi.mock('../../../lib/atproto-identity.js', () => ({
    resolveAtprotoIdentifier: vi.fn(),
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
    findUserByDid: vi.fn(async () => null),
    // Prompt reads hydrate their author through here (`lib/prompt-author.ts`).
    // Unmocked it reaches for Postgres and the composed page 500s.
    loadUserProfile: vi.fn(async (uid: string) => ({
        id: uid,
        handle: 'owner',
        tier: 'creator_pro' as const,
        bluesky: { handle: `${uid}.bsky.social`, did: `did:plc:${uid}` },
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
    getPromptEnrichmentRollups: vi.fn(async () => new Map()),
    listOrgPrompts: vi.fn(),
    deleteOrgPrompts: vi.fn(async () => undefined),
    getFollowedOrgPromptIds: vi.fn(async () => new Set<string>()),
    setOrgPromptFollow: vi.fn(async () => undefined),
    getOrgPromptOwnership: vi.fn(async () => null),
    getOrgGroup: async () => null,
    getOrgGroupByDid: async () => null,
    getOrgGroupByHandle: async () => null,
    getOrgSettings: vi.fn(),
    setOrgSettings: vi.fn(),
    organizationService: {
        getOrganization: vi.fn(),
        getOrganizationBySlug: vi.fn(),
        getUserOrganizations: vi.fn(),
        getMemberRole: vi.fn(),
        isMember: vi.fn(),
        getMembers: vi.fn(),
        createOrganization: vi.fn(),
        updateOrganization: vi.fn(),
        deleteOrganization: vi.fn(),
        transferOwnership: vi.fn(),
        addMember: vi.fn(),
        updateMemberRole: vi.fn(),
        removeMember: vi.fn(),
        createInvite: vi.fn(),
        listOrgInvites: vi.fn(),
        listInvitesForDid: vi.fn(),
        revokeInvite: vi.fn(),
        declineInvite: vi.fn(),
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
const { deleteOrgGroupPrompt, removeOrgGroupContent } = await import('../../../lib/org-group-teardown.js');
const { getAntiphonyPosts } = await import('../../../lib/antiphony-client.js');
const { resolveAtprotoIdentifier } = await import('../../../lib/atproto-identity.js');
const {
    findUserByDid,
    loadUserProfile,
    getPromptAppStates,
    getPromptEnrichmentRollups,
    listOrgPrompts,
    deleteOrgPrompts,
    getFollowedOrgPromptIds,
    setOrgPromptFollow,
    getOrgPromptOwnership,
    getOrgSettings,
    setOrgSettings,
} = await import('../../../lib/ports/bindings.js');

/** An `org_prompts` page naming these posts, newest first. */
const indexPage = (postIds: string[], nextCursor: string | null = null) => ({
    items: postIds.map((postId) => ({ postId, authorUid: 'u-member', createdAt: new Date() })),
    nextCursor,
});
const promptPost = (id: string, authorId = 'u-member') =>
    makeAntiphonyPost({
        id,
        uri: `at://did:plc:x/dev.antiphony.audio.post/${id}`,
        authorId,
        record: { text: 'hi', createdAt: new Date().toISOString() },
    });
/**
 * Answers `getAntiphonyPosts` from a table, as the real helper does: posts in
 * request order, ids not in the table in `missing`, and a whole-call failure
 * if any id maps to an error status.
 */
function antiphonyPosts(posts: Record<string, ReturnType<typeof promptPost> | number>) {
    vi.mocked(getAntiphonyPosts).mockImplementation(async (_c, ids) => {
        const failed = ids.map((id) => posts[id]).find((found) => typeof found === 'number');
        if (typeof failed === 'number') return antiphonyError(failed, 'boom');
        const found = ids.flatMap((id) => {
            const post = posts[id];
            return post && typeof post !== 'number' ? [post] : [];
        });
        return {
            ok: true,
            status: 200,
            data: { posts: found, missing: ids.filter((id) => !posts[id]) },
        };
    });
}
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
        vi.mocked(listOrgPrompts).mockResolvedValue(indexPage([]));
        vi.mocked(getPromptAppStates).mockResolvedValue(new Map());
        // An empty index page still asks, and gets nothing back.
        vi.mocked(getAntiphonyPosts).mockResolvedValue({ ok: true, status: 200, data: { posts: [], missing: [] } });
    });

    it('returns the org with no prompts when it owns none, public and un-proxied', async () => {
        vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue(mkOrgView('org-1'));

        // No authorization header — this is the anonymous public page.
        const res = await app().request('/api/v1/organizations/slug/acme/profile');

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.org.record.id).toBe('org-1');
        expect(body.data.prompts).toEqual([]);
        expect(listOrgPrompts).toHaveBeenCalledWith('org-1', expect.any(Number));
    });

    it('lists the org\'s live, public prompts, read anonymously', async () => {
        vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue(mkOrgView('org-1'));
        vi.mocked(listOrgPrompts).mockResolvedValue(indexPage(['p-live', 'p-archived', 'p-hidden']));
        antiphonyPosts({ 'p-live': promptPost('p-live'), 'p-archived': promptPost('p-archived'), 'p-hidden': promptPost('p-hidden') });
        vi.mocked(getPromptAppStates).mockResolvedValue(
            new Map([
                ['p-archived', { replyCount: 0, status: 'archived' as const }],
                ['p-hidden', { replyCount: 0, status: 'live' as const, moderationHidden: true }],
            ]),
        );

        const res = await app().request('/api/v1/organizations/slug/acme/profile');

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.prompts.map((p: { uri: string }) => p.uri.split('/').pop())).toEqual(['p-live']);
        expect(body.data.prompts[0]).toMatchObject({ visibility: 'public', status: 'live' });
        // Anonymous: no acting actor, so Antiphony answers as a stranger would.
        expect(getAntiphonyPosts).toHaveBeenCalledWith(expect.anything(), ['p-live', 'p-archived', 'p-hidden'], {
            actingActor: undefined,
        });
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
        vi.mocked(getPromptEnrichmentRollups).mockResolvedValue(new Map());
        vi.mocked(listOrgPrompts).mockResolvedValue(indexPage([]));
        vi.mocked(getFollowedOrgPromptIds).mockResolvedValue(new Set());
        // An empty index page still asks, and gets nothing back.
        vi.mocked(getAntiphonyPosts).mockResolvedValue({ ok: true, status: 200, data: { posts: [], missing: [] } });
    });

    it('returns every prompt the org owns, whoever recorded it, in index order', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');
        vi.mocked(listOrgPrompts).mockResolvedValue(indexPage(['p2', 'p1'], 'next-cursor'));
        antiphonyPosts({ p1: promptPost('p1', 'u-member'), p2: promptPost('p2', 'u-colleague') });

        const res = await app().request('/api/v1/organizations/org-1/prompts?limit=3&cursor=c0', {
            headers: asUser('u-member'),
        });

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.items.map((p: { uri: string }) => p.uri.split('/').pop())).toEqual(['p2', 'p1']);
        expect(body.data.nextCursor).toBe('next-cursor');
        expect(listOrgPrompts).toHaveBeenCalledWith('org-1', 3, 'c0');
        // The page's posts are read by id in one batched call, as the viewer —
        // Antiphony has no org filter.
        expect(getAntiphonyPosts).toHaveBeenCalledTimes(1);
        expect(getAntiphonyPosts).toHaveBeenCalledWith(expect.anything(), ['p2', 'p1'], {
            actingActor: 'u-member',
        });
        // The engagement rollup is the recorder's alone.
        expect(getPromptEnrichmentRollups).toHaveBeenCalledWith(['p1']);
    });

    it("says which of a page's prompts the viewer follows, in one read", async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');
        vi.mocked(listOrgPrompts).mockResolvedValue(indexPage(['p3', 'p2', 'p1']));
        antiphonyPosts({
            p1: promptPost('p1', 'u-member'),
            p2: promptPost('p2', 'u-colleague'),
            p3: promptPost('p3', 'u-colleague'),
        });
        vi.mocked(getFollowedOrgPromptIds).mockResolvedValue(new Set(['p2']));

        const res = await app().request('/api/v1/organizations/org-1/prompts', { headers: asUser('u-member') });

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.items.map((p: { following: boolean }) => p.following)).toEqual([false, true, false]);
        expect(body.data.items.map((p: { viewerIsAuthor: boolean }) => p.viewerIsAuthor)).toEqual([false, false, true]);
        expect(getFollowedOrgPromptIds).toHaveBeenCalledTimes(1);
        expect(getFollowedOrgPromptIds).toHaveBeenCalledWith('u-member', ['p3', 'p2', 'p1']);
    });

    it('drops a post Antiphony leaves out, and prunes its index row', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');
        vi.mocked(listOrgPrompts).mockResolvedValue(indexPage(['p-gone', 'p1']));
        antiphonyPosts({ p1: promptPost('p1') });

        const res = await app().request('/api/v1/organizations/org-1/prompts', { headers: asUser('u-member') });

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.items.map((p: { uri: string }) => p.uri.split('/').pop())).toEqual(['p1']);
        expect(deleteOrgPrompts).toHaveBeenCalledWith(['p-gone']);
    });

    it('403s a non-member without reading the index or Antiphony', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue(null);

        const res = await app().request('/api/v1/organizations/org-1/prompts', {
            headers: asUser('u-stranger'),
        });

        expect(res.status).toBe(403);
        expect(listOrgPrompts).not.toHaveBeenCalled();
        expect(getAntiphonyPosts).not.toHaveBeenCalled();
    });

    it('401s at the edge when no auth is provided', async () => {
        const res = await app().request('/api/v1/organizations/org-1/prompts');
        expect(res.status).toBe(401);
        expect(organizationService.getMemberRole).not.toHaveBeenCalled();
        expect(getAntiphonyPosts).not.toHaveBeenCalled();
    });

    // A page with holes would read as "the org has fewer prompts".
    it('502s the whole page when the batched read fails, and prunes nothing', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');
        vi.mocked(listOrgPrompts).mockResolvedValue(indexPage(['p1', 'p-flaky']));
        antiphonyPosts({ p1: promptPost('p1'), 'p-flaky': 500 });

        const res = await app().request('/api/v1/organizations/org-1/prompts', {
            headers: asUser('u-member'),
        });

        expect(res.status).toBe(502);
        expect(deleteOrgPrompts).not.toHaveBeenCalled();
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
        vi.mocked(findUserByDid).mockResolvedValue(null);
    });

    it('admin creates an invite by handle; response is hydrated view', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('admin');
        vi.mocked(resolveAtprotoIdentifier).mockResolvedValue({
            did: 'did:plc:newbie',
            handle: 'newbie.bsky.social',
        });
        const fakeRecord = makeOrgInviteRecord({
            targetDid: 'did:plc:newbie',
            targetHandle: 'newbie.bsky.social',
            invitedBy: 'u-admin',
        });
        const fakeView = makeOrgInviteView({ record: fakeRecord, inviterName: 'Admin Person', orgName: 'Acme' });
        vi.mocked(organizationService.createInvite).mockResolvedValue(fakeRecord);
        vi.mocked(organizationService.hydrateInvite).mockResolvedValue(fakeView);

        const res = await app().request(
            '/api/v1/organizations/org-1/invites',
            jsonInit('u-admin', { identifier: 'newbie.bsky.social', role: 'member' }),
        );

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.record.id).toBe('inv-1');
        expect(organizationService.createInvite).toHaveBeenCalledWith('org-1', {
            targetDid: 'did:plc:newbie',
            targetHandle: 'newbie.bsky.social',
            role: 'member',
            invitedBy: 'u-admin',
        });
    });

    it('401s without auth', async () => {
        const res = await app().request('/api/v1/organizations/org-1/invites', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ identifier: 'x.bsky.social', role: 'member' }),
        });
        expect(res.status).toBe(401);
    });

    it('403 when caller is not admin+', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');

        const res = await app().request(
            '/api/v1/organizations/org-1/invites',
            jsonInit('u-member', { identifier: 'x.bsky.social', role: 'member' }),
        );
        expect(res.status).toBe(403);
    });

    it('400 on unresolvable identifier', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('admin');
        vi.mocked(resolveAtprotoIdentifier).mockResolvedValue(null);

        const res = await app().request(
            '/api/v1/organizations/org-1/invites',
            jsonInit('u-admin', { identifier: 'not-a-valid-handle', role: 'member' }),
        );
        expect(res.status).toBe(400);
    });

    it('409 when resolved user is already a member', async () => {
        vi.mocked(organizationService.getMemberRole)
            .mockResolvedValueOnce('admin')
            .mockResolvedValueOnce('member');
        vi.mocked(resolveAtprotoIdentifier).mockResolvedValue({
            did: 'did:plc:existing',
            handle: 'existing.bsky.social',
        });
        vi.mocked(findUserByDid).mockResolvedValue('u-existing');

        const res = await app().request(
            '/api/v1/organizations/org-1/invites',
            jsonInit('u-admin', { identifier: 'existing.bsky.social', role: 'member' }),
        );
        expect(res.status).toBe(409);
    });
});

describe('GET /api/v1/organizations/invites/mine & /:orgId/invites & DELETE invite', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        vi.mocked(loadUserProfile).mockResolvedValue({
            id: 'u-invitee',
            handle: 'invitee',
            tier: 'free',
            bluesky: { handle: 'invitee.bsky.social', did: 'did:plc:invitee1' },
            unreadReplyCount: 0,
            newReplierCount: 0,
        });
    });

    it('lists pending invites for the authenticated user DID', async () => {
        const fakeView = makeOrgInviteView({ orgName: 'Acme' });
        vi.mocked(organizationService.listInvitesForDid).mockResolvedValue([fakeView]);

        const res = await app().request('/api/v1/organizations/invites/mine', {
            headers: asUser('u-invitee'),
        });
        expect(res.status).toBe(200);
        expect((await res.json()).data).toHaveLength(1);
        expect(organizationService.listInvitesForDid).toHaveBeenCalledWith('did:plc:invitee1');
    });

    it('admin lists pending invites for an org', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('admin');
        vi.mocked(organizationService.listOrgInvites).mockResolvedValue([makeOrgInviteView()]);

        const res = await app().request('/api/v1/organizations/org-1/invites', {
            headers: asUser('u-admin'),
        });
        expect(res.status).toBe(200);
        expect((await res.json()).data).toHaveLength(1);
    });

    it('admin revokes an invite and invitee declines an invite', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValueOnce('admin');
        const revokeRes = await app().request('/api/v1/organizations/org-1/invites/inv-1', {
            method: 'DELETE',
            headers: asUser('u-admin'),
        });
        expect(revokeRes.status).toBe(200);
        expect(organizationService.revokeInvite).toHaveBeenCalledWith('org-1', 'inv-1');

        vi.mocked(organizationService.getMemberRole).mockResolvedValueOnce(null);
        const declineRes = await app().request('/api/v1/organizations/org-1/invites/inv-2', {
            method: 'DELETE',
            headers: asUser('u-invitee'),
        });
        expect(declineRes.status).toBe(200);
        expect(organizationService.declineInvite).toHaveBeenCalledWith('org-1', 'inv-2', 'did:plc:invitee1');
    });
});

describe('POST /api/v1/organizations/:orgId/invites/:inviteId', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        vi.mocked(loadUserProfile).mockResolvedValue({
            id: 'u-accepter',
            handle: 'accepter',
            tier: 'free',
            bluesky: { handle: 'accepter.bsky.social', did: 'did:plc:accepter' },
            unreadReplyCount: 0,
            newReplierCount: 0,
        });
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
        expect(organizationService.acceptInvite).toHaveBeenCalledWith('org-1', 'inv-1', 'u-accepter', 'did:plc:accepter');
    });

    it('401s without auth', async () => {
        const res = await app().request('/api/v1/organizations/org-1/invites/inv-1', {
            method: 'POST',
        });
        expect(res.status).toBe(401);
    });
});

describe('DELETE /api/v1/organizations/:orgId & POST /:orgId/transfer-ownership', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('owner deletes an org; admin is refused', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValueOnce('admin');
        const denied = await app().request('/api/v1/organizations/org-1', {
            method: 'DELETE',
            headers: asUser('u-admin'),
        });
        expect(denied.status).toBe(403);

        expect(removeOrgGroupContent).not.toHaveBeenCalled();

        vi.mocked(organizationService.getMemberRole).mockResolvedValueOnce('owner');
        vi.mocked(removeOrgGroupContent).mockResolvedValueOnce({ ok: true });
        const ok = await app().request('/api/v1/organizations/org-1', {
            method: 'DELETE',
            headers: asUser('u-owner'),
        });
        expect(ok.status).toBe(200);
        expect(organizationService.deleteOrganization).toHaveBeenCalledWith('org-1');
    });

    it("keeps the org when its group's replies can't be cleared", async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValueOnce('owner');
        vi.mocked(removeOrgGroupContent).mockResolvedValueOnce({ ok: false, status: 409, message: 'Re-authorize' });

        const res = await app().request('/api/v1/organizations/org-1', { method: 'DELETE', headers: asUser('u-owner') });

        expect(res.status).toBe(409);
        expect(organizationService.deleteOrganization).not.toHaveBeenCalled();
    });

    it('owner transfers ownership; non-owner is refused', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValueOnce('admin');
        const denied = await app().request(
            '/api/v1/organizations/org-1/transfer-ownership',
            jsonInit('u-admin', { newOwnerUserId: 'u-member' }),
        );
        expect(denied.status).toBe(403);

        vi.mocked(organizationService.getMemberRole).mockResolvedValueOnce('owner');
        const ok = await app().request(
            '/api/v1/organizations/org-1/transfer-ownership',
            jsonInit('u-owner', { newOwnerUserId: 'u-member' }),
        );
        expect(ok.status).toBe(200);
        expect(organizationService.transferOwnership).toHaveBeenCalledWith('org-1', 'u-owner', 'u-member');
    });
});

describe('PUT/DELETE /api/v1/organizations/:orgId/prompts/:postId/follow', () => {
    const followInit = (method: 'PUT' | 'DELETE', uid = 'u-member') => ({ method, headers: asUser(uid) });

    beforeEach(() => {
        vi.resetAllMocks();
        vi.mocked(getOrgPromptOwnership).mockResolvedValue({ orgId: 'org-1', authorUid: 'u-colleague' });
    });

    it("follows a teammate's prompt, and unfollows it", async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');

        const put = await app().request('/api/v1/organizations/org-1/prompts/p1/follow', followInit('PUT'));
        expect(put.status).toBe(200);
        expect(await put.json()).toEqual({ success: true, data: { following: true } });
        expect(setOrgPromptFollow).toHaveBeenLastCalledWith('p1', 'u-member', true);

        const del = await app().request('/api/v1/organizations/org-1/prompts/p1/follow', followInit('DELETE'));
        expect(del.status).toBe(200);
        expect(await del.json()).toEqual({ success: true, data: { following: false } });
        expect(setOrgPromptFollow).toHaveBeenLastCalledWith('p1', 'u-member', false);
    });

    it('403s a non-member, and writes nothing', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue(null);

        const res = await app().request('/api/v1/organizations/org-1/prompts/p1/follow', followInit('PUT', 'u-stranger'));

        expect(res.status).toBe(403);
        expect(setOrgPromptFollow).not.toHaveBeenCalled();
    });

    it("404s a prompt that is another org's, or no org's", async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');

        vi.mocked(getOrgPromptOwnership).mockResolvedValue({ orgId: 'org-2', authorUid: 'u-other' });
        expect((await app().request('/api/v1/organizations/org-1/prompts/p1/follow', followInit('PUT'))).status).toBe(404);
        vi.mocked(getOrgPromptOwnership).mockResolvedValue(null);
        expect((await app().request('/api/v1/organizations/org-1/prompts/p1/follow', followInit('PUT'))).status).toBe(404);
        expect(setOrgPromptFollow).not.toHaveBeenCalled();
    });
});

describe('GET/PATCH /api/v1/organizations/:orgId/settings', () => {
    const patchInit = (body: unknown, uid = 'u-admin') => ({
        method: 'PATCH' as const,
        headers: { 'content-type': 'application/json', ...asUser(uid) },
        body: JSON.stringify(body),
    });

    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('lets any member read the settings', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');
        vi.mocked(getOrgSettings).mockResolvedValue({ allowMemberUnlisting: false });

        const res = await app().request('/api/v1/organizations/org-1/settings', { headers: asUser('u-member') });

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: { allowMemberUnlisting: false } });
    });

    it('403s a non-member reading them', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue(null);

        const res = await app().request('/api/v1/organizations/org-1/settings', { headers: asUser('u-stranger') });

        expect(res.status).toBe(403);
        expect(getOrgSettings).not.toHaveBeenCalled();
    });

    it('lets an owner or admin change them', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('admin');
        vi.mocked(setOrgSettings).mockResolvedValue({ allowMemberUnlisting: true });

        const res = await app().request('/api/v1/organizations/org-1/settings', patchInit({ allowMemberUnlisting: true }));

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: { allowMemberUnlisting: true } });
        expect(setOrgSettings).toHaveBeenCalledWith('org-1', { allowMemberUnlisting: true }, 'u-admin');
    });

    it('403s a plain member changing them, and writes nothing', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');

        const res = await app().request(
            '/api/v1/organizations/org-1/settings',
            patchInit({ allowMemberUnlisting: true }, 'u-member'),
        );

        expect(res.status).toBe(403);
        expect(setOrgSettings).not.toHaveBeenCalled();
    });

    it('400s a value of the wrong type', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('owner');

        const res = await app().request('/api/v1/organizations/org-1/settings', patchInit({ allowMemberUnlisting: 'yes' }));

        expect(res.status).toBe(400);
        expect(setOrgSettings).not.toHaveBeenCalled();
    });
});

describe('DELETE /api/v1/organizations/:orgId/prompts/:postId', () => {
    const del = (uid: string) =>
        app().request('/api/v1/organizations/org-1/prompts/p1', { method: 'DELETE', headers: asUser(uid) });
    const owned = (over: Record<string, unknown> = {}) => ({
        orgId: 'org-1',
        authorUid: 'u-recorder',
        remoteUri: 'at://did:plc:grp/dev.antiphony.audio.post/p1',
        ...over,
    });

    beforeEach(() => {
        vi.mocked(deleteOrgGroupPrompt).mockReset().mockResolvedValue({ ok: true });
        vi.mocked(getOrgPromptOwnership).mockResolvedValue(owned());
    });

    it.each([
        ['its recorder', 'member', 'u-recorder', 200],
        ['an admin', 'admin', 'u-admin', 200],
        ['another member', 'member', 'u-other', 403],
        ['a stranger', null, 'u-stranger', 403],
    ] as const)('answers %s (%s)', async (_name, role, uid, status) => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue(role);

        expect((await del(uid)).status).toBe(status);
        expect(deleteOrgGroupPrompt).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
    });

    it.each([
        ["another org's prompt", { orgId: 'org-2' }, 404],
        ['a prompt that is not on a group host', { remoteUri: undefined }, 400],
    ])('refuses %s', async (_name, over, status) => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('owner');
        vi.mocked(getOrgPromptOwnership).mockResolvedValue(owned(over));

        expect((await del('u-owner')).status).toBe(status);
        expect(deleteOrgGroupPrompt).not.toHaveBeenCalled();
    });
});
