import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeProfile, profileMap } from '../../../testing/factories.js';
import { asUser, jsonRequest } from '../../../testing/requests.js';
import { expectNoUndeclaredFields } from '../../../testing/contract.js';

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

// Mocked at `lib/ports/bindings.js` — the seam the caller imports — rather
// than at the Postgres binding, so the test needs no
// database. Spread rather than replaced: other modules read this same
// module for unrelated exports.
vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    getLinkedDid: vi.fn(),
    listPeople: vi.fn(),
    recordPersonReply: vi.fn(),
    readAtprotoGraphCache: vi.fn(),
    personEnrichmentsService: {
        getNotes: vi.fn(),
        setNotes: vi.fn(),
        merge: vi.fn(),
        getMergeMap: vi.fn(),
        getDisplayNames: vi.fn(),
    },
}));

vi.mock('../../outbound/postgres/user-profile-read.js', () => ({
    loadUserProfile: vi.fn(),
    loadUserProfiles: vi.fn(),
}));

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
const { getLinkedDid, listPeople, readAtprotoGraphCache } = await import('../../../lib/ports/bindings.js');
const { loadUserProfiles } = await import('../../outbound/postgres/user-profile-read.js');
const { refreshAtprotoGraph } = await import('../../../lib/atproto-follow-graph.js');
const { runAfterResponse } = await import('../../../lib/after-response.js');
const { personEnrichmentsService } = await import('../../../lib/ports/bindings.js');
const { ANONYMOUS_REPLIER_UID } = await import('shared/types/records');
const { ValidationError } = await import('shared/errors');

function mkProfile(id: string, extra: Partial<Parameters<typeof makeProfile>[0]> = {}) {
    return makeProfile({
        id,
        handle: `${id}-handle`,
        displayName: `Name ${id}`,
        avatarUrl: null,
        bio: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        ...extra,
    });
}

