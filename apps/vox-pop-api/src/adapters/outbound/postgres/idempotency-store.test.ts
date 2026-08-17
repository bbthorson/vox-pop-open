import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';
import {
    CONTRACT_POLICY,
    describeIdempotencyStoreContract,
} from '../../../lib/ports/idempotency.contract.js';

/**
 * The Postgres `IdempotencyStore` binding: the shared port contract, plus the
 * facts the contract cannot see.
 *
 * The contract is the point — it is the executable definition of correct
 * behaviour for *any* backend, and it already pins both clocks and the
 * exactly-one-winner property that "only ever shows up as a double charge in
 * production". Inheriting it is one line.
 *
 * What the contract cannot see is the shape of the claim itself. This binding
 * makes a decision the Firestore one did not have to: the atomic statement
 * returns nothing when the key is held, so a *second* read reports which
 * refusal it is. The tests below pin that the second read cannot manufacture a
 * claim, and that the row the statement leaves behind is the one the next
 * caller will read.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const { postgresIdempotencyStore: store, deleteExpiredIdempotencyKeys } = await import(
    './idempotency-store.js'
);

const KEY = { uid: 'user-a', keyHash: 'a'.repeat(64) };

// File scope, not inside a `describe`: a describe-scoped `afterAll` fires when
// that block finishes, which closed the harness out from under every later
// block in the file.
afterAll(() => harness.close());

// The contract builds its own expectations; it only needs an empty store.
describeIdempotencyStoreContract('postgres', async () => {
    await harness.reset();
    return store;
});

describe('the Postgres claim, beyond the contract', () => {
    beforeEach(() => harness.reset());

    async function row() {
        const { rows } = await harness.db.query<{
            status: string;
            response: unknown;
            claimed_at: Date;
            expires_at: Date;
        }>('SELECT status, response, claimed_at, expires_at FROM idempotency_keys WHERE uid = $1', [
            KEY.uid,
        ]);
        return rows[0];
    }

    it('writes one row per (uid, key_hash), not a concatenated id', async () => {
        // The composite key is the point of the port's two-part `IdempotencyKey`
        // — Firestore concatenated, Postgres does not, and `person_enrichments`
        // in 0002 records why that difference is worth having.
        await store.claim(KEY, CONTRACT_POLICY);
        await store.claim({ uid: 'user-b', keyHash: KEY.keyHash }, CONTRACT_POLICY);

        const { rows } = await harness.db.query<{ n: number }>(
            'SELECT count(*)::int AS n FROM idempotency_keys',
        );
        expect(rows[0]!.n).toBe(2);
    });

    it('leaves a processing row with no response', async () => {
        await store.claim(KEY, CONTRACT_POLICY);
        expect(await row()).toMatchObject({ status: 'processing', response: null });
    });

    it('round-trips an arbitrary envelope through jsonb', async () => {
        const envelope = { success: true, data: { n: 1, s: 'x', nil: null, arr: [1, 'two'] } };
        await store.claim(KEY, CONTRACT_POLICY);
        await store.complete(KEY, envelope, CONTRACT_POLICY);

        expect((await row())?.response).toEqual(envelope);
    });

    /**
     * The clock both windows are measured from. `complete` must push
     * `expires_at` (so the sweep cannot take a record whose replay window is
     * still open) without touching `claimed_at` (which would extend that
     * window). The contract proves the *behaviour*; this proves the mechanism,
     * because getting it wrong is invisible until a 24h-old key replays.
     */
    it('completing moves expires_at but never claimed_at', async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-08-15T12:00:00.000Z'));
            await store.claim(KEY, CONTRACT_POLICY);
            const claimed = await row();

            vi.advanceTimersByTime(60_000);
            await store.complete(KEY, { ok: true }, CONTRACT_POLICY);
            const completed = await row();

            expect(completed!.claimed_at).toEqual(claimed!.claimed_at);
            expect(completed!.expires_at.getTime()).toBeGreaterThan(claimed!.expires_at.getTime());
        } finally {
            vi.useRealTimers();
        }
    });

    it('completes a key whose row was swept, so the response is still replayable', async () => {
        // `complete` upserts, matching the Firestore binding's merge write.
        await store.complete(KEY, { ok: true }, CONTRACT_POLICY);
        expect(await store.claim(KEY, CONTRACT_POLICY)).toEqual({
            outcome: 'replay',
            response: { ok: true },
        });
    });

    it('lets the caller proceed on a row with an unrecognised status', async () => {
        // Why `status` carries no CHECK: a tolerant read must not become a
        // rejected write. Nothing to replay, nobody holding the key.
        await harness.db.query(
            `INSERT INTO idempotency_keys (uid, key_hash, status, expires_at)
             VALUES ($1, $2, 'weird', now() + interval '1 day')`,
            [KEY.uid, KEY.keyHash],
        );
        expect(await store.claim(KEY, CONTRACT_POLICY)).toEqual({ outcome: 'claimed' });
    });
});

describe('deleteExpiredIdempotencyKeys', () => {
    beforeEach(() => harness.reset());

    it('collects only what is past expires_at', async () => {
        await harness.db.query(
            `INSERT INTO idempotency_keys (uid, key_hash, status, expires_at) VALUES
                 ('u', 'dead', 'completed', now() - interval '1 minute'),
                 ('u', 'live', 'completed', now() + interval '1 hour')`,
        );

        expect(await deleteExpiredIdempotencyKeys()).toBe(1);

        const { rows } = await harness.db.query<{ key_hash: string }>(
            'SELECT key_hash FROM idempotency_keys',
        );
        expect(rows.map((r) => r.key_hash)).toEqual(['live']);
    });
});
