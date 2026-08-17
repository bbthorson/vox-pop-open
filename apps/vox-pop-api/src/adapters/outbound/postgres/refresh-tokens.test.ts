import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

/**
 * `refresh_tokens` — rotation with reuse detection.
 *
 * The most delicate logic in the migration, so the tests are about the security
 * properties rather than the round trip:
 *
 *  - a spent token cannot be spent again outside the grace window, and its
 *    whole family dies when it is tried;
 *  - the grace window exists so honest racing clients are not logged out, and
 *    it is measured from the FIRST consumption so retries cannot walk it
 *    forward;
 *  - a successor inherits audience and lifetime from the family, never from the
 *    caller — the two things a rotating client must not get a vote on.
 *
 * ## What this harness cannot prove
 *
 * PGlite is a single connection, so `SELECT … FOR UPDATE` parses and runs but
 * never actually blocks a second session. The concurrency claim — that two
 * simultaneous redemptions serialize rather than both succeeding — is therefore
 * NOT tested here and cannot be. It needs two real connections against a Neon
 * branch. Everything below is the logic given serialized access.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

process.env.LOG_LEVEL = 'silent';

const {
    createRefreshToken,
    rotateRefreshToken,
    revokeRefreshFamily,
    revokeRefreshTokenFamily,
    isRefreshToken,
    deleteExpiredRefreshTokens,
} = await import('./refresh-tokens.js');

beforeEach(async () => {
    await harness.reset();
    // The cast of users this file addresses. `0005_wave4_foreign_keys.sql`
    // makes "the uid owning this row has a profile" a database fact, which
    // is what production has always guaranteed — the identity writer creates
    // the row before anything can be written on that uid's behalf.
    await harness.seedUsers('u-1', 'u-2', 'u-dead', 'u-live');
});
afterAll(() => harness.close());

async function rowCount(): Promise<number> {
    const { rows } = await harness.db.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM refresh_tokens',
    );
    return rows[0]?.n ?? 0;
}

/** Force a stored row's `consumed_at` backwards, to step outside the grace window. */
async function ageConsumedAt(uid: string, seconds: number): Promise<void> {
    await harness.db.query(
        `UPDATE refresh_tokens
         SET consumed_at = now() - ($1 || ' seconds')::interval
         WHERE uid = $2 AND consumed_at IS NOT NULL`,
        [String(seconds), uid],
    );
}

describe('isRefreshToken', () => {
    it('accepts this module s own tokens and rejects anything else', async () => {
        const { token } = await createRefreshToken('u-1', 'creator');
        expect(isRefreshToken(token)).toBe(true);
        expect(isRefreshToken('vps_something-else')).toBe(false);
        expect(isRefreshToken('')).toBe(false);
    });
});

