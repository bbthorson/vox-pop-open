import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Tests for `GET /api/v1/people` on the Vox Pop BFF (Stream 4 F5).
 *
 * The behaviours that matter, in order of what would hurt most if broken:
 *
 *  1. **Batched profile hydration.** The endpoint this replaces recomputed the
 *     audience from every prompt and every reply; the whole point of the rework
 *     is that the read is now one rollup query + ONE batched profile join. A
 *     regression to per-person hydration would silently reintroduce the N+1, so
 *     it's asserted directly (`loadUserProfiles` called exactly once).
 *  2. **Viewer scoping.** The owner uid comes from the verified token. The
 *     audience carries phone PII for lite repliers, so this is the control that
 *     stops one user reading another's.
 *  3. **The `EnrichedReplier` contract is unchanged**, because the existing
 *     People UI still consumes it.
 */

vi.mock('../../outbound/firebase/people-projection.js', () => ({
    listPeople: vi.fn(),
    recordPersonReply: vi.fn(),
}));

vi.mock('../../outbound/firebase/user-profile-read.js', () => ({
    loadUserProfile: vi.fn(),
    loadUserProfiles: vi.fn(),
}));

vi.mock('../../../lib/auth/session-verifier.js', () => ({
    sessionVerifier: { verifyToken: vi.fn() },
}));

vi.mock('../../../lib/firebase-admin.js', () => ({
    getAdminDb: () => ({ collection: () => ({ doc: () => ({}) }) }),
    getAdmin: () => ({}),
    getAdminAuth: () => ({}),
    isUsingEmulator: () => false,
}));

process.env.LOG_LEVEL = 'silent';

const { app } = await import('../../../app.js');
const { listPeople } = await import('../../outbound/firebase/people-projection.js');
const { loadUserProfiles } = await import('../../outbound/firebase/user-profile-read.js');
const { sessionVerifier } = await import('../../../lib/auth/session-verifier.js');
const { ANONYMOUS_REPLIER_UID } = await import('shared/types/records');

type Profiles = Awaited<ReturnType<typeof loadUserProfiles>>;

function mkProfile(id: string, extra: Record<string, unknown> = {}) {
    return {
        id,
        handle: `${id}-handle`,
        displayName: `Name ${id}`,
        avatarUrl: null,
        bio: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        ...extra,
    };
}

describe('GET /api/v1/people', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('joins rollups to profiles in ONE batched read and preserves EnrichedReplier', async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'owner-1' });
        vi.mocked(listPeople).mockResolvedValue([
            { personUid: 'p-1', totalReplies: 3, firstReplyAt: '2026-01-01T00:00:00.000Z', lastReplyAt: '2026-03-01T00:00:00.000Z' },
            { personUid: 'p-2', totalReplies: 1, firstReplyAt: '2026-02-01T00:00:00.000Z', lastReplyAt: '2026-02-01T00:00:00.000Z' },
        ]);
        vi.mocked(loadUserProfiles).mockResolvedValue(
            new Map([
                ['p-1', mkProfile('p-1', { phoneNumber: '+15551234567' })],
                ['p-2', mkProfile('p-2')],
            ]) as unknown as Profiles,
        );

        const res = await app().request('/api/v1/people', {
            headers: { authorization: 'Bearer t' },
        });

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data).toHaveLength(2);

        // Contract preserved for the existing People UI.
        expect(body.data[0]).toMatchObject({
            profile: { id: 'p-1', handle: 'p-1-handle' },
            totalReplies: 3,
            lastReplyDate: '2026-03-01T00:00:00.000Z',
            firstReplyAt: '2026-01-01T00:00:00.000Z',
            phoneNumber: '+15551234567',
        });
        // Author-only PII is present when stored and absent when not.
        expect(body.data[1].phoneNumber).toBeUndefined();

        // The whole point of the rework: ONE profile read, not one per person.
        expect(loadUserProfiles).toHaveBeenCalledTimes(1);
        expect(loadUserProfiles).toHaveBeenCalledWith(['p-1', 'p-2']);

        // Owner comes from the token, never the request.
        expect(listPeople).toHaveBeenCalledWith('owner-1');
    });

    it('drops people whose profile no longer resolves (deleted/deactivated)', async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'owner-1' });
        vi.mocked(listPeople).mockResolvedValue([
            { personUid: 'gone', totalReplies: 2, firstReplyAt: '2026-01-01T00:00:00.000Z', lastReplyAt: '2026-01-02T00:00:00.000Z' },
        ]);
        vi.mocked(loadUserProfiles).mockResolvedValue(new Map() as unknown as Profiles);

        const res = await app().request('/api/v1/people', {
            headers: { authorization: 'Bearer t' },
        });

        expect(res.status).toBe(200);
        expect((await res.json()).data).toEqual([]);
    });

    it('surfaces the anonymous-caller sentinel as an "Anonymous" row instead of dropping it', async () => {
        // A voicemail from a caller who withheld caller ID is attributed to the
        // shared sentinel, which has no `users/` doc — it must NOT be dropped like
        // a deactivated account, or the reply vanishes with its count still counted.
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'owner-1' });
        vi.mocked(listPeople).mockResolvedValue([
            { personUid: ANONYMOUS_REPLIER_UID, totalReplies: 2, firstReplyAt: '2026-01-01T00:00:00.000Z', lastReplyAt: '2026-01-03T00:00:00.000Z' },
            { personUid: 'gone', totalReplies: 1, firstReplyAt: '2026-01-01T00:00:00.000Z', lastReplyAt: '2026-01-02T00:00:00.000Z' },
        ]);
        // Neither resolves a profile: the sentinel has no doc by design, 'gone' is
        // a deactivated real user. Only the sentinel should survive.
        vi.mocked(loadUserProfiles).mockResolvedValue(new Map() as unknown as Profiles);

        const res = await app().request('/api/v1/people', {
            headers: { authorization: 'Bearer t' },
        });

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data).toHaveLength(1);
        expect(body.data[0]).toMatchObject({
            profile: { id: ANONYMOUS_REPLIER_UID },
            totalReplies: 2,
            lastReplyDate: '2026-01-03T00:00:00.000Z',
            firstReplyAt: '2026-01-01T00:00:00.000Z',
        });
        // No synthetic handle or phone — the UI's `handle || 'Anonymous'` applies.
        expect(body.data[0].profile.handle).toBeUndefined();
        expect(body.data[0].phoneNumber).toBeUndefined();
    });

    it('returns an empty audience without attempting a profile read', async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'owner-empty' });
        vi.mocked(listPeople).mockResolvedValue([]);

        const res = await app().request('/api/v1/people', {
            headers: { authorization: 'Bearer t' },
        });

        expect(res.status).toBe(200);
        expect((await res.json()).data).toEqual([]);
        expect(loadUserProfiles).not.toHaveBeenCalled();
    });

    it('401s when no auth is provided', async () => {
        const res = await app().request('/api/v1/people');
        expect(res.status).toBe(401);
        expect(listPeople).not.toHaveBeenCalled();
    });
});
