import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { createPgHarness } from '../../outbound/postgres/testing/harness.js';

/**
 * Tests for `/api/v1/system/atproto-state/:key` GET/PUT/DELETE.
 *
 * System-auth-gated: missing/invalid bearer → 401. With valid bearer:
 *   - GET returns the state JSON or 404 (and deletes the expired doc).
 *   - PUT stores the state with a serverTimestamp.
 *   - DELETE removes the doc; idempotent — DELETE of a missing key
 *     still succeeds (Firestore `delete` on a missing doc is a no-op).
 *
 * Ported from core-api alongside the route (Stream 4 F7).
 *
 * ## Backed by a real database, not a document mock
 *
 * This suite used to arrange Firestore documents and assert on `doc().set()`
 * calls. Two of those tests were about the *document's* shape rather than the
 * route's behaviour — a `Timestamp`-vs-raw-number `createdAt` compatibility
 * case, and a delete-call assertion — and they went with the backend.
 *
 * What replaces them is stronger: PGlite running the real migrations and the
 * real adapter, so "expired state is not returned" is proved by aging a row and
 * asking the route, rather than by handing the route a fabricated read.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

vi.mock('../../../lib/auth/session-verifier.js', () => ({
    sessionVerifier: { verifyToken: vi.fn() },
}));


process.env.LOG_LEVEL = 'silent';
process.env.SYSTEM_AUTH_TOKEN = 'test-system-token-abcdef-1234567'; // 32 chars

const { app } = await import('../../../app.js');

function withSystemAuth(headers: Record<string, string> = {}): Record<string, string> {
    return { authorization: 'Bearer test-system-token-abcdef-1234567', ...headers };
}

/** Push a row's `created_at` backwards to step outside its 10-minute TTL. */
async function ageState(key: string, seconds: number): Promise<void> {
    await harness.db.query(
        `UPDATE atproto_oauth_states SET created_at = now() - ($1 || ' seconds')::interval WHERE key = $2`,
        [String(seconds), key],
    );
}

async function putState(key: string, state: unknown): Promise<Response> {
    return app().request(`/api/v1/system/atproto-state/${key}`, {
        method: 'PUT',
        headers: withSystemAuth({ 'content-type': 'application/json' }),
        body: JSON.stringify({ state }),
    });
}

afterAll(() => harness.close());

