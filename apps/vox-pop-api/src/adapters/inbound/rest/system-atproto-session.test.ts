import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { createPgHarness } from '../../outbound/postgres/testing/harness.js';
import { systemAuth } from '../../../testing/requests.js';

/**
 * Tests for `/api/v1/system/atproto-session/:key` GET/PUT/DELETE.
 *
 * System-auth-gated: missing/invalid bearer → 401. With valid bearer:
 *   - GET returns the ciphertext or 404 (no TTL — sessions are
 *     long-lived; the OAuth client refreshes them itself).
 *   - PUT stores the ciphertext.
 *   - DELETE removes the row; idempotent.
 *
 * Ported from core-api alongside the route (Stream 4 F7). Mirrors the
 * system-atproto-state test pattern — a real PGlite database and the same
 * system-auth helpers.
 *
 * The corruption-guard test is gone: it arranged a row that existed but carried
 * no ciphertext, and the column is `NOT NULL`. `readOAuthSession` says so in as
 * many words. Replaced below by an assertion on the constraint itself, since
 * that is now what enforces the property.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);


const { app } = await import('../../../app.js');

// Stubs `SYSTEM_AUTH_TOKEN` and holds the matching headers. A `beforeEach`, not
// module scope: the presets undo every env stub before each test.
let sys: Record<string, string>;
beforeEach(() => {
    sys = systemAuth();
});

function withSystemAuth(headers: Record<string, string> = {}): Record<string, string> {
    return { ...sys, ...headers };
}

function put(key: string, body: unknown) {
    return app().request(`/api/v1/system/atproto-session/${key}`, {
        method: 'PUT',
        headers: withSystemAuth({ 'content-type': 'application/json' }),
        body: JSON.stringify(body),
    });
}

afterAll(() => harness.close());

describe('/api/v1/system/atproto-session/:key', () => {
    beforeEach(async () => {
        await harness.reset();
    });

    describe('GET', () => {
        it('401s without system-auth', async () => {
            const res = await app().request('/api/v1/system/atproto-session/did:plc:abc');
            expect(res.status).toBe(401);
        });

        it('401s with wrong bearer', async () => {
            const res = await app().request('/api/v1/system/atproto-session/did:plc:abc', {
                headers: { authorization: 'Bearer wrong' },
            });
            expect(res.status).toBe(401);
        });

        it('400s on invalid key (slash)', async () => {
            const res = await app().request('/api/v1/system/atproto-session/a%2Fb', {
                headers: withSystemAuth(),
            });
            expect(res.status).toBe(400);
        });

        it('400s on a double-underscore-wrapped key', async () => {
            // A legacy reserved-id rule, kept as a contract with the OAuth
            // client rather than as a backend detail.
            const res = await app().request('/api/v1/system/atproto-session/__reserved__', {
                headers: withSystemAuth(),
            });
            expect(res.status).toBe(400);
        });

        it('404s when the row does not exist', async () => {
            const res = await app().request('/api/v1/system/atproto-session/did:plc:missing', {
                headers: withSystemAuth(),
            });
            expect(res.status).toBe(404);
        });

        it('cannot store a row without a ciphertext — the column is NOT NULL', async () => {
            // An earlier store evicted a row that existed but carried no
            // usable ciphertext, because the client reads null as "not found"
            // and would never issue the DELETE to clean it up. That state is
            // unstorable now, which is why the eviction branch is gone from the
            // adapter rather than ported.
            await expect(
                harness.db.query(
                    'INSERT INTO atproto_oauth_sessions (key, ciphertext) VALUES ($1, NULL)',
                    ['did:plc:corrupt'],
                ),
            ).rejects.toThrow(/not-null constraint/);
        });

        it('returns the ciphertext envelope', async () => {
            await put('did:plc:ok', { ciphertext: 'base64url-encoded-ciphertext' });

            const res = await app().request('/api/v1/system/atproto-session/did:plc:ok', {
                headers: withSystemAuth(),
            });

            expect(res.status).toBe(200);
            expect(await res.json()).toEqual({
                success: true,
                data: { ciphertext: 'base64url-encoded-ciphertext' },
            });
        });

        it('has no TTL — a session is still readable long after it was written', async () => {
            // The one table the sweep must not touch. Sweeping it "for symmetry"
            // would sign every Bluesky user out on a schedule, so the absence of
            // an expiry here is load-bearing rather than an omission.
            await put('did:plc:old', { ciphertext: 'still-good' });
            await harness.db.query(
                `UPDATE atproto_oauth_sessions SET updated_at = now() - interval '400 days'`,
            );

            const res = await app().request('/api/v1/system/atproto-session/did:plc:old', {
                headers: withSystemAuth(),
            });
            expect(res.status).toBe(200);
        });
    });

    describe('PUT', () => {
        it('401s without system-auth', async () => {
            const res = await app().request('/api/v1/system/atproto-session/did:plc:abc', {
                method: 'PUT',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ ciphertext: 'x' }),
            });
            expect(res.status).toBe(401);
        });

        it('400s on missing ciphertext field', async () => {
            const res = await app().request('/api/v1/system/atproto-session/did:plc:abc', {
                method: 'PUT',
                headers: withSystemAuth({ 'content-type': 'application/json' }),
                body: JSON.stringify({}),
            });
            expect(res.status).toBe(400);
        });

        it('400s on oversize ciphertext (defends against runaway payloads)', async () => {
            const huge = 'a'.repeat(64 * 1024 + 1);
            const res = await app().request('/api/v1/system/atproto-session/did:plc:abc', {
                method: 'PUT',
                headers: withSystemAuth({ 'content-type': 'application/json' }),
                body: JSON.stringify({ ciphertext: huge }),
            });
            expect(res.status).toBe(400);
        });

        it('writes the ciphertext and stamps updated_at', async () => {
            expect((await put('did:plc:abc', { ciphertext: 'opaque-blob' })).status).toBe(200);

            const { rows } = await harness.db.query<{ ciphertext: string; updated_at: Date }>(
                'SELECT ciphertext, updated_at FROM atproto_oauth_sessions WHERE key = $1',
                ['did:plc:abc'],
            );
            // The ciphertext is opaque here by design: apps/web encrypts with
            // SESSION_ENCRYPTION_KEY before writing, so this store never sees
            // plaintext and never holds the key.
            expect(rows[0]!.ciphertext).toBe('opaque-blob');
            expect(rows[0]!.updated_at).toBeInstanceOf(Date);
        });

        it('overwrites on re-issue rather than erroring on the primary key', async () => {
            await put('did:plc:abc', { ciphertext: 'first' });
            await put('did:plc:abc', { ciphertext: 'second' });

            const res = await app().request('/api/v1/system/atproto-session/did:plc:abc', {
                headers: withSystemAuth(),
            });
            expect((await res.json()).data.ciphertext).toBe('second');
        });
    });

    describe('DELETE', () => {
        it('401s without system-auth', async () => {
            const res = await app().request('/api/v1/system/atproto-session/did:plc:abc', {
                method: 'DELETE',
            });
            expect(res.status).toBe(401);
        });

        it('deletes the row', async () => {
            await put('did:plc:abc', { ciphertext: 'opaque-blob' });

            const res = await app().request('/api/v1/system/atproto-session/did:plc:abc', {
                method: 'DELETE',
                headers: withSystemAuth(),
            });

            expect(res.status).toBe(200);
            const { rows } = await harness.db.query(
                'SELECT key FROM atproto_oauth_sessions WHERE key = $1',
                ['did:plc:abc'],
            );
            expect(rows).toHaveLength(0);
        });

        it('is idempotent — DELETE of a missing key returns success', async () => {
            const res = await app().request('/api/v1/system/atproto-session/did:plc:never', {
                method: 'DELETE',
                headers: withSystemAuth(),
            });
            expect(res.status).toBe(200);
        });
    });
});
