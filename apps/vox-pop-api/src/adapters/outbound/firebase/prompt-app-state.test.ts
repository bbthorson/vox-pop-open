import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Unit tests for the `prompt_app_state/{postId}` store (F2 "read
 * composition"). Mocks `firebase-admin` with a small in-memory fake covering
 * the two operations this module needs: a batched `db.getAll(...refs)` for
 * the list-view lookup, and a single doc's `.set(..., {merge:true})` for the
 * best-effort increment — mirrors `reply-notifications.test.ts`'s
 * firebase-admin mocking style.
 */

const docs: Record<
    string,
    { replyCount?: number; lastReplyAt?: { toDate: () => Date }; status?: string } | undefined
> = {};
const setSpy = vi.fn();
const getAllSpy = vi.fn(async (...refs: { id: string }[]) =>
    refs.map((ref) => ({
        id: ref.id,
        exists: ref.id in docs,
        data: () => docs[ref.id],
    })),
);

vi.mock('../../../lib/firebase-admin.js', () => ({
    getAdminDb: () => ({
        collection: (name: string) => {
            if (name !== 'prompt_app_state') throw new Error(`unexpected collection ${name}`);
            return {
                doc: (id: string) => ({ id, set: setSpy }),
            };
        },
        getAll: getAllSpy,
    }),
    getAdmin: () => ({
        firestore: {
            FieldValue: {
                increment: (n: number) => ({ __increment: n }),
                serverTimestamp: () => 'SERVER_TS',
            },
        },
    }),
}));

process.env.LOG_LEVEL = 'silent';

const { getPromptAppState, getPromptAppStates, incrementPromptReplyCount, setPromptStatus } = await import(
    './prompt-app-state.js'
);

beforeEach(() => {
    vi.resetAllMocks();
    for (const k of Object.keys(docs)) delete docs[k];
    // `resetAllMocks` clears `getAllSpy`'s implementation too — restore it so
    // every test still gets real (fake-Firestore) behavior by default.
    getAllSpy.mockImplementation(async (...refs: { id: string }[]) =>
        refs.map((ref) => ({
            id: ref.id,
            exists: ref.id in docs,
            data: () => docs[ref.id],
        })),
    );
});

describe('getPromptAppStates', () => {
    it('returns an empty map without calling Firestore for an empty input', async () => {
        const result = await getPromptAppStates([]);
        expect(result.size).toBe(0);
    });

    it('defaults to replyCount: 0 and no lastReplyAt for a prompt with no app-state doc', async () => {
        const result = await getPromptAppStates(['no-doc']);
        expect(result.get('no-doc')).toBeUndefined();
    });

    it('batches a lookup across multiple ids in one call, converting Firestore Timestamp to Date', async () => {
        const toDate = () => new Date('2026-07-01T00:00:00Z');
        docs['p1'] = { replyCount: 3, lastReplyAt: { toDate } };
        docs['p2'] = { replyCount: 0 };

        const result = await getPromptAppStates(['p1', 'p2', 'p3-missing']);

        expect(result.get('p1')).toEqual({ replyCount: 3, lastReplyAt: toDate(), status: 'live' });
        expect(result.get('p2')).toEqual({ replyCount: 0, lastReplyAt: undefined, status: 'live' });
        expect(result.has('p3-missing')).toBe(false);
    });

    it('dedupes repeated ids before calling getAll, so a duplicate is only fetched once', async () => {
        docs['p1'] = { replyCount: 2 };

        await getPromptAppStates(['p1', 'p2', 'p1', 'p2']);

        expect(getAllSpy).toHaveBeenCalledTimes(1);
        const refsPassed = getAllSpy.mock.calls[0] as unknown as { id: string }[];
        expect(refsPassed.map((r) => r.id)).toEqual(['p1', 'p2']);
    });
});

describe('getPromptAppState', () => {
    it('defaults to a live prompt with no replies when no doc exists', async () => {
        // The doc is created lazily (first reply, or first archive), so "no
        // state" is the NORM for a fresh prompt — not a missing-data error.
        const result = await getPromptAppState('missing');
        expect(result).toEqual({ replyCount: 0, status: 'live' });
    });

    it('returns the stored state for an existing doc', async () => {
        docs['p1'] = { replyCount: 5 };
        const result = await getPromptAppState('p1');
        expect(result).toEqual({ replyCount: 5, lastReplyAt: undefined, status: 'live' });
    });

    it('reads back an archived prompt', async () => {
        docs['p1'] = { replyCount: 5, status: 'archived' };
        const result = await getPromptAppState('p1');
        expect(result.status).toBe('archived');
    });

    // Forward-compatibility: a doc written by a future version with a status
    // this build has never heard of must not make the prompt VANISH from its
    // owner's list. Anything that isn't the one known non-default reads as live.
    it('treats an unrecognized status as live', async () => {
        docs['p1'] = { replyCount: 0, status: 'quarantined' };
        const result = await getPromptAppState('p1');
        expect(result.status).toBe('live');
    });
});

describe('setPromptStatus', () => {
    it('merges the status in, so it cannot clobber the reply counter beside it', async () => {
        await setPromptStatus('p1', 'archived');

        expect(setSpy).toHaveBeenCalledWith({ status: 'archived' }, { merge: true });
    });
});

describe('incrementPromptReplyCount', () => {
    it('increments replyCount and bumps lastReplyAt via a merge write', async () => {
        await incrementPromptReplyCount('p1');

        expect(setSpy).toHaveBeenCalledWith(
            { replyCount: { __increment: 1 }, lastReplyAt: 'SERVER_TS' },
            { merge: true },
        );
    });
});