describe('createRefreshToken', () => {
    it('stores the digest, never the token', async () => {
        const { token } = await createRefreshToken('u-1', 'creator');

        const { rows } = await harness.db.query<{ token_hash: string }>(
            'SELECT token_hash FROM refresh_tokens',
        );
        expect(rows[0]?.token_hash).not.toBe(token);
        expect(rows[0]?.token_hash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('starts a fresh family per login', async () => {
        const a = await createRefreshToken('u-1', 'creator');
        const b = await createRefreshToken('u-1', 'creator');
        expect(a.familyId).not.toBe(b.familyId);
    });

    it('gives a native client a longer life than a browser one', async () => {
        const browser = await createRefreshToken('u-1', 'creator', 'browser');
        const native = await createRefreshToken('u-1', 'creator', 'native');
        expect(native.expiresAt.getTime()).toBeGreaterThan(browser.expiresAt.getTime());
    });

    it('refuses an audience with no refresh tier', async () => {
        // Responders have `refreshTtlSeconds: null` — "this tier has no
        // renewal" is enforced at the store rather than merely observed by the
        // issuer, so a future caller cannot quietly open a family for a tier
        // that is supposed to expire and stop.
        await expect(createRefreshToken('u-1', 'responder')).rejects.toThrow(/no refresh tier/);
    });
});

describe('rotateRefreshToken', () => {
    it('returns unknown for a token that was never issued', async () => {
        expect(await rotateRefreshToken('vpr_never-existed')).toEqual({
            ok: false,
            reason: 'unknown',
        });
    });

    it('returns unknown for something that is not a refresh token, without querying', async () => {
        expect(await rotateRefreshToken('not-a-token')).toEqual({ ok: false, reason: 'unknown' });
    });

    it('spends the token and issues a successor in the same family', async () => {
        const first = await createRefreshToken('u-1', 'creator');

        const result = await rotateRefreshToken(first.token);

        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.uid).toBe('u-1');
        expect(result.next.familyId).toBe(first.familyId);
        expect(result.next.token).not.toBe(first.token);
        // Both rows survive: the spent one is the evidence reuse detection runs on.
        expect(await rowCount()).toBe(2);
    });

    it('marks the spent token consumed', async () => {
        const first = await createRefreshToken('u-1', 'creator');
        await rotateRefreshToken(first.token);

        const { rows } = await harness.db.query<{ consumed_at: Date | null }>(
            'SELECT consumed_at FROM refresh_tokens WHERE consumed_at IS NOT NULL',
        );
        expect(rows).toHaveLength(1);
    });

    it('rejects an expired token', async () => {
        const first = await createRefreshToken('u-1', 'creator');
        await harness.db.query(`UPDATE refresh_tokens SET expires_at = now() - interval '1 second'`);

        expect(await rotateRefreshToken(first.token)).toEqual({ ok: false, reason: 'expired' });
    });

    it('lets a racing client re-spend inside the grace window', async () => {
        // The honest-race case: a prefetch alongside its own navigation, a
        // double-click, a retry landing after a slow response already
        // committed. Without this the user is logged out.
        const first = await createRefreshToken('u-1', 'creator');

        const a = await rotateRefreshToken(first.token);
        const b = await rotateRefreshToken(first.token);

        expect(a.ok).toBe(true);
        expect(b.ok).toBe(true);
    });

    it('does not walk the grace window forward on repeated retries', async () => {
        // `consumed_at` is stamped once, on the first spend. If a retry
        // re-stamped it, a token could be replayed indefinitely by presenting
        // it just inside the window over and over.
        const first = await createRefreshToken('u-1', 'creator');
        await rotateRefreshToken(first.token);

        const { rows: before } = await harness.db.query<{ consumed_at: Date }>(
            'SELECT consumed_at FROM refresh_tokens WHERE consumed_at IS NOT NULL',
        );
        await rotateRefreshToken(first.token);
        const { rows: after } = await harness.db.query<{ consumed_at: Date }>(
            'SELECT consumed_at FROM refresh_tokens WHERE consumed_at IS NOT NULL',
        );

        expect(after[0]?.consumed_at).toEqual(before[0]?.consumed_at);
    });

    it('detects replay outside the grace window and burns the whole family', async () => {
        const first = await createRefreshToken('u-1', 'creator');
        const rotated = await rotateRefreshToken(first.token);
        expect(rotated.ok).toBe(true);

        // Step outside the window.
        await ageConsumedAt('u-1', 3600);

        expect(await rotateRefreshToken(first.token)).toEqual({ ok: false, reason: 'reused' });

        // The successor is gone too — that is what "the family dies" means, and
        // it is why reuse detection is worth having: the thief and the honest
        // client both have to re-authenticate.
        expect(await rowCount()).toBe(0);
    });

    it('leaves other families untouched when one is burned', async () => {
        const victim = await createRefreshToken('u-1', 'creator');
        const bystander = await createRefreshToken('u-2', 'creator');
        await rotateRefreshToken(victim.token);
        await ageConsumedAt('u-1', 3600);

        await rotateRefreshToken(victim.token);

        expect((await rotateRefreshToken(bystander.token)).ok).toBe(true);
    });

    it('carries the audience into the successor rather than defaulting it', async () => {
        const first = await createRefreshToken('u-1', 'creator');
        const result = await rotateRefreshToken(first.token);

        expect(result.ok && result.next.audience).toBe('creator');
        expect(result.ok && result.audience).toBe('creator');
    });

    it('carries the family lifetime into the successor, not the browser default', async () => {
        // The bug this prevents: a 30-day native family collapsing to the
        // browser's 5 days at its first rotation, which looks like "the app
        // logs me out sometimes" and points nowhere near this file.
        const native = await createRefreshToken('u-1', 'creator', 'native');
        const browser = await createRefreshToken('u-2', 'creator', 'browser');
        const nativeSpan = native.expiresAt.getTime() - Date.now();
        const browserSpan = browser.expiresAt.getTime() - Date.now();

        const rotated = await rotateRefreshToken(native.token);

        expect(rotated.ok).toBe(true);
        if (!rotated.ok) return;
        const successorSpan = rotated.next.expiresAt.getTime() - Date.now();
        // Within a second of the native span, and nowhere near the browser one.
        expect(Math.abs(successorSpan - nativeSpan)).toBeLessThan(1000);
        expect(successorSpan).toBeGreaterThan(browserSpan);
    });

    it('treats a row with an unrecognised audience as unknown, not as a default', async () => {
        const first = await createRefreshToken('u-1', 'creator');
        await harness.db.query(`UPDATE refresh_tokens SET audience = 'superuser'`);

        // Not silently downgraded to `creator` — a record this build does not
        // understand sends the holder back through login.
        expect(await rotateRefreshToken(first.token)).toEqual({ ok: false, reason: 'unknown' });
    });

    it('treats a nonsensical stored lifetime as unknown', async () => {
        const first = await createRefreshToken('u-1', 'creator');
        await harness.db.query(`UPDATE refresh_tokens SET ttl_seconds = 0`);

        expect(await rotateRefreshToken(first.token)).toEqual({ ok: false, reason: 'unknown' });
    });
});

describe('revoke', () => {
    it('revokeRefreshFamily deletes every row in the family', async () => {
        const first = await createRefreshToken('u-1', 'creator');
        await rotateRefreshToken(first.token);
        expect(await rowCount()).toBe(2);

        await revokeRefreshFamily(first.familyId);

        expect(await rowCount()).toBe(0);
    });

    it('revokeRefreshTokenFamily kills the family, not just the presented link', async () => {
        // Revoking one link leaves its already-issued successor live, so
        // "sign out" would not actually end the session.
        const first = await createRefreshToken('u-1', 'creator');
        const rotated = await rotateRefreshToken(first.token);
        expect(rotated.ok).toBe(true);

        await revokeRefreshTokenFamily(first.token);

        expect(await rowCount()).toBe(0);
        if (rotated.ok) {
            expect(await rotateRefreshToken(rotated.next.token)).toEqual({
                ok: false,
                reason: 'unknown',
            });
        }
    });

    it('is silent and harmless on an unknown token', async () => {
        await createRefreshToken('u-1', 'creator');

        await expect(revokeRefreshTokenFamily('vpr_never-issued')).resolves.toBeUndefined();
        await expect(revokeRefreshTokenFamily('not-a-token')).resolves.toBeUndefined();

        // Sign-out must never fail in a way that strands a user signed in — and
        // must not take out somebody else's family on the way.
        expect(await rowCount()).toBe(1);
    });
});

describe('deleteExpiredRefreshTokens', () => {
    it('deletes only what has actually expired', async () => {
        await createRefreshToken('u-live', 'creator');
        await createRefreshToken('u-dead', 'creator');
        await harness.db.query(
            `UPDATE refresh_tokens SET expires_at = now() - interval '1 day' WHERE uid = 'u-dead'`,
        );

        expect(await deleteExpiredRefreshTokens()).toBe(1);
        expect(await rowCount()).toBe(1);
    });

    it('is a no-op on a clean table', async () => {
        await createRefreshToken('u-1', 'creator');
        expect(await deleteExpiredRefreshTokens()).toBe(0);
        expect(await rowCount()).toBe(1);
    });

    it('does not decide correctness — an unswept expired token is still refused', async () => {
        // The ordering that must survive any future change here: expiry is
        // enforced on read, the sweep is only housekeeping. A late or failed
        // sweep must never be able to extend a token's life.
        const first = await createRefreshToken('u-1', 'creator');
        await harness.db.query(`UPDATE refresh_tokens SET expires_at = now() - interval '1 day'`);

        expect(await rotateRefreshToken(first.token)).toEqual({ ok: false, reason: 'expired' });
    });
});
