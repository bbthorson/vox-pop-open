import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Tests for `GET /api/v1/resolve/:handle` (Stream 4 F7 G3). Public identity
 * lookup over the unified handle space: user first, then org, else null.
 */

const getUserProfileByHandle = vi.fn();
const getOrganizationBySlug = vi.fn();
const getOrganization = vi.fn();
const getOrgGroup = vi.fn();
const getOrgGroupByDid = vi.fn();
const getOrgGroupByHandle = vi.fn();

// Mocked at `lib/ports/bindings.js` — the seam the route imports — rather than
// at the Postgres binding, so the test needs no
// database. Wave 4 moved both of these there. Spread rather than
// replaced: `app.ts` mounts every router and they all read this module, and
// `lib/identity/adapters.ts` reads it at import time, so a wholesale
// replacement fails at module load rather than in an assertion.
vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    getUserProfileByHandle: (h: string) => getUserProfileByHandle(h),
    getOrgGroup: (id: string) => getOrgGroup(id),
    getOrgGroupByDid: (did: string) => getOrgGroupByDid(did),
    getOrgGroupByHandle: (h: string) => getOrgGroupByHandle(h),
    organizationService: {
        getOrganizationBySlug: (s: string) => getOrganizationBySlug(s),
        getOrganization: (id: string) => getOrganization(id),
    },
}));


const { app } = await import('../../../app.js');

describe('GET /api/v1/resolve/:handle', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        getOrgGroup.mockResolvedValue(null);
        getOrgGroupByDid.mockResolvedValue(null);
        getOrgGroupByHandle.mockResolvedValue(null);
    });

    it('resolves a user to the PII-stripped basic projection', async () => {
        // A full profile with PII; the response must be the basic shape.
        getUserProfileByHandle.mockResolvedValueOnce({
            id: 'u1',
            handle: 'brad',
            displayName: 'Brad',
            email: 'secret@example.com',
            phoneNumber: '+15551234567',
            stats: { followers: 0, following: 0, prompts: 0 },
        });

        const res = await app().request('/api/v1/resolve/brad');
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.type).toBe('user');
        expect(body.data.profile.id).toBe('u1');
        // PII never crosses the public boundary.
        expect(body.data.profile.email).toBeUndefined();
        expect(body.data.profile.phoneNumber).toBeUndefined();
        expect(getOrganizationBySlug).not.toHaveBeenCalled();
    });

    it('resolves an org to the public projection, not the raw record', async () => {
        // The mirror of the user assertion above. This branch returned the whole
        // `OrganizationRecord` — billing email, Stripe id, and the DNS
        // verification token — from an anonymous route, directly beneath a
        // comment saying the public boundary leaks nothing.
        getUserProfileByHandle.mockResolvedValueOnce(null);
        getOrganizationBySlug.mockResolvedValueOnce({
            record: {
                id: 'org-1',
                slug: 'acme',
                name: 'Acme',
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
            memberCount: 3,
            currentUserRole: 'owner',
        });

        const res = await app().request('/api/v1/resolve/acme');
        const body = (await res.json()) as { data: { org: { record: Record<string, unknown> } } };

        expect(res.status).toBe(200);
        expect(JSON.stringify(body)).not.toContain('SECRET');
        for (const field of [
            'ownerId',
            'domain',
            'domainVerificationToken',
            'billingEmail',
            'tier',
            'stripeCustomerId',
            'subscriptionStatus',
        ]) {
            expect(body.data.org.record).not.toHaveProperty(field);
        }
        expect(body.data.org.record).toMatchObject({ slug: 'acme', name: 'Acme' });
    });

    it('falls back to org resolution when no user matches', async () => {
        getUserProfileByHandle.mockResolvedValueOnce(null);
        getOrganizationBySlug.mockResolvedValueOnce({
            record: { id: 'org-1', slug: 'acme', name: 'Acme' },
            memberCount: 3,
        });

        const res = await app().request('/api/v1/resolve/acme');
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.type).toBe('org');
        expect(body.data.org.record.id).toBe('org-1');
    });

    it('resolves an org by its Atmosphere Group handle and exposes groupHandle/groupDid', async () => {
        getUserProfileByHandle.mockResolvedValueOnce(null);
        getOrganizationBySlug.mockResolvedValueOnce(null);
        getOrgGroupByHandle.mockResolvedValueOnce({
            orgId: 'org-1',
            groupDid: 'did:plc:acmegrp',
            groupHandle: 'acme.orgs.voxpop.audio',
        });
        getOrganization.mockResolvedValueOnce({
            record: { id: 'org-1', slug: 'acme', name: 'Acme' },
            memberCount: 4,
        });

        const res = await app().request('/api/v1/resolve/acme.orgs.voxpop.audio');
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data).toMatchObject({
            type: 'org',
            org: {
                record: { id: 'org-1', slug: 'acme', name: 'Acme' },
                groupHandle: 'acme.orgs.voxpop.audio',
                groupDid: 'did:plc:acmegrp',
            },
        });
    });

    it('resolves an org by its Atmosphere Group DID', async () => {
        getUserProfileByHandle.mockResolvedValueOnce(null);
        getOrganizationBySlug.mockResolvedValueOnce(null);
        getOrgGroupByDid.mockResolvedValueOnce({
            orgId: 'org-1',
            groupDid: 'did:plc:acmegrp',
            groupHandle: 'acme.orgs.voxpop.audio',
        });
        getOrganization.mockResolvedValueOnce({
            record: { id: 'org-1', slug: 'acme', name: 'Acme' },
            memberCount: 4,
        });

        const res = await app().request('/api/v1/resolve/did%3Aplc%3Aacmegrp');
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data).toMatchObject({
            type: 'org',
            org: {
                record: { id: 'org-1', slug: 'acme' },
                groupHandle: 'acme.orgs.voxpop.audio',
                groupDid: 'did:plc:acmegrp',
            },
        });
        expect(getOrgGroupByHandle).not.toHaveBeenCalled();
    });

    it('short-circuits a slash-bearing handle to null WITHOUT touching the database', async () => {
        const res = await app().request('/api/v1/resolve/a%2F..%2Fadmin');
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data).toBeNull();
        // Neither resolver is invoked — the path-separator guard runs first.
        expect(getUserProfileByHandle).not.toHaveBeenCalled();
        expect(getOrganizationBySlug).not.toHaveBeenCalled();
    });

    it('returns 200 with data:null when the handle resolves to neither', async () => {
        getUserProfileByHandle.mockResolvedValueOnce(null);
        getOrganizationBySlug.mockResolvedValueOnce(null);

        const res = await app().request('/api/v1/resolve/ghost');
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.success).toBe(true);
        expect(body.data).toBeNull();
    });
});
