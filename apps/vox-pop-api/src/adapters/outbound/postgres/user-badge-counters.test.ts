import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

/**
 * Badge counters on `users`.
 *
 * The interesting case used to be the **upsert** — Wave 1's one deliberate
 * behavioural change, made because Postgres had the counters but no writer for
 * the row underneath them, so a mid-strangler user had a Firestore document and
 * no `users` row. Those tests said Wave 4 had to decide rather than drift, and
 * Wave 4 decided: both operations are strict again. What is pinned here now is
 * the *refusal* — a badge operation on a uid with no profile row raises
 * `UnknownUserError` instead of inventing one. See the adapter header.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const { resetBadgeCounter, incrementUnreadReplyCount, UnknownUserError } = await import(
    './user-badge-counters.js'
);

beforeEach(async () => {
    await harness.reset();
    // The cast of users this file addresses. `0005_wave4_foreign_keys.sql`
    // makes "the uid owning this row has a profile" a database fact, which
    // is what production has always guaranteed — the identity writer creates
    // the row before anything can be written on that uid's behalf.
    await harness.seedUsers('u-1', 'u-2');
});
afterAll(() => harness.close());

interface CounterRow {
    new_replier_count: number;
    unread_reply_count: number;
    last_seen_at: Date | null;
}

async function readUser(uid: string): Promise<CounterRow | undefined> {
    const { rows } = await harness.db.query<CounterRow>(
        'SELECT new_replier_count, unread_reply_count, last_seen_at FROM users WHERE uid = $1',
        [uid],
    );
    return rows[0];
}

/**
 * Put the counters on a user the harness already seeded.
 *
 * An UPDATE rather than an INSERT: `beforeEach` creates the profile rows, the
 * way the identity writer does in production, and these tests are about what
 * the counters on an existing profile do.
 */
async function seedUser(uid: string, newReplier: number, unread: number): Promise<void> {
    await harness.db.query(
        'UPDATE users SET new_replier_count = $2, unread_reply_count = $3 WHERE uid = $1',
        [uid, newReplier, unread],
    );
}

describe('resetBadgeCounter', () => {
    it('zeroes only the requested counter, leaving the other alone', async () => {
        await seedUser('u-1', 3, 7);

        await resetBadgeCounter('u-1', 'new_replier');

        expect(await readUser('u-1')).toMatchObject({
            new_replier_count: 0,
            unread_reply_count: 7,
        });
    });

    it('zeroes the unread counter on the other branch', async () => {
        await seedUser('u-1', 3, 7);

        await resetBadgeCounter('u-1', 'unread_reply');

        expect(await readUser('u-1')).toMatchObject({
            new_replier_count: 3,
            unread_reply_count: 0,
        });
    });

    it('stamps last_seen_at', async () => {
        await seedUser('u-1', 1, 1);
        expect((await readUser('u-1'))?.last_seen_at).toBeNull();

        await resetBadgeCounter('u-1', 'unread_reply');

        expect((await readUser('u-1'))?.last_seen_at).toBeInstanceOf(Date);
    });

    /**
     * The Wave 4 reversal. Wave 1 upserted here, because a real user could have
     * no `users` row while the identity writer still lived in Firestore. Wave 4
     * ported that writer, so a uid with no row is now a genuine bug — and the
     * route is behind `requireAuth`, which makes a 500 the honest answer and
     * matches the pre-Wave-1 Firestore behaviour exactly.
     */
    it('refuses a uid with no profile row rather than creating one', async () => {
        await expect(resetBadgeCounter('brand-new', 'unread_reply')).rejects.toBeInstanceOf(
            UnknownUserError,
        );

        expect(await readUser('brand-new')).toBeUndefined();
    });

    it('does not touch any other user', async () => {
        await seedUser('u-1', 5, 5);
        await seedUser('u-2', 5, 5);

        await resetBadgeCounter('u-1', 'new_replier');

        expect(await readUser('u-2')).toMatchObject({ new_replier_count: 5, unread_reply_count: 5 });
    });
});

/**
 * The increment that Wave 1 left behind.
 *
 * It lived inline in `reply-notifications.ts`, writing Firestore, while the
 * reset above wrote Postgres — so with `DATABASE_URL` bound the badge rose in
 * one store and was cleared in the other, and never appeared to move. These
 * pin the arithmetic and the two properties the caller depends on: the
 * returned value, and that `last_seen_at` is left alone.
 */
describe('incrementUnreadReplyCount', () => {
    it('returns the new count, not the old one', async () => {
        await seedUser('u-1', 0, 4);
        expect(await incrementUnreadReplyCount('u-1')).toBe(5);
    });

    it('accumulates across calls', async () => {
        await seedUser('u-1', 0, 0);

        expect(await incrementUnreadReplyCount('u-1')).toBe(1);
        expect(await incrementUnreadReplyCount('u-1')).toBe(2);
        expect(await incrementUnreadReplyCount('u-1')).toBe(3);

        expect(await readUser('u-1')).toMatchObject({ unread_reply_count: 3 });
    });

    it('refuses a uid with no profile row rather than creating one', async () => {
        // `notifyNewReply` is best-effort and every caller wraps it, so this
        // costs one push and logs why — better than incrementing a badge on a
        // row the identity writer never created, which nothing would ever read.
        await expect(incrementUnreadReplyCount('brand-new')).rejects.toBeInstanceOf(
            UnknownUserError,
        );

        expect(await readUser('brand-new')).toBeUndefined();
    });

    it('does NOT stamp last_seen_at', async () => {
        // `last_seen_at` tracks the recipient's own activity. Receiving someone
        // else's reply is not activity, and stamping it here would mark the
        // notification seen at the moment it was created.
        await seedUser('u-1', 0, 0);

        await incrementUnreadReplyCount('u-1');

        expect((await readUser('u-1'))?.last_seen_at).toBeNull();
    });

    it('leaves the other counter alone', async () => {
        await seedUser('u-1', 7, 0);

        await incrementUnreadReplyCount('u-1');

        expect(await readUser('u-1')).toMatchObject({ new_replier_count: 7, unread_reply_count: 1 });
    });

    it('does not touch any other user', async () => {
        await seedUser('u-1', 0, 0);
        await seedUser('u-2', 0, 9);

        await incrementUnreadReplyCount('u-1');

        expect(await readUser('u-2')).toMatchObject({ unread_reply_count: 9 });
    });
});
