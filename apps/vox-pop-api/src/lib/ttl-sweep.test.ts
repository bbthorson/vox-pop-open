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

// The staged-blob half of a pending upload. Stubbed at the bindings seam so
// this suite says nothing about whether R2 or the in-memory store is live.
const stagedDelete = vi.fn<(path: string) => Promise<void>>();
vi.mock('./ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('./ports/bindings.js')>()),
    stagedAudioStore: {
        save: vi.fn(),
        read: vi.fn(),
        delete: (path: string) => stagedDelete(path),
    },
}));

const { runTtlSweep } = await import('./ttl-sweep.js');
const refreshTokens = await import('../adapters/outbound/postgres/refresh-tokens.js');
const atproto = await import('../adapters/outbound/postgres/atproto-oauth-store.js');

beforeEach(async () => {
    stagedDelete.mockReset();
    stagedDelete.mockResolvedValue(undefined);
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

    await atproto.writeResponderHandoff('code-2', { uid: 'u-1', verifier: 'v' });
    await harness.db.query(
        `UPDATE atproto_responder_handoffs SET created_at = now() - interval '1 hour'`,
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
            responderHandoffs: 1,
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

    /**
     * A pending upload is two things — a row and the bytes it points at — and
     * the sweep used to collect only the row. Every recording nobody bound lost
     * its row and kept its object, forever.
     */
    describe('pending uploads', () => {
        async function seedExpiredPendingUpload(id: string, path: string) {
            await harness.db.query(
                `INSERT INTO pending_uploads
                    (id, storage_path, mime_type, size_bytes, parent_post_id, ip_hash, expires_at)
                 VALUES ($1, $2, 'audio/webm', 1024, 'post-1', 'hash', now() - interval '1 hour')`,
                [id, path],
            );
        }

        it('deletes the staged object alongside the row', async () => {
            await seedExpiredPendingUpload('pend_1', 'pending/pend_1.webm');

            const result = await runTtlSweep();

            expect(result.pendingUploads).toBe(1);
            expect(result.stagedObjects).toBe(1);
            expect(stagedDelete).toHaveBeenCalledWith('pending/pend_1.webm');
        });

        it('leaves an unexpired upload and its object alone', async () => {
            await harness.db.query(
                `INSERT INTO pending_uploads
                    (id, storage_path, mime_type, size_bytes, parent_post_id, ip_hash, expires_at)
                 VALUES ('pend_live', 'pending/pend_live.webm', 'audio/webm', 1024, 'post-1',
                         'hash', now() + interval '1 hour')`,
            );

            const result = await runTtlSweep();

            expect(result.pendingUploads).toBe(0);
            expect(stagedDelete).not.toHaveBeenCalled();
        });

        it('keeps sweeping when one object delete fails', async () => {
            // The row is already gone, so nothing retries this object — the
            // bucket lifecycle rule on `pending/` is what catches it. What must
            // not happen is the rest of the pass stopping.
            await seedExpiredPendingUpload('pend_1', 'pending/pend_1.webm');
            await seedExpiredPendingUpload('pend_2', 'pending/pend_2.webm');
            stagedDelete.mockRejectedValueOnce(new Error('R2 unavailable'));

            const result = await runTtlSweep();

            expect(result.pendingUploads).toBe(2);
            expect(result.stagedObjects).toBe(1);
            // A blob we could not delete is not a failed *table*: the rows went.
            expect(result.failed).toEqual([]);
        });
    });

    it('reports a duration', async () => {
        expect((await runTtlSweep()).durationMs).toBeGreaterThanOrEqual(0);
    });
});
