import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ConflictError, NotFoundError } from 'shared/errors';
import { systemAuth } from '../../../testing/requests.js';

/**
 * Tests for `PUT /api/v1/system/users/:uid/bluesky-identity`.
 *
 * System-auth-gated. Validates uid + body shape. Maps the writer's
 * NotFoundError (no `users` row) to 404 with a clean envelope so
 * apps/web's callback can redirect with a meaningful error reason.
 *
 * Ported off core-api alongside the route (Stream 4 F7 A2); the write is
 * now the BFF's `user-identity-write.setBlueskyIdentity`, mocked here.
 */

const setBlueskyIdentity = vi.fn();
vi.mock('../../outbound/postgres/user-identity-write.js', () => ({
    setBlueskyIdentity,
}));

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

const withSystemAuth = (extra: Record<string, string> = {}) => ({
    ...sys,
    'content-type': 'application/json',
    ...extra,
});

const validBody = JSON.stringify({ handle: 'brad.bsky.social', did: 'did:plc:abc' });

describe('PUT /api/v1/system/users/:uid/bluesky-identity', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('401s without system-auth', async () => {
        const res = await app().request('/api/v1/system/users/user-1/bluesky-identity', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: validBody,
        });
        expect(res.status).toBe(401);
    });

    it('400s on uid with slashes', async () => {
        const res = await app().request('/api/v1/system/users/has%2Fslash/bluesky-identity', {
            method: 'PUT',
            headers: withSystemAuth(),
            body: validBody,
        });
        expect(res.status).toBe(400);
    });

    it('400s on invalid JSON body', async () => {
        const res = await app().request('/api/v1/system/users/user-1/bluesky-identity', {
            method: 'PUT',
            headers: withSystemAuth(),
            body: 'not json',
        });
        expect(res.status).toBe(400);
    });

    it('400s on missing handle', async () => {
        const res = await app().request('/api/v1/system/users/user-1/bluesky-identity', {
            method: 'PUT',
            headers: withSystemAuth(),
            body: JSON.stringify({ did: 'did:plc:abc' }),
        });
        expect(res.status).toBe(400);
    });

    it('400s on malformed did (no method prefix)', async () => {
        const res = await app().request('/api/v1/system/users/user-1/bluesky-identity', {
            method: 'PUT',
            headers: withSystemAuth(),
            body: JSON.stringify({ handle: 'brad.bsky.social', did: 'plc:abc' }),
        });
        expect(res.status).toBe(400);
    });

    it.each([
        // Standard `did:plc` — the common AT Proto case.
        'did:plc:abc123def456',
        // `did:web` with a domain.
        'did:web:example.com',
        // `did:web` with a hierarchical path (extra colons).
        'did:web:example.com:user',
        // `did:web` with a percent-encoded port.
        'did:web:localhost%3A8080',
    ])('accepts %s as a valid DID', async (did) => {
        setBlueskyIdentity.mockResolvedValueOnce(undefined);

        const res = await app().request('/api/v1/system/users/user-1/bluesky-identity', {
            method: 'PUT',
            headers: withSystemAuth(),
            body: JSON.stringify({ handle: 'brad.bsky.social', did }),
        });

        expect(res.status).toBe(200);
    });

    it('200 + envelope on success', async () => {
        setBlueskyIdentity.mockResolvedValueOnce(undefined);

        const res = await app().request('/api/v1/system/users/user-1/bluesky-identity', {
            method: 'PUT',
            headers: withSystemAuth(),
            body: validBody,
        });

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body).toEqual({ success: true, data: null });
        expect(setBlueskyIdentity).toHaveBeenCalledWith('user-1', {
            handle: 'brad.bsky.social',
            did: 'did:plc:abc',
        });
    });

    it('404s when the user has no users row', async () => {
        // The error the Postgres writer actually raises — see
        // user-identity-write.test.ts, which pins it against PGlite.
        setBlueskyIdentity.mockRejectedValueOnce(new NotFoundError('No users row for uid missing-uid'));

        const res = await app().request('/api/v1/system/users/missing-uid/bluesky-identity', {
            method: 'PUT',
            headers: withSystemAuth(),
            body: validBody,
        });

        expect(res.status).toBe(404);
        const body = await res.json();
        expect(body.success).toBe(false);
        expect(body.error.message).toBe('User not found');
    });

    it('409s when the DID is already linked to a different account', async () => {
        // `users_bluesky_did_key` (migration 0004) raising SQLSTATE 23505.
        // An entirely ordinary state — one person, two Vox Pop accounts,
        // connecting the same Bluesky handle to both — that used to reach the
        // error handler unrecognised and come out as a 500, so the settings
        // page said "upstream_500" for something it could have explained.
        setBlueskyIdentity.mockRejectedValueOnce(
            new ConflictError(
                'That Bluesky account is already linked to a different Vox Pop account',
            ),
        );

        const res = await app().request('/api/v1/system/users/user-1/bluesky-identity', {
            method: 'PUT',
            headers: withSystemAuth(),
            body: validBody,
        });

        expect(res.status).toBe(409);
        const body = await res.json();
        expect(body.success).toBe(false);
        expect(body.error.code).toBe('DID_ALREADY_LINKED');
    });

    it('passes unexpected errors through to the error handler as 500', async () => {
        setBlueskyIdentity.mockRejectedValueOnce(new Error('database offline'));

        const res = await app().request('/api/v1/system/users/user-1/bluesky-identity', {
            method: 'PUT',
            headers: withSystemAuth(),
            body: validBody,
        });

        expect(res.status).toBe(500);
        const body = await res.json();
        expect(body.success).toBe(false);
        expect(body.requestId).toMatch(/^[0-9a-f-]{36}$/);
    });
});
