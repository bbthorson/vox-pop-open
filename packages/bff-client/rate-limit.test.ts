import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * Tests for the rate-limit shim's bucket keying.
 *
 * The regression these pin: every preset used to build the same
 * `ratelimit_<ip>` Firestore key, so a client's 60/min `read` checks
 * incremented the very counter `write` (10 per 15 min) then tested against.
 * Browsing the dashboard exhausted the write allowance and prompt creation
 * 429'd. Presets must count in independent buckets.
 */

vi.mock('server-only', () => ({}));

// Whole pino surface, so moving a log line between levels never breaks a test
// that isn't about logging — see the helper for the failure that prompted it.
vi.mock('./logger', async () => {
    const { loggerMock } = await import('./test/logger-mock');
    return { default: loggerMock() };
});

import { rateLimit, RATE_LIMITS, bucketFor, extractClientIp } from './rate-limit';

/**
 * The two trusted Google hops App Hosting appends to the right of the client
 * entry: `<GCLB 35.219.x>, <GFE 192.178.13.x>`. Extraction reads
 * TRUSTED_PROXY_HOPS(=2) in from the end, landing on the client.
 */
const TRUSTED_TAIL = '35.219.200.199, 192.178.13.5';

/** Build a request carrying a public client IP the extractor will accept. */
function reqFrom(ip = '203.0.113.5'): NextRequest {
    return new NextRequest('https://example.test/api/v1/prompts', {
        headers: { 'x-forwarded-for': `${ip}, ${TRUSTED_TAIL}` },
    });
}

/** Capture the `key` each rateLimit() call sends to /system/rate-limit/check. */
function mockCheckEndpoint() {
    const keys: string[] = [];
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
        keys.push(JSON.parse(init.body as string).key);
        return new Response(JSON.stringify({ success: true, data: { allowed: true } }), {
            status: 200,
        });
    });
    vi.stubGlobal('fetch', fetchMock);
    return keys;
}

describe('extractClientIp', () => {
    /** Client entry followed by the two trusted App Hosting hops. */
    const withClient = (clientEntry: string) =>
        extractClientIp(
            new NextRequest('https://example.test/', {
                headers: { 'x-forwarded-for': `${clientEntry}, ${TRUSTED_TAIL}` },
            }),
        );
    const withXff = (xff: string) =>
        extractClientIp(
            new NextRequest('https://example.test/', { headers: { 'x-forwarded-for': xff } }),
        );

    it('takes the client entry two trusted hops in from the right', () => {
        expect(withClient('203.0.113.5')).toBe('203.0.113.5');
    });

    it('ignores a client-spoofed leading entry — only the edge-appended hops are trusted', () => {
        // <spoof>, <client>, <GCLB>, <GFE> — extraction lands on <client>.
        expect(withXff(`9.9.9.9, 203.0.113.5, ${TRUSTED_TAIL}`)).toBe('203.0.113.5');
    });

    it('fails safe to unknown when the chain is too short to hold the trusted hops', () => {
        // A raw client value with no trusted tail must not be trusted as-is —
        // that was the pre-2026-07-21 rightmost-read bug (it bucketed on the GFE).
        expect(withXff('203.0.113.5')).toBe('unknown');
        expect(withXff('203.0.113.5, 35.219.200.199')).toBe('unknown');
    });

    it('unwraps an IPv4-mapped IPv6 client entry', () => {
        expect(withClient('::ffff:203.0.113.7')).toBe('203.0.113.7');
    });

    // The BFF's check endpoint validates the key and 400s on junk (a holdover
    // from Firestore doc ids, which cannot hold a slash) — which this shim books as a failure,
    // tripping the circuit breaker and disabling rate limiting for 30s.
    // Collapsing to 'unknown' keeps the request in a real bucket.
    it.each([
        ['a slash', 'evil/../../foo'],
        ['a hostname', 'attacker.example.com'],
        ['an octet over 255', '999.1.2.3'],
    ])('collapses %s to unknown', (_label, value) => {
        expect(withClient(value)).toBe('unknown');
    });

    it('still collapses private ranges to unknown', () => {
        expect(withClient('10.0.0.1')).toBe('unknown');
        expect(withClient('127.0.0.1')).toBe('unknown');
        expect(withClient('169.254.1.2')).toBe('unknown');
        expect(withClient('0.0.0.0')).toBe('unknown');
        expect(withClient('fc00::1')).toBe('unknown');
        expect(withClient('fe80::1')).toBe('unknown');
    });

    it('accepts IPv6', () => {
        expect(withClient('2001:db8::1')).toBe('2001:db8::1');
    });
});

/**
 * Cloudflare mode.
 *
 * The outage these pin: Cloudflare sends NO `X-Forwarded-For` to a Worker, only
 * `CF-Connecting-IP`. The XFF path therefore returned `'unknown'` for every
 * request — and `'unknown'` is a real bucket, not a bypass — so `auth` (5/min)
 * went global and five sign-in attempts by anyone locked out sign-in for
 * everyone. Live on `inbox.voxpop.audio` for ~20 minutes after the 2026-08-10
 * DNS cutover. `TRUSTED_PROXY_HOPS` cannot fix it: there is no chain to index.
 *
 * `CLIENT_IP_SOURCE` is read once at module load, so each case re-imports.
 */
