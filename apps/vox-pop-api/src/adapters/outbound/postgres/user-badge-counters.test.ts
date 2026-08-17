import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

/**
 * Badge counters on `users`.
 *
 * The interesting case is the **upsert**, which is Wave 1's one deliberate
 * behavioural change (see the adapter header). The Firestore version used
 * `update()` and let a missing user document 500; that was honest while
 * Firestore created the document at sign-up, and stops being honest between
 * Wave 1 and Wave 4, when Postgres has no such writer. These tests pin the new
 * behaviour so that Wave 4 has to decide to change it rather than change it by
 * accident.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const { resetBadgeCounter, incrementUnreadReplyCount } = await import('./user-badge-counters.js');

beforeEach(() => harness.reset());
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

async function seedUser(uid: string, newReplier: number, unread: number): Promise<void> {
    await harness.db.query(
        'INSERT INTO users (uid, new_replier_count, unread_reply_count) VALUES ($1, $2, $3)',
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
     * The strangler-window case. A user who signs up after Wave 1 ships and
     * before Wave 4 does has a Firestore user document and no `users` row; a
     * strict UPDATE would turn every badge reset for them into a 500.
     */
    it('creates the row when the user has none yet, rather than failing', async () => {
        await expect(resetBadgeCounter('brand-new', 'unread_reply')).resolves.toBeUndefined();

        expect(await readUser('brand-new')).toMatchObject({
            new_replier_count: 0,
            unread_reply_count: 0,
        });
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

    it('creates the row at 1 when the user has none yet', async () => {
        // Same reasoning as the reset's upsert: between Wave 1 and Wave 4 a real
        // user can have no `users` row, and dropping the increment would lose
        // every notification badge for them.
        expect(await incrementUnreadReplyCount('brand-new')).toBe(1);
        expect(await readUser('brand-new')).toMatchObject({ unread_reply_count: 1 });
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
