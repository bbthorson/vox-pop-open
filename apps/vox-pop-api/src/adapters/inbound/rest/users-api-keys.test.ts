import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { createPgHarness } from '../../outbound/postgres/testing/harness.js';

/**
 * Tests for `/api/v1/users/me/api-keys` — list, create, revoke.
 *
 * ## Backed by a real database, not a mock
 *
 * The properties worth proving here are about *whose* keys a request can
 * touch, and a mocked `revokeApiKey` would only echo back whatever the test
 * told it. PGlite runs the real migrations and the real Postgres adapter, so
 * "user B cannot revoke user A's key" is proved by trying it.
 *
 * Only the session verifier is faked: it decides who is signed in, with which
 * audience. Rate limiting runs for real against the same database.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

vi.mock('../../../lib/auth/session-verifier.js', () => ({
    sessionVerifier: { verifyToken: vi.fn() },
}));

process.env.LOG_LEVEL = 'silent';

const { app } = await import('../../../app.js');
const { sessionVerifier } = await import('../../../lib/auth/session-verifier.js');

const BASE = '/api/v1/users/me/api-keys';

const signInAs = (uid: string, audience: 'creator' | 'api' | 'responder' = 'creator') =>
    vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid, audience });

const auth = { authorization: 'Bearer t' };

async function createKey(name = 'laptop script') {
    return app().request(BASE, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ name }),
    });
}

const list = () => app().request(BASE, { headers: auth });
const revoke = (id: string) => app().request(`${BASE}/${id}`, { method: 'DELETE', headers: auth });

beforeEach(async () => {
    vi.resetAllMocks();
    await harness.reset();
    await harness.seedUsers('u-alice', 'u-bob');
});

afterAll(() => harness.close());

describe('create', () => {
    it('returns the secret once, and lists the key without it', async () => {
        signInAs('u-alice');

        const created = await createKey('export script');
        expect(created.status).toBe(200);
        const { data } = await created.json();
        expect(data.name).toBe('export script');
        expect(typeof data.key).toBe('string');
        expect(data.key.endsWith(data.hint)).toBe(true);

        const listed = await (await list()).json();
        expect(listed.data.items).toHaveLength(1);
        expect(listed.data.items[0]).toMatchObject({ id: data.id, name: 'export script', revokedAt: null });
        expect(listed.data.items[0]).not.toHaveProperty('key');
        // The secret is stored only as a hash: it must not appear anywhere in the row.
        const { rows } = await harness.db.query('SELECT * FROM api_keys');
        expect(JSON.stringify(rows)).not.toContain(data.key);
    });

    it('400s a blank name', async () => {
        signInAs('u-alice');
        const res = await createKey('   ');
        expect(res.status).toBe(400);
    });
});

describe('scoping — a key belongs to the user who made it', () => {
    it("does not list another user's keys", async () => {
        signInAs('u-alice');
        await createKey();

        signInAs('u-bob');
        const listed = await (await list()).json();
        expect(listed.data.items).toEqual([]);
    });

    it("404s revoking another user's key, and leaves it live", async () => {
        signInAs('u-alice');
        const { data } = await (await createKey()).json();

        signInAs('u-bob');
        const res = await revoke(data.id);
        expect(res.status).toBe(404);

        signInAs('u-alice');
        const listed = await (await list()).json();
        expect(listed.data.items[0].revokedAt).toBeNull();
    });

    it('revokes your own key', async () => {
        signInAs('u-alice');
        const { data } = await (await createKey()).json();

        const res = await revoke(data.id);
        expect(res.status).toBe(200);

        const listed = await (await list()).json();
        expect(listed.data.items[0].revokedAt).not.toBeNull();
    });
});

describe('audience — only a creator session manages keys', () => {
    // Load-bearing (see the route header): if an `api`-audience token could
    // mint keys, one leaked key could make itself permanent.
    it.each(['api', 'responder'] as const)('403s a %s session on create, list and revoke', async (audience) => {
        signInAs('u-alice');
        const { data } = await (await createKey()).json();

        signInAs('u-alice', audience);
        expect((await createKey()).status).toBe(403);
        expect((await list()).status).toBe(403);
        expect((await revoke(data.id)).status).toBe(403);

        const { rows } = await harness.db.query<{ revoked_at: unknown }>('SELECT revoked_at FROM api_keys');
        expect(rows).toHaveLength(1);
        expect(rows[0].revoked_at).toBeNull();
    });

    it('401s without a session', async () => {
        const res = await app().request(BASE);
        expect(res.status).toBe(401);
    });
});
