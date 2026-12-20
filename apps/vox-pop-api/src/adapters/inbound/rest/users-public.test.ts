import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import { makeProfile } from '../../../testing/factories.js';
import { ProfileViewPublic } from '../../../lib/public-views.js';

/**
 * Tests for the public actor-identity reads (Stream 4 F7 G3):
 *   GET /api/v1/users/handles  — sitemap enumeration.
 *   GET /api/v1/users/:handle  — public basic profile (404 on miss).
 *
 * Also pins the route-ordering contract: `/users/handles` must resolve to the
 * literal enumeration route, NOT the `/:handle` param route.
 */

const getUserProfileByHandle = vi.fn();
const listAllHandles = vi.fn();

vi.mock('../../outbound/postgres/user-profile-read.js', () => ({
    getUserProfileByHandle: (h: string) => getUserProfileByHandle(h),
    listAllHandles: () => listAllHandles(),
}));


const { app } = await import('../../../app.js');

describe('GET /api/v1/users/handles', () => {
    beforeEach(() => vi.resetAllMocks());

    it('returns every public handle (and does NOT hit the :handle route)', async () => {
        listAllHandles.mockResolvedValueOnce(['brad', 'alice']);

        const res = await app().request('/api/v1/users/handles');
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data).toEqual(['brad', 'alice']);
        // The literal `/handles` won — the param handler never ran.
        expect(getUserProfileByHandle).not.toHaveBeenCalled();
    });
});

describe('GET /api/v1/users/:handle', () => {
    beforeEach(() => vi.resetAllMocks());

    it('returns the PII-stripped basic profile', async () => {
        getUserProfileByHandle.mockResolvedValueOnce(
            makeProfile({ id: 'u1', handle: 'brad', displayName: 'Brad', phoneNumber: '+15550100' }),
        );

        const res = await app().request('/api/v1/users/brad');
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.id).toBe('u1');
        expect(body.data.handle).toBe('brad');
        expect(body.data.phoneNumber).toBeUndefined();
        expect(getUserProfileByHandle).toHaveBeenCalledWith('brad');
    });

    // The public contract publishes `ProfileViewPublic` for this read. The
    // response is that plus exactly the fields lib/public-views.ts leaves out
    // by name, so a new field reaching strangers fails here.
    it('returns exactly the published profile plus the fields it deliberately leaves out', async () => {
        getUserProfileByHandle.mockResolvedValueOnce(
            makeProfile({
                id: 'u1',
                handle: 'brad',
                displayName: 'Brad',
                bio: null,
                links: [{ label: 'Show', url: 'https://example.com' }],
                phoneNumber: '+15550100',
                bluesky: { handle: 'brad.bsky.social', did: 'did:plc:brad' },
                showBlueskyPublicly: false,
                stats: { followers: 0, following: 0, prompts: 0 },
                tier: 'creator_pro',
                createdAt: new Date('2026-01-02T03:04:05.000Z'),
            }),
        );

        const data = (await (await app().request('/api/v1/users/brad')).json()).data;

        const Wire = ProfileViewPublic.extend({
            stats: z.object({ followers: z.number(), following: z.number(), prompts: z.number() }).strict(),
            isVerified: z.boolean().optional(),
            createdAt: z.iso.datetime().optional(),
        }).strict();
        expect(() => Wire.parse(data)).not.toThrow();
        expect(ProfileViewPublic.parse(data)).toMatchObject({ id: 'u1', handle: 'brad', displayName: 'Brad' });
        // The linked atproto account is public, whatever the retired opt-in says.
        expect(data.bluesky).toEqual({ handle: 'brad.bsky.social', did: 'did:plc:brad' });
        expect(data).not.toHaveProperty('phoneNumber');
    });

    it('404s when no user matches (client maps to null)', async () => {
        getUserProfileByHandle.mockResolvedValueOnce(null);

        const res = await app().request('/api/v1/users/nobody');
        expect(res.status).toBe(404);
        const body = await res.json();
        expect(body.success).toBe(false);
        // Public operation: the code the reference documents.
        expect(body.error.code).toBe('not_found');
    });
});
