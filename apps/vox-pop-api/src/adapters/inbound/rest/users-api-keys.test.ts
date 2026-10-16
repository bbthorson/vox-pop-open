import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { asUser, jsonRequest } from '../../../testing/requests.js';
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

vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

const { app } = await import('../../../app.js');

const BASE = '/api/v1/users/me/api-keys';

type Audience = 'creator' | 'api' | 'responder';

async function createKey(uid: string, name = 'laptop script', audience: Audience = 'creator') {
    return app().request(BASE, jsonRequest('POST', { name }, asUser(uid, audience)));
}

const list = (uid: string, audience: Audience = 'creator') => app().request(BASE, { headers: asUser(uid, audience) });
const revoke = (uid: string, id: string, audience: Audience = 'creator') =>
    app().request(`${BASE}/${id}`, { method: 'DELETE', headers: asUser(uid, audience) });

beforeEach(async () => {
    vi.resetAllMocks();
    await harness.reset();
    await harness.seedUsers('u-alice', 'u-bob');
});

afterAll(() => harness.close());

describe('create', () => {
    it('returns the secret once, and lists the key without it', async () => {

        const created = await createKey('u-alice', 'export script');
        expect(created.status).toBe(200);
        const { data } = await created.json();
        expect(data.name).toBe('export script');
        expect(typeof data.key).toBe('string');
        expect(data.key.endsWith(data.hint)).toBe(true);

        const listed = await (await list('u-alice')).json();
        expect(listed.data.items).toHaveLength(1);
        expect(listed.data.items[0]).toMatchObject({ id: data.id, name: 'export script', revokedAt: null });
        expect(listed.data.items[0]).not.toHaveProperty('key');
        // The secret is stored only as a hash: it must not appear anywhere in the row.
        const { rows } = await harness.db.query('SELECT * FROM api_keys');
        expect(JSON.stringify(rows)).not.toContain(data.key);
    });

    it('400s a blank name', async () => {
        const res = await createKey('u-alice', '   ');
        expect(res.status).toBe(400);
    });
});

describe('scoping — a key belongs to the user who made it', () => {
    it("does not list another user's keys", async () => {
        await createKey('u-alice');

        const listed = await (await list('u-bob')).json();
        expect(listed.data.items).toEqual([]);
    });

    it("404s revoking another user's key, and leaves it live", async () => {
        const { data } = await (await createKey('u-alice')).json();

        const res = await revoke('u-bob', data.id);
        expect(res.status).toBe(404);

        const listed = await (await list('u-alice')).json();
        expect(listed.data.items[0].revokedAt).toBeNull();
    });

    it('revokes your own key', async () => {
        const { data } = await (await createKey('u-alice')).json();

        const res = await revoke('u-alice', data.id);
        expect(res.status).toBe(200);

        const listed = await (await list('u-alice')).json();
        expect(listed.data.items[0].revokedAt).not.toBeNull();
    });
});

describe('audience — only a creator session manages keys', () => {
    // Load-bearing (see the route header): if an `api`-audience token could
    // mint keys, one leaked key could make itself permanent.
    it.each(['api', 'responder'] as const)('403s a %s session on create, list and revoke', async (audience) => {
        const { data } = await (await createKey('u-alice')).json();

        expect((await createKey('u-alice', undefined, audience)).status).toBe(403);
        expect((await list('u-alice', audience)).status).toBe(403);
        expect((await revoke('u-alice', data.id, audience)).status).toBe(403);

        const { rows } = await harness.db.query<{ revoked_at: unknown }>('SELECT revoked_at FROM api_keys');
        expect(rows).toHaveLength(1);
        expect(rows[0].revoked_at).toBeNull();
    });

    it('401s without a session', async () => {
        const res = await app().request(BASE);
        expect(res.status).toBe(401);
    });
});
