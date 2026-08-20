import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { createPgHarness } from '../../outbound/postgres/testing/harness.js';

/**
 * Tests for `/api/v1/system/atproto-handoff/:code` PUT + POST /consume — the
 * one-time-code store behind the mobile AT Proto login handoff.
 *
 * **Backed by a real database, not a document mock.** Single-use is this
 * endpoint's entire security property, and the way to get a vacuous pass on
 * "the second consume 404s" is a mock whose `get` returns whatever the test
 * queued regardless of the delete that ran before it. The previous version of
 * this file built an in-memory Firestore specifically to avoid that trap;
 * PGlite running the real migrations and the real adapter removes the need to
 * hand-build the trap-avoidance, and closes the gap that mock *did* have —
 * it could not model contention, and single-use here is `DELETE … RETURNING`,
 * which is atomic in one statement.
 *
 * Two tests are gone rather than ported, both for the same reason: they
 * arranged a row missing `uid` or missing `created_at`, and both columns are
 * `NOT NULL`. The schema now forbids the state they were defending against,
 * which is a stronger guarantee than a test — see the replacements below.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

vi.mock('../../../lib/auth/session-verifier.js', () => ({
    sessionVerifier: { verifyToken: vi.fn() },
}));

process.env.LOG_LEVEL = 'silent';
process.env.SYSTEM_AUTH_TOKEN = 'test-system-token-abcdef-1234567'; // 32 chars

const { app } = await import('../../../app.js');

const CODE = 'kZ8mQ2vX9pL4nR7tW1yB3cD5fG6hJ0aS8dF2gH4jK6l';
/**
 * A complete parked entry. The JWT pair is the whole credential set since
 * collapse phase 3c (the opaque `credential` beside it is gone), and all four
 * fields are required — a login that produced half a credential set is one the
 * device cannot complete, so it fails at the write.
 */
const JWT_PAIR = {
    accessToken: 'jwt-access-abc',
    accessExpiresAt: '2026-08-12T00:15:00.000Z',
    refreshToken: 'vpr_refresh-abc',
    refreshExpiresAt: '2026-08-17T00:00:00.000Z',
};

const VERIFIER = 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9f';

/** Rows still parked under a code. */
async function rowsFor(code: string) {
    const { rows } = await harness.db.query('SELECT code FROM atproto_handoff_codes WHERE code = $1', [
        code,
    ]);
    return rows;
}

/** Push a row's `created_at` backwards to step outside its 120-second window. */
async function ageCode(code: string, seconds: number): Promise<void> {
    await harness.db.query(
        `UPDATE atproto_handoff_codes SET created_at = now() - ($1 || ' seconds')::interval WHERE code = $2`,
        [String(seconds), code],
    );
}

function withSystemAuth(headers: Record<string, string> = {}): Record<string, string> {
    return { authorization: 'Bearer test-system-token-abcdef-1234567', ...headers };
}

function put(code: string, body: unknown) {
    return app().request(`/api/v1/system/atproto-handoff/${code}`, {
        method: 'PUT',
        headers: withSystemAuth({ 'content-type': 'application/json' }),
        body: JSON.stringify(body),
    });
}

function consume(code: string, body: unknown, headers = withSystemAuth()) {
    return app().request(`/api/v1/system/atproto-handoff/${code}/consume`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(body),
    });
}

afterAll(() => harness.close());