describe('/api/v1/system/atproto-state/:key', () => {
    beforeEach(async () => {
        await harness.reset();
    });

    describe('GET', () => {
        it('401s without system-auth', async () => {
            const res = await app().request('/api/v1/system/atproto-state/abc');
            expect(res.status).toBe(401);
        });

        it('401s with wrong bearer', async () => {
            const res = await app().request('/api/v1/system/atproto-state/abc', {
                headers: { authorization: 'Bearer wrong' },
            });
            expect(res.status).toBe(401);
        });

        it('400s on key with slashes', async () => {
            const res = await app().request('/api/v1/system/atproto-state/has%2Fslash', {
                headers: withSystemAuth(),
            });
            expect(res.status).toBe(400);
        });

        it('400s on a double-underscore-wrapped key', async () => {
            // The rule was inherited from Firestore's reserved-id namespace.
            // Kept after the move to Postgres: the route's key validation is a
            // contract with the OAuth client, and loosening it is a separate
            // decision from changing the backend.
            const res = await app().request('/api/v1/system/atproto-state/__reserved__', {
                headers: withSystemAuth(),
            });
            expect(res.status).toBe(400);
        });

        it('404s when the row is missing', async () => {
            const res = await app().request('/api/v1/system/atproto-state/abc', {
                headers: withSystemAuth(),
            });
            expect(res.status).toBe(404);
        });

        it('returns the state JSON when fresh, round-tripped through jsonb', async () => {
            const state = { iss: 'https://bsky.social', dpopKey: { kty: 'EC' } };
            await putState('abc', state);

            const res = await app().request('/api/v1/system/atproto-state/abc', {
                headers: withSystemAuth(),
            });

            expect(res.status).toBe(200);
            const body = await res.json();
            expect(body.success).toBe(true);
            // The value is opaque — its shape belongs to
            // `@atproto/oauth-client-node` — so it must come back untouched.
            expect(body.data.state).toEqual(state);
        });

        it('404s AND evicts the row when the state has expired', async () => {
            await putState('abc', { iss: 'https://bsky.social' });
            await ageState('abc', 11 * 60);

            const res = await app().request('/api/v1/system/atproto-state/abc', {
                headers: withSystemAuth(),
            });

            expect(res.status).toBe(404);
            expect((await res.json()).error.message).toBe('State expired');

            // Expiry is enforced on READ, and the read evicts. That ordering is
            // what lets `lib/ttl-sweep.ts` be best-effort: an unswept expired
            // row is already unusable.
            const { rows } = await harness.db.query(
                'SELECT key FROM atproto_oauth_states WHERE key = $1',
                ['abc'],
            );
            expect(rows).toHaveLength(0);
        });

        it('cannot hold a row of indeterminate age — the schema forbids it', async () => {
            // `readOAuthState` still has an `invalid` branch for a row whose
            // `created_at` it cannot read, and on Firestore that was reachable:
            // a document could simply be missing the field, and returning OAuth
            // crypto material of unknown age would have been the worst outcome.
            //
            // Postgres declares the column NOT NULL, so the state that branch
            // defends against can no longer be constructed — which is a stronger
            // guarantee than the test that used to be here, and the reason that
            // test is gone rather than ported. The branch stays: it is cheap,
            // and a future migration relaxing the column should not silently
            // re-open the hole.
            await putState('abc', { iss: 'https://bsky.social' });

            await expect(
                harness.db.query('UPDATE atproto_oauth_states SET created_at = NULL WHERE key = $1', [
                    'abc',
                ]),
            ).rejects.toThrow(/not-null constraint/);
        });
    });

    describe('PUT', () => {
        it('401s without system-auth', async () => {
            const res = await app().request('/api/v1/system/atproto-state/abc', {
                method: 'PUT',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ state: {} }),
            });
            expect(res.status).toBe(401);
        });

        it('400s on invalid JSON body', async () => {
            const res = await app().request('/api/v1/system/atproto-state/abc', {
                method: 'PUT',
                headers: withSystemAuth({ 'content-type': 'application/json' }),
                body: 'not json',
            });
            expect(res.status).toBe(400);
        });

        it('400s when body is missing the `state` field', async () => {
            const res = await app().request('/api/v1/system/atproto-state/abc', {
                method: 'PUT',
                headers: withSystemAuth({ 'content-type': 'application/json' }),
                body: JSON.stringify({}),
            });
            expect(res.status).toBe(400);
        });

        it('stores the state value', async () => {
            const state = { iss: 'https://bsky.social', verifier: 'pkce-v' };

            expect((await putState('abc', state)).status).toBe(200);

            const { rows } = await harness.db.query<{ state: unknown }>(
                'SELECT state FROM atproto_oauth_states WHERE key = $1',
                ['abc'],
            );
            expect(rows[0]!.state).toEqual(state);
        });

        it('restarts the TTL when a key is re-issued, as an upsert must', async () => {
            await putState('abc', { v: 1 });
            await ageState('abc', 11 * 60);

            await putState('abc', { v: 2 });

            const res = await app().request('/api/v1/system/atproto-state/abc', {
                headers: withSystemAuth(),
            });
            expect(res.status).toBe(200);
            expect((await res.json()).data.state).toEqual({ v: 2 });
        });
    });

    describe('DELETE', () => {
        it('401s without system-auth', async () => {
            const res = await app().request('/api/v1/system/atproto-state/abc', {
                method: 'DELETE',
            });
            expect(res.status).toBe(401);
        });

        it('removes the row', async () => {
            await putState('abc', { iss: 'https://bsky.social' });

            const res = await app().request('/api/v1/system/atproto-state/abc', {
                method: 'DELETE',
                headers: withSystemAuth(),
            });

            expect(res.status).toBe(200);
            const { rows } = await harness.db.query(
                'SELECT key FROM atproto_oauth_states WHERE key = $1',
                ['abc'],
            );
            expect(rows).toHaveLength(0);
        });

        it('is idempotent — DELETE of a missing key returns success', async () => {
            // A DELETE matching nothing is a no-op; the route doesn't pre-check
            // existence, so success is expected.
            const res = await app().request('/api/v1/system/atproto-state/never-existed', {
                method: 'DELETE',
                headers: withSystemAuth(),
            });
            expect(res.status).toBe(200);
        });
    });
});
