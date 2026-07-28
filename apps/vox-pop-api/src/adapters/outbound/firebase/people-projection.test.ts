import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Unit tests for the People projection at `people/{ownerUid}/items/{personUid}`.
 *
 * This binding had no tests, and the route suite mocks it wholesale — so the
 * two things most likely to corrupt a creator's audience silently were
 * unexercised:
 *
 *  1. **`firstReplyAt` must survive every subsequent reply.** There is no
 *     "set only if absent" primitive in Firestore, so the code does
 *     `create()`-then-catch-ALREADY_EXISTS. If that fallback ever widened to
 *     catch everything, a genuine write failure would look like a repeat
 *     replier and be swallowed into a no-op — a reply that never lands in the
 *     rollup, with no error anywhere.
 *  2. **Counting via `FieldValue.increment`, not read-modify-write.** A
 *     regression to a transaction (or to a plain `set`) is invisible in tests
 *     that mock this module, and loses counts under concurrent replies.
 *
 * Mirrors `reply-app-enrichment-firebase.test.ts`'s firebase-admin mocking
 * style: a small in-memory fake, no emulator.
 */

// Sentinel objects — identity is what the assertions check, so a real
// increment/timestamp is never needed.
const INCREMENT = { __op: 'increment', by: 1 };
vi.mock('firebase-admin/firestore', () => ({
    FieldValue: {
        increment: vi.fn((by: number) => ({ __op: 'increment', by })),
    },
}));

interface FakeDoc {
    id: string;
    data: Record<string, unknown>;
}

/** Docs by `${ownerUid}/${personUid}`, so cross-owner scoping is observable. */
const store = new Map<string, Record<string, unknown>>();
const createSpy = vi.fn();
const setSpy = vi.fn();
/** Records the query the read path builds, so ordering/limit can be asserted. */
const queryLog: { orderBy?: [string, string]; limit?: number; ownerUid?: string }[] = [];

/** What `create()` rejects with when the doc exists — gRPC ALREADY_EXISTS. */
function alreadyExists() {
    return Object.assign(new Error('already exists'), { code: 6 });
}

function makeItemsCollection(ownerUid: string) {
    const query = {
        _state: {} as { orderBy?: [string, string]; limit?: number },
        orderBy(field: string, dir: string) {
            this._state.orderBy = [field, dir];
            return this;
        },
        limit(n: number) {
            this._state.limit = n;
            return this;
        },
        async get() {
            queryLog.push({ ...this._state, ownerUid });
            const prefix = `${ownerUid}/`;
            const docs: FakeDoc[] = [...store.entries()]
                .filter(([k]) => k.startsWith(prefix))
                .map(([k, data]) => ({ id: k.slice(prefix.length), data }));
            // Mirror the real query: most-recently-active first, then capped.
            docs.sort((a, b) =>
                String(b.data.lastReplyAt ?? '').localeCompare(String(a.data.lastReplyAt ?? '')),
            );
            const capped = this._state.limit ? docs.slice(0, this._state.limit) : docs;
            return { docs: capped.map((d) => ({ id: d.id, data: () => d.data })) };
        },
    };

    return {
        ...query,
        doc: (personUid: string) => {
            const key = `${ownerUid}/${personUid}`;
            return {
                async create(payload: Record<string, unknown>) {
                    createSpy(key, payload);
                    if (store.has(key)) throw alreadyExists();
                    store.set(key, { ...payload });
                },
                async set(payload: Record<string, unknown>, opts?: { merge?: boolean }) {
                    setSpy(key, payload, opts);
                    const prev = opts?.merge ? (store.get(key) ?? {}) : {};
                    const next = { ...prev };
                    for (const [k, v] of Object.entries(payload)) {
                        // Apply the increment sentinel the way Firestore would.
                        if (v && typeof v === 'object' && (v as { __op?: string }).__op === 'increment') {
                            next[k] = (Number(prev[k]) || 0) + (v as { by: number }).by;
                        } else {
                            next[k] = v;
                        }
                    }
                    store.set(key, next);
                },
            };
        },
    };
}

const warnSpy = vi.fn();
vi.mock('../../../lib/logger.js', () => ({
    logger: { warn: (...args: unknown[]) => warnSpy(...args), error: vi.fn(), info: vi.fn() },
}));

