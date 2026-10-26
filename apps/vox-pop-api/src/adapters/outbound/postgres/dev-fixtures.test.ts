import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

/**
 * The emulator-only dev fixture write.
 *
 * Small, and tested anyway for one reason: this is the module Phase 1 of the
 * migration was written about. It writes `users` and `handles` directly, so
 * without a Postgres half it would have become the same split-brain
 * `reply-notifications.ts` was — and `npm run dev:stack` runs it on every boot,
 * which means the failure would show up as "dev-login stopped working" long
 * before anyone connected it to the migration.
 *
 * The behaviour worth pinning is **create-if-absent, never update**: `tier` and
 * its provenance belong to `scripts/seed-dev.ts` and `setUserTier`, and a login
 * shortcut that rewrote the row on every call would silently reset a seeded
 * `creator_pro` fixture back to a bare stub — with nothing in the diff to
 * explain why the "pro" half of every gate test stopped reproducing.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const { ensureDevUser } = await import('./dev-fixtures.js');
const { openPii } = await import('../../../lib/pii-crypto.js');

beforeEach(() => harness.reset());
afterAll(() => harness.close());

async function row(uid: string) {
    const { rows } = await harness.db.query<{
        handle: string | null;
        display_name: string | null;
        phone_ciphertext: string | null;
        tier: string;
    }>('SELECT handle, display_name, phone_ciphertext, tier FROM users WHERE uid = $1', [uid]);
    const found = rows[0];
    if (!found) return undefined;
    const { phone_ciphertext, ...rest } = found;
    return { ...rest, phone_number: await openPii('users.phone', uid, phone_ciphertext) };
}

describe('ensureDevUser', () => {
    it('creates a complete fixture, including the reverse index', async () => {
        // Without the `handles` row, `/@devtester` resolves to nothing — so a
        // fixture created by the login shortcut was reachable from the dashboard
        // and invisible from its own public page.
        expect(await ensureDevUser({ uid: 'dev-1', handle: 'devtester', displayName: 'Dev' }))
            .toEqual({ created: true });

        expect(await row('dev-1')).toMatchObject({ handle: 'devtester', display_name: 'Dev' });
        const { rows } = await harness.db.query<{ uid: string }>(
            'SELECT uid FROM handles WHERE handle = $1',
            ['devtester'],
        );
        expect(rows[0]?.uid).toBe('dev-1');
    });

    it("omitting the handle produces the unonboarded state, '' and no reservation", async () => {
        // The state production actually produces, and the one Playwright's
        // route-protection spec needs: `(dashboard)/layout` sends a profile with
        // no handle to `/onboard`.
        await ensureDevUser({ uid: 'dev-2' });

        expect((await row('dev-2'))?.handle).toBe('');
        const { rows } = await harness.db.query<{ n: number }>(
            'SELECT count(*)::int AS n FROM handles',
        );
        expect(rows[0]!.n).toBe(0);
    });

    it('never updates an existing fixture', async () => {
        await ensureDevUser({ uid: 'dev-1', handle: 'devtester', displayName: 'Dev' });
        await harness.db.query(
            `UPDATE users SET tier = 'creator_pro', display_name = 'Seeded' WHERE uid = 'dev-1'`,
        );

        expect(await ensureDevUser({ uid: 'dev-1', handle: 'devtester', displayName: 'Dev' }))
            .toEqual({ created: false });

        expect(await row('dev-1')).toMatchObject({ tier: 'creator_pro', display_name: 'Seeded' });
    });

    it('does not fail when two fixtures ask for one handle', async () => {
        // A seed script to fix, not a 409 to raise at login time.
        await ensureDevUser({ uid: 'dev-1', handle: 'shared' });
        await expect(ensureDevUser({ uid: 'dev-2', handle: 'shared' })).resolves.toEqual({
            created: true,
        });

        const { rows } = await harness.db.query<{ uid: string }>(
            'SELECT uid FROM handles WHERE handle = $1',
            ['shared'],
        );
        expect(rows[0]?.uid).toBe('dev-1');
    });

    it('carries a phone number when the fixture has one', async () => {
        await ensureDevUser({ uid: 'dev-3', phoneNumber: '+15551230000' });
        expect((await row('dev-3'))?.phone_number).toBe('+15551230000');
    });
});
