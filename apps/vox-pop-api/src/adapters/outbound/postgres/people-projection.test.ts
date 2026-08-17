import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

/**
 * `people` — the audience projection.
 *
 * The rollup arithmetic is what earns tests here: `total_replies` must count
 * every reply, `first_reply_at` must survive all of them, and `last_reply_at`
 * must track the newest. Firestore needed a `create()`-then-catch-ALREADY_EXISTS
 * dance to hold those three invariants together; `ON CONFLICT DO UPDATE` holds
 * them in one statement, and these assert that it actually does.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

process.env.LOG_LEVEL = 'silent';

const { recordPersonReply, listPeople } = await import('./people-projection.js');

beforeEach(async () => {
    await harness.reset();
    // The cast of users this file addresses. `0005_wave4_foreign_keys.sql`
    // makes "the uid owning this row has a profile" a database fact, which
    // is what production has always guaranteed — the identity writer creates
    // the row before anything can be written on that uid's behalf.
    await harness.seedUsers('owner-1', 'owner-2', 'owner-nobody');
});
afterAll(() => harness.close());

const T1 = new Date('2026-08-01T10:00:00.000Z');
const T2 = new Date('2026-08-02T10:00:00.000Z');
const T3 = new Date('2026-08-03T10:00:00.000Z');

describe('recordPersonReply', () => {
    it('seeds both timestamps on a first reply', async () => {
        await recordPersonReply({ ownerUid: 'owner-1', personUid: 'person-1', at: T1 });

        const [person] = await listPeople('owner-1');
        expect(person).toEqual({
            personUid: 'person-1',
            totalReplies: 1,
            firstReplyAt: T1.toISOString(),
            lastReplyAt: T1.toISOString(),
        });
    });

    it('increments the count and advances lastReplyAt on a repeat replier', async () => {
        await recordPersonReply({ ownerUid: 'owner-1', personUid: 'person-1', at: T1 });
        await recordPersonReply({ ownerUid: 'owner-1', personUid: 'person-1', at: T2 });
        await recordPersonReply({ ownerUid: 'owner-1', personUid: 'person-1', at: T3 });

        const [person] = await listPeople('owner-1');
        expect(person).toEqual({
            personUid: 'person-1',
            totalReplies: 3,
            // Never clobbered — preserved by not appearing in the SET list,
            // which is the "set only if absent" primitive Firestore lacked.
            firstReplyAt: T1.toISOString(),
            lastReplyAt: T3.toISOString(),
        });
    });

    it('keeps each (owner, person) pair independent', async () => {
        await recordPersonReply({ ownerUid: 'owner-1', personUid: 'person-1', at: T1 });
        await recordPersonReply({ ownerUid: 'owner-1', personUid: 'person-2', at: T2 });
        await recordPersonReply({ ownerUid: 'owner-2', personUid: 'person-1', at: T3 });

        expect(await listPeople('owner-1')).toHaveLength(2);
        expect(await listPeople('owner-2')).toHaveLength(1);
    });

    it('counts interleaved replies from the same person without losing one', async () => {
        // Honest about what this proves: PGlite is a single connection, so the
        // three statements below serialize and this is NOT a race-condition
        // test. What it asserts is that the arithmetic survives overlapping
        // calls that each upsert the same key — the atomicity claim itself
        // (`SET total_replies = people.total_replies + 1` is one statement, so
        // two writers cannot both read 0 and both write 1) rests on Postgres's
        // row locking and is not something an in-process harness can exercise.
        await Promise.all(
            [T1, T2, T3].map((at) =>
                recordPersonReply({ ownerUid: 'owner-1', personUid: 'person-1', at }),
            ),
        );

        const [person] = await listPeople('owner-1');
        expect(person?.totalReplies).toBe(3);
    });

    it('records an anonymous caller, who has no users row at all', async () => {
        // `ANONYMOUS_CALLER_UID` is a shared literal with no `users` document —
        // which is why `person_uid` deliberately has no foreign key.
        await recordPersonReply({ ownerUid: 'owner-1', personUid: 'anonymous', at: T1 });
        expect((await listPeople('owner-1'))[0]?.personUid).toBe('anonymous');
    });
});

describe('listPeople', () => {
    it('returns nothing for an owner with no audience', async () => {
        expect(await listPeople('owner-nobody')).toEqual([]);
    });

    it('orders most-recently-active first', async () => {
        await recordPersonReply({ ownerUid: 'owner-1', personUid: 'oldest', at: T1 });
        await recordPersonReply({ ownerUid: 'owner-1', personUid: 'newest', at: T3 });
        await recordPersonReply({ ownerUid: 'owner-1', personUid: 'middle', at: T2 });

        const people = await listPeople('owner-1');
        expect(people.map((p) => p.personUid)).toEqual(['newest', 'middle', 'oldest']);
    });

    it('re-sorts a person to the front when they reply again', async () => {
        await recordPersonReply({ ownerUid: 'owner-1', personUid: 'quiet', at: T2 });
        await recordPersonReply({ ownerUid: 'owner-1', personUid: 'chatty', at: T1 });
        expect((await listPeople('owner-1')).map((p) => p.personUid)).toEqual(['quiet', 'chatty']);

        await recordPersonReply({ ownerUid: 'owner-1', personUid: 'chatty', at: T3 });
        expect((await listPeople('owner-1')).map((p) => p.personUid)).toEqual(['chatty', 'quiet']);
    });

    it('truncates at the cap, keeping the most recent', async () => {
        const base = Date.parse('2026-08-01T00:00:00.000Z');
        for (let i = 0; i < 5; i++) {
            await recordPersonReply({
                ownerUid: 'owner-1',
                personUid: `person-${i}`,
                at: new Date(base + i * 60_000),
            });
        }

        const people = await listPeople('owner-1', 2);
        expect(people.map((p) => p.personUid)).toEqual(['person-4', 'person-3']);
    });

    it('returns ISO strings, not Dates', async () => {
        // The port's contract, and the reason the binding converts at its own
        // boundary rather than widening the type — these values are rendered.
        await recordPersonReply({ ownerUid: 'owner-1', personUid: 'person-1', at: T1 });

        const [person] = await listPeople('owner-1');
        expect(typeof person?.firstReplyAt).toBe('string');
        expect(typeof person?.lastReplyAt).toBe('string');
    });
});