vi.mock('../../../lib/firebase-admin.js', () => ({
    getAdminDb: () => ({
        collection: (name: string) => {
            if (name !== 'people') throw new Error(`unexpected collection ${name}`);
            return {
                doc: (ownerUid: string) => ({
                    collection: (sub: string) => {
                        if (sub !== 'items') throw new Error(`unexpected subcollection ${sub}`);
                        return makeItemsCollection(ownerUid);
                    },
                }),
            };
        },
    }),
}));

process.env.LOG_LEVEL = 'silent';

const { recordPersonReply, listPeople } = await import('./people-projection.js');

beforeEach(() => {
    vi.clearAllMocks();
    store.clear();
    queryLog.length = 0;
});

const OWNER = 'owner-1';
const T1 = new Date('2026-03-01T00:00:00.000Z');
const T2 = new Date('2026-04-01T00:00:00.000Z');
const T3 = new Date('2026-05-01T00:00:00.000Z');

describe('recordPersonReply', () => {
    it('seeds both timestamps on the first reply from a person', async () => {
        await recordPersonReply({ ownerUid: OWNER, personUid: 'p-1', at: T1 });

        expect(store.get(`${OWNER}/p-1`)).toEqual({
            personUid: 'p-1',
            totalReplies: 1,
            firstReplyAt: T1.toISOString(),
            lastReplyAt: T1.toISOString(),
        });
        // The first write is a create(), not a set() — that's what makes
        // "only if absent" work without a transaction.
        expect(createSpy).toHaveBeenCalledTimes(1);
        expect(setSpy).not.toHaveBeenCalled();
    });

    it('never clobbers firstReplyAt on subsequent replies', async () => {
        await recordPersonReply({ ownerUid: OWNER, personUid: 'p-1', at: T1 });
        await recordPersonReply({ ownerUid: OWNER, personUid: 'p-1', at: T2 });
        await recordPersonReply({ ownerUid: OWNER, personUid: 'p-1', at: T3 });

        expect(store.get(`${OWNER}/p-1`)).toMatchObject({
            totalReplies: 3,
            // The whole point of the create-then-fallback dance.
            firstReplyAt: T1.toISOString(),
            lastReplyAt: T3.toISOString(),
        });
    });

    it('counts with an atomic increment, not a read-modify-write', async () => {
        await recordPersonReply({ ownerUid: OWNER, personUid: 'p-1', at: T1 });
        await recordPersonReply({ ownerUid: OWNER, personUid: 'p-1', at: T2 });

        // Concurrent replies from the same person must not lose a count, which
        // only holds if the write is server-side atomic.
        const [, payload, opts] = setSpy.mock.calls[0];
        expect(payload.totalReplies).toEqual(INCREMENT);
        expect(opts).toEqual({ merge: true });
        // …and the merge must not restate firstReplyAt at all.
        expect(payload).not.toHaveProperty('firstReplyAt');
    });

    it('propagates a real write failure instead of swallowing it as a repeat', async () => {
        // Anything that isn't ALREADY_EXISTS is a genuine failure. If this ever
        // gets caught, a dropped reply becomes invisible.
        const boom = Object.assign(new Error('permission denied'), { code: 7 });
        createSpy.mockImplementationOnce(() => {
            throw boom;
        });

        await expect(
            recordPersonReply({ ownerUid: OWNER, personUid: 'p-1', at: T1 }),
        ).rejects.toBe(boom);
        expect(setSpy).not.toHaveBeenCalled();
    });

    it('survives a thrown non-object without masking it as a TypeError', async () => {
        // `throw` accepts any value; reading `.code` off null inside the catch
        // would replace the real failure with a meaningless TypeError. The
        // optional chaining in the binding is what this pins.
        createSpy.mockImplementationOnce(() => {
            throw null;
        });

        await expect(
            recordPersonReply({ ownerUid: OWNER, personUid: 'p-1', at: T1 }),
        ).rejects.toBeNull();
    });

    it('keeps one owner’s audience out of another’s', async () => {
        await recordPersonReply({ ownerUid: 'owner-a', personUid: 'shared-person', at: T1 });
        await recordPersonReply({ ownerUid: 'owner-b', personUid: 'shared-person', at: T2 });

        // Same replier, two creators: separate rollups, each starting at 1.
        expect(store.get('owner-a/shared-person')).toMatchObject({ totalReplies: 1, firstReplyAt: T1.toISOString() });
        expect(store.get('owner-b/shared-person')).toMatchObject({ totalReplies: 1, firstReplyAt: T2.toISOString() });
    });
});

