import { describe, it, expect, vi, beforeEach } from 'vitest';
import { asUser, jsonRequest } from '../../../testing/requests.js';

/**
 * Tests for `/api/v1/notifications/{register,disable}-token`. Parity
 * ports of the apps/web routes (deleted in PR-F3a). Both auth-required;
 * both per-viewer; both idempotent at the store layer (`fcm_tokens`
 * upsert / delete).
 */

// Mocked at `lib/ports/bindings.js` — the seam the route imports — rather than
// at the Postgres binding, so the test needs no
// database. Spread rather than replaced: `app.ts` mounts every router,
// and they all read this module.
vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    registerFcmToken: vi.fn(),
    disableFcmToken: vi.fn(),
}));

vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

const { app } = await import('../../../app.js');
const { registerFcmToken, disableFcmToken } = await import('../../../lib/ports/bindings.js');

const VALID_TOKEN = 'a'.repeat(140); // Real FCM tokens are ~150 chars

describe('POST /api/v1/notifications/register-token', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('registers the token for the authenticated viewer', async () => {
        vi.mocked(registerFcmToken).mockResolvedValue(undefined);

        const res = await app().request('/api/v1/notifications/register-token', jsonRequest('POST', { token: VALID_TOKEN }, asUser('u-self')));

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.success).toBe(true);
        expect(registerFcmToken).toHaveBeenCalledWith('u-self', VALID_TOKEN);
    });

    it('401s when no auth is provided', async () => {
        const res = await app().request('/api/v1/notifications/register-token', jsonRequest('POST', { token: VALID_TOKEN }));
        expect(res.status).toBe(401);
        expect(registerFcmToken).not.toHaveBeenCalled();
    });

    it('400s on invalid JSON', async () => {
        const res = await app().request('/api/v1/notifications/register-token', {
            method: 'POST',
            headers: { ...asUser('u-self'), 'content-type': 'application/json' },
            body: 'not json',
        });
        expect(res.status).toBe(400);
        expect(registerFcmToken).not.toHaveBeenCalled();
    });

    it('400s when token is missing', async () => {
        const res = await app().request('/api/v1/notifications/register-token', jsonRequest('POST', {}, asUser('u-self')));
        expect(res.status).toBe(400);
        expect(registerFcmToken).not.toHaveBeenCalled();
    });
});

describe('POST /api/v1/notifications/disable-token', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('disables the token for the authenticated viewer', async () => {
        vi.mocked(disableFcmToken).mockResolvedValue(undefined);

        const res = await app().request('/api/v1/notifications/disable-token', jsonRequest('POST', { token: VALID_TOKEN }, asUser('u-self')));

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.success).toBe(true);
        expect(disableFcmToken).toHaveBeenCalledWith('u-self', VALID_TOKEN);
    });

    it('401s when no auth is provided', async () => {
        const res = await app().request('/api/v1/notifications/disable-token', jsonRequest('POST', { token: VALID_TOKEN }));
        expect(res.status).toBe(401);
        expect(disableFcmToken).not.toHaveBeenCalled();
    });

    it('400s when token is missing', async () => {
        const res = await app().request('/api/v1/notifications/disable-token', jsonRequest('POST', {}, asUser('u-self')));
        expect(res.status).toBe(400);
        expect(disableFcmToken).not.toHaveBeenCalled();
    });
});
