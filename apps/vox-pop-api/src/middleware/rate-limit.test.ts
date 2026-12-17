import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';

/**
 * The local-stack opt-out in `rateLimit()`.
 *
 * The limiter's own behaviour is covered against PGlite in
 * `rate-limit-store.test.ts` and through the routes. What this file pins is the
 * escape hatch the Playwright stack uses: it must open ONLY when both
 * `VOXPOP_LOCAL_DEV` and `VOXPOP_DISABLE_RATE_LIMIT` are set and the process is
 * not production. Any other combination has to leave the limit in force.
 */

const hit = vi.fn(async () => false); // every request over the limit

vi.mock('../lib/ports/bindings.js', () => ({ rateLimitStore: { hit } }));

const { rateLimit } = await import('./rate-limit.js');
const { requestId } = await import('./request-id.js');

function app() {
    const a = new Hono();
    a.use('*', requestId());
    a.get('/x', rateLimit({ limit: 1, windowMs: 60_000, bucket: 'test' }), (c) => c.json({ success: true, data: null }));
    return a;
}

const ENV_KEYS = [
    'VOXPOP_LOCAL_DEV',
    'VOXPOP_DISABLE_RATE_LIMIT',
    'NODE_ENV',
    'CLIENT_IP_SOURCE',
    'SYSTEM_AUTH_TOKEN_PUBLIC',
    'SYSTEM_AUTH_TOKEN_WEB',
    'SYSTEM_AUTH_TOKEN_TELEPHONY',
] as const;

const PUBLIC_SECRET = 'p'.repeat(40);
const WEB_SECRET = 'w'.repeat(40);
const TELEPHONY_SECRET = 't'.repeat(40);

beforeEach(() => {
    for (const k of ENV_KEYS) vi.stubEnv(k, undefined);
    hit.mockReset();
    hit.mockResolvedValue(false);
});

describe('rateLimit — local-stack opt-out', () => {
    it('enforces the limit by default', async () => {
        expect((await app().request('/x')).status).toBe(429);
    });

    it('skips the limiter on the local stack with the flag set', async () => {
        vi.stubEnv('VOXPOP_LOCAL_DEV', 'true');
        vi.stubEnv('VOXPOP_DISABLE_RATE_LIMIT', 'true');

        expect((await app().request('/x')).status).toBe(200);
        expect(hit).not.toHaveBeenCalled();
    });

    it('ignores the flag off the local stack', async () => {
        vi.stubEnv('VOXPOP_DISABLE_RATE_LIMIT', 'true');
        expect((await app().request('/x')).status).toBe(429);
    });

    it('keeps limiting on a plain dev:stack, which does not set the flag', async () => {
        vi.stubEnv('VOXPOP_LOCAL_DEV', 'true');
        expect((await app().request('/x')).status).toBe(429);
    });

    it('ignores both variables in production', async () => {
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('VOXPOP_LOCAL_DEV', 'true');
        vi.stubEnv('VOXPOP_DISABLE_RATE_LIMIT', 'true');

        expect((await app().request('/x')).status).toBe(429);
    });
});

describe('rateLimit — Worker-to-Worker isolation', () => {
    it('keys authenticated requests by verified viewerUid instead of shared Worker egress IP', async () => {
        vi.stubEnv('CLIENT_IP_SOURCE', 'cf');
        hit.mockResolvedValue(true);

        const a = new Hono();
        a.use('*', requestId());
        a.get(
            '/authed',
            async (c, next) => {
                c.set('viewerUid', 'user-123');
                return next();
            },
            rateLimit({ limit: 60, windowMs: 60_000, bucket: 'read' }),
            (c) => c.json({ success: true, data: null }),
        );

        const res = await a.request('/authed', {
            headers: { 'cf-connecting-ip': '2a06:98c0:3600::103' },
        });
        expect(res.status).toBe(200);
        expect(hit).toHaveBeenCalledWith('ratelimit_read_uid_user-123', 60, 60_000);
    });

    it('honors x-voxpop-client-ip when authenticated by a trusted public or web Worker secret', async () => {
        vi.stubEnv('CLIENT_IP_SOURCE', 'cf');
        vi.stubEnv('SYSTEM_AUTH_TOKEN_PUBLIC', PUBLIC_SECRET);
        vi.stubEnv('SYSTEM_AUTH_TOKEN_WEB', WEB_SECRET);
        hit.mockResolvedValue(true);

        const res1 = await app().request('/x', {
            headers: {
                'cf-connecting-ip': '2a06:98c0:3600::103',
                'x-voxpop-client-ip': '198.51.100.42',
                'x-system-auth': PUBLIC_SECRET,
            },
        });
        expect(res1.status).toBe(200);
        expect(hit).toHaveBeenLastCalledWith('ratelimit_test_198.51.100.42', 1, 60_000);

        const res2 = await app().request('/x', {
            headers: {
                'cf-connecting-ip': '2a06:98c0:3600::103',
                'x-voxpop-client-ip': '2001:db8:abcd:12::99',
                'x-system-auth': WEB_SECRET,
            },
        });
        expect(res2.status).toBe(200);
        expect(hit).toHaveBeenLastCalledWith('ratelimit_test_2001:db8:abcd:12::', 1, 60_000);
    });

    it('ignores spoofed x-voxpop-client-ip when x-system-auth is missing, wrong, or from a non-proxy caller', async () => {
        vi.stubEnv('CLIENT_IP_SOURCE', 'cf');
        vi.stubEnv('SYSTEM_AUTH_TOKEN_PUBLIC', PUBLIC_SECRET);
        vi.stubEnv('SYSTEM_AUTH_TOKEN_TELEPHONY', TELEPHONY_SECRET);
        hit.mockResolvedValue(true);

        // Missing x-system-auth
        await app().request('/x', {
            headers: {
                'cf-connecting-ip': '203.0.113.9',
                'x-voxpop-client-ip': '198.51.100.42',
            },
        });
        expect(hit).toHaveBeenLastCalledWith('ratelimit_test_203.0.113.9', 1, 60_000);

        // Wrong x-system-auth
        await app().request('/x', {
            headers: {
                'cf-connecting-ip': '203.0.113.9',
                'x-voxpop-client-ip': '198.51.100.42',
                'x-system-auth': 'x'.repeat(40),
            },
        });
        expect(hit).toHaveBeenLastCalledWith('ratelimit_test_203.0.113.9', 1, 60_000);

        // Non-proxy caller (telephony)
        await app().request('/x', {
            headers: {
                'cf-connecting-ip': '203.0.113.9',
                'x-voxpop-client-ip': '198.51.100.42',
                'x-system-auth': TELEPHONY_SECRET,
            },
        });
        expect(hit).toHaveBeenLastCalledWith('ratelimit_test_203.0.113.9', 1, 60_000);
    });

    it('falls back to CF-Connecting-IP if a trusted proxy forwards a private or invalid IP', async () => {
        vi.stubEnv('CLIENT_IP_SOURCE', 'cf');
        vi.stubEnv('SYSTEM_AUTH_TOKEN_PUBLIC', PUBLIC_SECRET);
        hit.mockResolvedValue(true);

        await app().request('/x', {
            headers: {
                'cf-connecting-ip': '203.0.113.9',
                'x-voxpop-client-ip': '127.0.0.1',
                'x-system-auth': PUBLIC_SECRET,
            },
        });
        expect(hit).toHaveBeenLastCalledWith('ratelimit_test_203.0.113.9', 1, 60_000);
    });
});
