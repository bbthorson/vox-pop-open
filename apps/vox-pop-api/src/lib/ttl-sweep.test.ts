import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from '../adapters/outbound/postgres/testing/harness.js';

/**
 * The Wave 3 TTL sweep.
 *
 * Two things earn tests here beyond "it deletes rows":
 *
 *  - **`atproto_oauth_sessions` must never be touched.** It has no TTL, and a
 *    sweep that collected it "for symmetry" would sign every Bluesky user out
 *    on a schedule. That is an absence, and absences rot silently unless
 *    something asserts them.
 *  - **One table's failure must not stop the others.** The sweep exists to
 *    bound growth; one that aborts on the first error bounds nothing on a bad
 *    day.
 */

const harness = await createPgHarness();
vi.mock('../lib/neon.js', () => harness.neonModule());
vi.mock('./neon.js', () => harness.neonModule());

process.env.LOG_LEVEL = 'silent';

const { runTtlSweep } = await import('./ttl-sweep.js');
const refreshTokens = await import('../adapters/outbound/postgres/refresh-tokens.js');
const atproto = await import('../adapters/outbound/postgres/atproto-oauth-store.js');

beforeEach(async () => {
    await harness.reset();
    // The cast of users this file addresses. `0005_wave4_foreign_keys.sql`
    // makes "the uid owning this row has a profile" a database fact, which is
    // what production has always guaranteed — the identity writer creates the
    // row before anything can be written on that uid's behalf.
    await harness.seedUsers('u-1');
});
afterAll(() => harness.close());

async function seedExpiredEverything(): Promise<void> {
    await refreshTokens.createRefreshToken('u-1', 'creator');
    await harness.db.query(`UPDATE refresh_tokens SET expires_at = now() - interval '1 day'`);

    await atproto.writeOAuthState('state-1', { a: 1 });
    await harness.db.query(`UPDATE atproto_oauth_states SET created_at = now() - interval '1 hour'`);

    await atproto.writeHandoffCode('code-1', {
        uid: 'u-1',
        verifier: 'v',
        accessToken: 'a',
        accessExpiresAt: 'x',
        refreshToken: 'r',
        refreshExpiresAt: 'y',
    });
    await harness.db.query(
        `UPDATE atproto_handoff_codes SET created_at = now() - interval '1 hour'`,
    );
}

describe('runTtlSweep', () => {
    it('reports zeros on empty tables', async () => {
        expect(await runTtlSweep()).toMatchObject({
            refreshTokens: 0,
            oauthStates: 0,
            handoffCodes: 0,
            failed: [],
        });
    });

    it('collects every expired row across the three TTL tables', async () => {
        await seedExpiredEverything();

        expect(await runTtlSweep()).toMatchObject({
            refreshTokens: 1,
            oauthStates: 1,
            handoffCodes: 1,
            failed: [],
        });
    });

    it('leaves unexpired rows alone', async () => {
        await refreshTokens.createRefreshToken('u-1', 'creator');
        await atproto.writeOAuthState('state-1', { a: 1 });

        expect(await runTtlSweep()).toMatchObject({ refreshTokens: 0, oauthStates: 0 });
        expect(await atproto.readOAuthState('state-1')).toMatchObject({ status: 'found' });
    });

    it('NEVER touches atproto_oauth_sessions', async () => {
        // The absence that matters. Sessions are long-lived DPoP credentials
        // the OAuth client refreshes on demand; collecting them on a schedule
        // would be a recurring, self-inflicted sign-out for every Bluesky user.
        await atproto.writeOAuthSession('did:plc:abc', 'ENCRYPTED');
        await harness.db.query(
            `UPDATE atproto_oauth_sessions SET updated_at = now() - interval '400 days'`,
        );

        await runTtlSweep();

        expect(await atproto.readOAuthSession('did:plc:abc')).toBe('ENCRYPTED');
    });

    it('keeps going when one table fails, and names it', async () => {
        await seedExpiredEverything();
        // Break exactly one table's delete.
        await harness.db.exec('ALTER TABLE atproto_oauth_states RENAME TO atproto_oauth_states_x');

        const result = await runTtlSweep();

        expect(result.failed).toEqual(['atproto_oauth_states']);
        // The other two were still collected.
        expect(result.refreshTokens).toBe(1);
        expect(result.handoffCodes).toBe(1);

        await harness.db.exec('ALTER TABLE atproto_oauth_states_x RENAME TO atproto_oauth_states');
    });

    it('reports a duration', async () => {
        expect((await runTtlSweep()).durationMs).toBeGreaterThanOrEqual(0);
    });
});
