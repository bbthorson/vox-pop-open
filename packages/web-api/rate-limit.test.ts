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

vi.mock('./logger', () => ({
    default: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { rateLimit, RATE_LIMITS, bucketFor, extractClientIp } from './rate-limit';

/** Build a request carrying a public client IP the extractor will accept. */
function reqFrom(ip = '203.0.113.5'): NextRequest {
    return new NextRequest('https://example.test/api/v1/prompts', {
        headers: { 'x-forwarded-for': `70.0.0.1, ${ip}` },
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
    const withXff = (xff: string) =>
        extractClientIp(
            new NextRequest('https://example.test/', { headers: { 'x-forwarded-for': xff } }),
        );

    it('takes the rightmost (proxy-appended) entry', () => {
        expect(withXff('1.1.1.1, 203.0.113.5')).toBe('203.0.113.5');
    });

    // A slash is illegal in a Firestore doc id, so junk reaching the key makes
    // the BFF's check endpoint 400 — which this shim books as a failure,
    // tripping the circuit breaker and disabling rate limiting for 30s.
    // Collapsing to 'unknown' keeps the request in a real bucket.
    it.each([
        ['a slash', 'evil/../../foo'],
        ['a hostname', 'attacker.example.com'],
        ['an octet over 255', '999.1.2.3'],
    ])('collapses %s to unknown', (_label, value) => {
        expect(withXff(value)).toBe('unknown');
    });

    it('still collapses private ranges to unknown', () => {
        expect(withXff('10.0.0.1')).toBe('unknown');
        expect(withXff('127.0.0.1')).toBe('unknown');
        expect(withXff('169.254.1.2')).toBe('unknown');
        expect(withXff('0.0.0.0')).toBe('unknown');
        expect(withXff('fc00::1')).toBe('unknown');
        expect(withXff('fe80::1')).toBe('unknown');
    });

    it('accepts IPv6', () => {
        expect(withXff('2001:db8::1')).toBe('2001:db8::1');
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
