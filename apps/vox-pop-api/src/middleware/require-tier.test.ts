import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';
import { TierRequiredErrorSchema } from 'shared/types/features';

/**
 * The BFF's tier gate.
 *
 * The assertion that matters most here is not "free is refused" — it's that the
 * refusal **parses against `TierRequiredErrorSchema`**. apps/telephony already
 * emits that shape, and the two services are reached by the same clients
 * through the same `packages/bff-client` transport. A second gate answering with a
 * near-miss shape would force every client to handle both, which is worse than
 * having no typed error at all.
 */

vi.mock('../adapters/outbound/firebase/user-profile-read.js', () => ({
    loadUserProfile: vi.fn(),
    loadUserProfiles: vi.fn(),
}));

vi.mock('../lib/firebase-admin.js', () => ({
    getAdminDb: () => ({ collection: () => ({ doc: () => ({}) }) }),
    getAdmin: () => ({}),
    getAdminAuth: () => ({}),
    isUsingEmulator: () => false,
}));

process.env.LOG_LEVEL = 'silent';

const { requireCreatorPro } = await import('./require-tier.js');
const { loadUserProfile } = await import('../adapters/outbound/firebase/user-profile-read.js');

const baseProfile = {
    id: 'uid1',
    handle: 'alice',
    displayName: 'Alice',
    stats: { followers: 0, following: 0, prompts: 0 },
    unreadReplyCount: 0,
    newReplierCount: 0,
};

/**
 * A minimal app that stands in for a gated route. `viewerUid` is set by a stub
 * rather than by the real `requireAuth()` so these tests exercise the gate and
 * not the session verifier — the two failure modes are independent, and mixing
 * them would make a token bug look like a gate bug.
 */
function gatedApp(viewerUid: string | null) {
    const app = new Hono();
    app.use('*', async (c, next) => {
        c.set('requestId', 'req-test');
        c.set('viewerUid', viewerUid);
        return next();
    });
    app.post('/spend', requireCreatorPro('telephony.call-forwarding'), (c) =>
        c.json({ success: true as const, data: { spent: true } }),
    );
    return app;
}

beforeEach(() => {
    vi.resetAllMocks();
});

describe('requireCreatorPro', () => {
    it('lets a creator_pro viewer through', async () => {
        vi.mocked(loadUserProfile).mockResolvedValue({ ...baseProfile, tier: 'creator_pro' });

        const res = await gatedApp('uid1').request('/spend', { method: 'POST' });

        expect(res.status).toBe(200);
    });

    it('refuses a free viewer with a body that parses as TierRequiredError', async () => {
        vi.mocked(loadUserProfile).mockResolvedValue({ ...baseProfile, tier: 'free' });

        const res = await gatedApp('uid1').request('/spend', { method: 'POST' });
        const body = await res.json();

        expect(res.status).toBe(403);
        // THE assertion — same contract apps/telephony's gate satisfies.
        expect(() => TierRequiredErrorSchema.parse(body.error)).not.toThrow();
        expect(body.error.feature).toBe('telephony.call-forwarding');
        expect(body.success).toBe(false);
        expect(body.requestId).toBe('req-test');
    });

    it('carries per-feature copy, not one generic message', async () => {
        vi.mocked(loadUserProfile).mockResolvedValue({ ...baseProfile, tier: 'free' });

        const app = new Hono();
        app.use('*', async (c, next) => {
            c.set('requestId', 'req-test');
            c.set('viewerUid', 'uid1');
            return next();
        });
        app.post('/org', requireCreatorPro('organizations.create'), (c) => c.json({ ok: true }));

        const body = await (await app.request('/org', { method: 'POST' })).json();

        expect(body.error.feature).toBe('organizations.create');
        expect(body.error.message).toMatch(/organizations/i);
    });

    // Fails closed. A legacy doc predating the `tier` field must read as free —
    // the one direction where getting it wrong grants paid access for nothing.
    it('treats a profile with no tier as free', async () => {
        // `as never` models a raw legacy doc: ProfileViewSelfSchema defaults
        // `tier`, but this middleware must not depend on that having run.
        vi.mocked(loadUserProfile).mockResolvedValue(baseProfile as never);

        const res = await gatedApp('uid1').request('/spend', { method: 'POST' });

        expect(res.status).toBe(403);
    });

    it('treats a missing profile (mid-onboarding) as free', async () => {
        vi.mocked(loadUserProfile).mockResolvedValue(null);

        const res = await gatedApp('uid1').request('/spend', { method: 'POST' });

        expect(res.status).toBe(403);
    });

    // Programmer error — requireAuth() didn't run. 401, never a pass-through:
    // this middleware is what stands between an anonymous POST and a bill.
    it('401s when no viewer was resolved, without reading a profile', async () => {
        const res = await gatedApp(null).request('/spend', { method: 'POST' });

        expect(res.status).toBe(401);
        expect(loadUserProfile).not.toHaveBeenCalled();
    });
});
