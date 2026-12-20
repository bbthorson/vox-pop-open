import { describe, it, expect, vi, beforeEach } from 'vitest';
import { asUser } from '../../../testing/requests.js';
import { profileMap } from '../../../testing/factories.js';

/**
 * Tests for the org audience and shared notes (`org-people.ts`). Storage is
 * mocked at the bindings seam; `org-content.test.ts` covers it against Postgres.
 */

vi.mock('../../../lib/ports/bindings.js', async (orig) => {
    const actual = await orig<typeof import('../../../lib/ports/bindings.js')>();
    return {
        ...actual,
        getOrgGroup: vi.fn(),
        listOrgPeople: vi.fn(),
        getOrgPersonNotes: vi.fn(),
        setOrgPersonNotes: vi.fn(),
        loadUserProfiles: vi.fn(),
        readAtprotoGraphCache: vi.fn(),
        personEnrichmentsService: { ...actual.personEnrichmentsService, getDisplayNames: vi.fn() },
        organizationService: { ...actual.organizationService, getMemberRole: vi.fn() },
    };
});

vi.mock('../../../lib/atproto-follow-graph.js', () => ({
    refreshAtprotoGraph: vi.fn(async () => undefined),
}));

vi.mock('../../../lib/after-response.js', () => ({
    runAfterResponse: vi.fn(),
}));

vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

const { app } = await import('../../../app.js');
const { getOrgGroup, listOrgPeople, getOrgPersonNotes, setOrgPersonNotes, loadUserProfiles, personEnrichmentsService, organizationService, readAtprotoGraphCache } =
    await import('../../../lib/ports/bindings.js');
const { refreshAtprotoGraph } = await import('../../../lib/atproto-follow-graph.js');

beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(personEnrichmentsService.getDisplayNames).mockResolvedValue({});
    vi.mocked(getOrgGroup).mockResolvedValue(null);
    vi.mocked(readAtprotoGraphCache).mockResolvedValue({
        relationships: new Map(),
        profiles: new Map(),
        staleRelationshipDids: [],
        staleProfileDids: [],
    });
    vi.mocked(refreshAtprotoGraph).mockResolvedValue(undefined);
});

describe('GET /api/v1/organizations/:orgId/people', () => {
    it('lists the org audience with the per-member breakdown, and no phone numbers', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');
        vi.mocked(listOrgPeople).mockResolvedValue([
            {
                personUid: 'fan-1',
                totalReplies: 3,
                firstReplyAt: '2026-12-01T00:00:00.000Z',
                lastReplyAt: '2026-12-10T00:00:00.000Z',
                memberCounts: { 'u-a': 2, 'u-b': 1 },
            },
        ]);
        vi.mocked(loadUserProfiles).mockResolvedValue(profileMap({ id: 'fan-1', handle: 'fan', phoneNumber: '+15550100' }));
        vi.mocked(personEnrichmentsService.getDisplayNames).mockResolvedValue({ 'fan-1': 'My fan' });

        const res = await app().request('/api/v1/organizations/org-1/people', { headers: asUser('u-a') });

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data).toEqual([
            expect.objectContaining({
                profile: expect.objectContaining({ id: 'fan-1', handle: 'fan' }),
                totalReplies: 3,
                memberReplies: { 'u-a': 2, 'u-b': 1 },
                viewerDisplayName: 'My fan',
            }),
        ]);
        expect(JSON.stringify(body)).not.toContain('+15550100');
        expect(personEnrichmentsService.getDisplayNames).toHaveBeenCalledWith('u-a');
    });

    it('403s a non-member without reading the audience', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue(null);

        const res = await app().request('/api/v1/organizations/org-1/people', { headers: asUser('u-x') });

        expect(res.status).toBe(403);
        expect(listOrgPeople).not.toHaveBeenCalled();
    });
});

describe('org notes', () => {
    it('reads the org notes for a member', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');
        vi.mocked(getOrgPersonNotes).mockResolvedValue({
            notes: 'Great guest',
            tags: ['vip'],
            updatedBy: 'u-b',
            lastUpdated: new Date('2026-12-10T00:00:00.000Z'),
        });

        const res = await app().request('/api/v1/organizations/org-1/people/fan-1/notes', { headers: asUser('u-a') });

        expect(res.status).toBe(200);
        await expect(res.json()).resolves.toEqual({
            success: true,
            data: { notes: 'Great guest', tags: ['vip'], updatedBy: 'u-b', lastUpdated: '2026-12-10T00:00:00.000Z' },
        });
        expect(getOrgPersonNotes).toHaveBeenCalledWith('org-1', 'fan-1');
    });

    it('merge-writes notes as the calling member, dropping a display label', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');

        const res = await app().request('/api/v1/organizations/org-1/people/fan-1/notes', {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...asUser('u-a') },
            body: JSON.stringify({ tags: ['vip'], displayName: 'Ignored' }),
        });

        expect(res.status).toBe(200);
        expect(setOrgPersonNotes).toHaveBeenCalledWith('org-1', 'fan-1', { tags: ['vip'] }, 'u-a');
    });

    it('403s a non-member on read and write', async () => {
        vi.mocked(organizationService.getMemberRole).mockResolvedValue(null);

        const read = await app().request('/api/v1/organizations/org-1/people/fan-1/notes', { headers: asUser('u-x') });
        const write = await app().request('/api/v1/organizations/org-1/people/fan-1/notes', {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...asUser('u-x') },
            body: JSON.stringify({ notes: 'x' }),
        });

        expect(read.status).toBe(403);
        expect(write.status).toBe(403);
        expect(getOrgPersonNotes).not.toHaveBeenCalled();
        expect(setOrgPersonNotes).not.toHaveBeenCalled();
    });
});