describe('GET /api/v1/people', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        // Default: the viewer has labelled nobody and has no cached graph rows.
        vi.mocked(personEnrichmentsService.getDisplayNames).mockResolvedValue({});
        vi.mocked(getLinkedDid).mockResolvedValue(null);
        vi.mocked(readAtprotoGraphCache).mockResolvedValue({
            relationships: new Map(),
            profiles: new Map(),
            staleRelationshipDids: [],
            staleProfileDids: [],
        });
        vi.mocked(refreshAtprotoGraph).mockResolvedValue(undefined);
    });

    it('joins rollups to profiles in ONE batched read and preserves EnrichedReplier', async () => {
        vi.mocked(listPeople).mockResolvedValue([
            { personUid: 'p-1', totalReplies: 3, firstReplyAt: '2026-01-01T00:00:00.000Z', lastReplyAt: '2026-03-01T00:00:00.000Z' },
            { personUid: 'p-2', totalReplies: 1, firstReplyAt: '2026-02-01T00:00:00.000Z', lastReplyAt: '2026-02-01T00:00:00.000Z' },
        ]);
        vi.mocked(loadUserProfiles).mockResolvedValue(
            profileMap(mkProfile('p-1', { handle: '', phoneNumber: '+15551234567' }), mkProfile('p-2')),
        );

        const res = await app().request('/api/v1/people', {
            headers: asUser('owner-1'),
        });

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data).toHaveLength(2);

        // Contract preserved for the existing People UI.
        expect(body.data[0]).toMatchObject({
            profile: { id: 'p-1', handle: '' },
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

    it('shows a replier\'s atproto account, and never a phone number beside it', async () => {
        vi.mocked(listPeople).mockResolvedValue([
            { personUid: 'p-1', totalReplies: 1, firstReplyAt: '2026-01-01T00:00:00.000Z', lastReplyAt: '2026-01-01T00:00:00.000Z' },
        ]);
        // No Vox Pop handle, a stored phone number and a linked identity: the
        // identity alone makes this a named public person.
        vi.mocked(loadUserProfiles).mockResolvedValue(
            profileMap(
                mkProfile('p-1', {
                    handle: '',
                    phoneNumber: '+15551234567',
                    bluesky: { handle: 'alice.example.com', did: 'did:plc:alice' },
                }),
            ),
        );

        const body = await (await app().request('/api/v1/people', { headers: asUser('owner-1') })).json();

        expect(body.data[0].profile.bluesky).toEqual({ handle: 'alice.example.com', did: 'did:plc:alice' });
        expect(body.data[0]).not.toHaveProperty('phoneNumber');
    });

    it("lifts the viewer's label onto the row without touching the canonical profile", async () => {
        // The point of the whole feature: a caller-ID voicemail mints a stub
        // user with `handle: ''`, so a roster of phone repliers is a wall of
        // "Anonymous" until the creator can name them.
        vi.mocked(listPeople).mockResolvedValue([
            { personUid: 'phone-1', totalReplies: 1, firstReplyAt: '2026-01-01T00:00:00.000Z', lastReplyAt: '2026-01-01T00:00:00.000Z' },
            { personUid: 'p-2', totalReplies: 1, firstReplyAt: '2026-02-01T00:00:00.000Z', lastReplyAt: '2026-02-01T00:00:00.000Z' },
        ]);
        vi.mocked(loadUserProfiles).mockResolvedValue(
            profileMap(
                // The `ensureUserForPhone` shape: a real uid, no handle.
                mkProfile('phone-1', { handle: '', displayName: undefined, phoneNumber: '+15551234567' }),
                mkProfile('p-2'),
            ),
        );
        vi.mocked(personEnrichmentsService.getDisplayNames).mockResolvedValue({
            'phone-1': 'Jane from the meetup',
        });

        const res = await app().request('/api/v1/people', {
            headers: asUser('owner-1'),
        });

        const body = await res.json();
        expect(body.data[0].viewerDisplayName).toBe('Jane from the meetup');
        // Viewer-scoped annotation, NOT a profile edit — one creator's label
        // must never look like a fact about the target's account.
        expect(body.data[0].profile.handle).toBe('');
        expect(body.data[0].profile.displayName).toBeUndefined();
        // Unlabelled people carry no label at all rather than an empty string.
        expect(body.data[1].viewerDisplayName).toBeUndefined();

        // ONE prefix query for the whole roster, not one read per person.
        expect(personEnrichmentsService.getDisplayNames).toHaveBeenCalledTimes(1);
        expect(personEnrichmentsService.getDisplayNames).toHaveBeenCalledWith('owner-1');
    });

    it('lets the viewer label the withheld-caller-ID sentinel row', async () => {
        vi.mocked(listPeople).mockResolvedValue([
            { personUid: ANONYMOUS_REPLIER_UID, totalReplies: 2, firstReplyAt: '2026-01-01T00:00:00.000Z', lastReplyAt: '2026-01-03T00:00:00.000Z' },
        ]);
        vi.mocked(loadUserProfiles).mockResolvedValue(profileMap());
        vi.mocked(personEnrichmentsService.getDisplayNames).mockResolvedValue({
            [ANONYMOUS_REPLIER_UID]: 'Withheld callers',
        });

        const res = await app().request('/api/v1/people', {
            headers: asUser('owner-1'),
        });

        const body = await res.json();
        // The sentinel has no `users/` doc, so it takes the synthesized branch —
        // which has to carry the label too, or the one row a creator most wants
        // to annotate is the one row that can't be.
        expect(body.data[0]).toMatchObject({
            profile: { id: ANONYMOUS_REPLIER_UID },
            viewerDisplayName: 'Withheld callers',
        });
    });

    it('drops people whose profile no longer resolves (deleted/deactivated)', async () => {
        vi.mocked(listPeople).mockResolvedValue([
            { personUid: 'gone', totalReplies: 2, firstReplyAt: '2026-01-01T00:00:00.000Z', lastReplyAt: '2026-01-02T00:00:00.000Z' },
        ]);
        vi.mocked(loadUserProfiles).mockResolvedValue(profileMap());

        const res = await app().request('/api/v1/people', {
            headers: asUser('owner-1'),
        });

        expect(res.status).toBe(200);
        expect((await res.json()).data).toEqual([]);
    });

    it('surfaces the anonymous-caller sentinel as an "Anonymous" row instead of dropping it', async () => {
        // A voicemail from a caller who withheld caller ID is attributed to the
        // shared sentinel, which has no `users/` doc — it must NOT be dropped like
        // a deactivated account, or the reply vanishes with its count still counted.
        vi.mocked(listPeople).mockResolvedValue([
            { personUid: ANONYMOUS_REPLIER_UID, totalReplies: 2, firstReplyAt: '2026-01-01T00:00:00.000Z', lastReplyAt: '2026-01-03T00:00:00.000Z' },
            { personUid: 'gone', totalReplies: 1, firstReplyAt: '2026-01-01T00:00:00.000Z', lastReplyAt: '2026-01-02T00:00:00.000Z' },
        ]);
        // Neither resolves a profile: the sentinel has no doc by design, 'gone' is
        // a deactivated real user. Only the sentinel should survive.
        vi.mocked(loadUserProfiles).mockResolvedValue(profileMap());

        const res = await app().request('/api/v1/people', {
            headers: asUser('owner-1'),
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
        vi.mocked(listPeople).mockResolvedValue([]);

        const res = await app().request('/api/v1/people', {
            headers: asUser('owner-empty'),
        });

        expect(res.status).toBe(200);
        expect((await res.json()).data).toEqual([]);
        expect(loadUserProfiles).not.toHaveBeenCalled();
        // The label query is skipped too — nothing to join it against.
        expect(personEnrichmentsService.getDisplayNames).not.toHaveBeenCalled();
    });

    it('401s when no auth is provided', async () => {
        const res = await app().request('/api/v1/people');
        expect(res.status).toBe(401);
        expect(listPeople).not.toHaveBeenCalled();
    });
});

/**
 * Per-viewer enrichment routes, absorbed from the standalone `apps/relationships`
 * deployable. Ported from that service's own suite; the assertions are unchanged
 * apart from the `/api/v1` prefix, so a behaviour drift during the fold-in shows
 * up as a failure here rather than as silently-empty notes in the dashboard.
 */
describe('/api/v1/people enrichment routes', () => {
    const authed = (body?: unknown): RequestInit =>
        jsonRequest(body === undefined ? 'GET' : 'POST', body, asUser('viewer-1'));

    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('401s without a bearer token', async () => {
        const res = await app().request('/api/v1/people/t-1/notes');
        expect(res.status).toBe(401);
    });

    it('GET /{targetUid}/notes returns the viewer notes/tags/label', async () => {
        vi.mocked(personEnrichmentsService.getNotes).mockResolvedValue({
            notes: 'hi',
            tags: ['vip'],
            displayName: 'Jane',
        });
        const res = await app().request('/api/v1/people/t-1/notes', authed());
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
            success: true,
            data: { notes: 'hi', tags: ['vip'], displayName: 'Jane' },
        });
        // Viewer comes from the token, target from the path — never the body.
        expect(personEnrichmentsService.getNotes).toHaveBeenCalledWith('viewer-1', 't-1');
    });

    it('POST /{targetUid}/notes rejects an invalid body', async () => {
        const res = await app().request('/api/v1/people/t-1/notes', authed({ tags: 'not-an-array' }));
        expect(res.status).toBe(400);
        expect(personEnrichmentsService.setNotes).not.toHaveBeenCalled();
    });

    it('POST /{targetUid}/notes merge-writes valid notes/tags', async () => {
        vi.mocked(personEnrichmentsService.setNotes).mockResolvedValue();
        const res = await app().request('/api/v1/people/t-1/notes', authed({ notes: 'note', tags: ['a'] }));
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: null });
        expect(personEnrichmentsService.setNotes).toHaveBeenCalledWith('viewer-1', 't-1', {
            notes: 'note',
            tags: ['a'],
        });
    });

    it('POST /{targetUid}/notes leaves the omitted field untouched (partial write)', async () => {
        // The notes autosave and the tag editor write independently; a
        // tags-only POST must not clear the notes the user already wrote.
        vi.mocked(personEnrichmentsService.setNotes).mockResolvedValue();
        const res = await app().request('/api/v1/people/t-1/notes', authed({ tags: ['a'] }));
        expect(res.status).toBe(200);
        expect(personEnrichmentsService.setNotes).toHaveBeenCalledWith('viewer-1', 't-1', { tags: ['a'] });
    });

    it('POST /{targetUid}/notes writes the label alone, leaving notes and tags alone', async () => {
        // The name field, the tag editor and the notes autosave are three
        // independent writers on one route; naming someone must not wipe the
        // notes already written about them.
        vi.mocked(personEnrichmentsService.setNotes).mockResolvedValue();
        const res = await app().request('/api/v1/people/t-1/notes', authed({ displayName: 'Jane' }));
        expect(res.status).toBe(200);
        expect(personEnrichmentsService.setNotes).toHaveBeenCalledWith('viewer-1', 't-1', {
            displayName: 'Jane',
        });
    });

    it('POST /{targetUid}/notes accepts an empty label as a clear', async () => {
        // '' is a real value, distinct from omitting the field — it's how the
        // UI removes a label it previously set.
        vi.mocked(personEnrichmentsService.setNotes).mockResolvedValue();
        const res = await app().request('/api/v1/people/t-1/notes', authed({ displayName: '' }));
        expect(res.status).toBe(200);
        expect(personEnrichmentsService.setNotes).toHaveBeenCalledWith('viewer-1', 't-1', {
            displayName: '',
        });
    });

    it('POST /{targetUid}/notes rejects an over-long label', async () => {
        const res = await app().request('/api/v1/people/t-1/notes', authed({ displayName: 'x'.repeat(121) }));
        expect(res.status).toBe(400);
        expect(personEnrichmentsService.setNotes).not.toHaveBeenCalled();
    });

    it('POST /{targetUid}/merge records an alias', async () => {
        vi.mocked(personEnrichmentsService.merge).mockResolvedValue();
        const res = await app().request('/api/v1/people/primary-1/merge', authed({ alternateUid: 'alt-2' }));
        expect(res.status).toBe(200);
        expect(personEnrichmentsService.merge).toHaveBeenCalledWith('viewer-1', 'primary-1', 'alt-2');
    });

    it('POST /{targetUid}/merge surfaces a self-merge ValidationError as 400', async () => {
        vi.mocked(personEnrichmentsService.merge).mockRejectedValue(
            new ValidationError('Cannot merge a person into themselves'),
        );
        const res = await app().request('/api/v1/people/primary-1/merge', authed({ alternateUid: 'primary-1' }));
        expect(res.status).toBe(400);
        expect((await res.json()).success).toBe(false);
    });

    it('GET /merge-map returns the viewer merge map', async () => {
        vi.mocked(personEnrichmentsService.getMergeMap).mockResolvedValue({ 'p-1': ['uid:alt-2'] });
        const res = await app().request('/api/v1/people/merge-map', authed());
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: { 'p-1': ['uid:alt-2'] } });
    });

    it('routes /merge-map to the map, not to the notes handler as a targetUid', async () => {
        // `/merge-map` is one segment and `/{targetUid}/notes` is two, so they
        // can't collide — but the static-route-first ordering is load-bearing
        // enough to pin.
        vi.mocked(personEnrichmentsService.getMergeMap).mockResolvedValue({});
        await app().request('/api/v1/people/merge-map', authed());
        expect(personEnrichmentsService.getNotes).not.toHaveBeenCalled();
    });
});