describe('/api/v1/system/atproto-handoff/:code', () => {
    beforeEach(async () => {
        await harness.reset();
        // `0005_wave4_foreign_keys.sql` makes "the uid holding a parked code has
        // a profile" a database fact, which production has always guaranteed.
        await harness.seedUsers('u1');
    });

    describe('system-auth', () => {
        it('401s PUT without a bearer', async () => {
            const res = await app().request(`/api/v1/system/atproto-handoff/${CODE}`, {
                method: 'PUT',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ uid: 'u1', verifier: VERIFIER, ...JWT_PAIR }),
            });
            expect(res.status).toBe(401);
        });

        it('401s consume with the wrong bearer', async () => {
            const res = await consume(CODE, { verifier: VERIFIER }, { authorization: 'Bearer wrong' });
            expect(res.status).toBe(401);
        });
    });

    describe('validation', () => {
        it('400s on a code containing a slash', async () => {
            const res = await put('has%2Fslash', { uid: 'u1', verifier: VERIFIER, ...JWT_PAIR });
            expect(res.status).toBe(400);
        });

        it('400s on a double-underscore-wrapped code', async () => {
            // Inherited from Firestore's reserved-id namespace. Kept after the
            // move to Postgres: the code format is a contract with apps/mobile,
            // and loosening it is a separate decision from changing the backend.
            const res = await put('__reserved__', { uid: 'u1', verifier: VERIFIER, ...JWT_PAIR });
            expect(res.status).toBe(400);
        });

        it('400s when the verifier is too short to be unguessable', async () => {
            const res = await put(CODE, { uid: 'u1', verifier: 'short', ...JWT_PAIR });
            expect(res.status).toBe(400);
        });

        it('400s consume without a verifier', async () => {
            const res = await consume(CODE, {});
            expect(res.status).toBe(400);
        });
    });

    describe('PUT', () => {
        it('stores the token, the verifier and a created_at', async () => {
            const res = await put(CODE, { uid: 'u1', verifier: VERIFIER, ...JWT_PAIR });
            expect(res.status).toBe(200);

            const { rows } = await harness.db.query<Record<string, unknown>>(
                'SELECT * FROM atproto_handoff_codes WHERE code = $1',
                [CODE],
            );
            expect(rows[0]).toMatchObject({
                uid: 'u1',
                verifier: VERIFIER,
                access_token: JWT_PAIR.accessToken,
                refresh_token: JWT_PAIR.refreshToken,
                // `text`, not `timestamptz`, on purpose: these are handed to
                // apps/mobile verbatim and a timestamptz round trip would
                // reformat the string the device parses. See migration 0003.
                access_expires_at: JWT_PAIR.accessExpiresAt,
                refresh_expires_at: JWT_PAIR.refreshExpiresAt,
            });
            expect(rows[0]!.created_at).toBeInstanceOf(Date);
        });
    });

    describe('consume', () => {
        it('round-trips the session credentials for the matching verifier', async () => {
            await put(CODE, { uid: 'u1', verifier: VERIFIER, ...JWT_PAIR });

            const res = await consume(CODE, { verifier: VERIFIER });
            expect(res.status).toBe(200);
            // `uid` rides along because the app keys local state on it before
            // any authenticated read returns one — see the store's module note.
            expect(await res.json()).toEqual({
                success: true,
                data: { uid: 'u1', ...JWT_PAIR },
            });
        });

        it('cannot park a partial session — uid is NOT NULL', async () => {
            // Both or neither: a session the app cannot key its onboarding flag
            // or push registration to fails later, and less legibly, than
            // failing at the write. This used to be a consume-time 404 against a
            // fabricated document; the column constraint now makes the row
            // unconstructable, so the guard is the schema rather than a branch.
            await expect(
                harness.db.query(
                    `INSERT INTO atproto_handoff_codes
                        (code, uid, verifier, access_token, access_expires_at, refresh_token, refresh_expires_at)
                     VALUES ($1, NULL, $2, 'a', 'b', 'c', 'd')`,
                    [CODE, VERIFIER],
                ),
            ).rejects.toThrow(/not-null constraint/);
        });

        it('404s the second time — the code is single-use', async () => {
            await put(CODE, { uid: 'u1', verifier: VERIFIER, ...JWT_PAIR });

            expect((await consume(CODE, { verifier: VERIFIER })).status).toBe(200);

            const second = await consume(CODE, { verifier: VERIFIER });
            expect(second.status).toBe(404);
            expect(await rowsFor(CODE)).toHaveLength(0);
        });

        it('404s an unknown code', async () => {
            const res = await consume(CODE, { verifier: VERIFIER });
            expect(res.status).toBe(404);
        });

        it('404s a wrong verifier but LEAVES the doc redeemable', async () => {
            // The scheme-hijack case: another app intercepted the deep link and
            // presents the code without the secret. It must not be able to burn
            // the code and lock the real app out.
            await put(CODE, { uid: 'u1', verifier: VERIFIER, ...JWT_PAIR });

            const attacker = await consume(CODE, { verifier: 'wrong-but-long-enough-verifier-value-here' });
            expect(attacker.status).toBe(404);

            const legitimate = await consume(CODE, { verifier: VERIFIER });
            expect(legitimate.status).toBe(200);
        });

        it('404s and deletes an expired code', async () => {
            await put(CODE, { uid: 'u1', verifier: VERIFIER, ...JWT_PAIR });
            await ageCode(CODE, 121);

            const res = await consume(CODE, { verifier: VERIFIER });
            expect(res.status).toBe(404);
            expect(await rowsFor(CODE)).toHaveLength(0);
        });

        it('cannot hold a code of indeterminate age — created_at is NOT NULL', async () => {
            // The companion to the uid case above. `consumeHandoffCode` still
            // treats an unreadable age as expired, and that branch stays cheap
            // insurance against a migration relaxing the column — but the state
            // it guards cannot currently be reached.
            await put(CODE, { uid: 'u1', verifier: VERIFIER, ...JWT_PAIR });

            await expect(
                harness.db.query('UPDATE atproto_handoff_codes SET created_at = NULL WHERE code = $1', [
                    CODE,
                ]),
            ).rejects.toThrow(/not-null constraint/);
        });
    });
});
