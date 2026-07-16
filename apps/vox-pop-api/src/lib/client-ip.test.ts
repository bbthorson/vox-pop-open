import { describe, it, expect } from 'vitest';
import { extractClientIp } from './client-ip.js';

/**
 * `extractClientIp` contract: an IPv4/IPv6 literal, or `'unknown'`. Never
 * arbitrary header text — the return value becomes a Firestore doc-id segment
 * (the rate-limit bucket) and an `ipHash` input.
 *
 * Chains below use the App Hosting shape the default `TRUSTED_PROXY_HOPS` (2)
 * is calibrated against: `<client>, <GCLB>, <GFE>`.
 */

const GCLB = '35.219.200.199';
const GFE = '192.178.13.7';

/** Build an XFF chain with `entries` to the left of the two Google hops. */
const chain = (...entries: string[]) => [...entries, GCLB, GFE].join(', ');

describe('extractClientIp — trusted-hop offset', () => {
    it('reads the client entry two hops in from the right', () => {
        expect(extractClientIp(chain('203.0.113.5'))).toBe('203.0.113.5');
    });

    it('ignores client-prepended entries — only the edge-appended one counts', () => {
        // A client that forges a leading XFF entry just lengthens the chain;
        // counting from the right steps past the forgery.
        expect(extractClientIp(chain('1.1.1.1', '203.0.113.5'))).toBe('203.0.113.5');
    });

    it('returns unknown when the chain is too short to have traversed the edge', () => {
        expect(extractClientIp('203.0.113.5')).toBe('unknown');
        expect(extractClientIp(undefined)).toBe('unknown');
        expect(extractClientIp('')).toBe('unknown');
    });
});

describe('extractClientIp — rejects non-addresses', () => {
    // The regression driving this: a slash is illegal in a Firestore doc id,
    // so junk reaching the key makes Firestore throw. The rate limiter reads
    // that as a systemic failure and five of them trip the circuit breaker,
    // disabling rate limiting service-wide. Collapsing to 'unknown' keeps the
    // request in a real, rate-limited bucket.
    it.each([
        ['a slash (doc-id path traversal)', 'evil/../../foo'],
        ['a dot-segment', '..'],
        ['a hostname', 'attacker.example.com'],
        ['an octet over 255', '999.1.2.3'],
        ['an empty-ish token', '-'],
        ['text', 'unknown'],
    ])('collapses %s to unknown', (_label, value) => {
        expect(extractClientIp(chain(value))).toBe('unknown');
    });

    it('accepts a well-formed IPv6 address', () => {
        expect(extractClientIp(chain('2001:db8::1'))).toBe('2001:db8::1');
    });

    it('unwraps an IPv4-mapped IPv6 address', () => {
        expect(extractClientIp(chain('::ffff:203.0.113.7'))).toBe('203.0.113.7');
    });
});

describe('extractClientIp — non-routable ranges', () => {
    it.each([
        ['RFC1918 10/8', '10.0.0.1'],
        ['RFC1918 192.168/16', '192.168.1.1'],
        ['RFC1918 172.16/12', '172.16.0.1'],
        ['loopback', '127.0.0.1'],
        ['link-local', '169.254.1.1'],
        ['IPv6 loopback', '::1'],
        ['IPv6 unique-local', 'fd00::1'],
    ])('collapses %s to unknown', (_label, value) => {
        expect(extractClientIp(chain(value))).toBe('unknown');
    });
});
