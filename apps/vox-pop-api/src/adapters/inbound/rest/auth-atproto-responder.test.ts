import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { createPgHarness } from '../../outbound/postgres/testing/harness.js';
import { systemAuth } from '../../../testing/requests.js';

/**
 * The AT Protocol door for repliers: apps/web's callback parks a uid under a
 * one-time code (`PUT /system/atproto-handoff/responder/:code`), and apps/public
 * redeems it at `POST /auth/atproto/responder` for a responder session.
 *
 * Backed by the real store on PGlite, for the reason the mobile handoff's tests
 * give: single-use is the property, and a mock can pass it vacuously.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

// The account check `issueSession` makes before every mint.
vi.mock('../../outbound/postgres/user-auth.js', async (orig) => ({
    ...(await orig<typeof import('../../outbound/postgres/user-auth.js')>()),
    getAccountBlock: vi.fn(async () => null),
}));

vi.mock('../../../middleware/rate-limit.js', async (orig) => ({
    ...(await orig<typeof import('../../../middleware/rate-limit.js')>()),
    rateLimit: () => async (_: unknown, next: () => Promise<void>) => next(),
}));

vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

vi.mock('../../outbound/postgres/user-profile-read.js', async (orig) => ({
    ...(await orig<typeof import('../../outbound/postgres/user-profile-read.js')>()),
    loadUserProfile: vi.fn(async () => ({
        handle: 'alice',
        displayName: 'Alice',
        phoneNumber: null,
        bluesky: { handle: 'alice.bsky.social', did: 'did:plc:alice' },
    })),
}));

const { app } = await import('../../../app.js');

const CODE = 'kZ8mQ2vX9pL4nR7tW1yB3cD5fG6hJ0aS8dF2gH4jK6l';
const VERIFIER = 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9f';

let sys: Record<string, string>;
beforeEach(async () => {
    sys = systemAuth();
    await harness.reset();
    await harness.seedUsers('u1');
});
afterAll(() => harness.close());

function park(code: string, body: unknown, headers: Record<string, string> = sys) {
    return app().request(`/api/v1/system/atproto-handoff/responder/${code}`, {
        method: 'PUT',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(body),
    });
}

function redeem(body: unknown) {
    return app().request('/api/v1/auth/atproto/responder', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
    });
}

describe('PUT /api/v1/system/atproto-handoff/responder/:code', () => {
    it('401s without system auth', async () => {
        const res = await park(CODE, { uid: 'u1', verifier: VERIFIER }, {});
        expect(res.status).toBe(401);
    });

    it('400s on a verifier too short to be unguessable', async () => {
        const res = await park(CODE, { uid: 'u1', verifier: 'short' });
        expect(res.status).toBe(400);
    });

    it('parks a uid, and no credential', async () => {
        expect((await park(CODE, { uid: 'u1', verifier: VERIFIER })).status).toBe(200);

        const { rows } = await harness.db.query(
            'SELECT * FROM atproto_responder_handoffs WHERE code = $1',
            [CODE],
        );
        expect(rows).toHaveLength(1);
        expect(Object.keys(rows[0] as object).sort()).toEqual(['code', 'created_at', 'uid', 'verifier']);
    });
});

describe('POST /api/v1/auth/atproto/responder', () => {
    it('redeems a parked code for a responder session with the AT Protocol identity', async () => {
        await park(CODE, { uid: 'u1', verifier: VERIFIER });

        const res = await redeem({ code: CODE, verifier: VERIFIER });
        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.success).toBe(true);
        expect(json.data.accessToken).toEqual(expect.any(String));
        expect(Date.parse(json.data.accessExpiresAt)).not.toBeNaN();
        // No refresh token: a responder session is a sitting.
        expect(json.data).not.toHaveProperty('refreshToken');
        expect(json.data.user).toMatchObject({
            id: 'u1',
            phoneNumber: null,
            bluesky: { handle: 'alice.bsky.social', did: 'did:plc:alice' },
        });
    });

    it('is single-use', async () => {
        await park(CODE, { uid: 'u1', verifier: VERIFIER });

        expect((await redeem({ code: CODE, verifier: VERIFIER })).status).toBe(200);
        expect((await redeem({ code: CODE, verifier: VERIFIER })).status).toBe(400);
    });

    it('refuses a wrong verifier, without burning the code', async () => {
        await park(CODE, { uid: 'u1', verifier: VERIFIER });

        const wrong = await redeem({ code: CODE, verifier: VERIFIER.replace('a', 'z') });
        expect(wrong.status).toBe(400);
        expect((await wrong.json()).error.code).toBe('INVALID_ATPROTO_CODE');

        expect((await redeem({ code: CODE, verifier: VERIFIER })).status).toBe(200);
    });

    it('answers an unknown code exactly as a wrong verifier', async () => {
        const res = await redeem({ code: 'never-parked', verifier: VERIFIER });
        expect(res.status).toBe(400);
        expect((await res.json()).error.code).toBe('INVALID_ATPROTO_CODE');
    });

    it('400s without a verifier', async () => {
        expect((await redeem({ code: CODE })).status).toBe(400);
    });
});

describe('responder AT Protocol link tickets', () => {
    it('401s without authentication', async () => {
        const res = await app().request('/api/v1/auth/atproto/responder/link-ticket', {
            method: 'POST',
        });
        expect(res.status).toBe(401);
    });

    it('mints a single-use ticket and consumes it once for the session uid', async () => {
        const { asResponder } = await import('../../../testing/requests.js');
        const mintRes = await app().request('/api/v1/auth/atproto/responder/link-ticket', {
            method: 'POST',
            headers: asResponder('u1'),
        });
        expect(mintRes.status).toBe(200);
        const { data } = (await mintRes.json()) as { data: { ticket: string } };
        expect(data.ticket).toMatch(/^[A-Za-z0-9_-]{40,}$/);

        // First consume succeeds with the minted uid.
        const first = await app().request('/api/v1/system/atproto-handoff/responder-link/consume', {
            method: 'POST',
            headers: { ...sys, 'content-type': 'application/json' },
            body: JSON.stringify({ ticket: data.ticket }),
        });
        expect(first.status).toBe(200);
        expect((await first.json()).data).toEqual({ uid: 'u1' });

        // Second consume is rejected (single-use).
        const second = await app().request('/api/v1/system/atproto-handoff/responder-link/consume', {
            method: 'POST',
            headers: { ...sys, 'content-type': 'application/json' },
            body: JSON.stringify({ ticket: data.ticket }),
        });
        expect(second.status).toBe(404);
    });
});