describe('listPeople', () => {
    it('queries most-recently-active first, scoped to the owner', async () => {
        await recordPersonReply({ ownerUid: OWNER, personUid: 'old', at: T1 });
        await recordPersonReply({ ownerUid: OWNER, personUid: 'newest', at: T3 });
        await recordPersonReply({ ownerUid: OWNER, personUid: 'middle', at: T2 });
        await recordPersonReply({ ownerUid: 'other-owner', personUid: 'not-mine', at: T3 });

        const rollups = await listPeople(OWNER);

        expect(rollups.map((r) => r.personUid)).toEqual(['newest', 'middle', 'old']);
        expect(queryLog[0]).toMatchObject({ orderBy: ['lastReplyAt', 'desc'], ownerUid: OWNER });
    });

    it('returns rollups only — hydration is the caller’s job to batch', async () => {
        await recordPersonReply({ ownerUid: OWNER, personUid: 'p-1', at: T1 });

        expect(await listPeople(OWNER)).toEqual([
            {
                personUid: 'p-1',
                totalReplies: 1,
                firstReplyAt: T1.toISOString(),
                lastReplyAt: T1.toISOString(),
            },
        ]);
    });

    it('skips a malformed rollup rather than throwing the whole list away', async () => {
        store.set(`${OWNER}/good`, { totalReplies: 2, firstReplyAt: '2026-01-01T00:00:00.000Z', lastReplyAt: '2026-02-01T00:00:00.000Z' });
        store.set(`${OWNER}/no-count`, { lastReplyAt: '2026-03-01T00:00:00.000Z' });
        store.set(`${OWNER}/no-date`, { totalReplies: 5 });

        const rollups = await listPeople(OWNER);

        // One drifted doc must not take the creator's whole People tab down.
        expect(rollups.map((r) => r.personUid)).toEqual(['good']);
    });

    it('falls back to lastReplyAt when firstReplyAt is missing', async () => {
        // Pre-projection docs (or a partial write) have no firstReplyAt; the row
        // should still render rather than showing an invalid date.
        store.set(`${OWNER}/legacy`, { totalReplies: 4, lastReplyAt: '2026-02-01T00:00:00.000Z' });

        const [rollup] = await listPeople(OWNER);
        expect(rollup.firstReplyAt).toBe('2026-02-01T00:00:00.000Z');
    });

    it('logs when the audience hits the cap, so truncation is not silent', async () => {
        for (let i = 0; i < 3; i++) {
            await recordPersonReply({
                ownerUid: OWNER,
                personUid: `p-${i}`,
                at: new Date(Date.UTC(2026, 0, i + 1)),
            });
        }

        await listPeople(OWNER, 3);

        // There is no cursor, so a truncated list is indistinguishable from a
        // complete one to every caller. The log is the only evidence the first
        // creator to outgrow the cap will leave.
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy.mock.calls[0][0]).toMatchObject({ ownerUid: OWNER, limit: 3 });
    });

    it('does not warn when the audience fits under the cap', async () => {
        await recordPersonReply({ ownerUid: OWNER, personUid: 'p-1', at: T1 });

        await listPeople(OWNER, 10);

        expect(warnSpy).not.toHaveBeenCalled();
    });

    it('caps the result at the requested limit', async () => {
        for (let i = 0; i < 5; i++) {
            await recordPersonReply({
                ownerUid: OWNER,
                personUid: `p-${i}`,
                at: new Date(Date.UTC(2026, 0, i + 1)),
            });
        }

        const rollups = await listPeople(OWNER, 3);

        // NOTE: truncation is silent — there is no cursor and the caller cannot
        // tell a full page from a capped one. Tracked in
        // `specs/future/contact-creation.md` § 9; it becomes user-visible when
        // manual contacts make 200 reachable by ordinary use.
        expect(rollups).toHaveLength(3);
        expect(queryLog[0]).toMatchObject({ limit: 3 });
        // Newest kept, oldest dropped — the cap must not lop off active people.
        expect(rollups.map((r) => r.personUid)).toEqual(['p-4', 'p-3', 'p-2']);
    });

    it('defaults to a 200-person cap', async () => {
        await listPeople(OWNER);
        expect(queryLog[0]).toMatchObject({ limit: 200 });
    });

    it('returns an empty list for a creator with no audience', async () => {
        expect(await listPeople('nobody')).toEqual([]);
    });
});