describe('GET /api/v1/people — phone numbers and public handles', () => {
    const rollup = (personUid: string) => ({
        personUid,
        totalReplies: 1,
        firstReplyAt: '2026-01-01T00:00:00.000Z',
        lastReplyAt: '2026-01-01T00:00:00.000Z',
    });

    beforeEach(() => {
        vi.resetAllMocks();
        vi.mocked(personEnrichmentsService.getDisplayNames).mockResolvedValue({});
        vi.mocked(getLinkedDid).mockResolvedValue(null);
        vi.mocked(readAtprotoGraphCache).mockResolvedValue({
            relationships: new Map(),
            profiles: new Map(),
            staleRelationshipDids: [],
            staleProfileDids: [],
        });
        vi.mocked(refreshAtprotoGraph).mockResolvedValue(undefined);
    });

    it('omits the phone number whenever the replier has a handle', async () => {
        vi.mocked(listPeople).mockResolvedValue([rollup('p-1')]);
        vi.mocked(loadUserProfiles).mockResolvedValue(
            profileMap(mkProfile('p-1', { handle: 'jane', phoneNumber: '+15551234567' })),
        );

        const body = await (await app().request('/api/v1/people', { headers: asUser('owner-1') })).json();

        expectNoUndeclaredFields(body, 'get', '/api/v1/people');
        expect(body.data[0].profile.handle).toBe('jane');
        expect(body.data[0]).not.toHaveProperty('phoneNumber');
        expect(JSON.stringify(body)).not.toContain('5551234567');
    });

    it('keeps the phone number for a phone-only contact (no handle)', async () => {
        vi.mocked(listPeople).mockResolvedValue([rollup('phone-1')]);
        vi.mocked(loadUserProfiles).mockResolvedValue(
            // `handle: ''` is the caller-ID shape; an empty string is not a handle.
            profileMap(mkProfile('phone-1', { handle: '', phoneNumber: '+15551234567' })),
        );

        const body = await (await app().request('/api/v1/people', { headers: asUser('owner-1') })).json();

        expect(body.data[0].phoneNumber).toBe('+15551234567');
    });

    it('leaves the anonymous sentinel row unchanged', async () => {
        vi.mocked(listPeople).mockResolvedValue([rollup(ANONYMOUS_REPLIER_UID)]);
        vi.mocked(loadUserProfiles).mockResolvedValue(new Map());

        const body = await (await app().request('/api/v1/people', { headers: asUser('owner-1') })).json();

        expect(body.data).toEqual([
            {
                profile: { id: ANONYMOUS_REPLIER_UID },
                totalReplies: 1,
                lastReplyDate: '2026-01-01T00:00:00.000Z',
                firstReplyAt: '2026-01-01T00:00:00.000Z',
            },
        ]);
    });

    it('attaches cached follow-graph data for linked DIDs, queues refresh for stale rows, and skips phone-only repliers', async () => {
        vi.mocked(getLinkedDid).mockResolvedValue('did:plc:owner');
        vi.mocked(listPeople).mockResolvedValue([rollup('linked-1'), rollup('phone-1')]);
        vi.mocked(loadUserProfiles).mockResolvedValue(
            profileMap(
                mkProfile('linked-1', {
                    handle: '',
                    phoneNumber: '+15551112222',
                    bluesky: { handle: 'alice.bsky.social', did: 'did:plc:alice' },
                }),
                mkProfile('phone-1', { handle: '', phoneNumber: '+15553334444' }),
            ),
        );
        vi.mocked(readAtprotoGraphCache).mockResolvedValue({
            relationships: new Map([['did:plc:alice', { followsYou: true, youFollow: true }]]),
            profiles: new Map([['did:plc:alice', { displayName: 'Alice', bio: 'Hello' }]]),
            staleRelationshipDids: ['did:plc:alice'],
            staleProfileDids: [],
        });

        const res = await app().request('/api/v1/people', { headers: asUser('owner-1') });
        expect(res.status).toBe(200);
        const body = await res.json();
        expectNoUndeclaredFields(body, 'get', '/api/v1/people');

        // Only the linked DID is looked up — never phone-only repliers.
        expect(readAtprotoGraphCache).toHaveBeenCalledWith('did:plc:owner', ['did:plc:alice']);
        expect(runAfterResponse).toHaveBeenCalledTimes(1);
        expect(refreshAtprotoGraph).toHaveBeenCalledWith('did:plc:owner', ['did:plc:alice'], []);

        const linked = body.data.find((p: { profile: { id: string } }) => p.profile.id === 'linked-1');
        expect(linked.atprotoRelationship).toEqual({ followsYou: true, youFollow: true });
        expect(linked.atprotoProfile).toEqual({ displayName: 'Alice', bio: 'Hello' });
        expect(linked).not.toHaveProperty('phoneNumber');

        const phoneOnly = body.data.find((p: { profile: { id: string } }) => p.profile.id === 'phone-1');
        expect(phoneOnly.phoneNumber).toBe('+15553334444');
        expect(phoneOnly).not.toHaveProperty('atprotoRelationship');
    });
});