describe('extractClientIp — CLIENT_IP_SOURCE=cf', () => {
    async function extractWith(headers: Record<string, string>, source?: string) {
        vi.resetModules();
        if (source === undefined) vi.stubEnv('CLIENT_IP_SOURCE', '');
        else vi.stubEnv('CLIENT_IP_SOURCE', source);
        const mod = await import('./rate-limit');
        return mod.extractClientIp(new NextRequest('https://example.test/', { headers }));
    }

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.resetModules();
    });

    it('reads CF-Connecting-IP, with no XFF present at all', async () => {
        // Exactly what the live tail capture showed.
        expect(
            await extractWith(
                { 'cf-connecting-ip': '71.246.108.43', 'x-real-ip': '71.246.108.43' },
                'cf',
            ),
        ).toBe('71.246.108.43');
    });

    it('ignores XFF entirely in cf mode — the edge header wins', async () => {
        // A client CAN set XFF on a request to Cloudflare; it must not be read.
        expect(
            await extractWith(
                { 'cf-connecting-ip': '203.0.113.5', 'x-forwarded-for': `9.9.9.9, ${TRUSTED_TAIL}` },
                'cf',
            ),
        ).toBe('203.0.113.5');
    });

    it('applies the same validation as the XFF path', async () => {
        expect(await extractWith({ 'cf-connecting-ip': 'evil/../../foo' }, 'cf')).toBe('unknown');
        expect(await extractWith({ 'cf-connecting-ip': '10.0.0.1' }, 'cf')).toBe('unknown');
        expect(await extractWith({ 'cf-connecting-ip': '::ffff:203.0.113.7' }, 'cf')).toBe('203.0.113.7');
        expect(await extractWith({ 'cf-connecting-ip': '2001:db8::1' }, 'cf')).toBe('2001:db8::1');
    });

    it('returns unknown when the header is missing in cf mode', async () => {
        expect(await extractWith({}, 'cf')).toBe('unknown');
    });

    // The trust decision is opt-in. Anywhere the request did not arrive through
    // Cloudflare's edge, CF-Connecting-IP is just a client-supplied header — and
    // the App Hosting origin stayed directly reachable as the rollback path, so
    // an implicit fallback would have been a rate-limit bypass.
    it.each([
        ['unset', undefined],
        ['a typo', 'cloudflare'],
    ])('does NOT trust CF-Connecting-IP when CLIENT_IP_SOURCE is %s', async (_label, source) => {
        expect(await extractWith({ 'cf-connecting-ip': '203.0.113.5' }, source)).toBe('unknown');
    });

    it('keeps the XFF path working when CLIENT_IP_SOURCE is not cf', async () => {
        expect(
            await extractWith({ 'x-forwarded-for': `203.0.113.5, ${TRUSTED_TAIL}` }, undefined),
        ).toBe('203.0.113.5');
    });
});

describe('bucketFor', () => {
    it('gives every preset its own bucket name', () => {
        const buckets = Object.values(RATE_LIMITS).map(bucketFor);
        expect(new Set(buckets).size).toBe(buckets.length);
    });

    it('falls back to limit x windowMs for inline options with no preset', () => {
        expect(bucketFor({ limit: 3, windowMs: 1000 })).toBe('3x1000');
    });
});

describe('rateLimit key construction', () => {
    beforeEach(() => {
        process.env.VOXPOP_API_BASE_URL = 'https://api.test';
        process.env.SYSTEM_AUTH_TOKEN = 'system-token';
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.clearAllMocks();
    });

    it('sends different keys for read and write from the same IP', async () => {
        const keys = mockCheckEndpoint();

        await rateLimit(reqFrom(), RATE_LIMITS.read);
        await rateLimit(reqFrom(), RATE_LIMITS.write);

        expect(keys).toEqual([
            'ratelimit_read_203.0.113.5',
            'ratelimit_write_203.0.113.5',
        ]);
    });

    it('keeps the same preset on one bucket across calls', async () => {
        const keys = mockCheckEndpoint();

        await rateLimit(reqFrom(), RATE_LIMITS.write);
        await rateLimit(reqFrom(), RATE_LIMITS.write);

        expect(keys[0]).toBe(keys[1]);
    });

    it('separates buckets by IP within a preset', async () => {
        const keys = mockCheckEndpoint();

        await rateLimit(reqFrom('203.0.113.5'), RATE_LIMITS.write);
        await rateLimit(reqFrom('198.51.100.9'), RATE_LIMITS.write);

        expect(keys[0]).not.toBe(keys[1]);
    });

    it('bucketises a customKey too, so uid-keyed routes stay preset-separated', async () => {
        const keys = mockCheckEndpoint();

        await rateLimit(reqFrom(), RATE_LIMITS.read, 'uid-123');
        await rateLimit(reqFrom(), RATE_LIMITS.write, 'uid-123');

        expect(keys).toEqual([
            'ratelimit_read_uid-123',
            'ratelimit_write_uid-123',
        ]);
    });
});
