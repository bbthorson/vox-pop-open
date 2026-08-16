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

const { resetBadgeCounter } = await import('./user-badge-counters.js');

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
