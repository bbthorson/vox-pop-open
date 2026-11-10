import { describe, it, expect, vi, beforeEach } from 'vitest';
import { asUser, jsonRequest } from '../../../testing/requests.js';

/**
 * Tests for `/api/v1/notifications/{register,disable}-device` and
 * `/device-status`. All auth-required and per-viewer; all idempotent at the
 * store layer (`push_tokens` upsert / delete).
 */

// Mocked at `lib/ports/bindings.js` — the seam the route imports — rather than
// at the Postgres binding, so the test needs no database. Spread rather than
// replaced: `app.ts` mounts every router, and they all read this module.
vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    registerPushDevice: vi.fn(),
    disablePushDevice: vi.fn(),
    isPushDeviceRegistered: vi.fn(),
}));

vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

const { app } = await import('../../../app.js');
const { registerPushDevice, disablePushDevice, isPushDeviceRegistered } = await import('../../../lib/ports/bindings.js');

const EXPO = { kind: 'expo', token: 'ExponentPushToken[abcdefghijklmnop]' } as const;
const WEB = {
    kind: 'web',
    token: 'https://fcm.googleapis.com/fcm/send/abc123',
    keys: { p256dh: 'BPublicKeyBase64Url', auth: 'AuthSecret' },
} as const;

describe('POST /api/v1/notifications/register-device', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it.each([EXPO, WEB])('registers a $kind device for the authenticated viewer', async (device) => {
        vi.mocked(registerPushDevice).mockResolvedValue(undefined);

        const res = await app().request('/api/v1/notifications/register-device', jsonRequest('POST', device, asUser('u-self')));

        expect(res.status).toBe(200);
        expect((await res.json()).success).toBe(true);
        expect(registerPushDevice).toHaveBeenCalledWith('u-self', device);
    });

    it('401s when no auth is provided', async () => {
        const res = await app().request('/api/v1/notifications/register-device', jsonRequest('POST', EXPO));
        expect(res.status).toBe(401);
        expect(registerPushDevice).not.toHaveBeenCalled();
    });

    it('400s on invalid JSON', async () => {
        const res = await app().request('/api/v1/notifications/register-device', {
            method: 'POST',
            headers: { ...asUser('u-self'), 'content-type': 'application/json' },
            body: 'not json',
        });
        expect(res.status).toBe(400);
        expect(registerPushDevice).not.toHaveBeenCalled();
    });

    it.each([
        ['an empty body', {}],
        ['a token with no kind (a bare FCM-style token)', { token: 'a'.repeat(140) }],
        ['an expo kind with a token that is not an Expo token', { kind: 'expo', token: 'a'.repeat(140) }],
        ['a web subscription with an http endpoint', { ...WEB, token: 'http://push.example/abc' }],
        ['a web subscription with no keys', { kind: 'web', token: WEB.token }],
        // The BFF POSTs to the endpoint on every reply, so it has to be a push service.
        ['a web subscription on an arbitrary https host', { ...WEB, token: 'https://attacker.example/hook' }],
        ['a web subscription on a look-alike host', { ...WEB, token: 'https://fcm.googleapis.com.attacker.example/x' }],
        ['a web subscription on an internal address', { ...WEB, token: 'https://169.254.169.254/latest/meta-data' }],
    ])('400s on %s', async (_name, body) => {
        const res = await app().request('/api/v1/notifications/register-device', jsonRequest('POST', body, asUser('u-self')));
        expect(res.status).toBe(400);
        expect(registerPushDevice).not.toHaveBeenCalled();
    });
});

describe('POST /api/v1/notifications/disable-device', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('disables the device for the authenticated viewer', async () => {
        vi.mocked(disablePushDevice).mockResolvedValue(undefined);

        const res = await app().request(
            '/api/v1/notifications/disable-device',
            jsonRequest('POST', { kind: 'web', token: WEB.token }, asUser('u-self')),
        );

        expect(res.status).toBe(200);
        expect(disablePushDevice).toHaveBeenCalledWith('u-self', 'web', WEB.token);
    });

    it('401s when no auth is provided', async () => {
        const res = await app().request('/api/v1/notifications/disable-device', jsonRequest('POST', { kind: 'expo', token: EXPO.token }));
        expect(res.status).toBe(401);
        expect(disablePushDevice).not.toHaveBeenCalled();
    });

    it('400s when the kind is missing', async () => {
        const res = await app().request('/api/v1/notifications/disable-device', jsonRequest('POST', { token: EXPO.token }, asUser('u-self')));
        expect(res.status).toBe(400);
        expect(disablePushDevice).not.toHaveBeenCalled();
    });
});

describe('POST /api/v1/notifications/device-status', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('reports whether the device is registered for the viewer', async () => {
        vi.mocked(isPushDeviceRegistered).mockResolvedValue(true);

        const res = await app().request(
            '/api/v1/notifications/device-status',
            jsonRequest('POST', { kind: 'expo', token: EXPO.token }, asUser('u-self')),
        );

        expect(res.status).toBe(200);
        expect((await res.json()).data).toEqual({ registered: true });
        expect(isPushDeviceRegistered).toHaveBeenCalledWith('u-self', 'expo', EXPO.token);
    });
});
